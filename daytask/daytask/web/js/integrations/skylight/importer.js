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
    // Remember the name and note as DayTask wrote them, so a later change in Skylight can update them (see planSkylightSync).
    if (cleanNote(item.description)) await deps.logImport(noteFingerprint(task.id, task.note ?? skylightNote(item)), task.id);
    if (item.kind === 'chore') await deps.logImport(titleFingerprint(task.id, task.title ?? String(item.title).trim()), task.id);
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

/** Import-log entry meaning "this task's name is what Skylight and DayTask last agreed on". */
export const titleFingerprint = (taskId, title) => `skylight-title:${taskId}:${skylightTaskId('title', String(title ?? ''))}`;

const HEADER = 'From Skylight (';

/** A task note split into DayTask's "From Skylight (...)" line (or null) and the chore's note under it. */
export function splitSkylightNote(note) {
  const text = String(note ?? '');
  const first = text.split('\n')[0];
  if (!first.startsWith(HEADER)) return { header: null, description: cleanNote(text) };
  return { header: first, description: cleanNote(text.slice(first.length)) };
}

/** The task note for a chore note, keeping the task's "From Skylight (...)" line if it has one. */
export const joinSkylightNote = (header, description) => (header ? withSkylightNote(header, description) : cleanNote(description));

/** The import-log entries to look up before planSkylightSync. */
export function syncFingerprintsToCheck(tasks) {
  return (tasks || []).filter((t) => t.source === 'skylight' && !t.completedAt)
    .flatMap((t) => [titleFingerprint(t.id, t.title), noteFingerprint(t.id, t.note)]);
}

/**
 * Keeps names and notes of open Skylight chores the same in DayTask and Skylight after a pull.
 * For each name and note that differs:
 *  - DayTask's copy is what both last agreed on (its fingerprint is in `written`, or the note is just
 *    the "From Skylight" line): it changed in Skylight, so DayTask takes Skylight's.
 *  - Otherwise it was edited in DayTask and not sent (edited before edits went to Skylight): it's sent.
 * Chores with an edit still waiting to go to Skylight are skipped (DayTask's newer change wins).
 * Pure, so it's unit-tested.
 * @param {object[]} tasks
 * @param {{titles?: Record<string, string>, notes?: Record<string, string>}} remote  what Skylight has now
 * @param {Set<string>} written  fingerprints from the import log
 * @param {string[]} pendingEdits  refs with an unsent edit
 * @returns {{ patches: {id, patch}[], pushes: {ref, edit}[], log: {fingerprint, id}[] }}
 */
export function planSkylightSync(tasks, remote, written, pendingEdits = []) {
  const titles = remote?.titles || {};
  const notes = remote?.notes || {};
  const pending = new Set(pendingEdits);
  const out = { patches: [], pushes: [], log: [] };
  for (const t of tasks || []) {
    const ref = t.sourceRef;
    if (t.source !== 'skylight' || t.completedAt || !String(ref || '').startsWith('skylight:chore:') || pending.has(ref)) continue;
    const patch = {};
    const edit = {};
    const agreed = (fp) => { if (!written.has(fp)) out.log.push({ fingerprint: fp, id: t.id }); };

    if (ref in titles && titles[ref]) {
      const mine = String(t.title ?? '');
      const theirs = titles[ref];
      const fp = titleFingerprint(t.id, mine);
      if (mine === theirs) agreed(fp);
      else if (written.has(fp)) { patch.title = theirs; agreed(titleFingerprint(t.id, theirs)); }
      else { edit.title = mine; agreed(fp); }
    }

    if (ref in notes) {
      const note = String(t.note ?? '');
      const { header, description } = splitSkylightNote(note);
      const theirs = cleanNote(notes[ref]);
      const fp = noteFingerprint(t.id, note);
      if (description === theirs) { if (description) agreed(fp); }
      else if (note === header || written.has(fp)) {
        patch.note = joinSkylightNote(header, theirs);
        if (theirs) agreed(noteFingerprint(t.id, patch.note));
      } else { edit.description = description; agreed(fp); }
    }

    if (Object.keys(patch).length) out.patches.push({ id: t.id, patch });
    if (Object.keys(edit).length) out.pushes.push({ ref, edit });
  }
  return out;
}
