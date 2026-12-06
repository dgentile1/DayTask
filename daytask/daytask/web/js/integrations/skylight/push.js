// Sends check-offs of Skylight chores back to Skylight (and un-checks), and decides which
// open tasks were checked off in Skylight itself.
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

/** Adds a change, replacing any unsent change for the same chore: only the latest state matters. */
export function queueChange(queue, ref, done, id) {
  return [...queue.filter((c) => c.ref !== ref), { id, ref, done: !!done }];
}

/**
 * The queue after a send. A change is removed when it went through or was refused for good;
 * kept when it's worth trying again. A change queued again while sending (new id) is kept.
 * Returns { queue, failed: [{ change, error }] (refused for good), retry: bool }.
 */
export function afterSend(queue, sent, results) {
  const byRef = new Map((results || []).map((r) => [r.ref, r]));
  const failed = [];
  let retry = false;
  const drop = new Set();
  for (const c of sent) {
    const r = byRef.get(c.ref);
    if (r?.ok) drop.add(c.id);
    else if (r && r.retry === false) { drop.add(c.id); failed.push({ change: c, error: r.error || 'Skylight refused.' }); }
    else retry = true; // no answer for it, or worth retrying
  }
  return { queue: queue.filter((c) => !drop.has(c.id)), failed, retry };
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
 *           onSent?: () => void,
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
      res = await deps.send(sent.map(({ ref, done }) => ({ ref, done })));
    } catch (err) {
      // The whole request failed (offline, Skylight sign-in refused...): keep everything for later.
      deps.onError?.(err?.message || String(err));
      later(err?.retry === false ? RETRY_SLOW_MS : RETRY_MS);
      return;
    }
    const out = afterSend(queue, sent, res?.results);
    queue = out.queue;
    save();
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
    flush,
    pendingRefs: () => queue.map((c) => c.ref),
    size: () => queue.length,
  };
}
