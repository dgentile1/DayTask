"""Skylight import: the Import page button pulls (fake) Skylight items into Home as High priority.
Harness copied from run.py. The Skylight Edge Function is faked in the page (window.__functions.skylight).
Run: cd tests/e2e && pip install playwright && playwright install chromium && python skylight.py
"""
import json, uuid, re, sys, os
HERE = os.path.dirname(os.path.abspath(__file__))
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from settings_popups import settings_aware  # Settings fields live in popups

WEB = os.path.join(HERE, '..', '..', 'web')
db = {'tasks': [], 'user_settings': [], 'import_log': [], 'time_entries': []}
pages = []

def matches(row, f):
    for flt in f:
        if flt[0] == 'eq' and str(row.get(flt[1])) != str(flt[2]): return False
        if flt[0] == 'in' and row.get(flt[1]) not in flt[2]: return False
        if flt[0] == 'gte' and (row.get(flt[1]) is None or str(row.get(flt[1])) < str(flt[2])): return False
        if flt[0] == 'not' and flt[2] == 'is' and row.get(flt[1]) is None: return False
        if flt[0] == 'or':  # PostgREST "a.op.v,b.op.v": any clause matching is enough
            def clause(c):
                col, op, val = c.split('.', 2)
                v = row.get(col)
                if op == 'is': return v is None
                if op == 'eq': return str(v) == val
                if op == 'gte': return v is not None and str(v) >= val
                return False
            if not any(clause(c) for c in flt[1].split(',')): return False
    return True

state = {'version': 0}
def pg_time(row):
    """Supabase hands times back as "...00.123+00:00", not the "...00.123Z" the app sends."""
    v = row.get('completed_at')
    if isinstance(v, str) and v.endswith('Z'): row['completed_at'] = v[:-1] + '+00:00'
    return row

def handle(raw):
    p = json.loads(raw)
    if p.get('t') == '__version': return json.dumps(state['version'])
    t = db[p['t']]; a = p['action']; changed = False
    if a == 'select':
        rows = [r for r in t if matches(r, p['f'])]
        if p['t'] == 'tasks': rows.sort(key=lambda r: r['sort_key'])
        if p['limit']: rows = rows[:p['limit']]
        out = rows
    elif a == 'insert':
        if p['t'] == 'time_entries':
            if any(r['id'] == p['payload'].get('id') for r in t):
                return json.dumps({'data': None, 'error': {'message': 'duplicate key', 'code': '23505'}})
            t.append(dict(p['payload'])); state['version'] += 1
            return json.dumps({'data': None, 'error': None})
        if any(r['id'] == p['payload'].get('id') for r in t):
            return json.dumps({'data': None, 'error': {'message': 'duplicate key', 'code': '23505'}})
        row = {'id': str(uuid.uuid4()), 'note': '', 'priority': 'normal', 'context': None, 'completed_at': None,
               'completed_on': None, 'source': 'manual', 'source_ref': None, 'created_at': '2026-11-02T14:00:00Z', 'subtasks': [], 'start_date': None, 'repeat': None, 'status': None, 'updated_at': 'now', **p['payload']}
        pg_time(row); t.append(row); out = row if p['single'] else [row]; changed = True
    elif a == 'update':
        for r in t:
            if matches(r, p['f']): pg_time(r.update(p['payload']) or r)
        out = None; changed = True
    elif a == 'upsert':
        row = {'user_id': 'u1', **p['payload']}
        key = 'fingerprint' if p['t'] == 'import_log' else 'user_id'
        t[:] = [r for r in t if r.get(key) != row.get(key)] + [row]; out = None; changed = True
    elif a == 'delete':
        t[:] = [r for r in t if not matches(r, p['f'])]; out = None; changed = True
    if changed: state['version'] += 1
    return json.dumps({'data': out, 'error': None})

def route(r):
    url = r.request.url
    if url.endswith('/vendor/supabase.js'): return r.fulfill(path=os.path.join(HERE, 'fake-supabase.js'), content_type='text/javascript')
    if url.endswith('/config.js'):
        return r.fulfill(body="export const DAYTASK_CONFIG={supabaseUrl:'https://fake.supabase.co',supabaseAnonKey:'x'};", content_type='text/javascript')
    path = url.split('http://app.test/')[1].split('?')[0] or 'index.html'
    ctype = {'js': 'text/javascript', 'css': 'text/css', 'html': 'text/html', 'svg': 'image/svg+xml', 'woff2': 'font/woff2'}.get(path.rsplit('.', 1)[-1], 'application/json')
    return r.fulfill(path=f'{WEB}/{path}', content_type=ctype)

