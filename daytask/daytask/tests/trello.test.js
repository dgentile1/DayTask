// Trello link: pasted card URLs, filling a task from a card, the day's time per task (shown to enter
// on the card), and the `trello` Edge Function's call to Trello (against a fake Trello).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTrelloCardUrl, trelloCardUrl, fillFromCard, cardDaySeconds, formatHm } from '../web/js/integrations/trello/trello.js';
import { fetchCard, checkCardRef } from '../supabase/functions/trello/trello.js';
import { startTimer, stopTimer, setDayTotal, applyChanges } from '../web/js/core/timer.js';
import { buildTodayView, scheduleState, normalizeSettings } from '../web/js/core/schedule.js';

const TZ = 'America/Chicago';
const cst = (d, hhmm) => new Date(`${d}T${hhmm}:00-06:00`);
let n = 0;
const newId = () => `e${++n}`;

test('a pasted Trello card URL gives the card', () => {
  const ok = {
    'https://trello.com/c/AbCd1234': 'AbCd1234',
    'https://trello.com/c/AbCd1234/57-fix-the-login-page': 'AbCd1234',
    'https://trello.com/c/AbCd1234/57-fix-the-login-page?filter=member:me': 'AbCd1234',
    'https://trello.com/c/AbCd1234#comment-1': 'AbCd1234',
    'http://www.trello.com/c/AbCd1234/': 'AbCd1234',
    'trello.com/c/AbCd1234': 'AbCd1234',
    '  https://trello.com/c/AbCd1234/57-name  ': 'AbCd1234',
    'HTTPS://TRELLO.COM/c/AbCd1234': 'AbCd1234',
    'https://trello.com/c/5f1a2b3c4d5e6f7a8b9c0d1e': '5f1a2b3c4d5e6f7a8b9c0d1e', // full card id
  };
  for (const [url, card] of Object.entries(ok)) assert.equal(parseTrelloCardUrl(url), card, url);
});

test('anything else is just a task name', () => {
  for (const text of [
    '', null, undefined, 'Call Trello support',
    'https://trello.com/b/AbCd1234/my-board',        // a board, not a card
    'https://trello.com/c/AbC',                       // too short
    'https://trello.com/c/AbCd1234XYZ',               // neither a short link nor a card id
    'https://nottrello.com/c/AbCd1234',
    'https://trello.com.evil.example/c/AbCd1234',
    'Look at https://trello.com/c/AbCd1234 today',    // a name that mentions a link stays a name
    'https://trello.com/c/AbCd1234 and more',
  ]) assert.equal(parseTrelloCardUrl(text), null, String(text));
  assert.equal(trelloCardUrl('AbCd1234'), 'https://trello.com/c/AbCd1234');
});

test('filling a task from a card: name, description, link, always a Work task that doesn\'t repeat; your own note is kept', () => {
  const card = { shortLink: 'AbCd1234', name: '  Fix the login page ', desc: 'Users see a 500.\r\nSteps below.' };
  assert.deepEqual(fillFromCard({}, card), { title: 'Fix the login page', note: 'Users see a 500.\nSteps below.', trelloCard: 'AbCd1234', context: 'work', repeat: null });
  assert.equal(fillFromCard({ note: 'Ask Sam' }, card).note, 'Ask Sam\n\nUsers see a 500.\nSteps below.');
  // Filling again from the same card doesn't repeat the description.
  const once = fillFromCard({ note: 'Ask Sam' }, card).note;
  assert.equal(fillFromCard({ note: once }, card).note, once);
  // A card with no description leaves the note as it was.
  assert.equal(fillFromCard({ note: 'Ask Sam' }, { ...card, desc: '' }).note, 'Ask Sam');
  // A card with no name still gives the task a name.
  assert.equal(fillFromCard({}, { ...card, name: '  ' }).title, 'Trello card');
  assert.equal(fillFromCard({}, { ...card, name: 'x'.repeat(600) }).title.length, 500);
});

