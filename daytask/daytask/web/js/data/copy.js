// Makes staging's data the same as live's, so the two can be compared side by side. Used by Go to staging
// (js/staging.js) and by scripts/copy-live-to-staging.js.
//
// One way only: live is read, never changed. Everything on staging is replaced. It works as the signed-in
// user, like the rest of the app, so row-level security applies.

/** Every table, with a column that's unique per row (to read in a steady order). A new table goes here too. */
export const TABLES = [
  { name: 'user_settings', key: 'user_id' },
  { name: 'tasks', key: 'id' },
  { name: 'time_entries', key: 'id' },
  { name: 'meeting_notes', key: 'id' },
  { name: 'checklists', key: 'id' },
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
    throw Object.assign(new Error(`${site.name}: ${e.message || e.msg || e.error_description || `request failed (${res.status})`}`), { status: res.status, site: site.name });
  }
  return res;
}

/**
 * One project, signed in to.
 * @param config   LIVE or STAGING in web/config.js
 * @param session  { access_token, user: { id } }
 */
export const siteFor = (config, session) => ({
  name: config.staging ? 'Staging' : 'Live', staging: !!config.staging,
  url: config.supabaseUrl, key: config.supabaseAnonKey, token: session.access_token, userId: session.user.id,
});
export async function signIn(config, { email, password }) {
  const site = siteFor(config, { user: {} });
  return siteFor(config, await (await request(site, '/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } })).json());
}
/** local: only this sign-in ends. Your devices stay signed in. */
export const signOut = (site) => request(site, '/auth/v1/logout?scope=local', { method: 'POST' }).catch(() => {});

/** All your rows. Throws if the count doesn't add up, rather than copying part of a table. */
async function read(site, { name: table, key }) {
  const rows = [];
  for (;;) {
    const res = await request(site, `/rest/v1/${table}?select=*&order=${key}.asc&limit=1000&offset=${rows.length}`, { headers: { Prefer: 'count=exact' } });
    const page = await res.json();
    rows.push(...page);
    const total = Number(res.headers.get('content-range')?.split('/')[1]);
    if (!Number.isInteger(total)) throw new Error(`${site.name}: couldn't count the rows in ${table}.`);
    if (rows.length >= total || !page.length) {
      if (rows.length !== total || new Set(rows.map((r) => r[key])).size !== total) throw new Error(`${site.name}: ${table} changed while it was being read. Try again.`);
      return rows;
    }
  }
}
/** Replace all your rows in one of staging's tables. */
async function replace(site, table, rows) {
  if (!site.staging) throw new Error('Only staging can be written to.');
  await request(site, `/rest/v1/${table}?user_id=eq.${site.userId}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  for (let i = 0; i < rows.length; i += BATCH) {
    await request(site, `/rest/v1/${table}`, { method: 'POST', headers: { Prefer: 'return=minimal' }, body: rows.slice(i, i + BATCH) });
  }
}

/** Same content, whatever order the fields come in. Staging may have extra columns (a change being tried out). */
function same(a, b, top = true) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (top || keys.length === Object.keys(b).length) && keys.every((k) => k in b && same(a[k], b[k], false));
}

/**
 * @param {{ from, to, confirm?: (counts) => Promise<boolean>, onProgress?: (p) => void }} o
 *   from / to: live and staging (siteFor or signIn). confirm gets [{ table, live, staging }] before anything
 *   changes. onProgress gets { step: 'reading' | 'copying' | 'checking', table, rows? }.
 * @returns {Promise<boolean>} false if not confirmed
 */
export async function copyData({ from, to, confirm = async () => true, onProgress = () => {} }) {
  if (!to.staging || from.staging || !from.url || from.url === to.url) throw new Error('web/config.js must have two different projects, LIVE and STAGING.');

  // Everything that can go wrong before staging is touched, goes wrong here.
  const data = [];
  for (const table of TABLES) {
    onProgress({ step: 'reading', table: table.name });
    const rows = await read(from, table);
    if (rows.length) {
      await request(to, `/rest/v1/${table.name}?select=${Object.keys(rows[0]).join(',')}&limit=1`).catch((err) => {
        if (err.status !== 400 && err.status !== 404) throw err;
        throw new Error(`Staging's ${table.name} table isn't ready: ${err.message}\nRun supabase/schema.sql in the staging project, then try again.`);
      });
    }
    data.push({ table, was: (await read(to, table)).length, rows: rows.map((r) => ({ ...r, user_id: to.userId })) });
  }
  if (!data.some((d) => d.rows.length)) throw new Error('Live has no data for that sign-in, so nothing was copied.');
  if (!(await confirm(data.map((d) => ({ table: d.table.name, live: d.rows.length, staging: d.was }))))) return false;

  try {
    for (const { table, rows } of data) {
      onProgress({ step: 'copying', table: table.name, rows: rows.length });
      await replace(to, table.name, rows);
    }
  } catch (err) {
    throw new Error(`${err.message}\nStaging is only partly copied. Live wasn't changed. Copy again to finish.`);
  }

  for (const { table, rows } of data) {
    onProgress({ step: 'checking', table: table.name });
    const now = new Map((await read(to, table)).map((r) => [r[table.key], r]));
    if (now.size !== rows.length || !rows.every((r) => same(r, now.get(r[table.key])))) {
      throw new Error(`${table.name} on staging doesn't match live. Live wasn't changed. Close staging everywhere and copy again.`);
    }
  }
  return true;
}
