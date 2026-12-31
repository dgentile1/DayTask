// Offline-first data layer. Every change is saved on this device first (cache + outbox)
// and sent to Supabase in order whenever there's a connection. Reads come from Supabase
// when online, with unsent changes shown on top, and from the device cache when not.
import * as store from './store.js';
import { enqueue, applyOutbox, applyEntryOutbox, applyTableOutbox, isRetryable, isPermanent, isDuplicate } from '../core/outbox.js';
import { addDays } from '../core/dates.js';

const HISTORY_DAYS = 63; // time entries kept on hand: 9 weeks

const CACHE_KEY = 'daytask.cache.v1';
const OUTBOX_KEY = 'daytask.outbox.v1';
const RETRY_MS = 15000;

const read = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn('Device storage full or unavailable', e); } };

let cache = read(CACHE_KEY, null);     // { userId, tasks, settings, entries, checklists, importFps, savedAt }
let outbox = read(OUTBOX_KEY, []);
let sending = null;                    // opId being sent right now
let seq = 0;                           // bumps whenever an op reaches the server
let reachable = typeof navigator === 'undefined' ? true : navigator.onLine;
let retryTimer = null;
const listeners = new Set();
const errorListeners = new Set();

const notify = () => listeners.forEach((cb) => cb(status()));
const saveOutbox = () => { write(OUTBOX_KEY, outbox); notify(); };

export const status = () => ({ online: reachable, pending: outbox.length, syncing: !!sending });
export const onStatus = (cb) => { listeners.add(cb); return () => listeners.delete(cb); };
/** Called when the server permanently rejects a change (it is dropped). */
export const onRejected = (cb) => { errorListeners.add(cb); };
export const writeSeq = () => seq;
export const isSending = () => !!sending;
export const cachedUserId = () => cache?.userId ?? null;
export const hasCache = () => !!cache;

function markReachable(ok) {
  if (reachable !== ok) { reachable = ok; notify(); }
}

const uuid = () => globalThis.crypto?.randomUUID?.()
  ?? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16);
  });

// ---------------------------------------------------------------- reads

/**
 * Tasks (open + completed today), settings, time entries and checklists.
 * Returns { tasks, settings, entries, checklists, checklistsError, fromCache }. checklists is null when
 * they can't be used: their table isn't there, or this device is offline and has never loaded them.
 * Throws only when offline with nothing cached.
 */
export async function loadAll(today) {
  try {
    const [settings, tasks] = [await store.loadSettings(), await store.loadTasks(today)];
    const [entries, lists] = await Promise.all([store.loadEntries(addDays(today, -HISTORY_DAYS)), readChecklists()]);
    markReachable(true);
    const merged = applyOutbox(tasks, settings, outbox);
    flush(); // we're online: send anything waiting
    return { ...merged, entries: applyEntryOutbox(entries, outbox), ...withUnsentChecklists(lists), fromCache: false };
  } catch (err) {
    if (!cache || !isRetryable(err)) throw err;
    markReachable(false);
    const tasks = cache.tasks.filter((t) => !t.completedAt || t.completedOn === today);
    return {
      ...applyOutbox(tasks, cache.settings, outbox), entries: applyEntryOutbox(cache.entries || [], outbox),
      ...withUnsentChecklists({ checklists: cache.checklists ?? null, checklistsError: null }), fromCache: true,
    };
  }
}

/** A database without the checklists table or its label column (migrations 015 and 016 not run yet) mustn't stop your tasks from loading. */
async function readChecklists() {
  try {
    return { checklists: await store.loadChecklists(), checklistsError: null };
  } catch (err) {
    if (['PGRST205', '42P01', '42703'].includes(err.code)) return { checklists: null, checklistsError: 'setup' };
    if (isPermanent(err)) return { checklists: null, checklistsError: err.message };
    throw err;
  }
}
const withUnsentChecklists = ({ checklists, checklistsError }) => ({
  checklists: checklists && applyTableOutbox(checklists, outbox, 'checklists'), checklistsError,
});

