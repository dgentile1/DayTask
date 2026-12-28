// Repeating tasks. Stored on the task as `repeat`:
//   { days, doneOn: 'YYYY-MM-DD' | null, subsOn: 'YYYY-MM-DD' | null, ...rule }
// `days` is one of REPEAT_CHOICES. 'all' and 'work' (Daily) need nothing else. The rest also have
//   on:    [0-6]         'weekdays' only: the days of the week it comes up (0 = Sunday)
//   from:  'YYYY-MM-DD'  all the others: the first time; its weekday / date sets the pattern
//   since: 'YYYY-MM-DD'  the day this rule was set; days before it never count as missed
// A repeating task is never "completed": checking it off records today's date. A Daily one is
// unchecked again tomorrow. The others leave the list until their next day, and one you miss
// stays on the list until it's checked off. Subtasks start fresh each time it comes up.
import { addDays, formatDay, isYmd, weekdayOf } from './dates.js';

export const REPEAT_CHOICES = [
  ['all', 'Daily'],
  ['work', 'Work days only'],
  ['weekdays', 'Certain weekdays'],
  ['week', 'Weekly'],
  ['2weeks', 'Every 2 weeks'],
  ['month', 'Monthly, same date'],
  ['monthWeekday', 'Monthly, same weekday'],
  ['3months', 'Every 3 months'],
  ['6months', 'Every 6 months'],
  ['year', 'Yearly'],
];
const WEEKS = { week: 1, '2weeks': 2 };
const MONTHS = { month: 1, monthWeekday: 1, '3months': 3, '6months': 6, year: 12 };
const isDailyKind = (days) => days === 'all' || days === 'work';

const ymdOrNull = (v) => (isYmd(v ?? '') ? v : null);
const weekdayList = (on) => (Array.isArray(on) ? [...new Set(on.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : []);

export function normalizeRepeat(r) {
  if (!r || typeof r !== 'object') return null;
  const marks = { doneOn: ymdOrNull(r.doneOn), subsOn: ymdOrNull(r.subsOn) };
  if (r.days === 'weekdays') {
    const on = weekdayList(r.on);
    if (on.length) return { days: r.days, on, since: ymdOrNull(r.since), ...marks };
  } else if ((WEEKS[r.days] || MONTHS[r.days]) && isYmd(r.from)) {
    return { days: r.days, from: r.from, since: ymdOrNull(r.since) ?? r.from, ...marks };
  }
  return { days: r.days === 'work' ? 'work' : 'all', ...marks };
}

/** A rule for a task that starts repeating (or repeats differently) from `today`. */
export function newRepeat(days, { today, from = today, on = null }) {
  return normalizeRepeat({ days, from, on: on ?? [weekdayOf(from)], since: today });
}

/** Whether the task repeats at all, daily or otherwise. */
export const isDaily = (t) => !!t?.repeat;
/** Every day or every work day, as opposed to weekly, monthly and so on. */
export const isEveryDay = (r) => !!r && isDailyKind(r.days);

const daysInMonth = (ymd) => new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)), 0)).getUTCDate();
const dayNum = (ymd) => Number(ymd.slice(8));
const monthNum = (ymd) => Number(ymd.slice(0, 4)) * 12 + Number(ymd.slice(5, 7));
const nthOf = (ymd) => Math.ceil(dayNum(ymd) / 7); // 5 = the last one, since not every month has a 5th
const firstPossible = (r) => [r.from, r.since].filter(Boolean).sort().pop() ?? null;

/** Whether a weekly, monthly, ... rule comes up on `day`. */
export function repeatFallsOn(r, day) {
  const first = firstPossible(r);
  if (first && day < first) return false;
  if (r.days === 'weekdays') return r.on.includes(weekdayOf(day));
  if (WEEKS[r.days]) {
    const days = Math.round((Date.parse(day) - Date.parse(r.from)) / 86400000);
    return days % (7 * WEEKS[r.days]) === 0;
  }
  if (!MONTHS[r.days] || (monthNum(day) - monthNum(r.from)) % MONTHS[r.days]) return false;
  if (r.days === 'monthWeekday') {
    if (weekdayOf(day) !== weekdayOf(r.from)) return false;
    return nthOf(r.from) === 5 ? dayNum(day) + 7 > daysInMonth(day) : nthOf(day) === nthOf(r.from);
  }
  return dayNum(day) === Math.min(dayNum(r.from), daysInMonth(day)); // the 31st: the last day of a shorter month
}

