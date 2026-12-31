// Storage + sync via Supabase (free tier). The only module that knows about Supabase.
import { DAYTASK_CONFIG, configFor } from '../../config.js';
import { siteFor } from './copy.js';
import { normalizeSubtasks, sortSubtasks } from '../core/subtasks.js';
import { normalizeRepeat } from '../core/daily.js';
import { normalizeItems } from '../core/checklists.js';

const sb = window.supabase.createClient(DAYTASK_CONFIG.supabaseUrl, DAYTASK_CONFIG.supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'daytask.auth' },
});

const COLS = 'id,title,note,status,due_date,start_date,repeat,priority,context,sort_key,completed_at,completed_on,source,source_ref,subtasks,trello_card,created_at,updated_at';

const fromRow = (r) => ({
  id: r.id, title: r.title, note: r.note ?? '', status: r.status ?? null, dueDate: r.due_date, startDate: r.start_date ?? null, repeat: normalizeRepeat(r.repeat), priority: r.priority,
  context: r.context, sortKey: Number(r.sort_key), completedAt: r.completed_at, completedOn: r.completed_on,
  source: r.source, sourceRef: r.source_ref, subtasks: sortSubtasks(normalizeSubtasks(r.subtasks)), trelloCard: r.trello_card ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
});

const FIELD_MAP = {
  id: 'id', // tasks get their id on the device, so they can be created offline
  title: 'title', note: 'note', status: 'status', dueDate: 'due_date', startDate: 'start_date', repeat: 'repeat', priority: 'priority', context: 'context',
  sortKey: 'sort_key', completedAt: 'completed_at', completedOn: 'completed_on', source: 'source', sourceRef: 'source_ref', subtasks: 'subtasks', trelloCard: 'trello_card', createdAt: 'created_at',
};
function toRow(patch) {
  const row = {};
  for (const [k, v] of Object.entries(patch)) if (k in FIELD_MAP) row[FIELD_MAP[k]] = v;
  return row;
}
function check({ data, error }) {
  if (error) {
    // Keep Postgres/PostgREST codes: the offline outbox uses them to tell
    // "retry later" (network, expired sign-in) from "the server will never accept this".
    throw Object.assign(new Error(error.message || 'Database request failed'), { code: error.code, status: error.status });
  }
  return data;
}

/** The staging copy (config.js): its own database, for trying changes out. */
export const isStaging = !!DAYTASK_CONFIG.staging;
/** The other copy's address, to switch between live and staging. Null on any other address, like another branch's. */
export const otherSite = DAYTASK_CONFIG.site === globalThis.location?.origin ? DAYTASK_CONFIG.otherSite : null;

export const isConfigured = () =>
  !!DAYTASK_CONFIG.supabaseUrl && !DAYTASK_CONFIG.supabaseUrl.includes('YOUR-PROJECT');

export async function getSession() {
  return check(await sb.auth.getSession()).session;
}
export function onAuthChange(cb) {
  sb.auth.onAuthStateChange((_event, session) => cb(session));
}
export async function signIn(email, password) {
  return check(await sb.auth.signInWithPassword({ email, password })).session;
}
export async function signOut() {
  forgetStaging();
  await sb.auth.signOut();
}
export async function userEmail() {
  return (await getSession())?.user?.email ?? '';
}

// Go to staging can copy live's data there first (js/staging.js). That needs a sign-in to staging too:
// it's a second one, kept under its own name, and only on live.
const STAGING_AUTH = 'daytask.stagingAuth';
const STAGING_CONFIG = !isStaging && otherSite ? configFor(new URL(otherSite).hostname) : null;
let stagingSb = null;
const stagingAuth = () => (stagingSb ??= window.supabase.createClient(STAGING_CONFIG.supabaseUrl, STAGING_CONFIG.supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, storageKey: STAGING_AUTH },
})).auth;
export async function signInToStaging(email, password) {
  check(await stagingAuth().signInWithPassword({ email, password }));
}
export function forgetStaging() {
  stagingSb = null;
  try { localStorage.removeItem(STAGING_AUTH); } catch { /* storage unavailable */ }
}
/** Live and staging, for copyData. Null if this device isn't signed in to staging. */
export async function copySites() {
  const { data, error } = await stagingAuth().getSession();
  if (error && (error.name === 'AuthRetryableFetchError' || !error.status)) check({ error }); // offline, say
  if (error || !data.session) return null;
  const session = await getSession();
  if (!session) throw new Error('Your sign-in here has expired. Reload DayTask and sign in again.');
  return { from: siteFor(DAYTASK_CONFIG, session), to: siteFor(STAGING_CONFIG, data.session) };
}