/** Keep the device copy current. Called by the app after every load and change. */
export function snapshot(userId, tasks, settings, entries = cache?.entries ?? [], checklists = cache?.checklists ?? null) {
  cache = { userId, tasks, settings, entries, checklists, importFps: cache?.importFps ?? [], savedAt: new Date().toISOString() };
  write(CACHE_KEY, cache);
}

// ---------------------------------------------------------------- writes (all instant, never throw for network)

function queue(op) {
  outbox = enqueue(outbox, op, sending);
  saveOutbox();
  flush();
}

export function insertTask(task) {
  const row = {
    ...task,
    id: task.id || uuid(),
    note: task.note ?? '',
    status: task.status ?? null,
    priority: task.priority || 'normal',
    context: task.context ?? null,
    dueDate: task.dueDate ?? null,
    startDate: task.startDate ?? null,
    repeat: task.repeat ?? null,
    subtasks: task.subtasks ?? [],
    completedAt: task.completedAt ?? null,
    completedOn: task.completedOn ?? null,
    source: task.source || 'manual',
    sourceRef: task.sourceRef ?? null,
    createdAt: task.createdAt || new Date().toISOString(),
  };
  queue({ kind: 'insert', taskId: row.id, row });
  return row;
}
export function updateTask(id, patch) { queue({ kind: 'update', taskId: id, patch }); }
export function updateMany(patches) { for (const { id, ...patch } of patches) queue({ kind: 'update', taskId: id, patch }); }
export function deleteTask(id) { queue({ kind: 'delete', taskId: id }); }
export function insertEntry(entry) { queue({ kind: 'insert', table: 'time_entries', taskId: entry.id, row: entry }); }
export function updateEntry(id, patch) { queue({ kind: 'update', table: 'time_entries', taskId: id, patch }); }
export function deleteEntry(id) { queue({ kind: 'delete', table: 'time_entries', taskId: id }); }
export function insertChecklist(list) { queue({ kind: 'insert', table: 'checklists', taskId: list.id, row: list }); }
export function updateChecklist(id, patch) { queue({ kind: 'update', table: 'checklists', taskId: id, patch }); }
export function deleteChecklist(id) { queue({ kind: 'delete', table: 'checklists', taskId: id }); }
export function saveSettings(settings) { queue({ kind: 'settings', settings }); }
/** Your own changes to a meeting note (its category, removing it). Granola's own content is saved by saveGranolaNotes. */
export function updateNote(id, patch) { queue({ kind: 'update', table: 'meeting_notes', taskId: id, patch }); }

// ---------------------------------------------------------------- meeting notes (online only)
// Notes can be long, so they aren't kept on the device; the list needs a connection.

/** Every meeting note's details (not its text), with your unsent changes on top. */
export async function loadNotes() {
  const notes = await store.loadNotes();
  markReachable(true);
  return applyTableOutbox(notes, outbox, 'meeting_notes');
}
export const loadNoteText = (id) => store.loadNoteText(id);
export const searchNoteText = (text) => store.searchNoteText(text);
/** A batch from Granola: new notes inserted, changed ones updated. Straight to the server (the batch just came over the internet). */
export async function saveGranolaNotes({ inserts, updates }) {
  await store.insertNotes(inserts);
  for (const { id, patch } of updates) await store.updateNote(id, patch);
  markReachable(true);
}

export function logImport(fingerprint, taskId) {
  if (cache) { cache.importFps = [...new Set([...(cache.importFps || []), fingerprint])]; write(CACHE_KEY, cache); }
  queue({ kind: 'import', fingerprint, taskId });
}
/**
 * Already-imported items whose task still exists (Skylight: a deleted task can be pulled in again).
 * Imports still waiting in the outbox count. Offline, falls back to this device's import record.
 */
