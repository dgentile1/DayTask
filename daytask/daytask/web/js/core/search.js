// Search as you type in the Add a task box (pure: no DOM, no state).
// Every word typed has to start a word in the task: "inv cli" finds "Send invoice to client".
// Case, accents and apostrophes don't matter ("dont" finds "Don't", "cafe" finds "Café").
// A task matches on its name and status, or through one of its subtasks (name and status);
// archived subtasks aren't searched. Notes aren't searched, so results stay focused.

export const MIN_QUERY = 2; // fewer characters than this: no search, the list stays as it is

const APOS = /['’‘`]/gu;
const fold = (s) => String(s).normalize('NFD').replace(/\p{M}+/gu, '').replace(APOS, '').toLowerCase();
const WORD = /[\p{L}\p{N}'’‘`]+/gu;

/** The words typed, folded and de-duplicated; [] when there's too little to search for. */
export function searchTerms(query) {
  const q = String(query ?? '').trim();
  if (q.length < MIN_QUERY) return [];
  return [...new Set(fold(q).split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
}

function words(text) {
  return [...String(text ?? '').matchAll(WORD)].map((m) => ({ start: m.index, raw: m[0], folded: fold(m[0]) }));
}

/** True when every term starts a word in text. */
export function textMatches(text, terms) {
  if (!terms?.length) return false;
  const ws = words(text).map((w) => w.folded);
  return terms.every((t) => ws.some((w) => w.startsWith(t)));
}

/**
 * How a task matches: { title, subs } (title: its name or status matched; subs: ids of the subtasks
 * that matched on their own), or null when it doesn't. Terms aren't combined across the task and a
 * subtask: "invoice parts" needs both words in the name, or both in one subtask.
 */
export function matchTask(task, terms) {
  if (!terms?.length || !task) return null;
  const subs = (task.subtasks || [])
    .filter((s) => !s.archived && textMatches(`${s.title} ${s.status || ''}`, terms))
    .map((s) => s.id);
  if (textMatches(`${task.title} ${task.status || ''}`, terms)) return { title: true, subs };
  return subs.length ? { title: false, subs } : null;
}

/** Map of task id -> matchTask result, for the tasks that match. */
export function searchTasks(tasks, terms) {
  const hits = new Map();
  if (!terms?.length) return hits;
  for (const t of tasks) {
    const m = matchTask(t, terms);
    if (m) hits.set(t.id, m);
  }
  return hits;
}

/** How many characters of raw make up its first n folded characters (accents fold away). */
function rawPrefix(raw, n) {
  let seen = 0;
  let i = 0;
  for (const ch of raw) {
    if (seen >= n) break;
    seen += fold(ch).length;
    i += ch.length;
  }
  return i;
}

/**
 * The text cut into pieces, with the start of each word a term matches marked, for highlighting:
 * [{ text, hit }]. Pieces join back into the original text.
 */
export function highlightParts(text, terms) {
  const s = String(text ?? '');
  if (!terms?.length) return [{ text: s, hit: false }];
  const marks = [];
  for (const w of words(s)) {
    const best = Math.max(0, ...terms.filter((t) => w.folded.startsWith(t)).map((t) => t.length));
    if (best) marks.push([w.start, w.start + rawPrefix(w.raw, best)]);
  }
  const parts = [];
  let at = 0;
  for (const [a, b] of marks) {
    if (a > at) parts.push({ text: s.slice(at, a), hit: false });
    parts.push({ text: s.slice(a, b), hit: true });
    at = b;
  }
  if (at < s.length || !parts.length) parts.push({ text: s.slice(at), hit: false });
  return parts;
}
