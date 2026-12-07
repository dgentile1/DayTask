// Turns Skylight items (from the `skylight` Edge Function) into DayTask tasks.
// Storage is injected so this stays independent of Supabase, like the Granola importer.
//
// Every imported item goes to Home as High priority. Items already imported (by their
// Skylight reference) are skipped, so pressing the button again doesn't duplicate them.

/**
 * @param {{ref: string, kind: 'chore'|'list', title: string, dueDate: string|null, person?: string, list?: string|null, repeating?: boolean, description?: string}[]} items
 * @param {{userId?: string,
 *          existingFingerprints: (fps: string[]) => Promise<Set<string>>,
 *          addTask: (task: object) => Promise<object>,
 *          logImport: (fingerprint: string, taskId: string) => Promise<void>}} deps
 */
export async function runSkylightImport(items, deps) {
  const valid = (items || []).filter((i) => i && i.ref && String(i.title || '').trim());
  const seen = await deps.existingFingerprints(valid.map((i) => i.ref));
  const added = [];
  const skipped = [];
  for (const item of valid) {
    if (seen.has(item.ref)) { skipped.push({ item, reason: 'duplicate' }); continue; }
    const task = await deps.addTask({
      // Same id on every device, so two devices pulling at the same moment can't both add it:
      // the second insert is refused as a duplicate (and the outbox drops it quietly).
      ...(deps.userId ? { id: skylightTaskId(deps.userId, item.ref) } : {}),
      title: String(item.title).trim(),
      note: skylightNote(item),
      dueDate: item.dueDate || null,
      priority: 'high',
      context: 'home',
      source: 'skylight',
      sourceRef: item.ref,
    });
    await deps.logImport(item.ref, task.id);
    // Remember the note as DayTask wrote it, so a later change in Skylight can update it (see skylightNoteUpdates).
    if (cleanNote(item.description)) await deps.logImport(noteFingerprint(task.id, task.note ?? skylightNote(item)), task.id);
    seen.add(item.ref);
    added.push(task);
  }
  return { added, skipped };
}

/**
 * A task id (UUID format) that's the same for a given user and Skylight item on every device.
 * Plain JavaScript hashing (cyrb128) rather than crypto.subtle, which only exists on https pages:
 * every device must compute exactly the same id, whichever way the app was opened.
 */
export function skylightTaskId(userId, ref) {
  const str = `daytask-skylight:${userId}:${ref}`;
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4; h2 ^= h1; h3 ^= h1; h4 ^= h1;
  const x = [h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, '0')).join('').split('');
  x[12] = '8';                                              // version 8 (custom)
  x[16] = ((parseInt(x[16], 16) & 0x3) | 0x8).toString(16); // RFC 4122 variant
  const y = x.join('');
  return `${y.slice(0, 8)}-${y.slice(8, 12)}-${y.slice(12, 16)}-${y.slice(16, 20)}-${y.slice(20, 32)}`;
}

/**
 * The task's note: where it came from in Skylight, then the chore's own note from Skylight, if any.
 */
export function skylightNote(item) {
  if (item.kind === 'list') return `From Skylight list: ${item.list || 'list'}`;
  const who = item.person ? `${item.person}'s chore` : 'chore';
  return withSkylightNote(`From Skylight (${who}${item.repeating ? ', repeats' : ''})`, item.description);
}

const cleanNote = (text) => String(text ?? '').replace(/\r\n?/g, '\n').trim();
const withSkylightNote = (header, description) => (cleanNote(description) ? `${header}\n\n${cleanNote(description)}` : header);

/**
 * Import-log entry meaning "this task's note is exactly what DayTask wrote from Skylight".
 * Any edit of yours changes the text, so the entry no longer matches and your note is left alone.
 */
export const noteFingerprint = (taskId, note) => `skylight-note:${taskId}:${skylightTaskId('note', String(note ?? ''))}`;

/**
 * Notes to update on open Skylight chores after their notes changed in Skylight (or to fill in on
 * ones imported before notes came across). Only notes you haven't edited: the note is just the
 * "From Skylight (...)" line (imported before notes came across), or matches what DayTask last
 * wrote (its fingerprint is in `written`). Pure, so it's unit-tested.
 * @param {object[]} tasks
 * @param {Record<string, string>} notesByRef  { ref: chore's current note in Skylight }
 * @param {Set<string>} written  note fingerprints from the import log
 * @returns {{ id: string, note: string, fingerprint: string }[]}
 */
export function skylightNoteUpdates(tasks, notesByRef, written) {
  const out = [];
  for (const t of tasks || []) {
    if (t.source !== 'skylight' || t.completedAt || !notesByRef || !(t.sourceRef in notesByRef)) continue;
    const note = String(t.note ?? '');
    const header = note.split('\n')[0];
    if (!header.startsWith('From Skylight (')) continue; // not a note DayTask wrote
    const untouched = note === header || written.has(noteFingerprint(t.id, note));
    if (!untouched) continue;
    const next = withSkylightNote(header, notesByRef[t.sourceRef]);
    if (next !== note) out.push({ id: t.id, note: next, fingerprint: noteFingerprint(t.id, next) });
  }
  return out;
}

/** The note fingerprints worth looking up for these tasks (see skylightNoteUpdates). */
export function noteFingerprintsToCheck(tasks, notesByRef) {
  return (tasks || [])
    .filter((t) => t.source === 'skylight' && !t.completedAt && notesByRef && t.sourceRef in notesByRef && String(t.note ?? '').includes('\n'))
    .map((t) => noteFingerprint(t.id, t.note));
}
