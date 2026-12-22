// Your own lists, days off / holidays, and folded subtasks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSettings, scheduleState, nextWorkday, isWorkDate, dayOffInfo, holidayDate, US_HOLIDAYS,
  topLists, rootList, carryInfo, dueSoonItems, dueSoonGroups,
  buildTodayView, listHasTimers, listHasDaily, contextLabel, subtasksToShow, dailyForDay,
} from '../web/js/core/schedule.js';
import { autoStopAt } from '../web/js/core/timer.js';

const S = { workStart: '08:00', workEnd: '17:00', workDays: [1, 2, 3, 4, 5], timezone: 'America/Chicago' };
const cst = (ymd, hhmm) => new Date(`${ymd}T${hhmm}:00-06:00`);

test('days off: single day, range, and yearly holidays', () => {
  const s = normalizeSettings({ ...S, daysOff: [{ start: '2026-12-28', end: '2026-12-31', name: 'Vacation' }, { start: '2026-12-07' }],
    holidays: US_HOLIDAYS });
  assert.deepEqual(dayOffInfo('2026-12-30', s), { name: 'Vacation' });
  assert.deepEqual(dayOffInfo('2026-12-07', s), { name: '' });
  assert.equal(dayOffInfo('2026-12-08', s), null);
  assert.equal(isWorkDate('2026-11-26', s), false); // Thanksgiving
  assert.equal(isWorkDate('2026-11-27', s), false); // day after
  assert.equal(isWorkDate('2026-11-25', s), true);
  assert.equal(nextWorkday('2026-12-24', s), '2027-01-04'); // Christmas Eve/Day, weekend, vacation, New Year's
});

test('weekday holiday rules land on the right dates', () => {
  const thanks = US_HOLIDAYS.find((h) => h.name === 'Thanksgiving');
  const after = US_HOLIDAYS.find((h) => h.name === 'Day after Thanksgiving');
  const memorial = US_HOLIDAYS.find((h) => h.name === 'Memorial Day');
  assert.equal(holidayDate(thanks, 2024), '2024-11-28');
  assert.equal(holidayDate(after, 2024), '2024-11-29'); // Nov 1 2024 is a Friday: still the day after Thursday
  assert.equal(holidayDate(memorial, 2026), '2026-05-25');
  assert.equal(holidayDate({ kind: 'date', month: 2, day: 30 }, 2026), null);
});

test('a day off keeps Home on top all day and skips work-days-only Daily tasks', () => {
  const s = { ...S, daysOff: [{ start: '2026-11-04', end: '2026-11-04', name: 'PTO' }] };
  const st = scheduleState(cst('2026-11-04', '10:00'), s);
  assert.equal(st.mode, 'home');
  assert.equal(st.isWorkday, false);
  assert.deepEqual(st.dayOff, { name: 'PTO' });
  assert.equal(st.workDate, '2026-11-05');
  const daily = [{ id: 'd', repeat: { days: 'work' }, sortKey: 1 }];
  assert.deepEqual(dailyForDay(daily, '2026-11-04', { timeZone: S.timezone, workDays: S.workDays, settings: normalizeSettings(s) }), []);
  assert.equal(dailyForDay(daily, '2026-11-05', { timeZone: S.timezone, workDays: S.workDays, settings: normalizeSettings(s) }).length, 1);
});

test('a timer left running stops at the end of the next real work day', () => {
  const s = { ...S, daysOff: [{ start: '2026-11-04', end: '2026-11-05' }] };
  const at = autoStopAt({ startedAt: cst('2026-11-03', '18:00').toISOString() }, s, S.timezone);
  assert.equal(at.toISOString(), cst('2026-11-06', '17:00').toISOString());
});

test('your own lists: tidied, own section below Work and Home, per-list options', () => {
  const s = normalizeSettings({ categories: [
    { id: 'c-side01', name: ' Side  projects ', color: '#123456', timers: false, daily: true },
    { id: 'c-dup', name: 'x' },                         // bad id: dropped
    { id: 'c-work99', name: 'Work' },                   // reserved name: dropped
    { id: 'c-side01', name: 'Again' },                  // repeat id: dropped
  ] });
  assert.deepEqual(s.categories, [{ id: 'c-side01', name: 'Side projects', color: '#123456', timers: false, daily: true, parent: null, place: 'above' }]);
  const cats = s.categories;
  assert.equal(contextLabel('c-side01', cats), 'Side projects');
  assert.equal(contextLabel('c-gone01', cats), 'Needs sorting');
  assert.equal(listHasTimers('c-side01', cats), false);
  assert.equal(listHasDaily('c-side01', cats), true);
  assert.equal(listHasTimers('app', cats), false);
  assert.equal(listHasTimers('work', cats), true);
  const st = scheduleState(cst('2026-11-02', '10:00'), S);
  const tasks = [
    { id: 'a', context: 'c-side01', sortKey: 1 }, { id: 'b', context: 'work', sortKey: 1 },
    { id: 'c', context: 'c-gone01', sortKey: 1 },     // its list was deleted: waits in Needs sorting
  ];
  const v = buildTodayView(tasks, st, { categories: cats });
  assert.deepEqual(v.order, ['work', 'home', 'c-side01', 'app']);
  assert.deepEqual(v['c-side01'].map((t) => t.id), ['a']);
  assert.deepEqual(v.unsorted.map((t) => t.id), ['c']);
});

