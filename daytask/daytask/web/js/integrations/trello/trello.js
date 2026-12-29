// Trello cards for DayTask. Pure functions only (unit-tested in tests/trello.test.js).
//
// A task is linked to a Trello card by the card's short link (the 8 characters after /c/ in its URL),
// saved in the task's trelloCard field. The card is read by the `trello` Edge Function (the Trello
// token stays on the server). Time isn't sent anywhere: the task's Open button opens the card, and
// DayTask shows today's time on the task so you can enter it there (the board's time tracking Power-Up).
import { dayTotals, runningEntries } from '../../core/timer.js';
import { localParts } from '../../core/dates.js';

/**
 * The card a pasted Trello card URL points to (its short link, or its full 24-character id), or null
 * when the text isn't just a card URL. Accepts https://trello.com/c/AbCd1234/12-card-name, with or
 * without https:// or www., with a query or #fragment, and surrounding spaces. A board URL (/b/) isn't a card.
 */
export function parseTrelloCardUrl(text) {
  const t = String(text ?? '').trim();
  const m = t.match(/^(?:https?:\/\/)?(?:www\.)?trello\.com\/c\/([A-Za-z0-9]+)(?:\/[^\s?#]*)?(?:[?#]\S*)?$/i);
  if (!m) return null;
  const ref = m[1];
  return /^[A-Za-z0-9]{8}$/.test(ref) || /^[0-9a-f]{24}$/i.test(ref) ? ref : null;
}

/** The card's address in Trello. */
export const trelloCardUrl = (card) => `https://trello.com/c/${encodeURIComponent(card)}`;

const clean = (s) => String(s ?? '').replace(/\r\n?/g, '\n').trim();

/**
 * The changes that fill a task from a card: the card's name as the title, its description as the
 * note, and the link. A note you already wrote is kept, with the card's description under it
 * (once: filling again from the same card doesn't repeat it). Trello tasks are always Work tasks
 * that don't repeat: they live in Work's Trello block.
 * @param {{note?: string}} task  the task as it is (or {} for a new one)
 * @param {{shortLink: string, name: string, desc?: string}} card
 */
export function fillFromCard(task, card) {
  const mine = clean(task?.note);
  const desc = clean(card.desc);
  const note = !desc || mine.includes(desc) ? mine : mine ? `${mine}\n\n${desc}` : desc;
  return { title: clean(card.name).slice(0, 500) || 'Trello card', note: note.slice(0, 10000), trelloCard: card.shortLink, context: 'work', repeat: null };
}

/**
 * Seconds tracked on `day` for a task, its own timer plus its subtasks' timers (and corrections
 * made on the Time tab), counting a timer still running up to `now`.
 */
export function cardDaySeconds(entries, taskId, day, now, tz) {
  const d = dayTotals(entries || [], now, tz)[day] || {};
  return Object.values(d).filter((t) => t.taskId === taskId).reduce((sum, t) => sum + t.seconds, 0);
}

/** "1h 25m", "45m", "2h": today's time as you'd type it on the card (rounded to the minute). */
export function formatHm(seconds) {
  const min = Math.round(Math.max(0, seconds) / 60);
  const h = Math.floor(min / 60), m = min % 60;
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}

/** "12/15/2026": a day as the Trello Date box takes it (MM/DD/YYYY). */
export const usDate = (ymd) => { const [y, m, d] = ymd.split('-'); return `${m}/${d}/${y}`; };

/**
 * Whole hours to enter on a card: minutes past the hour round up only when there are more than 10.
 * 1h 10m → 1, 1h 11m → 2, 25m → 1, 10m → 0 (nothing to enter).
 */
export function wholeHours(seconds) {
  const min = Math.round(Math.max(0, seconds) / 60);
  return Math.floor(min / 60) + (min % 60 > 10 ? 1 : 0);
}

/** Text for one table cell: one line, no "|" (it would split the cell). */
const cell = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '/').trim();

/** The board and lists "Split between active cards" picks from (names as in Trello; case and spacing don't matter). */
export const ACTIVE_BOARD = 'Development';
export const ACTIVE_LISTS = Object.freeze([
  'Coach Configs In Progress', 'Ready for Peer Review', 'Peer Review in Progress', 'Peer Review Fixes',
  'Corrections & Improvements', 'Back from Testing', 'Passed Testing',
]);

/**
 * The cards offered on the Time tab for a task with no card of its own, in groups, each A to Z:
 * the ones you always want, then your tasks' cards, then the active ones, then any other card with
 * time that week (its task is finished). A card shows once, in the first group it belongs to; empty
 * groups are left out. Each list is [{ card, label }]; returns [{ label, cards: [{ card, label }] }].
 */
export function cardChoices({ always = [], tasks = [], active = [], worked = [] }) {
  const seen = new Set();
  return [['Always shown', always], ['Your Trello tasks', tasks], ['Active cards', active], ['Also worked on this week', worked]]
    .map(([label, list]) => ({
      label,
      cards: list.filter((c) => c.card && !seen.has(c.card) && seen.add(c.card)).sort((a, b) => byName(a.label, b.label)),
    }))
    .filter((g) => g.cards.length);
}

/** `count` cards from `pool`, picked at random but the same each time for the same day and pool. */
export function pickCards(pool, count, seedText) {
  let h = 0x811c9dc5;
  for (let i = 0; i < seedText.length; i++) h = Math.imul(h ^ seedText.charCodeAt(i), 16777619);
  let a = h >>> 0;
  const rand = () => { // mulberry32
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const list = [...pool].sort((x, y) => (x.shortLink < y.shortLink ? -1 : x.shortLink > y.shortLink ? 1 : 0));
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
  return list.slice(0, Math.max(0, count));
}

/** `hours` shared as evenly as whole hours allow over `n` parts, larger parts first: 5 over 2 → [3, 2]. */
export function shareHours(hours, n) {
  if (n <= 0 || hours <= 0) return [];
  const k = Math.min(n, hours);
  return Array.from({ length: k }, (_, i) => Math.floor(hours / k) + (i < hours % k ? 1 : 0));
}

const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

/**
 * The prompt to paste into Claude (with Claude in Chrome) that adds the time on `days` to Trello cards
 * with each card's "Time Tracking" → "Add time" button, each on the exact date it was tracked.
 *
 * Where a task's time goes on a day: its own linked card; otherwise what `assign[day][taskId]` says on
 * the Time tab: a card's short link, or 'split'. A task's subtasks go with it. One row per card per day
 * (several tasks on one card are added up, so Claude's "already has time on that date" check doesn't
 * skip a second row), in whole hours (wholeHours). A day's "split" time is added up across its tasks,
 * made whole hours, and shared as evenly as possible over `splitCount` cards picked at random from
 * `activeCards` (the same picks each time for the same day and cards). The comment lists the subtasks
 * worked on and the names of the tasks sent to the card by name (split tasks aren't named).
 *
 * `cardNames` maps a card's short link to its name in Trello (read when copying); `activeCards` are
 * [{ shortLink, name }], or null when they weren't read. A card with no name gets its task's.
 * Returns { text, count, cards, skipped, running, splitUsed }: text is null when there's nothing to
 * enter; cards are the short links in it. skipped lists time left out: { day, taskId, title, context,
 * seconds, reason } with reason 'no-card' (no card for it), 'unknown' (the task isn't in `tasks` and
 * has no choice on the Time tab: finished on an earlier day and not looked up, or deleted), 'under'
 * (10 minutes or less) or 'no-active-cards' (split time, but no active cards were read). running is
 * true when a timer still running is counted (its time so far). splitUsed: some time is to be split.
 * @param {{days: string[], entries: object[], tasks: object[], now: Date, tz: string, cardNames?: object,
 *   assign?: object, activeCards?: object[]|null, splitCount?: number}} p
 */
export function claudeTimePrompt({ days, entries, tasks, now, tz, cardNames = {}, assign = {}, activeCards = null, splitCount = 2 }) {
  const totals = dayTotals(entries || [], now, tz);
  const today = localParts(now, tz).date;
  const runningIds = new Set(runningEntries(entries || []).map((e) => e.taskId));
  const byId = new Map((tasks || []).map((t) => [t.id, t]));
  const activeNames = new Map((activeCards || []).map((c) => [c.shortLink, c.name]));
  const sorted = [...days].sort();
  const rows = [];
  const cards = new Set();
  const skipped = [];
  let running = false;
  let splitUsed = false;
  for (const day of sorted) {
    const perTask = new Map();
    for (const x of Object.values(totals[day] || {})) {
      const p = perTask.get(x.taskId) || { seconds: 0, title: null, context: x.context ?? null, subs: [] };
      p.seconds += x.seconds;
      if (!x.subtaskId) p.title = x.title;
      else if (x.seconds >= 60) p.subs.push(x);
      perTask.set(x.taskId, p);
    }
    const buckets = new Map(); // card -> { seconds, extraHours, notes: Set, fallback, tasks: [] }
    const bucket = (card) => buckets.get(card) || buckets.set(card, { seconds: 0, extraHours: 0, notes: new Set(), fallback: null, tasks: [] }).get(card);
    const split = { seconds: 0, tasks: [] };
    for (const [taskId, p] of perTask) {
      if (p.seconds < 60) continue; // under a minute: nothing worth mentioning
      const t = byId.get(taskId);
      const title = t?.title ?? p.title ?? 'Task';
      const item = { day, taskId, title, context: t?.context ?? p.context, seconds: p.seconds };
      const target = t?.trelloCard || assign?.[day]?.[taskId] || null;
      if (!target) { skipped.push({ ...item, reason: t ? 'no-card' : 'unknown' }); continue; }
      const live = day === today && runningIds.has(taskId);
      if (target === 'split') { split.seconds += p.seconds; split.tasks.push({ ...item, live }); continue; }
      const b = bucket(target);
      b.seconds += p.seconds;
      b.tasks.push({ ...item, live });
      if (t?.trelloCard === target) {
        b.fallback = title;
        for (const x of p.subs) b.notes.add((t.subtasks || []).find((st) => st.id === x.subtaskId)?.title ?? x.title);
      } else {
        b.notes.add(title);
      }
    }
    if (split.tasks.length) {
      splitUsed = true;
      const hours = wholeHours(split.seconds);
      const picks = hours && activeCards?.length ? pickCards(activeCards, Math.min(splitCount, hours), `${day}|split`) : [];
      if (!hours) skipped.push(...split.tasks.map(({ live, ...x }) => ({ ...x, reason: 'under' })));
      else if (!picks.length) skipped.push(...split.tasks.map(({ live, ...x }) => ({ ...x, reason: 'no-active-cards' })));
      else {
        if (split.tasks.some((x) => x.live)) running = true;
        shareHours(hours, picks.length).forEach((h, i) => {
          const b = bucket(picks[i].shortLink);
          b.extraHours += h;
        });
      }
    }
    const dayRows = [];
    for (const [card, b] of buckets) {
      const hours = wholeHours(b.seconds) + b.extraHours;
      if (!hours) { skipped.push(...b.tasks.map(({ live, ...x }) => ({ ...x, reason: 'under' }))); continue; }
      if (b.tasks.some((x) => x.live)) running = true;
      const name = cardNames[card] || activeNames.get(card) || b.fallback || b.tasks[0]?.title || card;
      const comment = [...b.notes].filter(Boolean).sort(byName).join(', ');
      dayRows.push({ name, card, line: `| ${trelloCardUrl(card)} | ${cell(name)} | ${usDate(day)} | ${hours}h | ${cell(comment)} |` });
    }
    dayRows.sort((a, b) => byName(a.name, b.name));
    rows.push(...dayRows.map((r) => r.line));
    for (const r of dayRows) cards.add(r.card);
  }
  if (!rows.length) return { text: null, count: 0, cards: [], skipped, running, splitUsed };
  const heading = sorted.length === 1 ? usDate(sorted[0]) : `week of ${usDate(sorted[0])}`;
  const text = `Add my time entries to Trello using each card's "Time Tracking" → "Add time" button. Save each entry as you go, then give me a summary at the end.

RULES
1. Find each card by the link I give. If a link doesn't open, or the card title doesn't match the name I wrote, skip it and tell me. An archived card is fine: add the time to it like any other card, and leave it archived (don't send it back to the board, restore or move it).
2. Before adding, open the card's "Time Tracking" → "Edit time" and look for an entry from me on that date. If there isn't one, add mine with "Add time". If there is one, compare its time with the time I gave:
   - Same time: don't change anything. Tell me that entry was already up to date.
   - My time is more: change that entry's time and comment to mine, in "Edit time". Don't add a second entry.
   - My time is less: don't change anything. Tell me (the time that's there and mine).
   If there's more than one entry from me on that date, don't add or change anything: tell me what's there.
3. Use "Add time" only for new entries, and "Edit time" only to look at entries and, under rule 2, to change the time and comment of my one entry on that date. Never delete an entry, change an entry's date, or touch anyone else's entries. Don't use "Start timer", and don't change anything else on the card (members, labels, fields, comments, checklists).
4. Time is always whole hours, written like 4h. Enter it exactly as written. Never enter 0h. If a time is 0h, blank, or not a whole number of hours, skip that entry and tell me.
5. Set the Date box to the date given (MM/DD/YYYY). Don't round, combine or split entries.
6. Put my comment in the Comment box exactly as written. If I left it blank, leave the box empty.
7. After adding or changing an entry, open "Edit time" again and check there's exactly one entry from me on that date, with my time and comment. If there are two or more, or none, or it's wrong, stop and tell me; don't delete or change anything to fix it.
8. If something looks wrong (an error, a date that won't stick, the card's total not going up), stop and tell me. Don't retry by adding the entry again.
9. When you're done, give me a table of what was added or changed (card, date, time, comment, and for a change the time it had before) and a list of anything left as it was or skipped, and why.

ENTRIES (${heading})
| Card link | Card name | Date | Time | Comment |
|---|---|---|---|---|
${rows.join('\n')}
`;
  return { text, count: rows.length, cards: [...cards], skipped, running, splitUsed };
}
