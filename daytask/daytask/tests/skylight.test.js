// Skylight import: the Edge Function's reader (against a fake Skylight API) and the web importer.
// The response shapes here are what Skylight's private API is believed to return; they could not
// be checked against the real service while building (see README "Skylight").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSkylightItems, pickChores, pickListItems } from '../supabase/functions/skylight/skylight.js';
import { runSkylightImport, skylightNote } from '../web/js/integrations/skylight/importer.js';
import { normalizeSettings } from '../web/js/core/schedule.js';

const TODAY = '2026-11-28';
const chore = (id, summary, start, cat, extra = {}) => ({
  id, type: 'chore', attributes: { summary, start, status: 'pending', ...extra },
  relationships: { category: { data: { id: cat, type: 'category' } } },
});

const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

function fakeSkylight({ password = 'pw', chores = [], lists = {}, cats = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, search: u.search, auth: init.headers?.Authorization });
    if (u.pathname === '/api/sessions') {
      const b = JSON.parse(init.body);
      return b.password === password ? json({ data: { id: '42', attributes: { token: 'tok' } } }) : json({ errors: [] }, 401);
    }
    if (init.headers?.Authorization !== `Basic ${btoa('42:tok')}`) return json({}, 401);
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
    (e) => e.status === 401 && /rejected the email or password \(Skylight HTTP 401: {"errors":\[\]}\)/.test(e.message));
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
