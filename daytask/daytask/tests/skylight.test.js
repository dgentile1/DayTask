// Skylight import: the Edge Function's reader (against a fake Skylight API) and the web importer.
// The response shapes here are what Skylight's private API is believed to return; they could not
// be checked against the real service while building (see README "Skylight").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSkylightItems, pickChores, pickListItems, parseLoginForm, pageMessage, parseChoreRef, pickDoneRefs, pushSkylightChanges, pickNotes, pickTitles, pickOpenRefs, choreNote } from '../supabase/functions/skylight/skylight.js';
import { skylightChoreRef, queueChange, queueEdit, wireChange, afterSend, tasksDoneInSkylight, tasksReopenedInSkylight, doneFingerprint, createSkylightPusher } from '../web/js/integrations/skylight/push.js';
import { runSkylightImport, skylightNote, noteFingerprint, titleFingerprint, planSkylightSync, splitSkylightNote, joinSkylightNote, syncFingerprintsToCheck } from '../web/js/integrations/skylight/importer.js';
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
function fakeSkylight({ password = 'pw', chores = [], lists = {}, cats = null, rejectHttpsRedirect = false, signInPage = null, completion = () => 200, editStatus = () => 200 } = {}) {
  const calls = [];
  let pending = null; // the authorize request waiting for a sign-in
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const h = init.headers || {};
    calls.push({ path: u.pathname, search: u.search, auth: h.Authorization, version: h['Skylight-Api-Version'], cookie: h.Cookie, method: init.method || 'GET', body: init.body, type: h['Content-Type'] });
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
    const done = u.pathname.match(/^\/api\/frames\/7\/chores\/([^/]+)\/completions$/);
    const edit = u.pathname.match(/^\/api\/frames\/7\/chores\/([^/]+)$/);
    if (edit && init.method === 'PUT') { const st = editStatus(decodeURIComponent(edit[1]), JSON.parse(init.body)); return json(st < 300 ? { data: { id: edit[1] } } : { errors: ['nope'] }, st); }
    if (done && init.method === 'PUT') { const st = completion(decodeURIComponent(done[1]), JSON.parse(init.body)); return json(st < 300 ? { data: { id: done[1] } } : { errors: ['nope'] }, st); }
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

// ---------------------------------------------------------------- check-offs back to Skylight

const LOGIN = { email: 'me@x.com', password: 'pw', today: TODAY };
const puts = (calls) => calls.filter((c) => c.method === 'PUT').map((c) => [c.path, JSON.parse(c.body)]);

test('parseChoreRef: chore id and occurrence date; composite ids split; list items refused', () => {
  assert.deepEqual(parseChoreRef('skylight:chore:42:2026-12-06'), { id: '42', date: '2026-12-06' });
  assert.deepEqual(parseChoreRef('skylight:chore:42:none'), { id: '42', date: null });
  assert.deepEqual(parseChoreRef('skylight:chore:42-2026-12-07:2026-12-07'), { id: '42', date: '2026-12-07' });
  assert.equal(parseChoreRef('skylight:list:9'), null);
  assert.equal(parseChoreRef(''), null);
});

test('pickDoneRefs: only the asked-about chores that Skylight shows as checked off', () => {
  const chores = [
    chore('a', 'Trash', '2026-11-28', '1', { status: 'complete' }),
    chore('b', 'Dog', '2026-11-28', '1', { recurring: true, status: 'complete' }),
    chore('b', 'Dog', '2026-11-29', '1', { recurring: true }),                    // next occurrence: open
    chore('c', 'Vacuum', '2026-11-28', '2', { status: 'complete' }),              // not asked about
  ];
  assert.deepEqual(pickDoneRefs(chores, ['skylight:chore:a:2026-11-28', 'skylight:chore:b:2026-11-28', 'skylight:chore:b:2026-11-29']).sort(),
    ['skylight:chore:a:2026-11-28', 'skylight:chore:b:2026-11-28']);
});

test('fetchSkylightItems: says which open DayTask chores were checked off in Skylight', async () => {
  const { fetchImpl } = fakeSkylight({ chores: [chore('a', 'Trash', '2026-11-28', '1', { status: 'complete' }), chore('d', 'Mow', '2026-11-29', '1')] });
  const got = await fetchSkylightItems({ ...LOGIN, people: ['Derrick'], lists: [], check: ['skylight:chore:a:2026-11-28', 'skylight:chore:d:2026-11-29', 'skylight:list:1'] }, fetchImpl);
  assert.deepEqual(got.done, ['skylight:chore:a:2026-11-28']);
  assert.deepEqual(got.items.map((i) => i.title), ['Mow']);
  // Still checked with no profile names set (lists only), since the tasks are already in DayTask.
  const { fetchImpl: f2 } = fakeSkylight({ chores: [chore('a', 'Trash', '2026-11-28', '1', { status: 'complete' })] });
  const got2 = await fetchSkylightItems({ ...LOGIN, people: [], lists: [], check: ['skylight:chore:a:2026-11-28'] }, f2);
  assert.deepEqual(got2.done, ['skylight:chore:a:2026-11-28']);
});

test('pushSkylightChanges: check off and back on, for just that occurrence, in one sign-in', async () => {
  const { fetchImpl, calls } = fakeSkylight();
  const { results } = await pushSkylightChanges(LOGIN, [
    { ref: 'skylight:chore:42:2026-11-28', done: true },
    { ref: 'skylight:chore:43-2026-11-30:2026-11-30', done: false },
    { ref: 'skylight:chore:44:none', done: true },
  ], fetchImpl);
  assert.deepEqual(results, [{ ref: 'skylight:chore:42:2026-11-28', ok: true }, { ref: 'skylight:chore:43-2026-11-30:2026-11-30', ok: true }, { ref: 'skylight:chore:44:none', ok: true }]);
  assert.deepEqual(puts(calls), [
    ['/api/frames/7/chores/42/completions', { status: 'complete', instance_date: '2026-11-28' }],
    ['/api/frames/7/chores/43/completions', { status: 'pending', instance_date: '2026-11-30' }],
    ['/api/frames/7/chores/44/completions', { status: 'complete' }],
  ]);
  assert.equal(calls.filter((c) => c.path === '/oauth/token').length, 1, 'signs in once for all of them');
  assert.ok(calls.filter((c) => c.method === 'PUT').every((c) => c.auth === 'Bearer AT' && c.version && c.type === 'application/json'));
});

test('pushSkylightChanges: a one-time chore that refuses a date is sent without; a repeating one never is', async () => {
  const refuseDates = (id, body) => (body.instance_date ? 422 : 200);
  const { fetchImpl, calls } = fakeSkylight({
    completion: refuseDates,
    chores: [chore('42', 'Trash', '2026-11-28', '1'), chore('50', 'Dog', '2026-11-28', '1', { recurring: true })],
  });
  const { results } = await pushSkylightChanges(LOGIN, [
    { ref: 'skylight:chore:42:2026-11-28', done: true },
    { ref: 'skylight:chore:50:2026-11-28', done: true },
  ], fetchImpl);
  assert.equal(results[0].ok, true);
  assert.equal(results[1].ok, false);
  assert.equal(results[1].retry, false);
  assert.match(results[1].error, /HTTP 422/);
  assert.deepEqual(puts(calls).map(([p, b]) => `${p} ${b.instance_date || '-'}`), [
    '/api/frames/7/chores/42/completions 2026-11-28',
    '/api/frames/7/chores/42/completions -',
    '/api/frames/7/chores/50/completions 2026-11-28',
  ], 'the repeating chore is not sent without its date (that would check off the whole series)');
});

test('pushSkylightChanges: gone, server trouble and list items each get their own answer', async () => {
  const { fetchImpl } = fakeSkylight({ completion: (id) => ({ 1: 404, 2: 503, 3: 200 })[id] });
  const { results } = await pushSkylightChanges(LOGIN, [
    { ref: 'skylight:chore:1:2026-11-28', done: true },
    { ref: 'skylight:chore:2:2026-11-28', done: true },
    { ref: 'skylight:list:9', done: true },
    { ref: 'skylight:chore:3:2026-11-28', done: true },
  ], fetchImpl);
  assert.deepEqual(results.map((r) => [r.ok, r.retry]), [[false, false], [false, true], [false, false], [true, undefined]]);
  assert.match(results[0].error, /no longer in Skylight/);
  // A wrong password fails the whole request (the app keeps the changes and tries later).
  const { fetchImpl: bad } = fakeSkylight({ password: 'other' });
  await assert.rejects(pushSkylightChanges(LOGIN, [{ ref: 'skylight:chore:1:2026-11-28', done: true }], bad), /rejected the email or password/);
});

// The app side: which tasks, the device queue, and checks coming back from Skylight.
const skyTask = (id, ref, extra = {}) => ({ id, title: id, source: 'skylight', sourceRef: ref, completedAt: null, ...extra });

test('skylightChoreRef: only Skylight chores, not list items or other tasks', () => {
  assert.equal(skylightChoreRef(skyTask('a', 'skylight:chore:1:none')), 'skylight:chore:1:none');
  assert.equal(skylightChoreRef(skyTask('b', 'skylight:list:1')), null);
  assert.equal(skylightChoreRef({ id: 'c', source: 'manual' }), null);
  assert.equal(skylightChoreRef(null), null);
});

test('queue: latest change per chore wins; results drop sent, keep retries and anything changed meanwhile', () => {
  let q = queueChange([], 'r1', true, 'a');
  q = queueChange(q, 'r2', true, 'b');
  q = queueChange(q, 'r1', false, 'c'); // Undo: replaces the check-off
  assert.deepEqual(q, [{ id: 'b', ref: 'r2', done: true }, { id: 'c', ref: 'r1', done: false }]);
  const sent = [...q];
  q = queueChange(q, 'r2', false, 'd'); // changed while sending
  const out = afterSend(q, sent, [{ ref: 'r2', ok: true }, { ref: 'r1', ok: true }]);
  assert.deepEqual(out.queue, [{ id: 'd', ref: 'r2', done: false }]);
  const out2 = afterSend(sent, sent, [{ ref: 'r2', ok: false, retry: true }, { ref: 'r1', ok: false, retry: false, error: 'gone' }]);
  assert.deepEqual(out2.queue.map((c) => c.id), ['b']);
  assert.deepEqual(out2.failed.map((f) => f.error), ['gone']);
  assert.equal(out2.retry, true);
});

test('tasksDoneInSkylight: open chores checked off there, except ones still waiting to be sent', () => {
  const tasks = [
    skyTask('a', 'skylight:chore:1:none'),
    skyTask('b', 'skylight:chore:2:none'),
    skyTask('c', 'skylight:chore:3:none', { completedAt: '2026-11-28T10:00:00Z' }),
    skyTask('d', 'skylight:chore:4:none'),
  ];
  const got = tasksDoneInSkylight(tasks, ['skylight:chore:1:none', 'skylight:chore:2:none', 'skylight:chore:3:none'], ['skylight:chore:2:none']);
  assert.deepEqual(got.map((t) => t.id), ['a']);
});

/** A pusher with a fake clock: timers run only when tick() is called. */
function testPusher({ send, online = () => true, start = [] } = {}) {
  let saved = start;
  const timers = [];
  const errors = [];
  let sentOk = 0;
  let n = 0;
  const p = createSkylightPusher({
    load: () => saved, save: (q) => { saved = q; }, send, online,
    onError: (m) => errors.push(m), onSent: () => sentOk++,
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimer: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    newId: () => `id${n++}`,
  });
  const tick = async () => { const t = timers.shift(); if (t) { t.fn(); await p.flush(); } return t?.ms; };
  return { p, tick, timers, errors, saved: () => saved, sentOk: () => sentOk };
}

test('pusher: waits a moment, so check then Undo sends one change; kept on the device until it goes', async () => {
  const sent = [];
  const t = testPusher({ send: async (changes) => { sent.push(changes); return { results: changes.map((c) => ({ ref: c.ref, ok: true })) }; } });
  t.p.change('r1', true);
  t.p.change('r1', false);
  assert.deepEqual(t.saved().map((c) => [c.ref, c.done]), [['r1', false]], 'saved on the device before sending');
  assert.equal(t.timers.length, 1);
  assert.equal(await t.tick(), 3000);
  assert.deepEqual(sent, [[{ ref: 'r1', done: false }]]);
  assert.deepEqual(t.saved(), []);
  assert.equal(t.sentOk(), 1);
});

test('pusher: offline or failing, changes stay and are retried; refused ones are reported and dropped', async () => {
  let up = false;
  let mode = 'fail';
  const t = testPusher({
    online: () => up,
    send: async (changes) => {
      if (mode === 'fail') { const e = new Error('Couldn\'t reach the Skylight function.'); e.retry = true; throw e; }
      return { results: changes.map((c) => (c.ref === 'gone' ? { ref: c.ref, ok: false, retry: false, error: 'no longer in Skylight' } : { ref: c.ref, ok: true })) };
    },
  });
  t.p.change('r1', true);
  t.p.change('gone', true);
  await t.tick(); // offline: nothing sent, retry later
  assert.equal(t.p.size(), 2);
  up = true;
  assert.equal(await t.tick(), 60000);
  assert.equal(t.p.size(), 2, 'kept after a failed send');
  assert.match(t.errors[0], /reach/);
  mode = 'ok';
  await t.tick();
  assert.deepEqual(t.p.pendingRefs(), []);
  assert.deepEqual(t.errors.slice(1), ['no longer in Skylight']);
});

test('pusher: changes left from last time are sent when the app starts', async () => {
  const sent = [];
  const t = testPusher({ start: [{ id: 'x', ref: 'r9', done: true }], send: async (c) => { sent.push(c); return { results: [{ ref: 'r9', ok: true }] }; } });
  assert.deepEqual(t.p.pendingRefs(), ['r9']);
  await t.p.flush();
  assert.deepEqual(sent, [[{ ref: 'r9', done: true }]]);
  assert.equal(t.p.size(), 0);
});

// ---------------------------------------------------------------- chore notes from Skylight

test('choreNote and pickChores: the chore\'s note (description) comes along, tidied', () => {
  assert.equal(choreNote({ description: '  Bins by the curb\r\nRecycling too  ' }), 'Bins by the curb\nRecycling too');
  assert.equal(choreNote({}), '');
  const got = pickChores([chore('a', 'Trash', '2026-11-28', '1', { description: 'Bins by the curb' }), chore('b', 'Dog', '2026-11-28', '1')], ['1'], { 1: 'Derrick' }, TODAY);
  assert.deepEqual(got.map((i) => [i.title, i.description]), [['Dog', ''], ['Trash', 'Bins by the curb']]);
});

test('fetchSkylightItems: current notes of the open chores asked about, empty ones included', async () => {
  const { fetchImpl } = fakeSkylight({ chores: [chore('a', 'Trash', '2026-11-28', '1', { description: 'Curb' }), chore('b', 'Dog', '2026-11-28', '1'), chore('c', 'Mow', '2026-11-28', '1', { description: 'x' })] });
  const got = await fetchSkylightItems({ ...LOGIN, people: ['Derrick'], lists: [], check: ['skylight:chore:a:2026-11-28', 'skylight:chore:b:2026-11-28'] }, fetchImpl);
  assert.deepEqual(got.notes, { 'skylight:chore:a:2026-11-28': 'Curb', 'skylight:chore:b:2026-11-28': '' });
  assert.deepEqual(pickNotes([], ['x']), {});
});

test('skylightNote: the Skylight note goes under the "From Skylight" line', () => {
  assert.equal(skylightNote({ kind: 'chore', person: 'Derrick', repeating: true, description: 'Bins by the curb' }), 'From Skylight (Derrick\'s chore, repeats)\n\nBins by the curb');
  assert.equal(skylightNote({ kind: 'chore', person: 'Derrick', description: '  ' }), 'From Skylight (Derrick\'s chore)');
});

test('runSkylightImport: a chore with a note remembers the note as written, for later updates', async () => {
  const log = [];
  await runSkylightImport([{ ref: 'skylight:chore:a:2026-11-28', kind: 'chore', title: 'Trash', dueDate: null, person: 'Derrick', description: 'Curb' },
    { ref: 'skylight:chore:b:2026-11-28', kind: 'chore', title: 'Dog', dueDate: null, person: 'Derrick', description: '' }], {
    existingFingerprints: async () => new Set(),
    addTask: async (t) => ({ ...t, id: `T-${t.title}` }),
    logImport: async (fp, id) => log.push([fp, id]),
  });
  assert.deepEqual(log, [
    ['skylight:chore:a:2026-11-28', 'T-Trash'],
    [noteFingerprint('T-Trash', 'From Skylight (Derrick\'s chore)\n\nCurb'), 'T-Trash'],
    [titleFingerprint('T-Trash', 'Trash'), 'T-Trash'],
    ['skylight:chore:b:2026-11-28', 'T-Dog'],
    [titleFingerprint('T-Dog', 'Dog'), 'T-Dog'],
  ]);
});


// ---------------------------------------------------------------- names and notes edited in DayTask

test('pickTitles: current names of the chores asked about', () => {
  const chores = [chore('a', 'Trash', '2026-11-28', '1'), chore('b', 'Dog', '2026-11-28', '1')];
  assert.deepEqual(pickTitles(chores, ['skylight:chore:a:2026-11-28']), { 'skylight:chore:a:2026-11-28': 'Trash' });
});

test('pushSkylightChanges: edits send only what changed; a repeating chore is edited as a whole series', async () => {
  const { fetchImpl, calls } = fakeSkylight({ chores: [chore('42', 'Trash', '2026-11-28', '1'), chore('50', 'Dog', '2026-11-28', '1', { recurring: true })] });
  const { results } = await pushSkylightChanges(LOGIN, [
    { ref: 'skylight:chore:42:2026-11-28', edit: { title: ' Take out trash ' } },
    { ref: 'skylight:chore:50-2026-11-28:2026-11-28', edit: { title: 'Feed the dog', description: 'Half a scoop\r\n' } },
    { ref: 'skylight:chore:42:2026-11-28', done: true },
  ], fetchImpl);
  assert.deepEqual(results.map((r) => r.ok), [true, true, true]);
  assert.deepEqual(puts(calls), [
    ['/api/frames/7/chores/42', { summary: 'Take out trash' }],
    ['/api/frames/7/chores/50', { summary: 'Feed the dog', description: 'Half a scoop', apply_to: 'all' }],
    ['/api/frames/7/chores/42/completions', { status: 'complete', instance_date: '2026-11-28' }],
  ]);
  assert.equal(calls.filter((c) => c.path === '/api/frames/7/chores').length, 1, 'chores looked up once');
});

test('pushSkylightChanges: edit refusals each get their own answer', async () => {
  const { fetchImpl, calls } = fakeSkylight({ chores: [chore('1', 'A', '2026-11-28', '1'), chore('2', 'B', '2026-11-28', '1')], editStatus: (id) => ({ 1: 404, 2: 500 })[id] });
  const { results } = await pushSkylightChanges(LOGIN, [
    { ref: 'skylight:chore:1:2026-11-28', edit: { title: 'x' } },
    { ref: 'skylight:chore:2:2026-11-28', edit: { title: 'y' } },
    { ref: 'skylight:chore:9:2026-11-28', edit: { title: 'z' } },   // not in Skylight
    { ref: 'skylight:chore:1:2026-11-28', edit: { title: '  ' } },  // empty name
  ], fetchImpl);
  assert.deepEqual(results.map((r) => [r.ok, r.retry]), [[false, false], [false, true], [false, false], [false, false]]);
  assert.match(results[2].error, /Couldn't find that chore/);
  assert.match(results[3].error, /needs a name/);
  assert.equal(puts(calls).length, 2, 'nothing sent for the missing chore or the empty name');
});

test('queueEdit: name and note edits fold together; check-offs for the same chore are kept separately', () => {
  let q = queueChange([], 'r1', true, 'a');
  q = queueEdit(q, 'r1', { title: 'One' }, 'b');
  q = queueEdit(q, 'r1', { description: 'Note' }, 'c');
  q = queueEdit(q, 'r1', { title: 'Two' }, 'd');
  q = queueChange(q, 'r1', false, 'e');
  assert.deepEqual(q, [{ id: 'd', ref: 'r1', edit: { title: 'Two', description: 'Note' } }, { id: 'e', ref: 'r1', done: false }]);
  assert.deepEqual(q.map(wireChange), [{ ref: 'r1', edit: { title: 'Two', description: 'Note' } }, { ref: 'r1', done: false }]);
});

test('splitSkylightNote / joinSkylightNote: the From Skylight line stays in DayTask, the rest is the chore note', () => {
  const H = 'From Skylight (Derrick\'s chore)';
  assert.deepEqual(splitSkylightNote(`${H}\n\nCurb\nRecycling`), { header: H, description: 'Curb\nRecycling' });
  assert.deepEqual(splitSkylightNote(H), { header: H, description: '' });
  assert.deepEqual(splitSkylightNote(' My own note '), { header: null, description: 'My own note' });
  assert.equal(joinSkylightNote(H, 'Curb'), `${H}\n\nCurb`);
  assert.equal(joinSkylightNote(H, ''), H);
  assert.equal(joinSkylightNote(null, 'Curb'), 'Curb');
});

test('planSkylightSync: Skylight changes come in, DayTask edits that never reached Skylight go out, waiting edits win', () => {
  const H = 'From Skylight (Derrick\'s chore)';
  const t = (id, title, note, extra = {}) => skyTask(id, `skylight:chore:${id}:none`, { title, note, ...extra });
  const tasks = [
    t('same', 'Trash', `${H}\n\nCurb`),        // in step: nothing to change (fingerprints recorded)
    t('sky', 'Trash', `${H}\n\nCurb`),         // changed in Skylight since last agreed: take theirs
    t('old', 'Dog', H),                         // imported before notes came across: fill in
    t('mine', 'Mow the lawn!', `${H}\n\nFront yard. Borrow edger`), // edited in DayTask, never sent: send
    t('wait', 'Rake', H),                       // edit waiting to go: left alone
    t('done', 'Old', H, { completedAt: '2026-11-28T09:00:00Z' }),
    t('gone', 'Gone', H),                       // Skylight said nothing about it
  ];
  const remote = {
    titles: { 'skylight:chore:same:none': 'Trash', 'skylight:chore:sky:none': 'Take out trash', 'skylight:chore:old:none': 'Dog',
      'skylight:chore:mine:none': 'Mow lawn', 'skylight:chore:wait:none': 'Rake leaves', 'skylight:chore:done:none': 'New' },
    notes: { 'skylight:chore:same:none': 'Curb', 'skylight:chore:sky:none': 'Curb and recycling', 'skylight:chore:old:none': 'One scoop',
      'skylight:chore:mine:none': 'Front yard', 'skylight:chore:wait:none': 'x' },
  };
  const written = new Set([titleFingerprint('sky', 'Trash'), noteFingerprint('sky', `${H}\n\nCurb`), titleFingerprint('same', 'Trash')]);
  const plan = planSkylightSync(tasks, remote, written, ['skylight:chore:wait:none']);
  assert.deepEqual(plan.patches, [
    { id: 'sky', patch: { title: 'Take out trash', note: `${H}\n\nCurb and recycling` } },
    { id: 'old', patch: { note: `${H}\n\nOne scoop` } },
  ]);
  assert.deepEqual(plan.pushes, [{ ref: 'skylight:chore:mine:none', edit: { title: 'Mow the lawn!', description: 'Front yard. Borrow edger' } }]);
  const logged = new Set(plan.log.map((l) => l.fingerprint));
  for (const fp of [noteFingerprint('same', `${H}\n\nCurb`), titleFingerprint('sky', 'Take out trash'), noteFingerprint('sky', `${H}\n\nCurb and recycling`),
    titleFingerprint('old', 'Dog'), noteFingerprint('old', `${H}\n\nOne scoop`), titleFingerprint('mine', 'Mow the lawn!')]) assert.ok(logged.has(fp), fp);
  assert.ok(!logged.has(titleFingerprint('same', 'Trash')), 'already recorded: not logged again');
  assert.equal(syncFingerprintsToCheck(tasks).length, 12, 'name and note fingerprints of the open Skylight tasks');
});

test('pusher: edits go out with check-offs in one send, in order', async () => {
  const sent = [];
  const t = testPusher({ send: async (changes) => { sent.push(changes); return { results: changes.map((c) => ({ ref: c.ref, ok: true })) }; } });
  t.p.change('r1', true);
  t.p.edit('r1', { title: 'New name' });
  assert.deepEqual(t.p.pendingRefs('edit'), ['r1']);
  assert.deepEqual(t.p.pendingRefs('done'), ['r1']);
  await t.tick();
  assert.deepEqual(sent, [[{ ref: 'r1', done: true }, { ref: 'r1', edit: { title: 'New name' } }]]);
  assert.equal(t.p.size(), 0);
});

// ---------------------------------------------------------------- un-checked in Skylight

test('pickOpenRefs: chores Skylight has and shows as not checked off; missing ones are not "open"', () => {
  const chores = [chore('a', 'Trash', '2026-11-28', '1'), chore('b', 'Dog', '2026-11-28', '1', { status: 'complete' })];
  assert.deepEqual(pickOpenRefs(chores, ['skylight:chore:a:2026-11-28', 'skylight:chore:b:2026-11-28', 'skylight:chore:z:2026-11-28']), ['skylight:chore:a:2026-11-28']);
});

test('tasksReopenedInSkylight: only check-offs that were in Skylight too, and none still waiting to go', () => {
  const at = '2026-11-28T10:00:00Z';
  const tasks = [
    skyTask('synced', 'skylight:chore:1:none', { completedAt: at }),   // reached Skylight: reopened
    skyTask('legacy', 'skylight:chore:2:none', { completedAt: at }),   // checked off before check-offs went to Skylight: left alone
    skyTask('waiting', 'skylight:chore:3:none', { completedAt: at }),  // check-off still waiting to go: left alone
    skyTask('again', 'skylight:chore:4:none', { completedAt: '2026-11-29T08:00:00Z' }), // checked off again since: left alone
    skyTask('open', 'skylight:chore:5:none'),                           // not checked off
  ];
  const written = new Set([doneFingerprint('synced', at), doneFingerprint('waiting', at), doneFingerprint('again', at), doneFingerprint('open', at)]);
  const refs = tasks.map((t) => t.sourceRef);
  assert.deepEqual(tasksReopenedInSkylight(tasks, refs, written, ['skylight:chore:3:none']).map((t) => t.id), ['synced']);
});

test('pusher: tells which changes reached Skylight', async () => {
  const delivered = [];
  let saved = [];
  const timers = [];
  const p = createSkylightPusher({
    load: () => saved, save: (q) => { saved = q; },
    send: async (changes) => ({ results: changes.map((c) => (c.ref === 'bad' ? { ref: c.ref, ok: false, retry: false, error: 'x' } : { ref: c.ref, ok: true })) }),
    onDelivered: (c) => delivered.push(c), onError: () => {},
    setTimer: (fn) => { timers.push(fn); return fn; }, clearTimer: () => {},
  });
  p.change('r1', true);
  p.change('bad', true);
  await p.flush();
  assert.deepEqual(delivered.map((c) => [c.ref, c.done]), [['r1', true]]);
});

test('doneFingerprint: the same moment however the database spells it', () => {
  const fp = doneFingerprint('t1', '2026-12-07T03:40:00.123Z');
  assert.equal(doneFingerprint('t1', '2026-12-07T03:40:00.123+00:00'), fp);
  assert.equal(doneFingerprint('t1', '2026-12-07T03:40:00.123456+00:00'), fp);
  assert.equal(doneFingerprint('t1', '2026-12-06T21:40:00.123-06:00'), fp);
  assert.notEqual(doneFingerprint('t1', '2026-12-07T03:40:01.123Z'), fp);
});