const MAX_GAP = 366; // the longest a rule goes without coming up (yearly, over a leap year)

/** The latest day up to and including `day` that it came up, or null. */
export function lastRepeatDay(r, day) {
  const first = firstPossible(r);
  for (let i = 0, d = day; i <= MAX_GAP && (!first || d >= first); i++, d = addDays(d, -1)) if (repeatFallsOn(r, d)) return d;
  return null;
}

/** The next day it comes up after `day`. Null for Daily ones. */
export function nextRepeatDay(r, day) {
  if (!r || isEveryDay(r)) return null;
  const first = firstPossible(r);
  let d = addDays(day, 1);
  if (first && first > d) d = first;
  for (let i = 0; i <= MAX_GAP; i++, d = addDays(d, 1)) if (repeatFallsOn(r, d)) return d;
  return null;
}

/**
 * On the list today. Daily: every day, or only on work days. The others: from the day they come
 * up until they're checked off, and for the rest of the day they were.
 */
export function dailyShowsToday(t, state) {
  if (!isDaily(t)) return false;
  const r = t.repeat;
  if (isEveryDay(r)) return r.days === 'all' || state.isWorkday;
  const last = lastRepeatDay(r, state.today);
  return !!last && (!r.doneOn || r.doneOn < last || r.doneOn === state.today);
}

export const dailyDoneToday = (t, today) => isDaily(t) && t.repeat.doneOn === today;

/** The earlier day a weekly, monthly, ... task has been waiting since, or null when it's on time or done. */
export function repeatMissedSince(t, today) {
  if (!isDaily(t) || isEveryDay(t.repeat) || dailyDoneToday(t, today)) return null;
  const last = lastRepeatDay(t.repeat, today);
  return last && last < today && !(t.repeat.doneOn >= last) ? last : null;
}

/**
 * A repeating task's subtasks as they stand on `day`: ticks from an earlier time it came up don't count.
 * Archived ones are out of the checklist for good, so a new day doesn't bring them back.
 */
export function dailySubtasks(t, day) {
  const subs = t.subtasks || [];
  if (!isDaily(t) || t.repeat.subsOn === day) return subs;
  const { subsOn } = t.repeat;
  if (!isEveryDay(t.repeat) && subsOn && subsOn < day) { // still the same time round: ticks stay
    const last = lastRepeatDay(t.repeat, day);
    if (last && subsOn >= last) return subs;
  }
  return subs.map((s) => (s.done && !s.archived ? { ...s, done: false } : s));
}

const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`;

/** The rule in words, to follow "Repeats": "every day", "every 2 weeks on Mon", "monthly on the 2nd Tue". */
export function describeRepeat(r) {
  if (r.days === 'all') return 'every day';
  if (r.days === 'work') return 'on work days';
  const wd = (ymd) => formatDay(ymd, { weekday: 'short' });
  if (r.days === 'weekdays') return `every ${r.on.map((d) => wd(addDays('2026-11-01', d))).join(', ')}`; // Nov 1, 2026 is a Sunday
  if (r.days === 'week') return `every ${wd(r.from)}`;
  if (r.days === '2weeks') return `every 2 weeks on ${wd(r.from)}`;
  if (r.days === 'monthWeekday') return `monthly on the ${nthOf(r.from) === 5 ? 'last' : ordinal(nthOf(r.from))} ${wd(r.from)}`;
  if (r.days === 'year') return `yearly on ${formatDay(r.from, { month: 'short', day: 'numeric' })}`;
  const date = dayNum(r.from) === 31 ? 'last day' : ordinal(dayNum(r.from));
  return `${r.days === 'month' ? 'monthly' : `every ${MONTHS[r.days]} months`} on the ${date}`;
}
