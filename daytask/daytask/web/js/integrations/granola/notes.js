// Granola meeting notes kept in DayTask, and the categories that organise them.
// Pure: no storage, no DOM. The desktop shell signs in to Granola's MCP server and hands
// over get_meetings' text unchanged; parseMcpMeetings turns it into the same shape as a
// Granola API note, and everything about what to keep and how to show it lives here,
// so it's unit-tested.

export const MAX_CATEGORIES = 50;
export const MAX_CATEGORY_LENGTH = 40;

const unescapeXml = (s) => String(s ?? '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&');

const attrsOf = (tag) => Object.fromEntries([...tag.matchAll(/([a-z_]+)="([^"]*)"/gi)].map((m) => [m[1], unescapeXml(m[2])]));
const elementText = (block, name) => {
  const m = block.match(new RegExp(`<${name}(\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? unescapeXml(m[2]).replace(/^\n+|\s+$/g, '') : '';
};

/** "Name (note creator) (name@example.com)" → { name, email }. Several are one per line. */
function parseParticipants(text) {
  return text.split(/\n|(?<=\))\s*,\s*(?=[^\s(])/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const email = [...line.matchAll(/\(([^()\s]+@[^()\s]+)\)/g)].pop()?.[1] || null;
    const name = line.replace(/\s*\([^()]*\)/g, '').trim() || null;
    return { name: name && name !== email ? name : null, email };
  }).filter((a) => a.name || a.email);
}

/**
 * The text of Granola MCP's get_meetings: one <meeting id title meeting_at created_at updated_at url>
 * block per meeting with <known_participants>, <folders>, <private_notes> and a Markdown <summary>.
 * Returns objects shaped like Granola API notes, for granolaNoteToRow / planGranolaSave.
 */
export function parseMcpMeetings(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(/<meeting\s[^>]*>[\s\S]*?<\/meeting>/g)) {
    const block = m[0];
    const a = attrsOf(block.match(/^<meeting\s[^>]*>/)[0]);
    if (!a.id) continue;
    const folders = [...(block.match(/<folders>([\s\S]*?)<\/folders>/)?.[1] || '').matchAll(/<folder\s[^>]*\/?>/g)]
      .map((f) => attrsOf(f[0])).map((f) => ({ id: f.id || null, name: f.title || f.name || '' })).filter((f) => f.name);
    out.push({
      id: a.id,
      title: a.title || null,
      created_at: a.created_at || null,
      updated_at: a.updated_at || null,
      web_url: a.url || null,
      calendar_event: a.meeting_at ? { scheduled_start_time: a.meeting_at } : null,
      attendees: parseParticipants(elementText(block, 'known_participants')),
      folder_membership: folders,
      summary_markdown: elementText(block, 'summary'),
      private_notes_markdown: elementText(block, 'private_notes'), // <private_notes status="empty" /> has no text
    });
  }
  return out;
}

/** One Granola API note → the fields DayTask stores (camelCase, as in data/store.js). */
export function granolaNoteToRow(n) {
  const ev = n.calendar_event || null;
  const title = String(n.title || ev?.event_title || 'Untitled meeting').replace(/\s+/g, ' ').trim().slice(0, 500);
  return {
    granolaId: String(n.id),
    title: title || 'Untitled meeting',
    meetingAt: ev?.scheduled_start_time || n.created_at || null,
    attendees: (Array.isArray(n.attendees) ? n.attendees : [])
      .map((a) => ({ name: a?.name ? String(a.name) : null, email: a?.email ? String(a.email) : null }))
      .filter((a) => a.name || a.email),
    summary: String(n.summary_markdown ?? n.summary_text ?? ''),
    privateNotes: String(n.private_notes_markdown ?? n.private_notes_text ?? ''),
    webUrl: typeof n.web_url === 'string' && /^https:\/\//i.test(n.web_url) ? n.web_url : null,
    granolaFolders: (Array.isArray(n.folder_membership) ? n.folder_membership : []).map((f) => String(f?.name || '')).filter(Boolean),
    granolaUpdatedAt: n.updated_at || null,
  };
}

/** The newest Granola update DayTask already has (deleted notes count): ask Granola only for what's newer. */
export function latestGranolaUpdate(notes) {
  let best = null;
  for (const n of notes) {
    if (!n.granolaUpdatedAt) continue;
    if (!best || Date.parse(n.granolaUpdatedAt) > Date.parse(best)) best = n.granolaUpdatedAt;
  }
  return best;
}

/** Settings' category list, tidied: names trimmed, no blanks or repeats, ids kept stable. */
export function normalizeNoteCategories(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const ids = new Set();
  const names = new Set();
  for (const c of list) {
    const id = String(c?.id || '').trim();
    const name = String(c?.name || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CATEGORY_LENGTH);
    if (!id || !name || ids.has(id) || names.has(name.toLowerCase())) continue;
    ids.add(id); names.add(name.toLowerCase());
    out.push({ id, name });
    if (out.length >= MAX_CATEGORIES) break;
  }
  return out;
}

/** Categories put in the order of `ids` (dragged in Edit). Ones missing from `ids` keep their place at the end. */
export function reorderCategories(list, ids) {
  const byId = new Map(list.map((c) => [c.id, c]));
  const out = [];
  for (const id of ids) { const c = byId.get(id); if (c) { out.push(c); byId.delete(id); } }
  return [...out, ...byId.values()];
}

/** One category moved up (-1) or down (+1) a place; unchanged at either end. */
export function moveCategory(list, id, delta) {
  const i = list.findIndex((c) => c.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** A new note that sits in a Granola folder named like one of your categories starts in that category. */
export function categoryFromFolders(folders, categories) {
  for (const f of folders || []) {
    const hit = categories.find((c) => c.name.toLowerCase() === String(f).trim().toLowerCase());
    if (hit) return hit.id;
  }
  return null;
}

/**
 * What to do with a batch of notes from Granola.
 * New ones are inserted (in a category if a Granola folder matches one); ones DayTask has are
 * updated only if Granola changed them. Your category, and a note you removed, are never touched.
 * @returns {{inserts: object[], updates: {id: string, patch: object}[]}}
 */
export function planGranolaSave(apiNotes, existing, categories, newId) {
  const byGranolaId = new Map(existing.filter((n) => n.granolaId).map((n) => [n.granolaId, n]));
  const inserts = [];
  const updates = [];
  for (const api of apiNotes) {
    if (!api || !api.id) continue;
    const row = granolaNoteToRow(api);
    const have = byGranolaId.get(row.granolaId);
    if (!have) {
      const ins = { id: newId(), ...row, categoryId: categoryFromFolders(row.granolaFolders, categories) };
      inserts.push(ins);
      byGranolaId.set(row.granolaId, ins); // the same note twice in one batch: keep the first
    } else if (!have.granolaUpdatedAt || !row.granolaUpdatedAt || Date.parse(row.granolaUpdatedAt) > Date.parse(have.granolaUpdatedAt)) {
      updates.push({ id: have.id, patch: row });
    }
  }
  return { inserts, updates };
}

/** Date parts of an instant in a time zone. */
export function localParts(iso, timeZone) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), ymd: `${parts.year}-${parts.month}-${parts.day}` };
}

const haystack = (n, categories) => [
  n.title,
  ...(n.attendees || []).flatMap((a) => [a.name, a.email]),
  categories.find((c) => c.id === n.categoryId)?.name,
  ...(n.granolaFolders || []),
].filter(Boolean).join(' ').toLowerCase();

/**
 * Notes to list: not removed, in the chosen category ('all', 'none' or a category id),
 * and matching every word of the search in the title, attendees or category — or
 * whose text matched on the server (textMatches: ids).
 */
export function filterNotes(notes, { category = 'all', query = '', categories = [], textMatches = null } = {}) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const known = new Set(categories.map((c) => c.id));
  return notes.filter((n) => {
    if (n.deletedAt) return false;
    const cat = n.categoryId && known.has(n.categoryId) ? n.categoryId : null;
    if (category === 'none' && cat) return false;
    if (category !== 'all' && category !== 'none' && cat !== category) return false;
    if (!words.length) return true;
    if (textMatches?.has(n.id)) return true;
    const h = haystack(n, categories);
    return words.every((w) => h.includes(w));
  }).sort((a, b) => (Date.parse(b.meetingAt) || 0) - (Date.parse(a.meetingAt) || 0));
}

/** How many notes each category holds (removed notes don't count). Keys: category ids, 'none', 'all'. */
export function categoryCounts(notes, categories) {
  const known = new Set(categories.map((c) => c.id));
  const counts = { all: 0, none: 0 };
  for (const c of categories) counts[c.id] = 0;
  for (const n of notes) {
    if (n.deletedAt) continue;
    counts.all++;
    if (n.categoryId && known.has(n.categoryId)) counts[n.categoryId]++;
    else counts.none++;
  }
  return counts;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Already-sorted notes in month groups, newest first: [{ key: '2026-11', label: 'November 2026', notes }]. */
export function groupNotesByMonth(notes, timeZone) {
  const groups = [];
  for (const n of notes) {
    const p = n.meetingAt ? localParts(n.meetingAt, timeZone) : null;
    const key = p ? `${p.year}-${String(p.month).padStart(2, '0')}` : 'undated';
    let g = groups.find((x) => x.key === key);
    if (!g) groups.push(g = { key, label: p ? `${MONTH_NAMES[p.month - 1]} ${p.year}` : 'No date', notes: [] });
    g.notes.push(n);
  }
  return groups;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_SHORT = MONTH_NAMES.map((m) => m.slice(0, 3));
const ymdDays = (ymd) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / 86_400_000;

/**
 * Notes (newest first) grouped by the day they took place, in `timeZone`: "Today", "Yesterday",
 * then "Wed, Nov 25" (with the year when it isn't this year's). `today` is YYYY-MM-DD.
 */
export function groupNotesByDay(notes, timeZone, today) {
  const groups = [];
  for (const n of notes) {
    const p = n.meetingAt ? localParts(n.meetingAt, timeZone) : null;
    const key = p ? p.ymd : 'undated';
    let g = groups.find((x) => x.key === key);
    if (!g) {
      let label = 'No date';
      if (p) {
        const diff = ymdDays(today) - ymdDays(p.ymd);
        const weekday = DAY_NAMES[new Date(ymdDays(p.ymd) * 86_400_000).getUTCDay()];
        label = diff === 0 ? 'Today' : diff === 1 ? 'Yesterday'
          : `${weekday}, ${MONTH_SHORT[p.month - 1]} ${p.day}${String(p.year) === today.slice(0, 4) ? '' : `, ${p.year}`}`;
      }
      groups.push(g = { key, label, notes: [] });
    }
    g.notes.push(n);
  }
  return groups;
}

/** Who was there, short: "Marcus, Priya +2". Names first, else emails. */
export function attendeesLine(attendees, max = 2) {
  const names = (attendees || []).map((a) => a?.name || a?.email).filter(Boolean);
  if (!names.length) return '';
  return names.length > max ? `${names.slice(0, max).join(', ')} +${names.length - max}` : names.join(', ');
}

// ---------------------------------------------------------------- your edits
// An edited copy is kept beside Granola's text (edited_summary), so a later sync never overwrites
// your changes and Undo edits brings Granola's version back.

/** The enhanced notes to show and to import action items from: your edit if there is one, else Granola's. */
export const shownSummary = (t) => (typeof t?.editedSummary === 'string' ? t.editedSummary : String(t?.summary ?? ''));

/** What to store when you save an edit: null when it's back to exactly Granola's text (so it's not "edited"). */
export function editToStore(text, granolaSummary) {
  const tidy = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  const mine = tidy(text);
  return mine === tidy(granolaSummary) ? null : mine;
}
