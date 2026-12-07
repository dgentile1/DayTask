// Sends check-offs of Skylight chores back to Skylight (and un-checks), and name and note edits,
// and decides which open tasks were checked off in Skylight itself.
//
// Changes wait in their own small queue on the device, not in the main outbox: Skylight can be
// slow or refuse a change, and that must never hold up saving your tasks. The queue survives
// closing the app and is sent once there's a connection, like everything else.
//
// Storage, sending and timers are injected so this is unit-tested without a browser.

const DEBOUNCE_MS = 3000;     // wait a moment, so check-then-Undo sends nothing (or one change)
const RETRY_MS = 60_000;      // after no connection or a Skylight hiccup
const RETRY_SLOW_MS = 600_000; // after a refusal such as a wrong Skylight password

/** The Skylight chore reference of a task, or null (not from Skylight, or a list item). */
export function skylightChoreRef(task) {
  if (!task || task.source !== 'skylight') return null;
  const ref = String(task.sourceRef || '');
  return ref.startsWith('skylight:chore:') ? ref : null;
}

const isEdit = (c) => !!c.edit;

/** Adds a check-off (or un-check), replacing any unsent one for the same chore: only the latest state matters. */
export function queueChange(queue, ref, done, id) {
  return [...queue.filter((c) => c.ref !== ref || isEdit(c)), { id, ref, done: !!done }];
}

/** Adds a name and/or note edit, folded into any unsent edit for the same chore (latest of each wins). */
export function queueEdit(queue, ref, edit, id) {
  const prev = queue.find((c) => c.ref === ref && isEdit(c));
  return [...queue.filter((c) => c !== prev), { id, ref, edit: { ...(prev?.edit || {}), ...edit } }];
}

/** What goes to the server for a queued change. */
export const wireChange = (c) => (isEdit(c) ? { ref: c.ref, edit: c.edit } : { ref: c.ref, done: c.done });

/**
 * The queue after a send. A change is removed when it went through or was refused for good;
 * kept when it's worth trying again. A change queued again while sending (new id) is kept.
 * Results come back in the order the changes were sent.
 * Returns { queue, failed: [{ change, error }] (refused for good), delivered: changes that went through, retry: bool }.
 */
export function afterSend(queue, sent, results) {
  const failed = [];
  const delivered = [];
  let retry = false;
  const drop = new Set();
  for (const [i, c] of sent.entries()) {
    const r = results?.[i]?.ref === c.ref ? results[i] : null;
    if (r?.ok) { drop.add(c.id); delivered.push(c); }
    else if (r && r.retry === false) { drop.add(c.id); failed.push({ change: c, error: r.error || 'Skylight refused.' }); }
    else retry = true; // no answer for it, or worth retrying
  }
  return { queue: queue.filter((c) => !drop.has(c.id)), failed, delivered, retry };
}

/**
 * Import-log entry meaning "this check-off is in Skylight too" (it reached Skylight, or came from it).
 * Only those can be reopened by un-checking in Skylight: chores checked off in DayTask before check-offs
 * went to Skylight are still open there, and must not all come back.
 */
export const doneFingerprint = (taskId, completedAt) => `skylight-done:${taskId}:${sameMoment(completedAt)}`;

/**
 * One spelling per moment: the app writes "...00.123Z" but Supabase reads it back as "...00.123+00:00"
 * (or with microseconds). Both must give the same fingerprint.
 */
function sameMoment(v) {
  const ms = Date.parse(String(v ?? ''));
  return Number.isNaN(ms) ? String(v ?? '') : new Date(ms).toISOString();
}

/**
 * Checked-off tasks whose chores were un-checked in Skylight: the chore is open there now, the check-off
 * had been in Skylight too (its fingerprint is in `written`), and no check-off change is still waiting to go.
 */
export function tasksReopenedInSkylight(tasks, openRefs, written, pendingRefs = []) {
  const open = new Set(openRefs || []);
  const pending = new Set(pendingRefs);
  return (tasks || []).filter((t) => {
    const ref = skylightChoreRef(t);
    return ref && t.completedAt && open.has(ref) && !pending.has(ref) && written.has(doneFingerprint(t.id, t.completedAt));
  });
}

/**
 * Open tasks whose chores Skylight shows as checked off. Tasks with a change still waiting to
 * go to Skylight are left alone: DayTask's newer state wins over what Skylight said a moment ago.
 */
export function tasksDoneInSkylight(tasks, doneRefs, pendingRefs = []) {
  const done = new Set(doneRefs || []);
  const pending = new Set(pendingRefs);
  return (tasks || []).filter((t) => {
    const ref = skylightChoreRef(t);
    return ref && !t.completedAt && done.has(ref) && !pending.has(ref);
  });
}

/**
 * The device's queue of Skylight changes and the sending loop.
 * @param {{ load: () => object[], save: (q: object[]) => void,
 *           send: (changes: {ref, done}[]) => Promise<{results: object[]}>,
 *           online?: () => boolean,
 *           onError?: (message: string, change?: object) => void,
 *           onSent?: () => void, onDelivered?: (change: object) => void,
 *           setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout, newId?: () => string }} deps
 */
export function createSkylightPusher(deps) {
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;
  const online = deps.online || (() => true);
  let n = 0;
  const newId = deps.newId || (() => `sky-${Date.now().toString(36)}-${(n++).toString(36)}`);
  let queue = deps.load() || [];
  let timer = null;
  let sending = null;

  const save = () => deps.save(queue);
  const later = (ms) => { clearTimer(timer); timer = setTimer(() => { timer = null; flush(); }, ms); };

  async function sendNow() {
    if (!queue.length || !online()) return;
    const sent = queue.map((c) => ({ ...c }));
    let res;
    try {
      res = await deps.send(sent.map(wireChange));
    } catch (err) {
      // The whole request failed (offline, Skylight sign-in refused...): keep everything for later.
      deps.onError?.(err?.message || String(err));
      later(err?.retry === false ? RETRY_SLOW_MS : RETRY_MS);
      return;
    }
    const out = afterSend(queue, sent, res?.results);
    queue = out.queue;
    save();
    for (const c of out.delivered) deps.onDelivered?.(c);
    for (const f of out.failed) deps.onError?.(f.error, f.change);
    if (out.retry) later(RETRY_MS);
    else if (!out.failed.length) deps.onSent?.();
  }

  /** Send whatever is waiting now. */
  function flush() {
    if (sending) return sending;
    clearTimer(timer); timer = null;
    sending = sendNow().finally(() => { sending = null; if (queue.length && !timer) later(RETRY_MS); });
    return sending;
  }

  return {
    /** Queue a chore to be checked off (done = true) or back on in Skylight, sent after a short pause. */
    change(ref, done) {
      queue = queueChange(queue, ref, done, newId());
      save();
      later(DEBOUNCE_MS);
    },
    /** Queue a name and/or note edit ({ title?, description? }), sent after a short pause. */
    edit(ref, fields) {
      queue = queueEdit(queue, ref, fields, newId());
      save();
      later(DEBOUNCE_MS);
    },
    flush,
    /** Chores with a change waiting: 'done' (check-offs), 'edit' (names and notes), or either. */
    pendingRefs: (kind) => queue.filter((c) => !kind || (kind === 'edit') === isEdit(c)).map((c) => c.ref),
    size: () => queue.length,
  };
}