errors = []
HOST_MOCK = """
window.__hostMsgs = [];
(() => {
  const listeners = []; let top = false;
  const send = (m) => setTimeout(() => listeners.forEach((cb) => cb({ data: m })), 0);
  window.chrome = window.chrome || {};
  window.chrome.webview = {
    addEventListener(_t, cb) { listeners.push(cb); },
    postMessage(m) {
      window.__hostMsgs.push(m);
      if (m.type === 'hello') send({ type: 'topMost', value: top });
      if (m.type === 'toggleTopMost') { top = !top; send({ type: 'topMost', value: top }); }
    },
  };
})();
"""

def open_page(browser, w, h, when, name, scheme='light', desktop_host=False, ctx=None):
    ctx = ctx or browser.new_context(viewport={'width': w, 'height': h}, timezone_id='America/Chicago', color_scheme=scheme)
    pg = settings_aware(ctx.new_page())
    pg.clock.set_fixed_time(when)
    if desktop_host: pg.add_init_script(HOST_MOCK)
    pg.on('pageerror', lambda e: errors.append(f'{name}: {e}'))
    pg.on('console', lambda m: errors.append(f'{name} console: {m.text}') if m.type == 'error' and 'ERR_FAILED' not in m.text else None)
    pg.expose_function('__db', handle)
    pg.route('**/*', route)
    pg.goto('http://app.test/index.html')
    pg.wait_for_selector('#band .day')
    pg.wait_for_timeout(300)
    return pg

def titles(pg, lst):
    return pg.eval_on_selector_all(f'ul[data-list="{lst}"] .t', 'els => els.map(e => e.textContent)')

def badge(pg, title):
    return pg.locator('li.task', has_text=title).first.locator('.title-btn .meta').inner_text()

def notifies(pg):
    return pg.evaluate("window.__hostMsgs.filter(m => m.type === 'notify')")

OVERFLOW_JS = """() => {
  const vw = document.documentElement.clientWidth;
  const bad = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width && r.right > vw + 1) bad.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} right=${Math.round(r.right)}`);
  }
  return { scroll: document.documentElement.scrollWidth, vw, bad: bad.slice(0, 6) };
}"""
def no_overflow(pg, where):
    o = pg.evaluate(OVERFLOW_JS)
    check(o['scroll'] <= o['vw'], f'no sideways scrolling ({where}): {o}')

def boxes(pg, *locs):
    """Bounding boxes once every element is on screen (waits out a sync redraw)."""
    for _ in range(20):
        bs = [l.bounding_box() for l in locs]
        if all(bs): return bs
        pg.wait_for_timeout(100)
    raise AssertionError('element never settled on screen')

def check(cond, msg):
    print(('PASS ' if cond else 'FAIL ') + msg)
    if not cond: check.failed = True
check.failed = False

def unfold(task):
    """Tasks start with subtasks folded (only High / due-soon ones show); press the x/y pill to show them all."""
    b = task.locator('.sub-toggle')
    if b.count() and b.get_attribute('aria-expanded') == 'false' and b.is_enabled():
        b.click(); task.page.wait_for_timeout(200)

def row(title):
    return [r for r in db['tasks'] if r['title'] == title][0]



