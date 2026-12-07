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

const isRepeating = (a = {}) => !!(a.recurring || a.recurrence_set || a.rrule);

/** The DayTask reference for one chore (one occurrence, for a repeating chore). */
export const choreRef = (c) => `skylight:chore:${c.id}:${ymd(c.attributes?.start ?? c.attributes?.date ?? c.attributes?.due_date) || 'none'}`;

/**
 * Splits a chore reference back into what Skylight needs: the chore's id and the occurrence date.
 * A repeating chore's occurrence may have an id like "123-2026-12-06": the part before the date
 * is the chore's own id. Null if it isn't a chore reference.
 */
export function parseChoreRef(ref) {
  const m = /^skylight:chore:(.+):(\d{4}-\d{2}-\d{2}|none)$/.exec(String(ref || ''));
  if (!m) return null;
  const composite = /^(\d+)-(\d{4}-\d{2}-\d{2})$/.exec(m[1]);
  if (composite) return { id: composite[1], date: composite[2] };
  return { id: m[1], date: m[2] === 'none' ? null : m[2] };
}

/** A chore's note ("description" in Skylight's API), trimmed; '' if none. */
export const choreNote = (a = {}) => String(a.description ?? a.notes ?? a.note ?? '').replace(/\r\n?/g, '\n').trim();

/** Of the references asked about, each chore's current note (so DayTask can keep its copy up to date). */
export function pickNotes(chores, refs) {
  const asked = new Set(refs || []);
  const out = {};
  for (const c of chores || []) {
    const ref = choreRef(c);
    if (asked.has(ref)) out[ref] = choreNote(c.attributes);
  }
  return out;
}

const choreTitle = (a = {}) => String(a.summary ?? a.title ?? a.label ?? '').trim();

/** Of the references asked about, each chore's current name (so DayTask can keep its copy up to date). */
export function pickTitles(chores, refs) {
  const asked = new Set(refs || []);
  const out = {};
  for (const c of chores || []) {
    const ref = choreRef(c);
    const title = choreTitle(c.attributes);
    if (asked.has(ref) && title) out[ref] = title;
  }
  return out;
}

/** Of the references asked about, the chores Skylight has and shows as NOT checked off. Pure, so it's unit-tested. */
export function pickOpenRefs(chores, refs) {
  const asked = new Set(refs || []);
  const open = new Set();
  for (const c of chores || []) {
    const ref = choreRef(c);
    if (asked.has(ref) && !isDone(c.attributes)) open.add(ref);
  }
  return [...open];
}

/** Of the references asked about, the chores Skylight shows as checked off. Pure, so it's unit-tested. */
export function pickDoneRefs(chores, refs) {
  const asked = new Set(refs || []);
  const done = new Set();
  for (const c of chores || []) {
    const ref = choreRef(c);
    if (asked.has(ref) && isDone(c.attributes)) done.add(ref);
  }
  return [...done];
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
    const title = choreTitle(a);
    if (!title) continue;
    const due = ymd(a.start ?? a.date ?? a.due_date);
    const repeating = isRepeating(a);
    if (repeating && due && due < today) continue;
    const key = repeating ? `r:${c.id}` : `c:${c.id}:${due || ''}`;
    const prev = out.get(key);
    if (prev && prev.dueDate && due && prev.dueDate <= due) continue;
    out.set(key, {
      ref: choreRef(c),
      kind: 'chore',
      title,
      dueDate: due,
      person: personNames[who] || '',
      list: null,
      repeating,
      description: choreNote(a),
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

// ---------------------------------------------------------------- sign-in
// Skylight retired email/password sign-in at /api/sessions (late 2026: "This version of Skylight
// is no longer supported"). The app now signs in with OAuth 2 + PKCE: open Skylight's sign-in
// page, post the email/password form, catch the redirect carrying a one-time code, and swap the
// code for an access token. Values below are from community clients (pyskylight, skylight-mcp).

/** Sent on every API call; Skylight refuses clients that don't say which API version they speak. */
export const SKYLIGHT_API_VERSION = '2026-10-15';
const OAUTH_CLIENT_ID = 'skylight-mobile';
const OAUTH_SCOPE = 'everything';
// Tried in order: the newest reports say only the https one is accepted; older clients used the app scheme.
const OAUTH_REDIRECTS = ['https://ourskylight.com/welcome', 'skylight-family://welcome'];
const BROWSER_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomB64 = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));

async function said(r) {
  try { const t = (await r.text()).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160); return t ? `: ${t}` : ''; } catch { return ''; }
}