/** Open tasks plus anything completed today. */
export async function loadTasks(today) {
  const rows = check(await sb.from('tasks').select(COLS)
    .or(`completed_at.is.null,completed_on.eq.${today}`)
    .order('sort_key', { ascending: true }));
  return rows.map(fromRow);
}
/** Tasks by id, finished or not (finished tasks from earlier days aren't loaded). */
export async function loadTasksByIds(ids) {
  if (!ids.length) return [];
  return check(await sb.from('tasks').select(COLS).in('id', ids)).map(fromRow);
}
/** Skylight tasks checked off on or after `since` (YYYY-MM-DD), so a chore un-checked in Skylight can reopen its task. */
export async function loadDoneSkylightTasks(since) {
  const rows = check(await sb.from('tasks').select(COLS)
    .eq('source', 'skylight').not('completed_at', 'is', null).gte('completed_on', since));
  return rows.map(fromRow);
}
export async function insertTask(task) {
  return fromRow(check(await sb.from('tasks').insert(toRow(task)).select(COLS).single()));
}
export async function updateTask(id, patch) {
  check(await sb.from('tasks').update(toRow(patch)).eq('id', id));
}
/** Many small updates (rollover, re-spacing). Rows are few, so parallel single updates are fine. */
export async function updateMany(patches) {
  await Promise.all(patches.map(({ id, ...patch }) => updateTask(id, patch)));
}
export async function deleteTask(id) {
  check(await sb.from('tasks').delete().eq('id', id));
}

export async function loadSettings() {
  const rows = check(await sb.from('user_settings').select('settings').limit(1));
  return rows[0]?.settings ?? {};
}
export async function saveSettings(settings) {
  const { data: { user } } = await sb.auth.getUser();
  check(await sb.from('user_settings').upsert({ user_id: user.id, settings }));
}

export async function existingImportFingerprints(fps) {
  if (!fps.length) return new Set();
  const rows = check(await sb.from('import_log').select('fingerprint').in('fingerprint', fps));
  return new Set(rows.map((r) => r.fingerprint));
}
/** Of these import fingerprints, the ones whose task still exists (open or checked off). A deleted task's doesn't count. */
export async function liveImportFingerprints(fps) {
  if (!fps.length) return new Set();
  const rows = check(await sb.from('import_log').select('fingerprint,task_id').in('fingerprint', fps));
  const ids = [...new Set(rows.map((r) => r.task_id).filter(Boolean))];
  const live = ids.length ? new Set(check(await sb.from('tasks').select('id').in('id', ids)).map((r) => r.id)) : new Set();
  return new Set(rows.filter((r) => r.task_id && live.has(r.task_id)).map((r) => r.fingerprint));
}
export async function logImport(fingerprint, taskId) {
  check(await sb.from('import_log').upsert({ fingerprint, task_id: taskId }, { onConflict: 'user_id,fingerprint' }));
}

/**
 * One Granola sign-in request through the `granola-auth` Edge Function (Granola's sign-in server
 * doesn't let web pages read its replies). Resolves to Granola's reply { status, body }, error
 * replies included. Throws Error with `granola: true` when the function itself can't be used.
 */
export async function granolaAuth(path, payload) {
  const { data, error } = await sb.functions.invoke('granola-auth', { body: { path, payload } });
  if (!error && data && typeof data.status === 'number') return { status: data.status, body: data.body ?? {} };
  let message = error?.message || 'no reply';
  const res = error?.context;
  if (res && typeof res.text === 'function') {
    try {
      const text = await res.text();
      let j = null;
      try { j = JSON.parse(text); } catch { /* not JSON */ }
      message = j?.error || j?.message || j?.msg || text.slice(0, 200) || message;
      if (res.status === 404) message = "DayTask's Granola sign-in helper isn't set up on the server yet (deploy the granola-auth function; see README)";
    } catch { /* body unreadable */ }
  }
  if (error?.name === 'FunctionsFetchError' || error?.name === 'FunctionsRelayError') {
    message = `couldn't reach DayTask's Granola sign-in helper. Is the granola-auth function deployed, and are you online? (${message})`;
  }
  throw Object.assign(new Error(message), { granola: true });
}

/**
 * Asks the `skylight` Edge Function for your unfinished Skylight items, and which of the
 * chores in `check` (open DayTask tasks) were checked off in Skylight.
 * @param {{people: string[], lists: string[], today: string, check?: string[]}} body
 * @returns {Promise<{items: object[], done?: string[], people: string[], lists: string[], warnings: string[]}>}
 */
