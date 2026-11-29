// Skylight import: the Edge Function's reader (against a fake Skylight API) and the web importer.
// The response shapes here are what Skylight's private API is believed to return; they could not
// be checked against the real service while building (see README "Skylight").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSkylightItems, pickChores, pickListItems, parseLoginForm, pageMessage } from '../supabase/functions/skylight/skylight.js';
import { runSkylightImport, skylightNote } from '../web/js/integrations/skylight/importer.js';
import { normalizeSettings } from '../web/js/core/schedule.js';

const TODAY = '2026-11-28';
const chore = (id, summary, start, cat, extra = {}) => ({
  id, type: 'chore', attributes: { summary, start, status: 'pending', ...extra },
  relationships: { category: { data: { id: cat, type: 'category' } } },
});

const hdrs = (h = {}, cookies = []) => ({ get: (k) => h[k.toLowerCase()] ?? null, getSetCookie: () => cookies });
const json = (body, status = 200) => ({ ok: status < 300, status, headers: hdrs(), json: async () => body, text: async () => JSON.stringify(body) });
const html = (body, status = 200, cookies = []) => ({ ok: status < 300, status, headers: hdrs({}, cookies), text: async () => body });
const redirect = (location, cookies = []) => ({ ok: false, status: 302, headers: hdrs({ location }, cookies), text: async () => '' });

/** Fake Skylight: OAuth sign-in (authorize -> login page -> form post -> redirect with code -> token) and the data API. */
function fakeSkylight({ password = 'pw', chores = [], lists = {}, cats = null, rejectHttpsRedirect = false, signInPage = null } = {}) {
  const calls = [];
  let pending = null; // the authorize request waiting for a sign-in
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const h = init.headers || {};
    calls.push({ path: u.pathname, search: u.search, auth: h.Authorization, version: h['Skylight-Api-Version'], cookie: h.Cookie, method: init.method || 'GET' });
    if (u.pathname === '/oauth/authorize') {
      const redirectUri = u.searchParams.get('redirect_uri');
      if (rejectHttpsRedirect && redirectUri.startsWith('https:')) return html('invalid redirect_uri', 400);
      pending = { redirectUri, state: u.searchParams.get('state'), challenge: u.searchParams.get('code_challenge') };
      return redirect('/auth/session/new', ['_skylight_session=abc; path=/; HttpOnly']);
    }
    if (u.pathname === '/auth/session/new') {
      return html(`<html><body><form class="search" action="/search"><input name="q"></form>
        <form action="/auth/session" method="post" class="login">
          <input type="hidden" name="authenticity_token" value="csrf&amp;1">
          <input type='hidden' name='client_hint' value='mobile'>
          <input type="email" name="user[email]" id="email">
          <input type="password" name="user[password]">
          <input type="checkbox" name="remember" value="1">
          <input type="submit" name="commit" value="Sign in">
        </form></body></html>`);
    }
    if (u.pathname === '/auth/session' && init.method === 'POST') {
      const f = new URLSearchParams(init.body);
      if (h.Cookie !== '_skylight_session=abc' || f.get('authenticity_token') !== 'csrf&1') return html('bad csrf', 422);
      if (f.get('client_hint') !== 'mobile' || f.has('remember') || f.has('commit')) return html('bad form', 400);
      if (signInPage) return html(signInPage, 200);
      if (f.get('user[password]') !== password) return html('<div class="flash-error">Invalid email or password.</div><form><input type="password" name="p"></form>', 422);
      return redirect(`${pending.redirectUri}?code=CODE1&state=${pending.state}`);
    }
    if (u.pathname === '/oauth/token') {
      const f = new URLSearchParams(init.body);
      const challenge = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(f.get('code_verifier'))))))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const ok = f.get('code') === 'CODE1' && f.get('grant_type') === 'authorization_code' && f.get('client_id') === 'skylight-mobile'
        && f.get('redirect_uri') === pending.redirectUri && challenge === pending.challenge;
      return ok ? json({ access_token: 'AT', token_type: 'Bearer', expires_in: 86400, refresh_token: 'RT' }) : json({ error: 'invalid_grant' }, 400);
    }
    if (h.Authorization !== 'Bearer AT' && h.Authorization !== 'Bearer PASTED') return json({}, 401);
    if (!h['Skylight-Api-Version']) return json({ errors: ['This version of Skylight is no longer supported.'] }, 401);
    if (u.pathname === '/api/frames') return json({ data: [{ id: '7', attributes: { name: 'Home' } }] });
    if (u.pathname === '/api/frames/7/categories') {
      return json({ data: cats || [{ id: '1', attributes: { label: 'Derrick' } }, { id: '2', attributes: { label: 'Sam' } }] });
    }
    if (u.pathname === '/api/frames/7/chores') return json({ data: chores });
    if (u.pathname === '/api/frames/7/lists') return json({ data: Object.keys(lists).map((name, i) => ({ id: `L${i}`, attributes: { label: name } })) });
    const m = u.pathname.match(/^\/api\/frames\/7\/lists\/L(\d+)$/);
    if (m) return json({ data: { id: `L${m[1]}` }, included: Object.values(lists)[Number(m[1])] });
    return json({}, 404);
  };
  return { fetchImpl, calls };
}

