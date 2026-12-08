// Trello link: pasted card URLs, filling a task from a card, the day's time per task, and the
// `trello` Edge Function's calls to Trello and Everhour (against fake servers).
// The Everhour calls follow its API reference (developers.everhour.com, Dec 2026); they haven't
// been run against the real services while building (see README "Trello").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTrelloCardUrl, trelloCardUrl, fillFromCard, cardDaySeconds, formatEverhour } from '../web/js/integrations/trello/trello.js';
import { fetchCard, uploadDayTime, checkCardRef } from '../supabase/functions/trello/trello.js';
import { startTimer, stopTimer, setDayTotal, applyChanges } from '../web/js/core/timer.js';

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

test('filling a task from a card: name, description, link; your own note is kept', () => {
  const card = { shortLink: 'AbCd1234', name: '  Fix the login page ', desc: 'Users see a 500.\r\nSteps below.' };
  assert.deepEqual(fillFromCard({}, card), { title: 'Fix the login page', note: 'Users see a 500.\nSteps below.', trelloCard: 'AbCd1234' });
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

test('time reads like Everhour shows it', () => {
  assert.equal(formatEverhour(85 * 60), '1h 25m');
  assert.equal(formatEverhour(45 * 60), '45m');
  assert.equal(formatEverhour(7200), '2h');
  assert.equal(formatEverhour(29), '0m');
  assert.equal(formatEverhour(-5), '0m');
});

// ---------------------------------------------------------------- the Edge Function's calls

const LOGIN = { key: 'k123', token: 't456', everhourKey: 'ev789' };
const CARD = { id: '5f1a2b3c4d5e6f7a8b9c0d1e', shortLink: 'AbCd1234', name: 'Fix the login page', desc: 'Users see a 500.', url: 'https://trello.com/c/AbCd1234/57-fix-the-login-page', closed: false };
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

/** Fake Trello and Everhour. everhourTasks: Everhour task ids it knows. */
function fakeServers({ cards = { AbCd1234: CARD, [CARD.id]: CARD }, everhourTasks = [`tr:${CARD.id}`], trelloStatus = null, everhourAuth = 'ev789', timeStatus = 201 } = {}) {
  const calls = [];
  const times = {}; // `${task}|${date}` -> seconds (one record per task and day, like Everhour's upsert)
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const h = init.headers || {};
    calls.push({ host: u.host, path: decodeURIComponent(u.pathname), search: u.search, method: init.method || 'GET', headers: h, body: init.body ? JSON.parse(init.body) : null });
    if (u.host === 'api.trello.com') {
      if (trelloStatus) return res(trelloStatus, { message: 'nope' });
      if (h.Authorization !== 'OAuth oauth_consumer_key="k123", oauth_token="t456"') return res(401, 'invalid key');
      const card = cards[decodeURIComponent(u.pathname).replace('/1/cards/', '')];
      return card ? res(200, card) : res(404, 'The requested resource was not found.');
    }
    if (u.host === 'api.everhour.com') {
      if (h['X-Api-Key'] !== everhourAuth) return res(401, { code: 401, message: 'Invalid API key' });
      const path = decodeURIComponent(u.pathname);
      if (path.startsWith('/tasks/')) {
        const id = path.slice('/tasks/'.length);
        return everhourTasks.includes(id) ? res(200, { id, name: 'Fix the login page (Everhour)' }) : res(404, { code: 404, message: 'Task not found' });
      }
      if (path === '/time' && init.method === 'POST') {
        if (timeStatus >= 300) return res(timeStatus, { message: 'Time is locked' });
        const b = JSON.parse(init.body);
        times[`${b.task}|${b.date}`] = b.time;
        return res(201, { id: 1, time: b.time, date: b.date, user: 1304 });
      }
    }
    return res(500, 'unexpected call');
  };
  return { fetchImpl, calls, times };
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

test("uploading a day's time: the card's Everhour task gets that day's total", async () => {
  const f = fakeServers();
  const out = await uploadDayTime(LOGIN, { card: 'AbCd1234', day: '2026-12-08', seconds: 5100 }, f.fetchImpl);
  assert.deepEqual(out, { ok: true, task: `tr:${CARD.id}`, name: 'Fix the login page (Everhour)', day: '2026-12-08', seconds: 5100 });
  const post = f.calls.find((c) => c.path === '/time');
  assert.equal(post.method, 'POST');
  assert.deepEqual(post.body, { task: `tr:${CARD.id}`, date: '2026-12-08', time: 5100 });
  assert.equal(post.headers['X-Api-Key'], 'ev789');
  assert.equal(f.times[`tr:${CARD.id}|2026-12-08`], 5100);
});

test('uploading twice the same day replaces the earlier time; another day is its own', async () => {
  const f = fakeServers();
  await uploadDayTime(LOGIN, { card: 'AbCd1234', day: '2026-12-08', seconds: 3600 }, f.fetchImpl);
  await uploadDayTime(LOGIN, { card: 'AbCd1234', day: '2026-12-08', seconds: 5100 }, f.fetchImpl);
  await uploadDayTime(LOGIN, { card: 'AbCd1234', day: '2026-12-09', seconds: 600 }, f.fetchImpl);
  assert.deepEqual(f.times, { [`tr:${CARD.id}|2026-12-08`]: 5100, [`tr:${CARD.id}|2026-12-09`]: 600 });
  // Each upload sends the day's total (not the difference), so Everhour's one record per day ends up right.
  assert.deepEqual(f.calls.filter((c) => c.path === '/time').map((c) => c.body.time), [3600, 5100, 600]);
});

test("uploading: Everhour knows the card by its short link instead (fallback)", async () => {
  const f = fakeServers({ everhourTasks: ['tr:AbCd1234'] });
  const out = await uploadDayTime(LOGIN, { card: 'AbCd1234', day: '2026-12-08', seconds: 60 }, f.fetchImpl);
  assert.equal(out.task, 'tr:AbCd1234');
});

test('uploading: plain messages when it goes wrong', async () => {
  const up = (over = {}, login = LOGIN, servers = {}) => uploadDayTime(login, { card: 'AbCd1234', day: '2026-12-08', seconds: 600, ...over }, fakeServers(servers).fetchImpl);
  await assert.rejects(up({}, LOGIN, { everhourTasks: [] }), /Everhour doesn't know the card "Fix the login page" yet/);
  await assert.rejects(up({}, { ...LOGIN, everhourKey: 'wrong' }), /Everhour refused the API key/);
  await assert.rejects(up({}, { ...LOGIN, everhourKey: '' }), /EVERHOUR_API_KEY is not set/);
  await assert.rejects(up({}, LOGIN, { timeStatus: 403 }), /didn't save the time \(403\): Time is locked/);
  await assert.rejects(up({ day: '12/08/2026' }), /YYYY-MM-DD/);
  await assert.rejects(up({ seconds: -1 }), /between 0 and 24 hours/);
  await assert.rejects(up({ seconds: 90000 }), /between 0 and 24 hours/);
  await assert.rejects(up({ card: 'ZZZZ9999' }), /no such card/);
});