test('your own lists inside Work or Home: a block there, not a section of their own', () => {
  const settings = normalizeSettings({ ...S, categories: [
    { id: 'c-proj01', name: 'Projects', parent: 'work' },
    { id: 'c-yard01', name: 'Yard', parent: 'home', place: 'below' },
    { id: 'c-book01', name: 'Books', parent: 'app' },   // only Work and Home can hold a list: on its own
  ] });
  const cats = settings.categories;
  assert.deepEqual(cats.map((c) => c.parent), ['work', 'home', null]);
  assert.deepEqual(cats.map((c) => c.place), ['above', 'below', 'above']); // above unless you say below
  assert.deepEqual(topLists(cats), ['work', 'home', 'c-book01', 'app']);
  assert.equal(rootList('c-proj01', cats), 'work');
  assert.equal(rootList('c-book01', cats), 'c-book01');
  assert.equal(rootList(null, cats), null);

  const t = (id, context, extra) => ({ id, title: id, context, sortKey: 1, subtasks: [], ...extra });
  const tasks = [
    t('w', 'work'), t('p', 'c-proj01', { sortKey: 2 }), t('p-due', 'c-proj01', { dueDate: '2026-11-02' }),
    t('y', 'c-yard01'), t('b', 'c-book01'),
    t('p-daily', 'c-proj01', { repeat: { days: 'all' } }), t('lost-daily', 'c-gone01', { repeat: { days: 'all' } }),
  ];
  const v = buildTodayView(tasks, scheduleState(cst('2026-11-02', '10:00'), settings), { categories: cats });
  assert.deepEqual(v.order, ['work', 'home', 'c-book01', 'app']);
  assert.deepEqual(v.under, { work: ['c-proj01'], home: ['c-yard01'] });
  assert.deepEqual(v.work.map((x) => x.id), ['w']);
  assert.deepEqual(v['c-proj01'].map((x) => x.id), ['p-due', 'p']);
  assert.deepEqual(v.dailyWork.map((x) => x.id), ['p-daily']); // shares Work's Daily section
  assert.deepEqual(v.dailyHome.map((x) => x.id), ['lost-daily']);

  // Under Work it carries over when the work day ends, like Work; anywhere else, the day after.
  const evening = scheduleState(cst('2026-11-02', '17:30'), settings);
  assert.equal(carryInfo(tasks[2], evening).carried, true);
  assert.equal(carryInfo(t('y-due', 'c-yard01', { dueDate: '2026-11-02' }), evening).carried, false);

  // Reminders: right after the list it's in.
  const due = ['c-book01', 'c-yard01', 'home', 'c-proj01', 'work'].map((c) => t(c, c, { dueDate: '2026-11-02' }));
  const groups = dueSoonGroups(dueSoonItems(due, '2026-11-02', 3), 'home', cats).map((g) => g.key);
  assert.deepEqual(groups, ['home', 'c-yard01', 'work', 'c-proj01', 'c-book01']);
});

test('folded subtasks: only High priority and due-soon/overdue open ones show', () => {
  const subs = [
    { id: '1', title: 'plain', done: false, archived: false, dueDate: null, priority: 'normal' },
    { id: '2', title: 'high', done: false, archived: false, dueDate: null, priority: 'high' },
    { id: '3', title: 'soon', done: false, archived: false, dueDate: '2026-11-04', priority: 'normal' },
    { id: '4', title: 'late', done: false, archived: false, dueDate: '2026-10-30', priority: 'normal' },
    { id: '5', title: 'far', done: false, archived: false, dueDate: '2026-12-30', priority: 'normal' },
    { id: '6', title: 'done high', done: true, archived: false, dueDate: null, priority: 'high' },
    { id: '7', title: 'archived', done: true, archived: true, dueDate: null, priority: 'high' },
  ];
  const ids = (o) => subtasksToShow(subs, { today: '2026-11-02', dueSoonDays: 3, ...o }).map((s) => s.id);
  assert.deepEqual(ids({}), ['2', '3', '4']);
  assert.deepEqual(ids({ expanded: true }), ['1', '2', '3', '4', '5', '6']);
});

test('up to 50 of your own lists are kept; more are dropped', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => ({ id: `c-${String(i).padStart(4, '0')}`, name: `List ${i}` }));
  assert.equal(normalizeSettings({ categories: many(25) }).categories.length, 25);
  assert.equal(normalizeSettings({ categories: many(60) }).categories.length, 50);
});

test('new lists start with colours that never repeat, also after the first 8', async () => {
  const { nextCategoryColor } = await import('../web/js/core/schedule.js');
  const fixed = ['#2C64A8', '#2F7D55', '#A3366F', '#6E4FA0']; // Work, Home, App, Needs sorting
  const lists = [];
  for (let i = 0; i < 50; i++) lists.push({ id: `c-${String(i).padStart(4, '0')}`, name: `L${i}`, color: nextCategoryColor(lists, fixed) });
  const colors = lists.map((c) => c.color);
  assert.equal(new Set(colors).size, 50);
  for (const c of colors) assert.match(c, /^#[0-9A-F]{6}$/);
  assert.ok(!colors.some((c) => fixed.includes(c)));
  // A list you recoloured by hand frees up its old colour for the next new list.
  const mixed = [{ id: 'c-aaaa', name: 'A', color: '#123456' }];
  assert.equal(nextCategoryColor(mixed, fixed), '#B7791F');
});