test('pickChores: only mine, unfinished; overdue one-time kept; repeating collapses to the next one', () => {
  const chores = [
    chore('a', 'Take out trash', '2026-11-20', '1'),                          // overdue one-time: kept
    chore('b', 'Feed dog', '2026-11-27', '1', { recurring: true }),            // past repeat: dropped
    chore('b', 'Feed dog', '2026-11-29', '1', { recurring: true }),
    chore('b', 'Feed dog', '2026-11-28', '1', { recurring: true }),            // earliest from today: kept
    chore('c', 'Vacuum', '2026-11-28', '2'),                                   // Sam's
    chore('d', 'Mow lawn', '2026-11-30', '1', { status: 'complete' }),         // done
    { id: 'e', attributes: { summary: 'Dishes', start: '2026-12-01', status: 'pending', category_id: 1 } }, // id in attributes
  ];
  const got = pickChores(chores, ['1'], { 1: 'Derrick' }, TODAY);
  assert.deepEqual(got.map((i) => [i.title, i.dueDate, i.repeating]), [
    ['Take out trash', '2026-11-20', false],
    ['Feed dog', '2026-11-28', true],
    ['Dishes', '2026-12-01', false],
  ]);
  assert.equal(got[1].ref, 'skylight:chore:b:2026-11-28');
  assert.equal(got[0].person, 'Derrick');
});

test('pickListItems: unfinished items with a label', () => {
  const items = pickListItems('To Do', { included: [
    { id: '1', type: 'list_item', attributes: { label: 'Call plumber', status: 'pending' } },
    { id: '2', type: 'list_item', attributes: { label: 'Done thing', status: 'completed' } },
    { id: '3', type: 'list_item', attributes: { label: '  ' } },
    { id: '4', type: 'category', attributes: { label: 'not an item' } },
  ] });
  assert.deepEqual(items.map((i) => [i.ref, i.title, i.list]), [['skylight:list:1', 'Call plumber', 'To Do']]);
});

test('fetchSkylightItems: logs in, finds Derrick by name (any case), reads chores and named lists', async () => {
  const { fetchImpl, calls } = fakeSkylight({
    chores: [chore('a', 'Trash', '2026-11-28', '1'), chore('c', 'Vacuum', '2026-11-28', '2')],
    lists: { 'To Do': [{ id: '9', type: 'list_item', attributes: { label: 'Call plumber', status: 'pending' } }], Grocery: [] },
  });
  const r = await fetchSkylightItems({ email: 'e', password: 'pw', people: ['derrick'], lists: ['to do', 'Missing'], today: TODAY }, fetchImpl);
  assert.deepEqual(r.items.map((i) => i.title), ['Trash', 'Call plumber']);
  assert.deepEqual(r.people, ['Derrick']);
  assert.deepEqual(r.lists, ['To Do']);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /No Skylight list called "Missing".*To Do, Grocery/);
  const choreCall = calls.find((c) => c.path === '/api/frames/7/chores');
  assert.match(choreCall.search, /after=2026-08-30/);
  assert.match(choreCall.search, /before=2026-12-28/);
});

test('fetchSkylightItems: clear errors for a wrong password, missing secrets and an unknown profile', async () => {
  const { fetchImpl } = fakeSkylight();
  await assert.rejects(fetchSkylightItems({ email: 'e', password: 'bad', people: ['Derrick'], today: TODAY }, fetchImpl),
    (e) => e.status === 401 && e.message === 'Skylight rejected the email or password (HTTP 422 at /auth/session: Invalid email or password.).');
  await assert.rejects(fetchSkylightItems({ email: '', password: '', people: ['Derrick'], today: TODAY }, fetchImpl),
    /email and password are not set/);
  const r = await fetchSkylightItems({ email: 'e', password: 'pw', people: ['Pat'], today: TODAY }, fetchImpl);
  assert.deepEqual(r.items, []);
  assert.match(r.warnings[0], /No Skylight profile named Pat\. Profiles found: Derrick, Sam/);
});

