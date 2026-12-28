import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REPEAT_CHOICES, normalizeRepeat, newRepeat, dailyShowsToday, dailyDoneToday, dailySubtasks, repeatFallsOn, lastRepeatDay, nextRepeatDay,
  repeatMissedSince, describeRepeat,
} from '../web/js/core/daily.js';
import { addDays } from '../web/js/core/dates.js';
import { scheduleState, normalizeSettings, buildTodayView, tasksForDay, dueSoonItems, carryInfo, listSiblings, dailyForDay } from '../web/js/core/schedule.js';
import { themeVars, contrast } from '../web/js/core/colors.js';

const S = normalizeSettings({ timezone: 'America/Chicago' });
const at = (iso) => scheduleState(new Date(iso), S);
const mon = at('2026-11-02T16:00:00Z'), tue = at('2026-11-03T16:00:00Z'), sat = at('2026-11-07T16:00:00Z');

const daily = (days) => newRepeat(days, { today: '2026-11-02' });
const standup = { id: 'd1', title: 'Standup notes', context: 'work', sortKey: 1, dueDate: null, repeat: daily('work') };
const vitamins = { id: 'd2', title: 'Vitamins', context: 'home', sortKey: 1, dueDate: null, repeat: daily('all') };
const normal = { id: 'n', title: 'Normal', context: 'work', sortKey: 0, dueDate: null };

test('repeat values are cleaned up', () => {
  assert.equal(normalizeRepeat(null), null);
  assert.deepEqual(normalizeRepeat({ days: 'x', doneOn: 'bad' }), { days: 'all', doneOn: null, subsOn: null });
  assert.deepEqual(daily('work'), { days: 'work', doneOn: null, subsOn: null }); // Daily ones are stored as they always were
  assert.deepEqual(normalizeRepeat({ days: 'week' }).days, 'all');                 // no first day: can't tell when
  assert.deepEqual(normalizeRepeat({ days: 'weekdays', on: [] }).days, 'all');
  assert.deepEqual(normalizeRepeat({ days: 'weekdays', on: [4, 2, 2, 9] }), { days: 'weekdays', on: [2, 4], since: null, doneOn: null, subsOn: null });
  assert.deepEqual(normalizeRepeat({ days: 'month', from: '2026-11-15' }), { days: 'month', from: '2026-11-15', since: '2026-11-15', doneOn: null, subsOn: null });
  for (const [days] of REPEAT_CHOICES) { // every choice survives being saved and loaded
    const r = newRepeat(days, { today: '2026-11-02' });
    assert.equal(r.days, days);
    assert.deepEqual(normalizeRepeat(JSON.parse(JSON.stringify(r))), r);
  }
});

test('daily tasks get their own section at the top of Work / Home', () => {
  const v = buildTodayView([normal, standup, vitamins], mon);
  assert.deepEqual(v.dailyWork.map((t) => t.id), ['d1']);
  assert.deepEqual(v.dailyHome.map((t) => t.id), ['d2']);
  assert.deepEqual(v.work.map((t) => t.id), ['n']);   // not mixed into the normal list
  assert.equal(v.dailyDone(v.dailyWork), 0);
  const none = buildTodayView([normal], mon);
  assert.deepEqual([none.dailyWork, none.dailyHome], [[], []]); // no section until one exists
});

test('checked off: done for today only', () => {
  const done = { ...standup, repeat: { ...standup.repeat, doneOn: '2026-11-02' } };
  assert.equal(dailyDoneToday(done, '2026-11-02'), true);
  assert.equal(dailyDoneToday(done, '2026-11-03'), false); // back tomorrow
  const v = buildTodayView([done], mon);
  assert.deepEqual(v.dailyWork.map((t) => t.id), ['d1']); // still shown, crossed off
  assert.equal(v.dailyDone(v.dailyWork), 1);
  assert.deepEqual(v.done, []); // not in "Done today"
  assert.equal(buildTodayView([done], tue).dailyDone(buildTodayView([done], tue).dailyWork), 0);
});

test('work-days-only tasks skip days off', () => {
  assert.equal(dailyShowsToday(standup, sat), false);
  assert.equal(dailyShowsToday(vitamins, sat), true);
  const v = buildTodayView([standup, vitamins], sat);
  assert.deepEqual([v.dailyWork.length, v.dailyHome.length], [0, 1]);
});

test('daily subtasks start fresh each day', () => {
  const t = { ...standup, repeat: { ...standup.repeat, subsOn: '2026-11-02' },
    subtasks: [{ id: 'a', title: 'A', done: true, dueDate: null, priority: 'normal' }] };
  assert.equal(dailySubtasks(t, '2026-11-02')[0].done, true);
  assert.equal(dailySubtasks(t, '2026-11-03')[0].done, false);
  assert.equal(dailySubtasks({ ...t, repeat: null }, '2026-11-03')[0].done, true); // normal tasks unaffected
});