SKYLIGHT_FAKE = """
window.__skylightCalls = [];
window.__skylightOk = async (body) => {
  window.__skylightCalls.push(body);
  return { data: {
    items: [
      { ref: 'skylight:chore:a:2026-11-02', kind: 'chore', title: 'Take out trash', dueDate: '2026-11-02', person: 'Derrick', repeating: true },
      { ref: 'skylight:list:9', kind: 'list', title: 'Call plumber', dueDate: null, list: 'To Do' },
    ],
    people: ['Derrick'], lists: ['To Do'], warnings: [],
  }, error: null };
};
window.__skylightFail = (status, body) => async (b) => {
  window.__skylightCalls.push(b);
  return { data: null, error: Object.assign(new Error('Edge Function returned a non-2xx status code'),
    { name: 'FunctionsHttpError', context: { status, text: async () => JSON.stringify(body) } }) };
};
window.__functions = { skylight: window.__skylightOk };
// Pull + push: pushes answer with window.__pushResult (default: every change goes through);
// pulls say the refs in window.__skyDone were checked off in Skylight.
window.__skyDone = [];
window.__pushResult = null;
window.__extraItems = [];
window.__skyNotes = {};
window.__skyTitles = {};
window.__skylightBoth = async (body) => {
  if (body.action === 'push') {
    window.__skylightCalls.push(body);
    if (!window.__pushResult) for (const c of body.changes) { // Skylight now has the edit
      if (c.edit?.title !== undefined) window.__skyTitles[c.ref] = c.edit.title;
      if (c.edit?.description !== undefined) window.__skyNotes[c.ref] = c.edit.description;
    }
    return { data: { results: body.changes.map((c) => window.__pushResult ? { ref: c.ref, ...window.__pushResult } : { ref: c.ref, ok: true }) }, error: null };
  }
  const r = await window.__skylightOk(body);
  r.data.items = [...r.data.items, ...window.__extraItems];
  r.data.done = (body.check || []).filter((ref) => window.__skyDone.includes(ref));
  r.data.open = (body.check || []).filter((ref) => (window.__skyOpen || []).includes(ref));
  r.data.notes = Object.fromEntries((body.check || []).filter((ref) => ref in window.__skyNotes).map((ref) => [ref, window.__skyNotes[ref]]));
  r.data.titles = Object.fromEntries((body.check || []).filter((ref) => ref in window.__skyTitles).map((ref) => [ref, window.__skyTitles[ref]]));
  return r;
};
"""

def open_home(pg):
    """During work hours only the list on top (Work) starts open: unfold Home to see its Skylight block."""
    t = pg.locator('[data-act="toggle-section"][data-section="home"][aria-expanded="false"]')
    if t.count(): t.first.click(); pg.wait_for_timeout(150)

def new_page(name, init=''):
    ctx = browser.new_context(viewport={'width': 400, 'height': 1000}, timezone_id='America/Chicago')
    ctx.add_init_script(SKYLIGHT_FAKE + init)
    pg = open_page(browser, 400, 1000, '2026-11-02T16:00:00Z', name, ctx=ctx)  # Mon 10:00 CST
    pg.wait_for_timeout(800)  # the automatic pull on open
    open_home(pg)
    return pg

