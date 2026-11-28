// Turns Skylight items (from the `skylight` Edge Function) into DayTask tasks.
// Storage is injected so this stays independent of Supabase, like the Granola importer.
//
// Every imported item goes to Home as High priority. Items already imported (by their
// Skylight reference) are skipped, so pressing the button again doesn't duplicate them.

/**
 * @param {{ref: string, kind: 'chore'|'list', title: string, dueDate: string|null, person?: string, list?: string|null, repeating?: boolean}[]} items
 * @param {{existingFingerprints: (fps: string[]) => Promise<Set<string>>,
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
      title: String(item.title).trim(),
      note: skylightNote(item),
      dueDate: item.dueDate || null,
      priority: 'high',
      context: 'home',
      source: 'skylight',
      sourceRef: item.ref,
    });
    await deps.logImport(item.ref, task.id);
    seen.add(item.ref);
    added.push(task);
  }
  return { added, skipped };
}

/** Where the task came from in Skylight, shown as the task's note. */
export function skylightNote(item) {
  if (item.kind === 'list') return `From Skylight list: ${item.list || 'list'}`;
  const who = item.person ? `${item.person}'s chore` : 'chore';
  return `From Skylight (${who}${item.repeating ? ', repeats' : ''})`;
}
