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

/**
 * The prompt to paste into Claude (with Claude in Chrome) that adds the time on `days` to each linked
 * Trello card with its "Time Tracking" → "Add time" button, each on the exact date it was tracked.
 * A card's time on a day is its task plus its subtasks, in whole hours (wholeHours). The comment lists
 * the subtasks that had time that day. `cardNames` maps a card's short link to its name in Trello
 * (read when copying); a card missing from it gets the task's name.
 * Returns { text, count, cards, skipped, running }: text is null when there's nothing to enter; cards are
 * the short links in it. skipped lists time left out: { day, taskId, title, context, seconds, reason } with reason
 * 'no-card' (the task has no linked card), 'unknown' (the task isn't in `tasks`: finished on an earlier
 * day and not looked up, or deleted) or 'under' (10 minutes or less). running is true when a timer
 * still running is counted (its time so far).
 * @param {{days: string[], entries: object[], tasks: object[], now: Date, tz: string, cardNames?: object}} p
 */
export function claudeTimePrompt({ days, entries, tasks, now, tz, cardNames = {} }) {
  const totals = dayTotals(entries || [], now, tz);
  const today = localParts(now, tz).date;
  const runningIds = new Set(runningEntries(entries || []).map((e) => e.taskId));
  const byId = new Map((tasks || []).map((t) => [t.id, t]));
  const sorted = [...days].sort();
  const rows = [];
  const cards = new Set();
  const skipped = [];
  let running = false;
  for (const day of sorted) {
    const perTask = new Map();
    for (const x of Object.values(totals[day] || {})) {
      const p = perTask.get(x.taskId) || { seconds: 0, title: null, context: x.context ?? null, subs: [] };
      p.seconds += x.seconds;
      if (!x.subtaskId) p.title = x.title;
      else if (x.seconds >= 60) p.subs.push(x);
      perTask.set(x.taskId, p);
    }
    const dayRows = [];
    for (const [taskId, p] of perTask) {
      if (p.seconds < 60) continue; // under a minute: nothing worth mentioning
      const t = byId.get(taskId);
      const title = t?.title ?? p.title ?? 'Task';
      if (!t?.trelloCard) { skipped.push({ day, taskId, title, context: t?.context ?? p.context, seconds: p.seconds, reason: t ? 'no-card' : 'unknown' }); continue; }
      const hours = wholeHours(p.seconds);
      if (!hours) { skipped.push({ day, taskId, title, context: t.context ?? p.context, seconds: p.seconds, reason: 'under' }); continue; }
      if (day === today && runningIds.has(taskId)) running = true;
      const subTitle = (x) => (t.subtasks || []).find((st) => st.id === x.subtaskId)?.title ?? x.title;
      const comment = p.subs.map(subTitle).filter(Boolean)
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })).join(', ');
      const name = cardNames[t.trelloCard] || title;
      dayRows.push({ name, card: t.trelloCard, line: `| ${trelloCardUrl(t.trelloCard)} | ${cell(name)} | ${usDate(day)} | ${hours}h | ${cell(comment)} |` });
    }
    dayRows.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    rows.push(...dayRows.map((r) => r.line));
    for (const r of dayRows) cards.add(r.card);
  }
  if (!rows.length) return { text: null, count: 0, cards: [], skipped, running };
  const heading = sorted.length === 1 ? usDate(sorted[0]) : `week of ${usDate(sorted[0])}`;
  const text = `Add my time entries to Trello using each card's "Time Tracking" → "Add time" button. Save each entry as you go, then give me a summary at the end.

RULES
1. Find each card by the link I give. If a link doesn't open, or the card title doesn't match the name I wrote, skip it and tell me.
2. If the card already shows time from me on that date, skip it and tell me.
3. Only use "Add time". Don't use "Start timer" or "Edit time", and don't change anything else on the card (members, labels, fields, comments, checklists).
4. Time is always whole hours, written like 4h. Enter it exactly as written. Never enter 0h. If a time is 0h, blank, or not a whole number of hours, skip that entry and tell me.
5. Set the Date box to the date given (MM/DD/YYYY). Don't round, combine or split entries.
6. Put my comment in the Comment box exactly as written. If I left it blank, leave the box empty.
7. If something looks wrong (an error, a date that won't stick, the card's total not going up), stop and tell me. Don't retry by adding the entry again.
8. When you're done, give me a table of what was added (card, date, time, comment) and a list of anything you skipped and why.

ENTRIES (${heading})
| Card link | Card name | Date | Time | Comment |
|---|---|---|---|---|
${rows.join('\n')}
`;
  return { text, count: rows.length, cards: [...cards], skipped, running };
}