test('runSkylightImport: adds to Home as High priority, skips ones already imported', async () => {
  const logged = new Set(['skylight:chore:old:2026-11-20']);
  const tasks = [];
  const deps = {
    existingFingerprints: async (fps) => new Set(fps.filter((f) => logged.has(f))),
    addTask: async (t) => { const saved = { ...t, id: `t${tasks.length}` }; tasks.push(saved); return saved; },
    logImport: async (fp) => { logged.add(fp); },
  };
  const items = [
    { ref: 'skylight:chore:old:2026-11-20', kind: 'chore', title: 'Old', dueDate: '2026-11-20', person: 'Derrick' },
    { ref: 'skylight:chore:a:2026-11-28', kind: 'chore', title: 'Trash', dueDate: '2026-11-28', person: 'Derrick', repeating: true },
    { ref: 'skylight:list:9', kind: 'list', title: 'Call plumber', dueDate: null, list: 'To Do' },
  ];
  const r = await runSkylightImport(items, deps);
  assert.equal(r.added.length, 2);
  assert.equal(r.skipped.length, 1);
  assert.deepEqual(tasks.map((t) => [t.title, t.context, t.priority, t.source, t.dueDate]), [
    ['Trash', 'home', 'high', 'skylight', '2026-11-28'],
    ['Call plumber', 'home', 'high', 'skylight', null],
  ]);
  assert.equal(tasks[0].note, "From Skylight (Derrick's chore, repeats)");
  assert.equal(tasks[1].note, 'From Skylight list: To Do');
  const again = await runSkylightImport(items, deps); // pressing the button again adds nothing
  assert.equal(again.added.length, 0);
  assert.equal(skylightNote({ kind: 'chore' }), 'From Skylight (chore)');
});

test('settings: Skylight list names are tidied, empty by default', () => {
  assert.deepEqual(normalizeSettings({}).skylightLists, []);
  assert.deepEqual(normalizeSettings({ skylightLists: [' To Do ', '', 'To Do', 'Grocery'] }).skylightLists, ['To Do', 'Grocery']);
  assert.deepEqual(normalizeSettings({ skylightLists: 'nope' }).skylightLists, []);
});

test('sign-in: OAuth with cookie, CSRF and PKCE; version header and Bearer token on API calls', async () => {
  const { fetchImpl, calls } = fakeSkylight({ chores: [chore('a', 'Trash', '2026-11-28', '1')] });
  const r = await fetchSkylightItems({ email: ' e ', password: 'pw', people: ['Derrick'], today: TODAY }, fetchImpl);
  assert.deepEqual(r.items.map((i) => i.title), ['Trash']);
  const auth = calls.find((c) => c.path === '/oauth/authorize');
  assert.match(auth.search, /redirect_uri=https%3A%2F%2Fourskylight\.com%2Fwelcome/);
  assert.match(auth.search, /code_challenge_method=S256/);
  assert.equal(calls.find((c) => c.path === '/auth/session').cookie, '_skylight_session=abc');
  for (const c of calls.filter((x) => x.path.startsWith('/api/'))) {
    assert.equal(c.auth, 'Bearer AT');
    assert.equal(c.version, '2026-10-15');
  }
  assert.ok(!calls.some((c) => c.path === '/api/sessions'), 'old sign-in not used');
});

test('sign-in: falls back to the app redirect when the https one is refused; a pasted token skips sign-in', async () => {
  const fb = fakeSkylight({ rejectHttpsRedirect: true, chores: [chore('a', 'Trash', '2026-11-28', '1')] });
  const r = await fetchSkylightItems({ email: 'e', password: 'pw', people: ['Derrick'], today: TODAY }, fb.fetchImpl);
  assert.equal(r.items.length, 1);
  assert.match(fb.calls.filter((c) => c.path === '/oauth/authorize')[1].search, /redirect_uri=skylight-family%3A%2F%2Fwelcome/);

  const tk = fakeSkylight({ chores: [chore('a', 'Trash', '2026-11-28', '1')] });
  const r2 = await fetchSkylightItems({ token: 'PASTED', people: ['Derrick'], today: TODAY, apiVersion: '2027-01-01' }, tk.fetchImpl);
  assert.equal(r2.items.length, 1);
  assert.ok(!tk.calls.some((c) => c.path.startsWith('/oauth') || c.path.startsWith('/auth')));
  assert.equal(tk.calls[0].version, '2027-01-01');
  await assert.rejects(fetchSkylightItems({ token: 'OLD', people: ['Derrick'], today: TODAY }, tk.fetchImpl), /rejected SKYLIGHT_TOKEN/);
});