/** Minimal cookie jar: the sign-in page's session cookie must come back with the form post. */
function cookieJar() {
  const jar = new Map();
  return {
    take(res) {
      const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie()
        : (res.headers.get('set-cookie') ? res.headers.get('set-cookie').split(/,(?=\s*[^;,=\s]+=)/) : []);
      for (const c of list) {
        const [pair] = c.split(';');
        const i = pair.indexOf('=');
        if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
    },
    header() { return [...jar].map(([k, v]) => `${k}=${v}`).join('; '); },
  };
}

/**
 * Follows redirects by hand (keeping cookies) until one points at `redirectUri`, which carries
 * the code. Returns { code, state } or { page: final non-redirect response }.
 */
async function follow(fetchImpl, jar, url, init, redirectUri) {
  let res;
  for (let hop = 0; hop < 10; hop++) {
    res = await fetchImpl(url, { ...init, redirect: 'manual', headers: { ...init.headers, Cookie: jar.header() } });
    jar.take(res);
    const loc = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !loc) return { page: res, url };
    const next = new URL(loc, url);
    if (next.href.startsWith(redirectUri)) {
      if (next.searchParams.get('error')) {
        throw new SkylightError(`Skylight sign-in refused: ${next.searchParams.get('error_description') || next.searchParams.get('error')}.`, 401);
      }
      return { code: next.searchParams.get('code'), state: next.searchParams.get('state') };
    }
    url = next.href;
    init = { method: 'GET', headers: init.headers }; // a redirect after a POST becomes a GET
  }
  throw new SkylightError('Skylight sign-in redirected too many times.');
}