test('daily tasks stay out of the calendar, reminders, carry-over and normal ordering', () => {
  const dated = { ...standup, dueDate: '2026-10-30' }; // even with a stray due date
  const o = { mode: 'until-due', today: mon.today, timeZone: 'America/Chicago', workDate: mon.workDate, workDayOver: false };
  assert.deepEqual(tasksForDay([standup, dated], mon.today, o), []);
  assert.deepEqual(dueSoonItems([dated], mon.today, 3), []);
  assert.equal(carryInfo(dated, mon).carried, false);
  assert.deepEqual(listSiblings([normal, standup], 'work').map((t) => t.id), ['n']);
});

test('daily colour is customisable and stays readable', () => {
  const v = themeVars({ daily: '#99FFEE' }, 'light');
  assert.equal(v['--daily'], '#99FFEE');
  assert.ok(contrast(v['--daily-text'], '#FFFFFF') >= 4.5);
});

test('Calendar: daily tasks on every day they repeat, from the day added', async () => {
  const created = '2026-11-02T14:00:00Z'; // Mon 08:00 CST
  const w = { ...standup, createdAt: created }, h = { ...vitamins, createdAt: created };
  const o = { timeZone: 'America/Chicago', workDays: [1, 2, 3, 4, 5] };
  const ids = (day) => dailyForDay([w, h, normal], day, o).map((t) => t.id);
  assert.deepEqual(ids('2026-11-01'), []);           // before it was added
  assert.deepEqual(ids('2026-11-02'), ['d1', 'd2']);
  assert.deepEqual(ids('2026-11-20'), ['d1', 'd2']); // keeps going
  assert.deepEqual(ids('2026-11-07'), ['d2']);       // Saturday: work-days task rests
  assert.deepEqual(dailyForDay([{ ...h, startDate: '2026-11-10' }], '2026-11-09', o), []); // start date respected
});

// ---------------------------------------------------------------- weekly, monthly and so on
/** The days a rule comes up from `start` over `n` days. */
const daysOf = (r, start, n) => Array.from({ length: n }, (_, i) => addDays(start, i)).filter((d) => repeatFallsOn(r, d));
const rule = (days, from, extra = {}) => newRepeat(days, { today: from, from, ...extra });
const on = (ymd) => ({ today: ymd, isWorkday: true });

test('which days each kind of repeat comes up', () => {
  assert.deepEqual(daysOf(rule('week', '2026-11-02'), '2026-10-20', 30), ['2026-11-02', '2026-11-09', '2026-11-16']); // none before the first
  assert.deepEqual(daysOf(rule('2weeks', '2026-11-02'), '2026-11-01', 45), ['2026-11-02', '2026-11-16', '2026-11-30', '2026-12-14']);
  assert.deepEqual(daysOf(rule('weekdays', '2026-11-02', { on: [2, 4] }), '2026-11-01', 14), ['2026-11-03', '2026-11-05', '2026-11-10', '2026-11-12']);
  assert.deepEqual(daysOf(rule('month', '2026-11-15'), '2026-11-01', 90), ['2026-11-15', '2026-12-15', '2027-01-15']);
  assert.deepEqual(daysOf(rule('3months', '2026-11-15'), '2026-11-01', 200), ['2026-11-15', '2027-02-15', '2027-05-15']);
  assert.deepEqual(daysOf(rule('6months', '2026-11-15'), '2026-11-01', 400), ['2026-11-15', '2027-05-15', '2027-11-15']);
  assert.deepEqual(daysOf(rule('year', '2026-11-15'), '2026-11-01', 800), ['2026-11-15', '2027-11-15', '2028-11-15']);
});

