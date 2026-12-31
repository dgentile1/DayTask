import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { configFor, DAYTASK_CONFIG } from '../web/config.js';
import { versionFor, WEB_VERSION, STAGING_VERSION, LIVE_VERSION } from '../web/js/version.js';

const live = configFor('daytask-e5q.pages.dev');

test('only the staging address uses the staging database', () => {
  assert.ok(!live.staging);
  const s = configFor('staging.daytask-e5q.pages.dev');
  assert.equal(s.staging, true);
  assert.notEqual(s.supabaseUrl, live.supabaseUrl);
  assert.notEqual(s.supabaseAnonKey, live.supabaseAnonKey);
  for (const host of ['localhost', 'used-by-nathanp.daytask-e5q.pages.dev', 'notstaging.example.com', '', undefined]) {
    assert.equal(configFor(host), live, `${host} is not staging`);
  }
  assert.equal(DAYTASK_CONFIG, live); // no address (as here): the real one
});

test('live and staging each show their own version', () => {
  assert.equal(versionFor(configFor('staging.daytask-e5q.pages.dev')), STAGING_VERSION);
  assert.equal(versionFor(live), LIVE_VERSION);
  assert.equal(WEB_VERSION, LIVE_VERSION); // no address (as here): the real one
});

test('live and staging link to each other', () => {
  const s = configFor('staging.daytask-e5q.pages.dev');
  assert.equal(live.otherSite, s.site);
  assert.equal(s.otherSite, live.site);
  assert.equal(configFor(new URL(live.site).hostname), live); // each address gets its own database
  assert.equal(configFor(new URL(s.site).hostname), s);
});

test('schema.sql locks down every table and lets the signed-in user reach it', () => {
  const sql = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  const tables = [...sql.matchAll(/create table if not exists (public\.\w+)/g)].map((m) => m[1]);
  const granted = sql.match(/grant select, insert, update, delete on ([^;]+) to authenticated;/)[1].split(/,\s*/);
  assert.deepEqual(granted.sort(), tables.sort());
  for (const t of tables) assert.match(sql, new RegExp(`alter table ${t.replace('.', '\\.')}\\s+enable row level security`));
});

test('the real project comes first in config.js, where the Skylight deploy looks for it', () => {
  const src = readFileSync(new URL('../web/config.js', import.meta.url), 'utf8');
  assert.equal(src.match(/https:\/\/[a-z0-9]+\.supabase\.co/)[0], live.supabaseUrl);
});