export const pullSkylight = (body) => invokeSkylight(body);

/** Checks chores off (or back on) in Skylight. changes: [{ ref, done }]. Returns { results }. */
export const pushSkylight = (changes, today) => invokeSkylight({ action: 'push', changes, today });

const invokeSkylight = (body) => invokeFunction('skylight', 'Skylight', body);

/** A Trello card's name and description: { id, shortLink, name, desc, url, closed }. Through the `trello` Edge Function. */
export const trelloCard = async (card) => (await invokeFunction('trello', 'Trello', { action: 'card', card })).card;
/** Open cards in the named lists of the named board: { board, cards: [{ shortLink, name, list }], missingLists }. */
export const trelloActiveCards = async (board, lists) => invokeFunction('trello', 'Trello', { action: 'activeCards', board, lists });

/** Calls one of DayTask's Edge Functions. Errors carry the function's own message and `retry` (worth trying again later). */
async function invokeFunction(name, label, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) {
    // The function's own message (wrong password, card not found...) is in the response body.
    // Supabase's own errors (function not found, JWT rejected, failed to start) use message/msg instead.
    let message = error.message || `${label} request failed`;
    const res = error.context;
    if (res && typeof res.text === 'function') {
      try {
        const text = await res.text();
        let j = null;
        try { j = JSON.parse(text); } catch { /* not JSON */ }
        const detail = j?.error || j?.message || j?.msg || text.slice(0, 200);
        message = `${detail || message}${res.status ? ` (HTTP ${res.status})` : ''}`;
        if (res.status === 404) message += `. Is the function deployed with the name ${name}?`;
        if (res.status === 401 && !j?.error) message += `. Try turning off "Verify JWT" on the ${name} function (it checks your sign-in itself).`;
      } catch { /* body unreadable */ }
    }
    if (error.name === 'FunctionsFetchError' || error.name === 'FunctionsRelayError') {
      message = `Couldn't reach the ${label} function. Is it deployed, and are you online? (${message})`;
    }
    const err = new Error(message);
    // Worth trying again later: no connection, or a server-side hiccup (not a refusal like a wrong password).
    err.retry = error.name === 'FunctionsFetchError' || error.name === 'FunctionsRelayError' || !(res?.status >= 400 && res?.status < 500);
    throw err;
  }
  return data;
}

/** Live updates from other devices. onChange receives Supabase's payload ({ table, ... }); onStatus true (connected) / false. */
export function subscribe(onChange, onStatus) {
  const channel = sb.channel('daytask-sync')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'user_settings' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'time_entries' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'meeting_notes' }, onChange)
    .subscribe((status) => onStatus(status === 'SUBSCRIBED'));
  // On its own: a channel fails as a whole if one of its tables is missing, and until migration 015
  // has been run that would stop live updates for tasks too.
  const lists = sb.channel('daytask-checklists')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'checklists' }, onChange)
    .subscribe(() => {});
  return () => { sb.removeChannel(channel); sb.removeChannel(lists); };
}

// ---------------------------------------------------------------- time entries
const ENTRY_COLS = 'id,task_id,subtask_id,title,context,day,started_at,ended_at,seconds,kind';
const entryFromRow = (r) => ({
  id: r.id, taskId: r.task_id, subtaskId: r.subtask_id ?? null, title: r.title ?? '', context: r.context ?? null, day: r.day,
  startedAt: r.started_at, endedAt: r.ended_at, seconds: Number(r.seconds) || 0, kind: r.kind,
});
const ENTRY_MAP = { id: 'id', taskId: 'task_id', subtaskId: 'subtask_id', title: 'title', context: 'context', day: 'day',
  startedAt: 'started_at', endedAt: 'ended_at', seconds: 'seconds', kind: 'kind' };
function entryRow(patch) {
  const row = {};
  for (const [k, v] of Object.entries(patch)) if (k in ENTRY_MAP) row[ENTRY_MAP[k]] = v;
  return row;
}
/** Entries from `fromDay` on, plus any timer still running (whenever it started). */
export async function loadEntries(fromDay) {
  const rows = check(await sb.from('time_entries').select(ENTRY_COLS).or(`day.gte.${fromDay},ended_at.is.null`));
  return rows.map(entryFromRow);
}
export async function insertEntry(entry) { check(await sb.from('time_entries').insert(entryRow(entry))); }
export async function updateEntry(id, patch) { check(await sb.from('time_entries').update(entryRow(patch)).eq('id', id)); }
export async function deleteEntry(id) { check(await sb.from('time_entries').delete().eq('id', id)); }

