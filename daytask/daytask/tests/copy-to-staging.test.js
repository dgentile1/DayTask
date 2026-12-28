import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { copyLiveToStaging, prompter } from '../scripts/copy-live-to-staging.js';
import { TABLES } from '../web/js/data/copy.js';

const live = { supabaseUrl: 'https://live.test', supabaseAnonKey: 'live-key' };
const staging = { staging: true, supabaseUrl: 'https://staging.test', supabaseAnonKey: 'staging-key' };
const login = { email: 'me@example.com', password: 'pw' };

// Two fake Supabase projects that answer like the real REST API, up to 1000 rows at a time.
let dbs; let calls; let failInsert; let realFetch;
const empty = () => Object.fromEntries(TABLES.map((t) => [t.name, []]));
const reply = (status, body, headers) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
async function fakeFetch(url, { method, headers, body }) {
  const u = new URL(url);
  const which = u.hostname.split('.')[0];
  calls.push({ which, method, path: u.pathname + u.search });
  assert.equal(headers.apikey, `${which}-key`);
  if (u.pathname === '/auth/v1/token') {
    return JSON.parse(body).password === 'pw' ? reply(200, { access_token: `${which}-token`, user: { id: `${which}-user` } }) : reply(400, { msg: 'Invalid login credentials' });
  }
  assert.equal(headers.Authorization, `Bearer ${which}-token`);
  if (u.pathname === '/auth/v1/logout') return reply(204);
  const table = u.pathname.split('/').pop();
  const db = dbs[which];
  if (method === 'DELETE') { db[table] = db[table].filter((r) => `eq.${r.user_id}` !== u.searchParams.get('user_id')); return reply(204); }
  if (method === 'POST') {
    if (failInsert === table) return reply(400, { message: 'bad row' });
    db[table].push(...JSON.parse(body)); return reply(201);
  }
  const cols = u.searchParams.get('select').split(',');
  const missing = db.missing?.find((c) => cols.includes(c));
  if (missing) return reply(400, { message: `column ${table}.${missing} does not exist` });
  const key = u.searchParams.get('order')?.split('.')[0];
  const rows = db[table].filter((r) => r.user_id === `${which}-user`).sort( // row-level security
    (a, b) => (a[key] < b[key] ? -1 : 1));
  const from = Number(u.searchParams.get('offset') || 0);
  return reply(200, rows.slice(from, from + Math.min(1000, Number(u.searchParams.get('limit')))), { 'content-range': `x/${rows.length}` });
}
const task = (i, extra = {}) => ({ id: `t${String(i).padStart(5, '0')}`, user_id: 'live-user', title: `Task ${i}`, note: 'é "quoted"\n', sort_key: i + 0.125, subtasks: [{ id: 'a', done: false }], updated_at: '2026-12-01T00:00:00+00:00', ...extra });
const run = (o = {}) => copyLiveToStaging({ live, staging, liveLogin: login, stagingLogin: login, confirm: async () => true, ...o });
const writes = (which) => calls.filter((c) => c.which === which && c.method !== 'GET' && !c.path.startsWith('/auth/'));

beforeEach(() => {
  realFetch = globalThis.fetch; globalThis.fetch = fakeFetch; calls = []; failInsert = null;
  dbs = { live: empty(), staging: empty() };
  dbs.live.tasks = Array.from({ length: 2345 }, (_, i) => task(i));
  dbs.live.user_settings = [{ user_id: 'live-user', settings: { theme: 'dark', lists: [{ id: 'c-abcd' }] } }];
  dbs.live.import_log = [{ user_id: 'live-user', fingerprint: 'f1', task_id: 't00001' }];
  dbs.staging.tasks = [task(1, { user_id: 'staging-user', title: 'Test' }), task(9999, { user_id: 'someone-else' })];
  dbs.staging.time_entries = [{ id: 'old', user_id: 'staging-user' }];
});
afterEach(() => { globalThis.fetch = realFetch; });

test('staging ends up the same as live, under the staging user, and live is only read', async () => {
  const before = structuredClone(dbs.live);
  let counts;
  assert.equal(await run({ confirm: async (c) => { counts = c; assert.equal(writes('staging').length, 0); return true; } }), true);
  assert.deepEqual(counts.find((c) => c.table === 'tasks'), { table: 'tasks', live: 2345, staging: 1 });
  for (const { name } of TABLES) {
    assert.deepEqual(dbs.staging[name].filter((r) => r.user_id === 'staging-user'), before[name].map((r) => ({ ...r, user_id: 'staging-user' })), name);
  }
  assert.equal(dbs.staging.tasks.filter((r) => r.user_id === 'someone-else').length, 1);
  assert.deepEqual(dbs.live, before);
  assert.deepEqual(writes('live'), []);
  assert.deepEqual(calls.filter((c) => c.path.includes('logout')).map((c) => c.path), Array(2).fill('/auth/v1/logout?scope=local')); // devices stay signed in
});

test('saying no, a wrong password or a missing column leaves staging alone', async () => {
  const before = structuredClone(dbs.staging);
  assert.equal(await run({ confirm: async () => false }), false);
  await assert.rejects(run({ stagingLogin: { ...login, password: 'x' } }), /Staging: Invalid login credentials/);
  dbs.staging.missing = ['subtasks'];
  await assert.rejects(run(), /tasks table isn't ready.*subtasks does not exist/s);
  delete dbs.staging.missing;
  dbs.live = empty();
  await assert.rejects(run(), /Live has no data/);
  assert.deepEqual(dbs.staging, before);
  assert.deepEqual([...writes('staging'), ...writes('live')], []);
});

test('a failure part way says so, and running again finishes', async () => {
  failInsert = 'time_entries';
  dbs.live.time_entries = [{ id: 'e1', user_id: 'live-user', seconds: 60 }];
  await assert.rejects(run(), /bad row\nStaging is only partly copied\. Live wasn't changed/);
  failInsert = null;
  assert.equal(await run(), true);
});

test('never copies onto live', async () => {
  await assert.rejects(run({ live: staging, staging: live }), /two different projects/);
  await assert.rejects(run({ staging: { ...live, staging: true } }), /two different projects/);
  assert.deepEqual([...writes('staging'), ...writes('live')], []);
});

test('it copies every table in schema.sql', () => {
  const sql = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  assert.deepEqual([...sql.matchAll(/create table if not exists public\.(\w+)/g)].map((m) => m[1]).sort(), TABLES.map((t) => t.name).sort());
});

test('passwords are not shown', async () => {
  const input = new PassThrough(); const output = new PassThrough();
  let shown = ''; output.on('data', (d) => { shown += d; });
  const { rl, ask, password } = prompter({ input, output, terminal: true });
  const type = (text, then) => { setTimeout(() => input.write(`${text}\r`), 20); return then; };
  assert.equal(await type('me@example.com', ask('Email: ')), 'me@example.com');
  assert.equal(await type(' s3cret ', password('Password: ')), ' s3cret ');
  assert.equal(await type('yes', ask('Sure? ')), 'yes');
  rl.close();
  assert.match(shown, /me@example\.com/); assert.match(shown, /Password: /); assert.match(shown, /yes/);
  assert.doesNotMatch(shown, /s3cret/);
});