export async function liveImportFingerprints(fps) {
  const pending = new Set(outbox.filter((o) => o.kind === 'import' && fps.includes(o.fingerprint)).map((o) => o.fingerprint));
  try {
    const live = await store.liveImportFingerprints(fps);
    markReachable(true);
    for (const f of pending) live.add(f);
    return live;
  } catch (err) {
    if (!isRetryable(err)) throw err;
    markReachable(false);
    for (const f of (cache?.importFps || []).filter((x) => fps.includes(x))) pending.add(f);
    return pending;
  }
}
/** Already-imported Granola items: this device's record, plus the server's when reachable. */
export async function existingImportFingerprints(fps) {
  const local = new Set((cache?.importFps || []).filter((f) => fps.includes(f)));
  for (const o of outbox) if (o.kind === 'import' && fps.includes(o.fingerprint)) local.add(o.fingerprint);
  try {
    for (const f of await store.existingImportFingerprints(fps)) local.add(f);
    markReachable(true);
  } catch (err) {
    if (!isRetryable(err)) throw err;
    markReachable(false);
  }
  return local;
}

// ---------------------------------------------------------------- sending

async function send(op) {
  if (op.table === 'meeting_notes') {
    if (op.kind === 'update') await store.updateNote(op.taskId, op.patch);
    return;
  }
  if (op.table === 'time_entries') {
    if (op.kind === 'insert') { try { await store.insertEntry(op.row); } catch (err) { if (!isDuplicate(err)) throw err; } }
    else if (op.kind === 'update') await store.updateEntry(op.taskId, op.patch);
    else if (op.kind === 'delete') await store.deleteEntry(op.taskId);
    return;
  }
  if (op.table === 'checklists') {
    if (op.kind === 'insert') { try { await store.insertChecklist(op.row); } catch (err) { if (!isDuplicate(err)) throw err; } }
    else if (op.kind === 'update') await store.updateChecklist(op.taskId, op.patch);
    else if (op.kind === 'delete') await store.deleteChecklist(op.taskId);
    return;
  }
  switch (op.kind) {
    case 'insert':
      try { await store.insertTask(op.row); } catch (err) { if (!isDuplicate(err)) throw err; }
      break;
    case 'update': await store.updateTask(op.taskId, op.patch); break;
    case 'delete': await store.deleteTask(op.taskId); break;
    case 'settings': await store.saveSettings(op.settings); break;
    case 'import': await store.logImport(op.fingerprint, op.taskId); break;
    default: break;
  }
}

let flushing = null;
/** Send queued changes, oldest first. Stops at the first network failure and retries later. */
export function flush() {
  if (flushing) return flushing;
  // Cleared in finally (always asynchronous), so a run that ends instantly can't leave a stale "busy" flag.
  flushing = sendQueued().finally(() => { flushing = null; });
  return flushing;
}

async function sendQueued() {
    while (outbox.length) {
      const op = outbox[0];
      sending = op.opId;
      notify();
      try {
        await send(op);
        markReachable(true);
        outbox = outbox.filter((o) => o.opId !== op.opId);
        seq++;
        saveOutbox();
      } catch (err) {
        if (isRetryable(err)) {
          markReachable(navigator.onLine && !/fetch|network|load failed/i.test(String(err?.message || err)) ? reachable : false);
          scheduleRetry();
          break;
        }
        console.error('Change rejected by the server and dropped', op, err);
        outbox = outbox.filter((o) => o.opId !== op.opId);
        seq++;
        saveOutbox();
        errorListeners.forEach((cb) => cb(err, op));
      }
    }
    sending = null;
    notify();
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => flush(), RETRY_MS);
}

/** Forget everything on this device (sign out). */
export function clearDevice() {
  outbox = []; cache = null;
  try { localStorage.removeItem(OUTBOX_KEY); localStorage.removeItem(CACHE_KEY); } catch { /* ignore */ }
  notify();
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { flush(); notify(); });
  window.addEventListener('offline', () => markReachable(false));
}
