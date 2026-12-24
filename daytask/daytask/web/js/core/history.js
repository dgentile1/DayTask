// Finished tasks grouped by the day they were checked off, for the Done tab. Pure functions only.
// Daily tasks aren't here: they're never "completed", they only remember the last day they were ticked.

/**
 * @param {object[]} older  finished tasks fetched for the Done tab
 * @param {object[]} tasks  the app's live list; it wins, so a change shows before the next fetch
 * @returns {{day: string, tasks: object[]}[]} newest day first, newest tick first within a day
 */
export function doneByDay(older, tasks) {
  const byId = new Map(older.map((t) => [t.id, t]));
  for (const t of tasks) byId.set(t.id, t);
  const days = new Map();
  for (const t of byId.values()) {
    if (!t.completedAt || !t.completedOn) continue;
    if (!days.has(t.completedOn)) days.set(t.completedOn, []);
    days.get(t.completedOn).push(t);
  }
  return [...days.keys()].sort().reverse().map((day) => ({
    day,
    tasks: days.get(day).sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt)),
  }));
}
