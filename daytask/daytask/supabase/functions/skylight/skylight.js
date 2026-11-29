// Skylight Calendar reader, used by the `skylight` Edge Function (index.ts).
//
// Skylight has no official public API. This talks to the same private API the Skylight
// phone app uses (app.ourskylight.com, JSON:API style responses), so it can break if
// Skylight changes it. Everything that depends on Skylight's response shapes is in this
// file, and fetch is injected so tests/skylight.test.js can run it against fake responses.
//
// Plain JavaScript (no Deno or Node APIs) so both the Edge Function and the tests can load it.

export const SKYLIGHT_BASE = 'https://app.ourskylight.com';

/** Chores due this many days back (overdue one-time chores) through this many days ahead. */
export const LOOKBACK_DAYS = 90;
export const LOOKAHEAD_DAYS = 30;

const DONE = new Set(['complete', 'completed', 'done', 'checked']);
const norm = (s) => String(s ?? '').trim().toLowerCase();

function addDaysYmd(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const isDone = (a = {}) => DONE.has(norm(a.status)) || a.completed === true || !!a.completed_at;
const ymd = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** The person (category) a chore is assigned to, whichever way the response says it. */
function choreCategoryIds(chore) {
  const rel = chore.relationships?.category?.data ?? chore.relationships?.categories?.data;
  const ids = (Array.isArray(rel) ? rel : rel ? [rel] : []).map((r) => String(r.id));
  const a = chore.attributes || {};
  if (a.category_id != null) ids.push(String(a.category_id));
  if (Array.isArray(a.category_ids)) ids.push(...a.category_ids.map(String));
  return [...new Set(ids)];
}

/**
 * Picks the chores to import from Skylight's chore list. Pure, so it's unit-tested.
 * - Only chores assigned to one of `personIds`, and not checked off.
 * - One-time chores: included even if overdue.
 * - Repeating chores: only the next unfinished one from today on, so a daily chore
 *   doesn't turn into dozens of tasks.
 */
export function pickChores(chores, personIds, personNames, today) {
  const wanted = new Set(personIds.map(String));
  const out = new Map(); // key -> item (repeating chores collapse to one key)
  for (const c of chores || []) {
    const a = c.attributes || {};
    const who = choreCategoryIds(c).find((id) => wanted.has(id));
    if (!who || isDone(a)) continue;
    const title = String(a.summary ?? a.title ?? a.label ?? '').trim();
    if (!title) continue;
    const due = ymd(a.start ?? a.date ?? a.due_date);
    const repeating = !!(a.recurring || a.recurrence_set || a.rrule);
    if (repeating && due && due < today) continue;
    const key = repeating ? `r:${c.id}` : `c:${c.id}:${due || ''}`;
    const prev = out.get(key);
    if (prev && prev.dueDate && due && prev.dueDate <= due) continue;
    out.set(key, {
      ref: `skylight:chore:${c.id}:${due || 'none'}`,
      kind: 'chore',
      title,
      dueDate: due,
      person: personNames[who] || '',
      list: null,
      repeating,
    });
  }
  return [...out.values()].sort((x, y) => (x.dueDate || '9999').localeCompare(y.dueDate || '9999') || x.title.localeCompare(y.title));
}

/** Unfinished items from one Skylight list response (`included` list_item records, or a plain array). */
export function pickListItems(listName, listResponse) {
  const pool = Array.isArray(listResponse?.data) ? listResponse.data : (listResponse?.included || []);
  return pool
    .filter((r) => !r.type || /list_?item/i.test(r.type))
    .filter((r) => !isDone(r.attributes))
    .map((r) => ({
      ref: `skylight:list:${r.id}`,
      kind: 'list',
      title: String(r.attributes?.label ?? r.attributes?.title ?? '').trim(),
      dueDate: null,
      person: '',
      list: listName,
      repeating: false,
    }))
    .filter((i) => i.title);
}

class SkylightError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

/**
 * Logs in to Skylight and returns the unfinished items to import.
 * @param {{email: string, password: string, people: string[], lists: string[], today: string, frame?: string}} opts
 *   people: profile names on Skylight's chore chart (e.g. ["Derrick"]); lists: Skylight list names to include;
 *   frame: which Skylight calendar, by name or id, if the account has more than one.
 * @param {typeof fetch} fetchImpl
 */
export async function fetchSkylightItems(opts, fetchImpl) {
  const { email, password, today } = opts;
  if (!email || !password) throw new SkylightError('Skylight email and password are not set on the server (see README).', 500);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today || '')) throw new SkylightError('Missing today\'s date.', 400);
  const people = (opts.people || []).map((p) => String(p).trim()).filter(Boolean);
  const lists = (opts.lists || []).map((l) => String(l).trim()).filter(Boolean);

  // 1. Log in. Skylight answers with a user id and token, sent back as Basic auth.
  const login = await fetchImpl(`${SKYLIGHT_BASE}/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    // The extra fields match what the Skylight phone app sends when signing in.
    body: JSON.stringify({
      email: String(email).trim(), password,
      name: '', phone: '', resettingPassword: 'false', textMeTheApp: 'true', agreedToMarketing: 'true',
    }),
  });
  if (!login.ok) {
    // Pass on what Skylight said, so a wrong password can be told apart from a changed API.
    let said = '';
    try { said = (await login.text()).replace(/\s+/g, ' ').slice(0, 200); } catch { /* no body */ }
    const why = login.status === 401 || login.status === 422 ? 'Skylight rejected the email or password' : 'Skylight login failed';
    throw new SkylightError(`${why} (Skylight HTTP ${login.status}${said ? `: ${said}` : ''}).`, login.status === 401 || login.status === 422 ? 401 : 502);
  }
  const session = await login.json();
  const userId = session?.data?.id;
  const token = session?.data?.attributes?.token;
  if (!userId || !token) throw new SkylightError('Skylight login worked but returned no token. Its API may have changed.');
  const auth = `Basic ${btoa(`${userId}:${token}`)}`;

  const get = async (path) => {
    const r = await fetchImpl(`${SKYLIGHT_BASE}${path}`, { headers: { Authorization: auth, Accept: 'application/json' } });
    if (!r.ok) throw new SkylightError(`Skylight request failed: ${path.replace(/\?.*/, '')} (HTTP ${r.status}).`);
    return r.json();
  };

  // 2. Which Skylight calendar ("frame").
  const frames = (await get('/api/frames')).data || [];
  if (!frames.length) throw new SkylightError('No Skylight calendar found on this account.', 404);
  let frame = frames[0];
  if (opts.frame) {
    frame = frames.find((f) => String(f.id) === String(opts.frame) || norm(f.attributes?.name) === norm(opts.frame));
    if (!frame) throw new SkylightError(`No Skylight calendar called "${opts.frame}". Found: ${frames.map((f) => f.attributes?.name || f.id).join(', ')}.`, 404);
  }
  const fid = encodeURIComponent(frame.id);

  // 3. People on the chore chart, matched by name.
  const cats = (await get(`/api/frames/${fid}/categories`)).data || [];
  const personNames = {};
  for (const c of cats) {
    const label = String(c.attributes?.label ?? c.attributes?.name ?? '').trim();
    if (people.some((p) => norm(p) === norm(label))) personNames[String(c.id)] = label;
  }
  const available = cats.map((c) => String(c.attributes?.label ?? c.attributes?.name ?? '').trim()).filter(Boolean);
  const warnings = [];
  if (people.length && !Object.keys(personNames).length) {
    warnings.push(`No Skylight profile named ${people.join(' or ')}. Profiles found: ${available.join(', ') || 'none'}.`);
  }

  // 4. Chores (Skylight's chore chart / Tasks tab).
  let items = [];
  if (Object.keys(personNames).length) {
    const q = new URLSearchParams({ after: addDaysYmd(today, -LOOKBACK_DAYS), before: addDaysYmd(today, LOOKAHEAD_DAYS), include_late: 'true' });
    const chores = (await get(`/api/frames/${fid}/chores?${q}`)).data || [];
    items = pickChores(chores, Object.keys(personNames), personNames, today);
  }

  // 5. Named lists.
  const listsFound = [];
  if (lists.length) {
    const all = (await get(`/api/frames/${fid}/lists`)).data || [];
    for (const name of lists) {
      const l = all.find((x) => norm(x.attributes?.label ?? x.attributes?.name) === norm(name));
      if (!l) {
        warnings.push(`No Skylight list called "${name}". Lists found: ${all.map((x) => x.attributes?.label ?? x.attributes?.name).filter(Boolean).join(', ') || 'none'}.`);
        continue;
      }
      const label = String(l.attributes?.label ?? l.attributes?.name);
      listsFound.push(label);
      items.push(...pickListItems(label, await get(`/api/frames/${fid}/lists/${encodeURIComponent(l.id)}`)));
    }
  }

  return { items, people: Object.values(personNames), lists: listsFound, warnings };
}