test("the day's time: the task's own timer plus its subtasks', only that day", () => {
  const A = { id: 'A', title: 'Card task', context: 'work' };
  const Asub = { ...A, subtaskId: 's1', title: 'Write tests' };
  const B = { id: 'B', title: 'Other task', context: 'work' };
  let e = [];
  // Yesterday: 1h on A (not counted today).
  e = applyChanges(e, startTimer(e, A, cst('2026-12-07', '09:00'), TZ, newId));
  e = applyChanges(e, stopTimer(e, cst('2026-12-07', '10:00'), TZ, newId));
  // Today: 45m on A, 30m on its subtask, 20m on B.
  e = applyChanges(e, startTimer(e, A, cst('2026-12-08', '09:00'), TZ, newId));
  e = applyChanges(e, startTimer(e, Asub, cst('2026-12-08', '09:45'), TZ, newId)); // stops A
  e = applyChanges(e, startTimer(e, B, cst('2026-12-08', '10:15'), TZ, newId));    // stops the subtask
  e = applyChanges(e, stopTimer(e, cst('2026-12-08', '10:35'), TZ, newId));
  const now = cst('2026-12-08', '17:00');
  assert.equal(cardDaySeconds(e, 'A', '2026-12-08', now, TZ), 45 * 60 + 30 * 60);
  assert.equal(cardDaySeconds(e, 'A', '2026-12-07', now, TZ), 3600);
  assert.equal(cardDaySeconds(e, 'B', '2026-12-08', now, TZ), 20 * 60);
  assert.equal(cardDaySeconds(e, 'C', '2026-12-08', now, TZ), 0);
  assert.equal(cardDaySeconds([], 'A', '2026-12-08', now, TZ), 0);

  // A correction on the Time tab (A's own total set to 1h) counts too.
  e = applyChanges(e, setDayTotal(e, A, '2026-12-08', 3600, now, TZ, newId));
  assert.equal(cardDaySeconds(e, 'A', '2026-12-08', now, TZ), 3600 + 30 * 60);

  // A timer still running counts up to now.
  e = applyChanges(e, startTimer(e, A, cst('2026-12-08', '16:30'), TZ, newId));
  assert.equal(cardDaySeconds(e, 'A', '2026-12-08', now, TZ), 3600 + 30 * 60 + 30 * 60);
});

test('a timer running past midnight: each day gets its own part', () => {
  const A = { id: 'A', title: 'Card task', context: 'work' };
  let e = [];
  e = applyChanges(e, startTimer(e, A, cst('2026-12-08', '23:30'), TZ, newId));
  e = applyChanges(e, stopTimer(e, cst('2026-12-09', '00:20'), TZ, newId));
  const now = cst('2026-12-09', '08:00');
  assert.equal(cardDaySeconds(e, 'A', '2026-12-08', now, TZ), 30 * 60);
  assert.equal(cardDaySeconds(e, 'A', '2026-12-09', now, TZ), 20 * 60);
});

test('Work view: tasks linked to a Trello card get their own block after Daily, only when there are some', () => {
  const st = scheduleState(new Date('2026-12-08T10:00:00-06:00'), normalizeSettings({ timezone: 'America/Chicago' })); // Tue, work hours
  const t = (id, extra) => ({ id, title: id, context: 'work', sortKey: 0, createdAt: '2026-11-01T12:00:00Z', subtasks: [], ...extra });
  const tasks = [
    t('report', { sortKey: 1000 }),
    t('card-late', { trelloCard: 'AbCd1234', sortKey: 3000, dueDate: '2026-11-20' }), // overdue: stays in the block, in your order
    t('card-now', { trelloCard: 'QwEr5678', sortKey: 2000 }),
    t('card-home', { trelloCard: 'ZxCv9012', context: 'home', sortKey: 500 }),      // saved in Home before the Work-only rule: in the block anyway
    t('card-app', { trelloCard: 'MnBv2468', context: 'app', sortKey: 600 }),        // the same for App
    t('house', { context: 'home', sortKey: 700 }),
    t('card-daily', { trelloCard: 'PoIu3456', sortKey: 100, repeat: { days: 'all' } }), // daily: stays in Daily
    t('card-done', { trelloCard: 'LkJh7890', sortKey: 50, completedAt: '2026-12-08T09:00:00Z', completedOn: '2026-12-08' }),
    t('old-work', { sortKey: 4000, dueDate: '2026-11-01' }),                         // carried over: pinned in the regular list
  ];
  const v = buildTodayView(tasks, st);
  assert.deepEqual(v.trelloWork.map((x) => x.id), ['card-home', 'card-app', 'card-now', 'card-late']);
  assert.deepEqual(v.work.map((x) => x.id), ['old-work', 'report']);
  assert.deepEqual(v.home.map((x) => x.id), ['house']);
  assert.deepEqual(v.app.map((x) => x.id), []);
  assert.deepEqual(v.dailyWork.map((x) => x.id), ['card-daily']);
  assert.deepEqual(v.done.map((x) => x.id), ['card-done']);
  // No linked tasks: no block.
  assert.deepEqual(buildTodayView(tasks.filter((x) => !x.trelloCard), st).trelloWork, []);
});

