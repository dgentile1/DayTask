// Trello cards for DayTask. Pure functions only (unit-tested in tests/trello.test.js).
//
// A task is linked to a Trello card by the card's short link (the 8 characters after /c/ in its URL),
// saved in the task's trelloCard field. The card is read by the `trello` Edge Function (the Trello
// token stays on the server). Time isn't sent anywhere: the task's Open button opens the card, and
// DayTask shows today's time on the task so you can enter it there (the board's time tracking Power-Up).
import { dayTotals } from '../../core/timer.js';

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
