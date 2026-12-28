// Makes staging's data the same as live's, so the two can be compared side by side.
//
//   npm run staging:copy        (asks for your live and staging sign-ins; nothing is saved)
//
// One way only: live is read, never changed. Everything you have on staging is replaced.
// It signs in as you, like the app does, so row-level security applies and no secret key is needed.
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { configFor } from '../web/config.js';

/** Every table, with a column that's unique per row (to read in a steady order). A new table goes here too. */
export const TABLES = [
  { name: 'user_settings', key: 'user_id' },
  { name: 'tasks', key: 'id' },
  { name: 'time_entries', key: 'id' },
  { name: 'meeting_notes', key: 'id' },
  { name: 'import_log', key: 'fingerprint' },
];
const BATCH = 200;

async function request(site, path, { method = 'GET', headers = {}, body } = {}) {
  let res;
  try {
    res = await fetch(`${site.url}${path}`, {
      method,
      headers: {
        apikey: site.key,
        ...(site.token ? { Authorization: `Bearer ${site.token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw new Error(`Couldn't reach ${site.name} (${err.cause?.code || err.message}). Are you online, or is that Supabase project paused?`);
  }
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(`${site.name}: ${e.message || e.msg || e.error_description || `request failed (${res.status})`}`);
  }
  return res;
}

/** Sign in. The result can read, and sign out again; `writer` adds writing, for staging only. */
async function open(name, config, { email, password }) {
  const site = { name, url: config.supabaseUrl, key: config.supabaseAnonKey };
  const session = await (await request(site, '/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } })).json();
  site.token = session.access_token;
  return {
    name,
    userId: session.user.id,
    /** All your rows. Throws if the count doesn't add up, rather than copying part of a table. */
    async read({ name: table, key }) {
      const rows = [];
      for (;;) {
        const res = await request(site, `/rest/v1/${table}?select=*&order=${key}.asc&limit=1000&offset=${rows.length}`, { headers: { Prefer: 'count=exact' } });
        const page = await res.json();
        rows.push(...page);
        const total = Number(res.headers.get('content-range')?.split('/')[1]);
        if (!Number.isInteger(total)) throw new Error(`${name}: couldn't count the rows in ${table}.`);
        if (rows.length >= total || !page.length) {
          if (rows.length !== total || new Set(rows.map((r) => r[key])).size !== total) throw new Error(`${name}: ${table} changed while it was being read. Run this again.`);
          return rows;
        }
      }
    },
    /** Does this table have these columns? Throws if not. */
    checkColumns: (table, columns) => request(site, `/rest/v1/${table}?select=${columns.join(',')}&limit=1`),
    // local: only this script's own sign-in ends. Your devices stay signed in.
    close: () => request(site, '/auth/v1/logout?scope=local', { method: 'POST' }).catch(() => {}),
    site,
  };
}
const writer = ({ site, userId }) => ({
  clear: (table) => request(site, `/rest/v1/${table}?user_id=eq.${userId}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }),
  async insert(table, rows) {
    for (let i = 0; i < rows.length; i += BATCH) {
      await request(site, `/rest/v1/${table}`, { method: 'POST', headers: { Prefer: 'return=minimal' }, body: rows.slice(i, i + BATCH) });
    }
  },
});

/** Same content, whatever order the fields come in. Staging may have extra columns (a change being tried out). */
function same(a, b, top = true) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (top || keys.length === Object.keys(b).length) && keys.every((k) => k in b && same(a[k], b[k], false));
}

/**
 * @param {{ live, staging, liveLogin, stagingLogin, confirm: (counts) => Promise<boolean>, log?: (line: string) => void }} o
 *   live / staging: the two blocks in web/config.js. confirm gets [{ table, live, staging }] before anything changes.
 * @returns {Promise<boolean>} false if not confirmed
 */
export async function copyLiveToStaging({ live, staging, liveLogin, stagingLogin, confirm, log = () => {} }) {
  if (!staging?.staging || live?.staging || !live?.supabaseUrl || live.supabaseUrl === staging.supabaseUrl) {
    throw new Error('web/config.js must have two different projects, LIVE and STAGING.');
  }
  const opened = [];
  try {
    const from = await open('Live', live, liveLogin); opened.push(from);
    const to = await open('Staging', staging, stagingLogin); opened.push(to);

    // Everything that can go wrong before staging is touched, goes wrong here.
    const data = [];
    for (const table of TABLES) {
      const rows = await from.read(table);
      if (rows.length) {
        await to.checkColumns(table.name, Object.keys(rows[0])).catch((err) => {
          throw new Error(`Staging's ${table.name} table isn't ready: ${err.message}\nRun supabase/schema.sql in the staging project, then try again.`);
        });
      }
      data.push({ table, was: (await to.read(table)).length, rows: rows.map((r) => ({ ...r, user_id: to.userId })) });
    }
    if (!data.some((d) => d.rows.length)) throw new Error('Live has no data for that sign-in, so nothing was copied.');
    if (!(await confirm(data.map((d) => ({ table: d.table.name, live: d.rows.length, staging: d.was }))))) return false;

    const { clear, insert } = writer(to);
    try {
      for (const { table, rows } of data) {
        await clear(table.name);
        await insert(table.name, rows);
        log(`  ${table.name}: ${rows.length} copied`);
      }
    } catch (err) {
      throw new Error(`${err.message}\nStaging is only partly copied. Live wasn't changed. Run this again to finish.`);
    }

    for (const { table, rows } of data) {
      const now = new Map((await to.read(table)).map((r) => [r[table.key], r]));
      if (now.size !== rows.length || !rows.every((r) => same(r, now.get(r[table.key])))) {
        throw new Error(`${table.name} on staging doesn't match live. Live wasn't changed. Close staging everywhere and run this again.`);
      }
    }
    return true;
  } finally {
    await Promise.all(opened.map((s) => s.close()));
  }
}

/** Asks in the terminal. Passwords aren't shown as you type. */
export function prompter({ input = process.stdin, output = process.stdout, terminal = output.isTTY } = {}) {
  let hidden = false;
  const screen = new Writable({ write(chunk, enc, done) { if (!hidden) output.write(chunk, enc); done(); } });
  const rl = createInterface({ input, output: screen, terminal, historySize: 0 });
  return {
    rl,
    ask: async (question) => (await rl.question(question)).trim(),
    async password(question) {
      output.write(question);
      hidden = true;
      try { return await rl.question(''); } finally { hidden = false; output.write('\n'); }
    },
  };
}

async function main() {
  const live = configFor('');
  const staging = configFor('staging.');
  const { rl, ask, password } = prompter();
  let finished = false;
  rl.on('close', () => { if (!finished) { console.log('\nStopped.'); process.exit(1); } }); // Ctrl+C
  try {
    console.log('Copies your DayTask data from live to staging. Live is only read.\nClose staging everywhere first (browser, phone and desktop app).\n');
    const liveEmail = await ask('Live email: ');
    const livePassword = await password('Live password (hidden): ');
    const stagingEmail = (await ask(`Staging email (Enter for ${liveEmail}): `)) || liveEmail;
    const stagingPassword = await password('Staging password (hidden): ');
    console.log('\nReading...');
    const done = await copyLiveToStaging({
      live, staging, log: console.log,
      liveLogin: { email: liveEmail, password: livePassword },
      stagingLogin: { email: stagingEmail, password: stagingPassword },
      confirm: async (counts) => {
        console.table(Object.fromEntries(counts.map((c) => [c.table, { 'to copy from live': c.live, 'on staging now': c.staging }])));
        const yes = /^y(es)?$/i.test(await ask('Replace everything on staging with the live data? (yes/no): '));
        if (yes) console.log('Copying...');
        return yes;
      },
    });
    console.log(done ? `\nDone. Staging matches live: ${staging.site}` : '\nNothing was changed.');
  } catch (err) {
    console.error(`\n${err.message}`);
    process.exitCode = 1;
  } finally {
    finished = true;
    rl.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