// ---------------------------------------------------------------- checklists
const CHECKLIST_MAP = { id: 'id', name: 'name', items: 'items', labelId: 'label_id', sortKey: 'sort_key', createdAt: 'created_at' };
const checklistFromRow = (r) => ({ id: r.id, name: r.name, items: normalizeItems(r.items), labelId: r.label_id ?? null, sortKey: Number(r.sort_key) || 0, createdAt: r.created_at });
function checklistRow(patch) {
  const row = {};
  for (const [k, v] of Object.entries(patch)) if (k in CHECKLIST_MAP) row[CHECKLIST_MAP[k]] = v;
  return row;
}
export async function loadChecklists() {
  return check(await sb.from('checklists').select(Object.values(CHECKLIST_MAP).join(','))).map(checklistFromRow);
}
export async function insertChecklist(list) { check(await sb.from('checklists').insert(checklistRow(list))); }
export async function updateChecklist(id, patch) { check(await sb.from('checklists').update(checklistRow(patch)).eq('id', id)); }
export async function deleteChecklist(id) { check(await sb.from('checklists').delete().eq('id', id)); }

// ---------------------------------------------------------------- meeting notes
// The list is loaded without the notes' text (it can be long); a note's text is fetched when it's opened.
const NOTE_COLS = 'id,granola_id,title,meeting_at,attendees,web_url,granola_folders,granola_updated_at,category_id,deleted_at';
const noteFromRow = (r) => ({
  id: r.id, granolaId: r.granola_id, title: r.title ?? '', meetingAt: r.meeting_at, attendees: Array.isArray(r.attendees) ? r.attendees : [],
  webUrl: r.web_url ?? null, granolaFolders: Array.isArray(r.granola_folders) ? r.granola_folders : [], granolaUpdatedAt: r.granola_updated_at,
  categoryId: r.category_id ?? null, deletedAt: r.deleted_at ?? null,
});
const NOTE_MAP = { id: 'id', granolaId: 'granola_id', title: 'title', meetingAt: 'meeting_at', attendees: 'attendees', summary: 'summary',
  privateNotes: 'private_notes', webUrl: 'web_url', granolaFolders: 'granola_folders', granolaUpdatedAt: 'granola_updated_at',
  categoryId: 'category_id', deletedAt: 'deleted_at', editedSummary: 'edited_summary' };
function noteRow(patch) {
  const row = {};
  for (const [k, v] of Object.entries(patch)) if (k in NOTE_MAP) row[NOTE_MAP[k]] = v;
  return row;
}
/** Every note's details but not its text, removed ones included (the Granola sync needs them). */
export async function loadNotes() {
  const rows = [];
  // PostgREST hands back at most 1000 rows a request.
  for (let from = 0; ; from += 1000) {
    const page = check(await sb.from('meeting_notes').select(NOTE_COLS).order('meeting_at', { ascending: false }).range(from, from + 999));
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows.map(noteFromRow);
}
export async function loadNoteText(id) {
  const r = check(await sb.from('meeting_notes').select('summary,private_notes,edited_summary').eq('id', id).single());
  return { summary: r.summary ?? '', privateNotes: r.private_notes ?? '', editedSummary: r.edited_summary ?? null };
}
/** Ids of notes whose text contains `text` (case-insensitive). */
export async function searchNoteText(text) {
  const pattern = `%${String(text).replace(/[\\%_]/g, (c) => `\\${c}`)}%`; // LIKE wildcards typed in the search are literal
  // Granola's text and your edited copy (two queries: an or= filter would need the pattern quoted).
  const [granola, edited] = await Promise.all(['summary', 'edited_summary'].map(async (col) =>
    check(await sb.from('meeting_notes').select('id').is('deleted_at', null).ilike(col, pattern).limit(500))));
  return [...new Set([...granola, ...edited].map((r) => r.id))];
}
/** New notes from Granola. One that's already stored (same Granola id) is left as it is. */
export async function insertNotes(notes) {
  if (!notes.length) return;
  check(await sb.from('meeting_notes').upsert(notes.map(noteRow), { onConflict: 'user_id,granola_id', ignoreDuplicates: true }));
}
export async function updateNote(id, patch) { check(await sb.from('meeting_notes').update(noteRow(patch)).eq('id', id)); }