test("today's time reads the way you'd type it on the card", () => {
  assert.equal(formatHm(85 * 60), '1h 25m');
  assert.equal(formatHm(45 * 60), '45m');
  assert.equal(formatHm(7200), '2h');
  assert.equal(formatHm(85 * 60 + 31), '1h 26m'); // rounded to the minute
  assert.equal(formatHm(29), '0m');
  assert.equal(formatHm(-5), '0m');
});

// ---------------------------------------------------------------- the Edge Function's call

const LOGIN = { key: 'k123', token: 't456' };
const CARD = { id: '5f1a2b3c4d5e6f7a8b9c0d1e', shortLink: 'AbCd1234', name: 'Fix the login page', desc: 'Users see a 500.', url: 'https://trello.com/c/AbCd1234/57-fix-the-login-page', closed: false };
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

/** Fake Trello. */
function fakeServers({ cards = { AbCd1234: CARD, [CARD.id]: CARD }, trelloStatus = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const h = init.headers || {};
    calls.push({ host: u.host, path: decodeURIComponent(u.pathname), search: u.search, method: init.method || 'GET', headers: h });
    if (u.host !== 'api.trello.com') return res(500, 'unexpected call');
    if (trelloStatus) return res(trelloStatus, { message: 'nope' });
    if (h.Authorization !== 'OAuth oauth_consumer_key="k123", oauth_token="t456"') return res(401, 'invalid key');
    const card = cards[decodeURIComponent(u.pathname).replace('/1/cards/', '')];
    return card ? res(200, card) : res(404, 'The requested resource was not found.');
  };
  return { fetchImpl, calls };
}

test('reading a card: name and description, keys in a header (not the address)', async () => {
  const f = fakeServers();
  const card = await fetchCard(LOGIN, 'AbCd1234', f.fetchImpl);
  assert.deepEqual(card, CARD);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].path, '/1/cards/AbCd1234');
  assert.ok(!f.calls[0].search.includes('k123') && !f.calls[0].search.includes('t456'));
});

test('reading a card: plain messages when it goes wrong', async () => {
  await assert.rejects(fetchCard(LOGIN, 'ZZZZ9999', fakeServers().fetchImpl), /no such card/);
  await assert.rejects(fetchCard({ ...LOGIN, token: 'bad' }, 'AbCd1234', fakeServers().fetchImpl), /refused the key or token/);
  await assert.rejects(fetchCard({ key: '', token: '' }, 'AbCd1234', fakeServers().fetchImpl), /TRELLO_KEY and TRELLO_TOKEN are not set/);
  await assert.rejects(fetchCard(LOGIN, 'AbCd1234', fakeServers({ trelloStatus: 429 }).fetchImpl), (e) => /busy/.test(e.message) && e.retry === true);
  await assert.rejects(fetchCard(LOGIN, 'AbCd1234', async () => { throw new Error('offline'); }), (e) => /Couldn't reach Trello/.test(e.message) && e.retry === true);
  // Only a card reference goes to Trello, never a path or anything else.
  for (const bad of ['../members/me', 'AbCd1234/actions', '', 'https://trello.com/c/AbCd1234']) {
    assert.throws(() => checkCardRef(bad), /not a Trello card link/, bad);
  }
});