test('sign-in: unclear failures are reported with what Skylight showed, not as a wrong password', async () => {
  const again = fakeSkylight({ signInPage: '<h1>Sign in</h1><form><input type="password" name="p"></form>' });
  await assert.rejects(fetchSkylightItems({ email: 'e', password: 'pw', people: ['Derrick'], today: TODAY }, again.fetchImpl),
    (e) => /didn't finish the sign-in \(HTTP 200 at \/auth\/session: Sign in; form fields sent: authenticity_token, client_hint, user\[email\], user\[password\]\)/.test(e.message)
      && !/rejected/.test(e.message));
  const bot = fakeSkylight({ signInPage: '<div class="g-recaptcha"></div><p>Please verify you are human</p>' });
  await assert.rejects(fetchSkylightItems({ email: 'e', password: 'pw', people: ['Derrick'], today: TODAY }, bot.fetchImpl),
    /"not a robot" check.*SKYLIGHT_TOKEN/);
});

test('parseLoginForm and pageMessage', () => {
  assert.equal(parseLoginForm('<form><input name="q"></form>'), null);
  const f = parseLoginForm('<form action="/x?a=1&amp;b=2"><input type=hidden name=t value=abc><input name="login"><input type="password" name="pw"></form>');
  assert.deepEqual(f, { action: '/x?a=1&b=2', fields: { t: 'abc' }, emailField: 'login', passwordField: 'pw' });
  assert.equal(pageMessage('<script>x()</script><p class="alert alert-danger">Bad &amp; wrong</p><p>other</p>'), 'Bad & wrong');
  assert.equal(pageMessage('<h1>Hello</h1>  <p>there</p>'), 'Hello there');
});

test('stable task ids: same user + Skylight item -> same UUID on every device; passed to addTask', async () => {
  const { skylightTaskId } = await import('../web/js/integrations/skylight/importer.js');
  const a = skylightTaskId('u1', 'skylight:chore:a:2026-11-28');
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(a, skylightTaskId('u1', 'skylight:chore:a:2026-11-28'));
  assert.notEqual(a, skylightTaskId('u2', 'skylight:chore:a:2026-11-28'));
  assert.notEqual(a, skylightTaskId('u1', 'skylight:chore:a:2026-12-05'));
  const ids = [];
  await runSkylightImport([{ ref: 'skylight:chore:a:2026-11-28', kind: 'chore', title: 'Trash' }], {
    userId: 'u1', existingFingerprints: async () => new Set(),
    addTask: async (t) => { ids.push(t.id); return t; }, logImport: async () => {},
  });
  assert.deepEqual(ids, [a]);
});

test('settings: pulling from Skylight when the app opens is on unless turned off', () => {
  assert.equal(normalizeSettings({}).skylightAutoPull, true);
  assert.equal(normalizeSettings({ skylightAutoPull: false }).skylightAutoPull, false);
  assert.equal(normalizeSettings({ skylightAutoPull: 'yes' }).skylightAutoPull, true);
});

test('Home view: Skylight tasks in their own block, in your order, overdue ones included', async () => {
  const { buildTodayView, scheduleState } = await import('../web/js/core/schedule.js');
  const st = scheduleState(new Date('2026-11-04T19:00:00-06:00'), normalizeSettings({ timezone: 'America/Chicago' })); // Wed evening
  const t = (id, extra) => ({ id, title: id, context: 'home', sortKey: 0, createdAt: '2026-10-01T12:00:00Z', subtasks: [], ...extra });
  const tasks = [
    t('chores', { sortKey: 1000 }),
    t('sky-late', { source: 'skylight', sortKey: 3000, dueDate: '2026-10-20' }), // overdue
    t('sky-today', { source: 'skylight', sortKey: 2000, dueDate: '2026-11-04' }),
    t('sky-work', { source: 'skylight', context: 'work', sortKey: 500 }),        // moved to Work: a normal task there
    t('sky-done', { source: 'skylight', sortKey: 100, completedAt: '2026-11-04T10:00:00Z', completedOn: '2026-11-04' }),
    t('old-home', { sortKey: 4000, dueDate: '2026-10-01' }),                     // carried over: pinned in the regular list
  ];
  const v = buildTodayView(tasks, st);
  assert.deepEqual(v.skylightHome.map((x) => x.id), ['sky-today', 'sky-late']); // your order; overdue not pinned first
  assert.deepEqual(v.home.map((x) => x.id), ['old-home', 'chores']);
  assert.deepEqual(v.work.map((x) => x.id), ['sky-work']);
});