test('the 31st is the last day of shorter months, then the 31st again', () => {
  assert.deepEqual(daysOf(rule('month', '2027-01-31'), '2027-01-01', 125), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.deepEqual(daysOf(rule('year', '2028-02-29'), '2028-02-01', 760), ['2028-02-29', '2029-02-28', '2030-02-28']);
});

test('monthly on the same weekday: the 2nd Tuesday; a 5th one means the last', () => {
  assert.deepEqual(daysOf(rule('monthWeekday', '2026-11-10'), '2026-11-01', 90), ['2026-11-10', '2026-12-08', '2027-01-12']);
  assert.deepEqual(daysOf(rule('monthWeekday', '2026-11-30'), '2026-11-01', 90), ['2026-11-30', '2026-12-28', '2027-01-25']);
});

test('last and next time it comes up', () => {
  const r = rule('2weeks', '2026-11-02');
  assert.equal(lastRepeatDay(r, '2026-11-01'), null);
  assert.equal(lastRepeatDay(r, '2026-11-15'), '2026-11-02');
  assert.equal(nextRepeatDay(r, '2026-11-02'), '2026-11-16');
  assert.equal(nextRepeatDay(rule('week', '2028-06-05'), '2026-11-02'), '2028-06-05'); // first time far off
  const y = rule('year', '2028-02-29');
  assert.equal(nextRepeatDay(y, '2028-02-29'), '2029-02-28');
  assert.equal(lastRepeatDay(y, '2032-02-28'), '2031-02-28');
  assert.equal(nextRepeatDay(daily('all'), '2026-11-02'), null);
});

test('a weekly task is on the list from its day until it is checked off, then back next time', () => {
  const t = (doneOn) => ({ ...vitamins, repeat: { ...rule('week', '2026-11-02'), doneOn } });
  assert.equal(dailyShowsToday(t(null), on('2026-11-01')), false);
  assert.equal(dailyShowsToday(t(null), on('2026-11-02')), true);
  assert.equal(repeatMissedSince(t(null), '2026-11-02'), null);
  assert.equal(dailyShowsToday(t(null), on('2026-11-04')), true);   // missed: still there
  assert.equal(repeatMissedSince(t(null), '2026-11-04'), '2026-11-02');
  assert.equal(dailyShowsToday(t('2026-11-04'), on('2026-11-04')), true);  // checked off late: crossed off that day
  assert.equal(repeatMissedSince(t('2026-11-04'), '2026-11-04'), null);
  assert.equal(dailyShowsToday(t('2026-11-04'), on('2026-11-05')), false); // off the list
  assert.equal(dailyShowsToday(t('2026-11-04'), on('2026-11-09')), true);  // next Monday, not a week from when it was done
  // It doesn't depend on work days: on a day off it waits on the list.
  assert.equal(dailyShowsToday(t(null), { today: '2026-11-07', isWorkday: false }), true);
});

test('changing the rule never makes earlier days count as missed', () => {
  const r = newRepeat('month', { today: '2026-11-20', from: '2026-10-15' }); // the 15th, set on Nov 20
  assert.equal(dailyShowsToday({ repeat: r }, on('2026-11-20')), false);
  assert.equal(nextRepeatDay(r, '2026-11-20'), '2026-12-15');
  const wk = newRepeat('weekdays', { today: '2026-11-04', on: [1, 5] }); // a Wednesday
  assert.equal(dailyShowsToday({ repeat: wk }, on('2026-11-04')), false);
  assert.equal(nextRepeatDay(wk, '2026-11-04'), '2026-11-06');
});

test('subtask ticks last until a weekly task comes up again', () => {
  const t = { repeat: { ...rule('week', '2026-11-02'), subsOn: '2026-11-03' }, subtasks: [{ id: 'a', title: 'A', done: true }] };
  assert.equal(dailySubtasks(t, '2026-11-05')[0].done, true);  // still on this week's
  assert.equal(dailySubtasks(t, '2026-11-09')[0].done, false); // next week: fresh
});

test('Calendar: each day a weekly task comes up, plus today when one is waiting', () => {
  const t = { ...vitamins, createdAt: '2026-11-02T14:00:00Z', repeat: rule('week', '2026-11-02') };
  const o = { timeZone: 'America/Chicago', workDays: [1, 2, 3, 4, 5], today: '2026-11-04' };
  const shown = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-09'].filter((d) => dailyForDay([t], d, o).length);
  assert.deepEqual(shown, ['2026-11-02', '2026-11-04', '2026-11-09']);
});

test('the rule in words', () => {
  const says = (days, from, extra) => describeRepeat(rule(days, from, extra));
  assert.equal(says('all', '2026-11-02'), 'every day');
  assert.equal(says('weekdays', '2026-11-02', { on: [4, 2] }), 'every Tue, Thu');
  assert.equal(says('week', '2026-11-02'), 'every Mon');
  assert.equal(says('2weeks', '2026-11-02'), 'every 2 weeks on Mon');
  assert.equal(says('month', '2026-11-22'), 'monthly on the 22nd');
  assert.equal(says('month', '2026-11-11'), 'monthly on the 11th');
  assert.equal(says('month', '2026-12-31'), 'monthly on the last day');
  assert.equal(says('monthWeekday', '2026-11-10'), 'monthly on the 2nd Tue');
  assert.equal(says('monthWeekday', '2026-11-30'), 'monthly on the last Mon');
  assert.equal(says('3months', '2026-11-03'), 'every 3 months on the 3rd');
  assert.equal(says('year', '2026-11-03'), 'yearly on Nov 3');
});