const decodeHtml = (v) => String(v ?? '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const attr = (tag, name) => decodeHtml(tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(1).find((x) => x !== undefined));

/**
 * The sign-in form on Skylight's page: where it posts, its hidden fields (CSRF token etc.),
 * and the names of its email and password boxes. Pure, so it's unit-tested. Null if none.
 */
export function parseLoginForm(html) {
  const forms = [...String(html || '').matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)];
  const f = forms.find((m) => /type\s*=\s*["']?password/i.test(m[2]));
  if (!f) return null;
  const inputs = [...f[2].matchAll(/<input\b[^>]*>/gi)].map((m) => m[0]);
  const fields = {};
  let emailField = null;
  let passwordField = null;
  for (const tag of inputs) {
    const name = attr(tag, 'name');
    const type = (attr(tag, 'type') || 'text').toLowerCase();
    if (!name) continue;
    if (type === 'password') { passwordField ??= name; continue; }
    if (type === 'email' || /e-?mail|login|username/i.test(name)) { emailField ??= name; continue; }
    if (['submit', 'button', 'image', 'reset', 'file'].includes(type)) continue;
    if ((type === 'checkbox' || type === 'radio') && !/\schecked/i.test(tag)) continue;
    fields[name] = attr(tag, 'value') ?? '';
  }
  if (!passwordField) return null;
  return { action: attr(f[0], 'action') || '', fields, emailField: emailField || 'email', passwordField };
}

/** The message a page shows (error/alert/flash text if any, else its visible text), shortened. */
export function pageMessage(html) {
  const text = (h) => decodeHtml(h.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  const src = String(html || '');
  const flagged = [...src.matchAll(/<(\w+)\b[^>]*(?:class|role|id)\s*=\s*["'][^"']*(?:error|alert|flash|notice|invalid|warning)[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi)]
    .map((m) => text(m[2])).filter(Boolean);
  const out = flagged.length ? flagged.join(' / ') : text(src);
  return out.slice(0, 200);
}

async function oauthLogin(email, password, fetchImpl, apiVersion) {
  let lastProblem = '';
  for (const redirectUri of OAUTH_REDIRECTS) {
    const verifier = randomB64(64);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const state = randomB64(16);
    const jar = cookieJar();
    const headers = { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml', 'Skylight-Api-Version': apiVersion };
    const authorize = `${SKYLIGHT_BASE}/oauth/authorize?${new URLSearchParams({
      response_type: 'code', client_id: OAUTH_CLIENT_ID, redirect_uri: redirectUri, scope: OAUTH_SCOPE,
      state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'login',
    })}`;

    // a. The sign-in page (after any redirects): its form and CSRF token.
    const first = await follow(fetchImpl, jar, authorize, { method: 'GET', headers }, redirectUri);
    if (!first.page) { lastProblem = 'Skylight skipped the sign-in page unexpectedly.'; continue; }
    if (first.page.status === 400) { lastProblem = `Skylight refused the sign-in request (HTTP 400${await said(first.page)}).`; continue; }
    const html = await first.page.text();
    const form = parseLoginForm(html);
    if (!form) {
      lastProblem = `Couldn't find Skylight's sign-in form (HTTP ${first.page.status} at ${new URL(first.url).pathname}: ${pageMessage(html) || 'empty page'}).`;
      continue;
    }

    // b. Post the form with email + password filled in; the redirects end at redirectUri?code=...
    const fields = new URLSearchParams(form.fields);
    fields.set(form.emailField, email);
    fields.set(form.passwordField, password);
    const posted = await follow(fetchImpl, jar, new URL(form.action || first.url, first.url).href, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded', Origin: SKYLIGHT_BASE, Referer: first.url },
      body: fields.toString(),
    }, redirectUri);
    if (!posted.code) {
      const page = posted.page ? await posted.page.text() : '';
      const msg = pageMessage(page);
      const where = posted.url ? new URL(posted.url).pathname : '?';
      const detail = `HTTP ${posted.page?.status ?? '?'} at ${where}${msg ? `: ${msg}` : ''}`;
      if (/incorrect|invalid (email|password|login|credentials)|wrong password|doesn.t match/i.test(msg)) {
        throw new SkylightError(`Skylight rejected the email or password (${detail}).`, 401);
      }
      if (/captcha|robot|verify (you|that)|turnstile/i.test(page)) {
        throw new SkylightError(`Skylight wants a "not a robot" check, so automatic sign-in can't work (${detail}). Use the SKYLIGHT_TOKEN fallback in README "Skylight".`, 401);
      }
      lastProblem = `Skylight didn't finish the sign-in (${detail}; form fields sent: ${[...fields.keys()].join(', ')}).`;
      continue;
    }
    if (posted.state && posted.state !== state) throw new SkylightError('Skylight sign-in returned a mismatched state; try again.');

    // c. Swap the code for an access token.
    const tok = await fetchImpl(`${SKYLIGHT_BASE}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'Skylight-Api-Version': apiVersion },
      body: new URLSearchParams({
        client_id: OAUTH_CLIENT_ID, grant_type: 'authorization_code', code: posted.code,
        code_verifier: verifier, redirect_uri: redirectUri, scope: OAUTH_SCOPE,
      }).toString(),
    });
    if (!tok.ok) { lastProblem = `Skylight wouldn't swap the sign-in code for a token (HTTP ${tok.status}${await said(tok)}).`; continue; }
    const json = await tok.json();
    if (!json.access_token) { lastProblem = 'Skylight returned no access token.'; continue; }
    return json.access_token;
  }
  throw new SkylightError(`${lastProblem} If this keeps happening, see README "Skylight" for the SKYLIGHT_TOKEN fallback.`);
}

/**
 * Signs in (or uses SKYLIGHT_TOKEN) and picks the Skylight calendar ("frame").
 * Returns { get, put, fid } for calls on that calendar.
 */
async function connect(opts, fetchImpl) {
  const { email, password } = opts;
  if (!opts.token && (!email || !password)) throw new SkylightError('Skylight email and password are not set on the server (see README).', 500);

  // 1. Log in (OAuth, like Skylight's own app), or use a token you pasted in (SKYLIGHT_TOKEN).
  const apiVersion = opts.apiVersion || SKYLIGHT_API_VERSION;
  const accessToken = opts.token ? String(opts.token).trim() : await oauthLogin(String(email).trim(), password, fetchImpl, apiVersion);
  const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'Skylight-Api-Version': apiVersion };
  const expired = (r) => r.status === 401 && opts.token;
  const EXPIRED = 'Skylight rejected SKYLIGHT_TOKEN. It has probably expired: copy a new one, or remove it to sign in with email and password.';

  const get = async (path) => {
    const r = await fetchImpl(`${SKYLIGHT_BASE}${path}`, { headers });
    if (expired(r)) throw new SkylightError(EXPIRED, 401);
    if (!r.ok) throw new SkylightError(`Skylight request failed: ${path.replace(/\?.*/, '')} (HTTP ${r.status}${await said(r)}).`);
    return r.json();
  };
  /** PUT with a JSON body. Returns the response as is (the caller decides what a refusal means). */
  const put = async (path, body) => {
    const r = await fetchImpl(`${SKYLIGHT_BASE}${path}`, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (expired(r)) throw new SkylightError(EXPIRED, 401);
    return r;
  };

  // 2. Which Skylight calendar ("frame").
  const frames = (await get('/api/frames')).data || [];
  if (!frames.length) throw new SkylightError('No Skylight calendar found on this account.', 404);
  let frame = frames[0];
  if (opts.frame) {
    frame = frames.find((f) => String(f.id) === String(opts.frame) || norm(f.attributes?.name) === norm(opts.frame));
    if (!frame) throw new SkylightError(`No Skylight calendar called "${opts.frame}". Found: ${frames.map((f) => f.attributes?.name || f.id).join(', ')}.`, 404);
  }
  return { get, put, fid: encodeURIComponent(frame.id) };
}

/** Skylight's chores from LOOKBACK_DAYS ago to LOOKAHEAD_DAYS ahead, checked off or not. */
async function loadChores(get, fid, today) {
  const q = new URLSearchParams({ after: addDaysYmd(today, -LOOKBACK_DAYS), before: addDaysYmd(today, LOOKAHEAD_DAYS), include_late: 'true' });
  return (await get(`/api/frames/${fid}/chores?${q}`)).data || [];
}

/**
 * Logs in to Skylight and returns the unfinished items to import.
 * @param {{email: string, password: string, people: string[], lists: string[], today: string, frame?: string,
 *          token?: string, apiVersion?: string, check?: string[]}} opts
 *   token: a Skylight access token to use instead of signing in; apiVersion: overrides SKYLIGHT_API_VERSION;
 *   people: profile names on Skylight's chore chart (e.g. ["Derrick"]); lists: Skylight list names to include;
 *   frame: which Skylight calendar, by name or id, if the account has more than one;
 *   check: chore references of DayTask tasks; the ones checked off in Skylight come back in `done`, the ones
 *          not checked off in `open` (so a chore un-checked in Skylight can reopen its task),
 *          and each one's current note in `notes` ({ ref: note }) and name in `titles` ({ ref: name }).
 * @param {typeof fetch} fetchImpl
 */
export async function fetchSkylightItems(opts, fetchImpl) {
  const { today } = opts;
  if (!opts.token && (!opts.email || !opts.password)) throw new SkylightError('Skylight email and password are not set on the server (see README).', 500);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today || '')) throw new SkylightError('Missing today\'s date.', 400);
  const people = (opts.people || []).map((p) => String(p).trim()).filter(Boolean);
  const lists = (opts.lists || []).map((l) => String(l).trim()).filter(Boolean);
  const check = (opts.check || []).map(String).filter((r) => r.startsWith('skylight:chore:'));

  const { get, fid } = await connect(opts, fetchImpl);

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

  // 4. Chores (Skylight's chore chart / Tasks tab), and which of DayTask's open ones were checked off there.
  let items = [];
  let done = [];
  let open = [];
  let notes = {};
  let titles = {};
  if (Object.keys(personNames).length || check.length) {
    const chores = await loadChores(get, fid, today);
    if (Object.keys(personNames).length) items = pickChores(chores, Object.keys(personNames), personNames, today);
    done = pickDoneRefs(chores, check);
    open = pickOpenRefs(chores, check);
    notes = pickNotes(chores, check);
    titles = pickTitles(chores, check);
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

  return { items, done, open, notes, titles, people: Object.values(personNames), lists: listsFound, warnings };
}

/**
 * Checks chores off in Skylight, or back on, for tasks checked or unchecked in DayTask,
 * and sends names and notes edited in DayTask.
 * Uses PUT /api/frames/{frame}/chores/{id}/completions with { status: 'complete' | 'pending', instance_date },
 * as community clients (skylight-mcp, skycli) do. instance_date names the one occurrence of a repeating
 * chore, so the rest of the series is left alone.
 *
 *
 * Edits use PUT /api/frames/{frame}/chores/{id} with { summary, description } (only what changed), as
 * skycli and skylight-mcp do. A repeating chore is edited as a whole series (apply_to: 'all'): editing
 * one occurrence can split the series into a new chore (reported by a skylight-mcp fork).
 *
 * Each change gets its own result, in the same order, so one that fails doesn't hold up the others:
 *   { ref, ok: true }  or  { ref, ok: false, error, retry }   retry: worth trying again later.
 * @param {{email, password, frame?, token?, apiVersion?, today: string}} opts
 * @param {({ref: string, done: boolean} | {ref: string, edit: {title?: string, description?: string}})[]} changes
 * @param {typeof fetch} fetchImpl
 */
export async function pushSkylightChanges(opts, changes, fetchImpl) {
  const list = (changes || []).filter((c) => c && typeof c.ref === 'string');
  if (!list.length) return { results: [] };
  const { get, put, fid } = await connect(opts, fetchImpl);
  let chores = null; // loaded only if a one-time chore's date is refused (see below)

  const results = [];
  const findChore = async (id) => {
    chores ??= await loadChores(get, fid, opts.today || new Date().toISOString().slice(0, 10));
    return chores.find((x) => String(x.id) === id || String(x.id).startsWith(`${id}-`));
  };

  async function sendEdit(ref, target, edit) {
    const body = {};
    if (typeof edit.title === 'string') {
      if (!edit.title.trim()) return { ref, ok: false, retry: false, error: 'A chore needs a name.' };
      body.summary = edit.title.trim();
    }
    if (typeof edit.description === 'string') body.description = edit.description.replace(/\r\n?/g, '\n').trim();
    if (!Object.keys(body).length) return { ref, ok: true };
    try {
      const c = await findChore(target.id);
      if (!c) return { ref, ok: false, retry: false, error: 'Couldn\'t find that chore in Skylight to edit it.' };
      if (isRepeating(c.attributes)) body.apply_to = 'all'; // the whole series, never just one day
      const r = await put(`/api/frames/${fid}/chores/${encodeURIComponent(target.id)}`, body);
      if (r.ok) return { ref, ok: true };
      const why = await said(r);
      if (r.status === 404) return { ref, ok: false, retry: false, error: `That chore is no longer in Skylight (HTTP 404${why}).` };
      return { ref, ok: false, retry: r.status >= 500 || r.status === 429, error: `Skylight refused the edit (HTTP ${r.status}${why}).` };
    } catch (err) {
      return { ref, ok: false, retry: true, error: err?.message || String(err) };
    }
  }

  for (const change of list) {
    const { ref, done } = change;
    const target = parseChoreRef(ref);
    if (!target) { results.push({ ref, ok: false, retry: false, error: 'Only Skylight chores can be changed from DayTask.' }); continue; }
    if (change.edit) { results.push(await sendEdit(ref, target, change.edit)); continue; }
    const path = `/api/frames/${fid}/chores/${encodeURIComponent(target.id)}/completions`;
    const status = done ? 'complete' : 'pending';
    try {
      let r = await put(path, target.date ? { status, instance_date: target.date } : { status });
      // A one-time chore might not take an occurrence date. Only then is it sent without one:
      // without a date, a repeating chore would be checked off as a whole series.
      if ((r.status === 400 || r.status === 422) && target.date) {
        const c = await findChore(target.id);
        if (c && !isRepeating(c.attributes)) r = await put(path, { status });
      }
      if (r.ok) { results.push({ ref, ok: true }); continue; }
      const why = await said(r);
      if (r.status === 404) results.push({ ref, ok: false, retry: false, error: `That chore is no longer in Skylight (HTTP 404${why}).` });
      else results.push({ ref, ok: false, retry: r.status >= 500 || r.status === 429, error: `Skylight refused (HTTP ${r.status}${why}).` });
    } catch (err) {
      results.push({ ref, ok: false, retry: true, error: err?.message || String(err) });
    }
  }
  return { results };
}