with sync_playwright() as p:
    browser = p.chromium.launch()
    # --- opening the app pulls from Skylight on its own (switch on by default)
    pg = new_page('skylight')
    pg.wait_for_timeout(800)
    calls = pg.evaluate('window.__skylightCalls')
    check(calls == [{'people': ['Derrick'], 'lists': [], 'today': '2026-11-02', 'check': []}], f'pulled once when the app opened: {calls}')
    trash, plumber = row('Take out trash'), row('Call plumber')
    check(trash['context'] == 'home' and trash['priority'] == 'high' and trash['source'] == 'skylight' and trash['due_date'] == '2026-11-02',
          'chore added to Home, High priority, with its due date')
    check(plumber['context'] == 'home' and plumber['priority'] == 'high' and plumber['note'] == 'From Skylight list: To Do', 'list item added to Home, High')
    check('added 2 tasks to Home' in pg.inner_text('body'), 'a message says what the automatic pull added')
    check(pg.locator('li.task', has_text='Take out trash').locator('.src', has_text='Skylight').count() == 1, 'task shows a Skylight label')
    check(pg.locator('.sky-error').count() == 0, 'no red box when the pull works')
    # --- Home: Daily, then the Skylight block, then the regular Home tasks
    pg.click('#add [data-ctx="home"]'); pg.click('#add [data-daily]')
    pg.fill('#add input[name=title]', 'Take vitamins'); pg.press('#add input[name=title]', 'Enter'); pg.wait_for_timeout(300)
    pg.click('#add [data-ctx="home"]')
    pg.fill('#add input[name=title]', 'Fix porch light'); pg.press('#add input[name=title]', 'Enter'); pg.wait_for_timeout(300)
    order = pg.evaluate("""() => { const s = document.querySelector('ul[data-list="skylight-home"]')?.closest('section');
      if (!s) return null;
      return [...s.querySelectorAll('.daily-block, .sky-block, ul[data-list="home"]')].map((e) => e.className.split(' ')[0] === 'tasks' ? 'home' : e.className); }""")
    check(order == ['daily-block', 'sky-block', 'home'], f'Home: Daily, then Skylight, then regular tasks: {order}')
    sky = pg.eval_on_selector_all('ul[data-list="skylight-home"] .t', 'els => els.map(e => e.textContent)')
    reg = pg.eval_on_selector_all('ul[data-list="home"] .t', 'els => els.map(e => e.textContent)')
    check(sorted(sky) == ['Call plumber', 'Take out trash'] and reg == ['Fix porch light'], f'Skylight tasks only in their block: {sky} / {reg}')
    head = ' '.join(pg.inner_text('.sky-head').split())
    check(head == '▾ Skylight 2', f'Skylight heading with count: {head!r}')
    home_count = pg.inner_text('[data-section="home"] .count').strip()
    check(home_count == '4', f'Home count includes Daily and Skylight: {home_count!r}')
    pg.screenshot(path=os.path.join(HERE, 'skylight-block.png'), full_page=True)
    # --- the Skylight block folds up, keeps its count, and stays folded after reopening
    pg.click('[data-act="toggle-section"][data-section="skylight"]'); pg.wait_for_timeout(200)
    check(not pg.locator('ul[data-list="skylight-home"]').is_visible() and pg.locator('ul[data-list="home"]').is_visible()
          and pg.get_attribute('[data-section="skylight"]', 'aria-expanded') == 'false', 'Skylight block folds; regular Home tasks still shown')
    check(' '.join(pg.inner_text('.sky-head').split()) == '▾ Skylight 2', 'folded block keeps its count')
    pg.screenshot(path=os.path.join(HERE, 'skylight-folded.png'))
    pg.reload(); pg.wait_for_selector('#band .day'); pg.wait_for_timeout(800)
    open_home(pg)  # reopening folds Home (Work is on top); the Skylight block inside keeps its own fold
    check(pg.locator('ul[data-list="home"]').is_visible() and not pg.locator('ul[data-list="skylight-home"]').is_visible(), 'Skylight block still folded after reopening')
    pg.click('[data-act="toggle-section"][data-section="skylight"]'); pg.wait_for_timeout(200)
    check(pg.locator('ul[data-list="skylight-home"]').is_visible(), 'unfolds again')
    # --- Settings > Imports: list names and the switch
    pg.click('.tabs [data-view="settings"]'); pg.wait_for_timeout(200)
    check(pg.locator('input[name=skylightAutoPull]').is_checked(), '"Pull from Skylight when the app opens" is on by default')
    pg.fill('input[name=skylightLists]', ' To Do , ')
    pg.click('#settings-form button[type=submit]'); pg.wait_for_timeout(600)
    check(db['user_settings'][0]['settings']['skylightLists'] == ['To Do'], 'Skylight list names saved in settings')
    # --- Import > Pull from Skylight: nothing new now
    pg.click('.tabs [data-view="notes"]'); pg.click('[data-act="notes-import"]'); pg.wait_for_timeout(200)
    pg.click('[data-act="skylight-pull"]'); pg.wait_for_timeout(800)
    check(pg.evaluate('window.__skylightCalls')[-1]['lists'] == ['To Do'], 'button sends the list names')
    check(len([t for t in db['tasks'] if t['source'] == 'skylight']) == 2, 'second pull adds no duplicates')
    check('Nothing new from Skylight' in pg.inner_text('#view'), 'button says nothing new')
    # --- a deleted Skylight task comes back on the next pull; a checked-off one doesn't
    def sky_rows(title): return [t for t in db['tasks'] if t['title'] == title]
    def task_li(title): return pg.locator('li.task', has_text=title).first
    def pull():
        pg.click('.tabs [data-view="notes"]'); pg.click('[data-act="notes-import"]'); pg.wait_for_timeout(150)
        pg.click('[data-act="skylight-pull"]'); pg.wait_for_timeout(900)
        pg.click('.tabs [data-view="today"]'); pg.wait_for_timeout(200)
    pg.click('.tabs [data-view="today"]'); pg.wait_for_timeout(200)
    task_li('Take out trash').locator('[data-act="expand"]').click(); pg.wait_for_timeout(150)
    task_li('Take out trash').locator('[data-act="delete"]').click(); pg.wait_for_timeout(600)
    check(sky_rows('Take out trash') == [], 'Skylight task deleted')
    pull()
    back = sky_rows('Take out trash')
    check(len(back) == 1 and back[0]['source'] == 'skylight' and back[0]['context'] == 'home' and back[0]['priority'] == 'high',
          'deleted Skylight task is pulled back in')
    check(task_li('Take out trash').count() == 1, 'and shows in the Skylight block again')
    task_li('Call plumber').locator('[data-act="done"]').click(); pg.wait_for_timeout(600)
    pull()
    plumber_rows = sky_rows('Call plumber')
    check(len(plumber_rows) == 1 and plumber_rows[0]['completed_at'], 'checked-off Skylight task is not pulled back')
    # --- delete then Undo, then pull: still just one copy
    task_li('Take out trash').locator('[data-act="expand"]').click(); pg.wait_for_timeout(150)
    task_li('Take out trash').locator('[data-act="delete"]').click(); pg.wait_for_timeout(400)
    pg.click('#toast button'); pg.wait_for_timeout(600)
    check(len(sky_rows('Take out trash')) == 1, 'Undo restores the deleted task')
    pull()
    check(len(sky_rows('Take out trash')) == 1, 'a pull after Undo adds no duplicate')
    pg.click('.tabs [data-view="notes"]'); pg.click('[data-act="notes-import"]'); pg.wait_for_timeout(150)
    # --- a failed pull: red box above the due-soon list on Tasks, closable
    pg.evaluate("window.__functions.skylight = window.__skylightFail(401, { error: 'Skylight rejected the email or password.' })")
    pg.click('[data-act="skylight-pull"]'); pg.wait_for_timeout(800)
    check('Skylight: Skylight rejected the email or password. (HTTP 401)' in pg.inner_text('#view'), 'error shown on the Import page')
    pg.click('.tabs [data-view="today"]'); pg.wait_for_timeout(200)
    box = pg.locator('#view > .sky-error')
    check(box.count() == 1 and 'Skylight rejected the email or password.' in box.inner_text(), 'red box on Tasks with the error')
    first = pg.evaluate("document.querySelector('#view').firstElementChild.className")
    check(first.startswith('sky-error'), f'red box is first, above the due-soon list: {first}')
    check(pg.evaluate("getComputedStyle(document.querySelector('.sky-error')).borderTopColor") == 'rgb(180, 35, 24)', 'red border')
    pg.screenshot(path=os.path.join(HERE, 'skylight-error.png'))
    pg.click('[data-act="skylight-error-close"]'); pg.wait_for_timeout(150)
    check(pg.locator('.sky-error').count() == 0, '× closes the red box')
    # --- the next working pull clears it too
    pg.evaluate("window.__functions.skylight = window.__skylightFail(404, { code: 'NOT_FOUND', message: 'Requested function was not found' })")
    pg.click('.tabs [data-view="notes"]'); pg.click('[data-act="notes-import"]'); pg.wait_for_timeout(150)
    pg.click('[data-act="skylight-pull"]'); pg.wait_for_timeout(600)
    check('Requested function was not found (HTTP 404). Is the function deployed with the name skylight?' in pg.inner_text('#view'), 'Supabase error shown with a hint')
    pg.evaluate("window.__functions.skylight = window.__skylightOk")
    pg.click('[data-act="skylight-pull"]'); pg.wait_for_timeout(600)
    pg.click('.tabs [data-view="today"]'); pg.wait_for_timeout(150)
    check(pg.locator('.sky-error').count() == 0, 'a working pull clears the red box')
    no_overflow(pg, 'after Skylight import')

    # --- check-offs go back to Skylight (chores only), un-checks too, after a short pause
    TRASH = 'skylight:chore:a:2026-11-02'
    pg.evaluate("window.__functions.skylight = window.__skylightBoth; window.__skylightCalls = []")
    def pushes(): return [c for c in pg.evaluate('window.__skylightCalls') if c and c.get('action') == 'push']
    open_home(pg)
    task_li('Take out trash').locator('[data-act="done"]').click(); pg.wait_for_timeout(1000)
    check(pushes() == [], 'nothing sent straight away (a moment to Undo)')
    pg.wait_for_timeout(2800)
    check(pushes() == [{'action': 'push', 'changes': [{'ref': TRASH, 'done': True}], 'today': '2026-11-02'}], f'check-off sent to Skylight: {pushes()}')
    check(pg.evaluate("localStorage.getItem('daytask.skylightPush.v1')") == '[]', 'nothing left waiting on the device')
    open_home(pg)
    task_li('Take out trash').locator('[data-act="done"]').click(); pg.wait_for_timeout(3800)
    check(pushes()[-1]['changes'] == [{'ref': TRASH, 'done': False}], 'un-checking sends it back to not done')
    n = len(pushes())
    open_home(pg)
    task_li('Take out trash').locator('[data-act="done"]').click(); pg.wait_for_timeout(300)
    pg.click('#toast button'); pg.wait_for_timeout(3800)
    check(len(pushes()) == n + 1 and pushes()[-1]['changes'] == [{'ref': TRASH, 'done': False}], f'check then Undo: one change, not done: {pushes()[n:]}')
    n = len(pushes())
    pg.click('#add [data-ctx="home"]')
    pg.fill('#add input[name=title]', 'Water plants'); pg.press('#add input[name=title]', 'Enter'); pg.wait_for_timeout(300)
    open_home(pg)
    task_li('Water plants').locator('[data-act="done"]').click(); pg.wait_for_timeout(3800)
    check(len(pushes()) == n, 'a task not from Skylight sends nothing')
    # --- checked off in Skylight: the next pull checks it off here, without sending it back
    pg.evaluate(f"window.__skyDone = ['{TRASH}']")
    n = len(pushes())
    pull()
    pulls = [c for c in pg.evaluate('window.__skylightCalls') if c and c.get('action') != 'push']
    check(TRASH in pulls[-1]['check'], f'the pull asks about open Skylight chores: {pulls[-1]}')
    check('skylight:list:9' not in pulls[-1]['check'], 'list items are not asked about')
    check(sky_rows('Take out trash')[0]['completed_at'], 'chore checked off in Skylight is checked off in DayTask')
    check('checked off 1 done in Skylight' in pg.inner_text('body'), 'a message says so')
    pg.wait_for_timeout(3500)
    check(len(pushes()) == n, 'and it is not sent back to Skylight')
    # --- un-checked in Skylight: the next pull reopens it (its check-off had come from Skylight)
    pg.evaluate(f"window.__skyDone = []; window.__skyOpen = ['{TRASH}']")
    n = len(pushes())
    pull()
    pulls = [c for c in pg.evaluate('window.__skylightCalls') if c and c.get('action') != 'push']
    check(TRASH in pulls[-1]['check'], f'the pull also asks about checked-off Skylight chores: {pulls[-1]["check"]}')
    check(not sky_rows('Take out trash')[0]['completed_at'], 'chore un-checked in Skylight is reopened in DayTask')
    check('reopened 1 un-checked in Skylight' in pg.inner_text('body'), 'a message says so')
    pg.wait_for_timeout(3500)
    check(len(pushes()) == n, 'and it is not sent back to Skylight')
    # a check-off that went to Skylight from DayTask can be undone there too
    open_home(pg)
    task_li('Take out trash').locator('[data-act="done"]').click(); pg.wait_for_timeout(3800)
    check(pushes()[-1]['changes'] == [{'ref': TRASH, 'done': True}], 'checked off here, sent to Skylight')
    pg.reload(); pg.wait_for_selector('#band .day'); pg.wait_for_timeout(1000)  # reopen the app: tasks now come from the database
    pg.evaluate(f"window.__functions.skylight = window.__skylightBoth; window.__skyOpen = ['{TRASH}']")
    pull()
    check(not sky_rows('Take out trash')[0]['completed_at'], 'un-checked in Skylight after reopening the app: reopened here')
    # a chore checked off in DayTask whose check-off never reached Skylight is left alone
    plumber_done = sky_rows('Call plumber')[0]['completed_at']
    pg.evaluate("window.__skyOpen = ['skylight:list:9']")
    pull()
    check(sky_rows('Call plumber')[0]['completed_at'] == plumber_done, 'list items are never reopened')
    pg.evaluate("window.__skyOpen = []")
    # --- a check-off Skylight refuses: red box naming the task
    pg.evaluate("window.__skyDone = []")
    open_home(pg)
    task_li('Take out trash').locator('[data-act="done"]').click(); pg.wait_for_timeout(3800)  # back to not done
    pg.evaluate("window.__pushResult = { ok: false, retry: false, error: 'That chore is no longer in Skylight (HTTP 404).' }")
    open_home(pg)
    task_li('Take out trash').locator('[data-act="done"]').click(); pg.wait_for_timeout(3800)
    box = pg.locator('#view > .sky-error')
    check(box.count() == 1 and 'Skylight check-off failed.' in box.inner_text() and '“Take out trash”: That chore is no longer in Skylight' in box.inner_text(),
          f'red box names the task and why: {box.all_inner_texts()}')
    pg.screenshot(path=os.path.join(HERE, 'skylight-push-error.png'))
    pg.click('[data-act="skylight-error-close"][data-kind="push"]'); pg.wait_for_timeout(150)
    check(pg.locator('.sky-error').count() == 0, '× closes it')
    pg.evaluate("window.__pushResult = null; window.__functions.skylight = window.__skylightOk")

    # --- chore notes from Skylight: into the DayTask note under the From Skylight line, kept up to date unless edited
    MOW = 'skylight:chore:m:2026-11-02'
    H = "From Skylight (Derrick's chore)"
    pg.evaluate(f"""window.__functions.skylight = window.__skylightBoth;
      window.__extraItems = [{{ ref: '{MOW}', kind: 'chore', title: 'Mow lawn', dueDate: '2026-11-02', person: 'Derrick', repeating: false, description: 'Front yard only' }}]""")
    pull()
    check(sky_rows('Mow lawn')[0]['note'] == H + '\n\nFront yard only', f"new chore's note has the Skylight note: {sky_rows('Mow lawn')[0]['note']!r}")
    open_home(pg)
    task_li('Mow lawn').locator('[data-act="expand"]').click(); pg.wait_for_timeout(150)
    check('Front yard only' in task_li('Mow lawn').locator('textarea[data-field="note"]').input_value(), 'shown in the task editor')
    task_li('Mow lawn').locator('[data-act="expand"]').click(); pg.wait_for_timeout(150)
    pg.evaluate(f"window.__skyNotes = {{ '{MOW}': 'Front and back yard' }}")
    pull()
    check(sky_rows('Mow lawn')[0]['note'] == H + '\n\nFront and back yard', f"changed in Skylight: updated here: {sky_rows('Mow lawn')[0]['note']!r}")
    # --- edits in DayTask go to Skylight: the note under the From Skylight line, and the name
    def edit_field(title, field, value):
        open_home(pg)
        task_li(title).locator('[data-act="expand"]').click(); pg.wait_for_timeout(150)
        el = task_li(title).locator(f'[data-field="{field}"]')
        el.fill(value); el.press('Tab'); pg.wait_for_timeout(300)
        li = pg.locator(f'li.task[data-id="{sky_rows(value if field == "title" else title)[0]["id"]}"]')
        li.locator('[data-act="expand"]').click(); pg.wait_for_timeout(150)
    n = len(pushes())
    edit_field('Mow lawn', 'note', H + "\n\nFront and back yard. Borrow the neighbour's edger.")
    pg.wait_for_timeout(3800)
    check(pushes()[n:] == [{'action': 'push', 'changes': [{'ref': MOW, 'edit': {'description': "Front and back yard. Borrow the neighbour's edger."}}], 'today': '2026-11-02'}],
          f'note edit sent to Skylight, without the From Skylight line: {pushes()[n:]}')
    n = len(pushes())
    edit_field('Mow lawn', 'title', 'Mow the lawn')
    pg.wait_for_timeout(3800)
    check(pushes()[n:] and pushes()[n:][-1]['changes'] == [{'ref': MOW, 'edit': {'title': 'Mow the lawn'}}], f'rename sent to Skylight: {pushes()[n:]}')
    pull()
    check(sky_rows('Mow the lawn')[0]['note'].endswith("edger.") and len(pushes()) == n + 1, 'a pull right after: nothing changes, nothing sent back')
    # --- changed in Skylight afterwards: the latest change wins, name and note come in
    pg.evaluate(f"window.__skyNotes['{MOW}'] = 'Back yard only'; window.__skyTitles['{MOW}'] = 'Mow back lawn'")
    pull()
    r = sky_rows('Mow back lawn')
    check(len(r) == 1 and r[0]['note'] == H + '\n\nBack yard only', f'name and note changed in Skylight come into DayTask: {r}')
    check('updated 1 name or note changed in Skylight' in pg.inner_text('body'), 'a message says so')
    check(len(pushes()) == n + 1, 'and they are not sent back')
    # --- an edit still waiting to go wins over Skylight
    open_home(pg)
    task_li('Mow back lawn').locator('[data-act="expand"]').click(); pg.wait_for_timeout(150)
    el = task_li('Mow back lawn').locator('[data-field="note"]')
    el.fill(H + '\n\nWhole yard'); el.press('Tab'); pg.wait_for_timeout(200)
    task_li('Mow back lawn').locator('[data-act="expand"]').click(); pg.wait_for_timeout(100)
    pg.evaluate(f"window.__skyNotes['{MOW}'] = 'Skip this week'")
    pull()  # within the 3-second pause: the edit hasn't gone yet
    check(sky_rows('Mow back lawn')[0]['note'] == H + '\n\nWhole yard', f"waiting DayTask edit wins: {sky_rows('Mow back lawn')[0]['note']!r}")
    pg.wait_for_timeout(3800)
    check(pg.evaluate(f"window.__skyNotes['{MOW}']") == 'Whole yard', 'then it reaches Skylight')
    pg.evaluate("window.__extraItems = []; window.__skyNotes = {}; window.__skyTitles = {}; window.__functions.skylight = window.__skylightOk")

    # --- Enter in a Status box saves it and leaves the box (task editor and subtasks)
    st = new_page('status-enter')
    st.click('#add [data-ctx="home"]')
    st.fill('#add input[name=title]', 'Call the bank'); st.press('#add input[name=title]', 'Enter'); st.wait_for_timeout(300)
    open_home(st)
    li = st.locator('li.task', has_text='Call the bank').first
    li.locator('[data-act="expand"]').click(); st.wait_for_timeout(150)
    li.locator('[data-act="status-toggle"]').click(); st.wait_for_timeout(200)
    box = st.locator('li.task', has_text='Call the bank').first.locator('input[data-field="status"]')
    box.type('On hold'); box.press('Enter'); st.wait_for_timeout(400)
    task = [t for t in db['tasks'] if t['title'] == 'Call the bank'][0]
    check(task['status'] == 'On hold', f"typed status saved on Enter: {task['status']}")
    check(not st.evaluate("!!document.activeElement?.matches('[data-status-input]')"), 'and the cursor left the Status box')
    check(st.locator('#status-menu:visible').count() == 0, 'the list is put away')
    box = st.locator('li.task', has_text='Call the bank').first.locator('input[data-field="status"]')
    box.fill(''); box.press('ArrowDown'); box.press('ArrowDown'); box.press('Enter'); st.wait_for_timeout(400)
    task = [t for t in db['tasks'] if t['title'] == 'Call the bank'][0]
    check(task['status'] and task['status'] != 'On hold', f"picked from the list with the arrows and Enter: {task['status']}")
    check(not st.evaluate("!!document.activeElement?.matches('[data-status-input]')"), 'and the cursor left the box')
    # subtask Status box
    st.locator('li.task', has_text='Call the bank').first.locator('[data-sub-new]').fill('Find account number')
    st.locator('li.task', has_text='Call the bank').first.locator('[data-sub-new]').press('Enter'); st.wait_for_timeout(300)
    st.locator('li.task', has_text='Call the bank').first.locator('[data-act="sub-status-toggle"]').first.click(); st.wait_for_timeout(200)
    sub = st.locator('li.task', has_text='Call the bank').first.locator('input[data-sub-status]').first
    sub.type('Waiting'); sub.press('Enter'); st.wait_for_timeout(400)
    task = [t for t in db['tasks'] if t['title'] == 'Call the bank'][0]
    check([x.get('status') for x in task['subtasks']] == ['Waiting'], f"subtask status saved on Enter: {task['subtasks']}")
    check(not st.evaluate("!!document.activeElement?.matches('[data-status-input]')"), 'and the cursor left the subtask Status box')

    # --- each time the app opens, only the list on top (Work at 10:00) is open, even after unfolding Home
    fold = new_page('skylight-fold')  # new_page unfolds Home, like a person would
    def home_open(): return fold.get_attribute('[data-act="toggle-section"][data-section="home"]', 'aria-expanded')
    check(home_open() == 'true', 'Home unfolded by hand')
    fold.reload(); fold.wait_for_selector('#band .day'); fold.wait_for_timeout(1000)
    check(home_open() == 'false', 'reopening the app folds Home again (Work is on top)')
    check(fold.get_attribute('[data-act="toggle-section"][data-section="work"]', 'aria-expanded') == 'true', 'and Work is open')

    # --- a failing automatic pull on open shows the red box without being asked
    bad = new_page('skylight-bad', "window.__functions.skylight = window.__skylightFail(401, { error: 'Skylight rejected the email or password.' });")
    bad.wait_for_timeout(800)
    check(bad.locator('#view > .sky-error').count() == 1, 'failed pull on open: red box on Tasks')
    # --- switch off: opening the app doesn't pull
    bad.click('.tabs [data-view="settings"]'); bad.wait_for_timeout(200)
    bad.locator('input[name=skylightAutoPull]').uncheck()
    bad.click('#settings-form button[type=submit]'); bad.wait_for_timeout(600)
    check(db['user_settings'][0]['settings']['skylightAutoPull'] is False, 'switch off saved')
    off = new_page('skylight-off')
    off.wait_for_timeout(800)
    check(off.evaluate('window.__skylightCalls') == [], 'switch off: no pull when the app opens')
    browser.close()

print('\n'.join(errors) if errors else 'no page errors')
sys.exit(1 if check.failed else 0)
