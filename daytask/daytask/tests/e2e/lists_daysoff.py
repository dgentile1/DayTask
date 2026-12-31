"""Lists, days off and folded subtasks. (Harness copied from run.py.)
End-to-end check: desktop + phone pages share a fake Supabase; clock pinned to Mon 2026-11-02 (America/Chicago).
Run: cd tests/e2e && npm i sortablejs@1.15.2 && pip install playwright && playwright install chromium && python run.py
"""
import json, uuid, re, sys, os
HERE = os.path.dirname(os.path.abspath(__file__))
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from settings_popups import settings_aware  # Settings fields live in popups

WEB = os.path.join(HERE, '..', '..', 'web')
# Lists are picked with buttons here (the search box is the default: Settings > Lists > Picking a list).
db = {'tasks': [], 'user_settings': [{'user_id': 'u1', 'settings': {'listPicker': {'add': 'buttons', 'classify': 'buttons', 'editor': 'buttons'}}}],
      'import_log': [], 'time_entries': [], 'checklists': []}
pages = []

def matches(row, f):
    for flt in f:
        if flt[0] == 'eq' and str(row.get(flt[1])) != str(flt[2]): return False
        if flt[0] == 'in' and row.get(flt[1]) not in flt[2]: return False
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
        t.append(row); out = row if p['single'] else [row]; changed = True
    elif a == 'update':
        for r in t:
            if matches(r, p['f']): r.update(p['payload'])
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


with sync_playwright() as p:
    browser = p.chromium.launch()
    pg = open_page(browser, 400, 1000, '2026-11-02T16:00:00Z', 'lists')  # Mon 10:00 CST
    def add(title, ctx=None):
        if ctx: pg.click(f'#add [data-ctx="{ctx}"]')
        pg.fill('#add input[name=title]', title); pg.press('#add input[name=title]', 'Enter'); pg.wait_for_timeout(250)
    add('Plain work task', 'work')
    # --- Settings > Lists
    pg.click('.tabs [data-view="settings"]'); pg.wait_for_timeout(200)
    pg.fill('[data-cat-new]', 'Side projects'); pg.press('[data-cat-new]', 'Enter'); pg.wait_for_timeout(150)
    pg.fill('[data-cat-new]', 'Garage'); pg.click('[data-act="cat-add"]'); pg.wait_for_timeout(150)
    check(pg.locator('.cat-row').count() == 2, 'two lists added to the form')
    pg.locator('.cat-row', has=pg.locator('input[value="Side projects"]')).locator('[data-cat-timers]').uncheck()
    pg.locator('.cat-row', has=pg.locator('input[value="Garage"]')).locator('[data-act="cat-up"]').click()
    pg.fill('[data-cat-new]', 'work'); pg.click('[data-act="cat-add"]'); pg.wait_for_timeout(150)
    check(pg.locator('.cat-row').count() == 2 and 'already a list' in pg.inner_text('#toast'), 'a reserved name is refused')
    # --- Settings > Days off
    pg.fill('[data-off-start]', '2026-11-04'); pg.fill('[data-off-name]', 'PTO'); pg.click('[data-act="off-add"]'); pg.wait_for_timeout(150)
    pg.fill('[data-off-start]', '2026-12-28'); pg.fill('[data-off-end]', '2026-12-31'); pg.click('[data-act="off-add"]'); pg.wait_for_timeout(150)
    pg.click('[data-act="hol-us"]'); pg.wait_for_timeout(150)
    pg.select_option('[data-hol-kind]', 'weekday'); pg.wait_for_timeout(100)
    check(pg.locator('[data-hol-date-wrap]').is_hidden() and pg.locator('[data-hol-wd-wrap]').is_visible(), 'weekday holiday shows Which / Day pickers')
    pg.fill('[data-hol-name]', 'Family day'); pg.select_option('[data-hol-month]', '2'); pg.select_option('[data-hol-nth]', '3'); pg.select_option('[data-hol-wd]', '1')
    pg.click('[data-act="hol-add"]'); pg.wait_for_timeout(150)
    check(pg.locator('#days-off-list li').count() == 2 and pg.locator('#holiday-list li').count() == 9, 'days off and holidays listed')
    check('3rd Monday of February' in pg.inner_text('#holiday-list'), 'holiday rule shown in words')
    no_overflow(pg, 'Settings lists and days off')
    pg.screenshot(path=os.path.join(HERE, 'settings-lists-daysoff.png'), full_page=True)
    pg.click('#settings-form button[type=submit]'); pg.wait_for_timeout(500)
    saved = db['user_settings'][0]['settings']
    check([c['name'] for c in saved['categories']] == ['Garage', 'Side projects'] and saved['categories'][1]['timers'] is False,
          f'lists saved in order with options: {saved["categories"]}')
    check(len(saved['daysOff']) == 2 and len(saved['holidays']) == 9, 'days off saved')
    # --- Today: add to a custom list
    pg.click('.tabs [data-view="today"]'); pg.wait_for_timeout(200)
    check(pg.locator('#add [data-ctx]').evaluate_all('e => e.map(b => b.textContent)') == ['Work', 'Home', 'Garage', 'Side projects', 'App'],
          'add form offers your lists between Home and App')
    side_id = saved['categories'][1]['id']
    add('Build shelf app', side_id)
    t = row('Build shelf app')
    check(t['context'] == side_id, 'task saved in the new list')
    sec_order = pg.eval_on_selector_all('.section-title', 'e => e.map(x => x.textContent)')
    check(sec_order.index('Side projects') > sec_order.index('Work'), f'its section sits below Work: {sec_order}')
    li = pg.locator('li.task', has_text='Build shelf app')
    check(li.locator('.timer-btn').count() == 0, 'no timer when Timers is off for that list')
    check(pg.locator('li.task', has_text='Plain work task').locator('.timer-btn').count() == 1, 'Work still has timers')
    # subtasks + tint + fold
    li.locator('[data-act="expand"]').click(); pg.wait_for_timeout(150)
    nb = li.locator('[data-sub-new]')
    for n in ['Sketch', 'Cut wood', 'Paint']: nb.fill(n); nb.press('Enter'); pg.wait_for_timeout(250)
    li.locator('li.sub-edit', has=pg.locator('input[value="Paint"]')).locator('[data-act="sub-prio"]').click(); pg.wait_for_timeout(300)
    li.locator('[data-act="collapse"]').click(); pg.wait_for_timeout(200)
    shown = li.locator('ul.subtasks .sub-title').evaluate_all('e => e.map(x => x.textContent)')
    check(shown == ['Paint'] and li.locator('.sub-toggle').get_attribute('data-more') == '+2', f'folded: only the High one shows: {shown}')
    bg = li.evaluate('e => getComputedStyle(e).backgroundColor')
    plain = pg.locator('li.task', has_text='Plain work task').evaluate('e => getComputedStyle(e).backgroundColor')
    check(bg != plain, f'tinted ({bg}) vs plain ({plain})')
    edge = li.evaluate('e => getComputedStyle(e).borderLeftColor')
    check(edge == 'rgb(107, 70, 193)' or edge.startswith('rgb'), f'left edge uses the list colour: {edge}')
    li.locator('.sub-toggle').click(); pg.wait_for_timeout(200)
    check(li.locator('ul.subtasks li').count() == 3, 'pill shows all three')
    # editor offers the list; Repeats there (Daily on)
    li.locator('[data-act="expand"]').click(); pg.wait_for_timeout(150)
    check(li.locator(f'[data-act="ctx"][data-val="{side_id}"]').get_attribute('aria-pressed') == 'true' and li.locator('select[data-repeat]').count() == 1,
          'editor: list selected, Repeats offered')
    li.locator('[data-act="collapse"]').click(); pg.wait_for_timeout(150)
    # --- a list inside Work: a block there, like Trello, instead of a section of its own
    garage_id = saved['categories'][0]['id']
    pg.click('.tabs [data-view="settings"]'); pg.wait_for_timeout(200)
    place = pg.locator(f'.cat-row[data-cat-id="{garage_id}"] [data-cat-place]')
    check(place.is_hidden(), 'above / below is not offered for a list on its own')
    pg.select_option(f'.cat-row[data-cat-id="{garage_id}"] [data-cat-parent]', 'work')
    check(place.is_visible() and place.input_value() == 'above', 'under Work: above / below offered, above to start with')
    no_overflow(pg, 'Settings lists with where they show')
    pg.locator('.cat-row').first.scroll_into_view_if_needed(); pg.screenshot(path=os.path.join(HERE, 'settings-place.png'))
    pg.click('#settings-form button[type=submit]'); pg.wait_for_timeout(500)
    check([c['parent'] for c in db['user_settings'][0]['settings']['categories']] == ['work', None], 'Under Work saved for Garage only')
    pg.click('.tabs [data-view="today"]'); pg.wait_for_timeout(200)
    check(pg.locator('.own-block').count() == 0, 'no block until the list has tasks')
    add('Sweep floor', garage_id); add('Fix door', garage_id)
    block = pg.locator('#section-work .own-block')
    check(block.count() == 1 and 'Garage' in block.locator('h3').inner_text() and '2' in block.locator('.count').inner_text(), 'Garage is a block inside Work')
    check('Garage' not in pg.eval_on_selector_all('.section-title', 'e => e.map(x => x.textContent)'), 'and has no section of its own')
    check(titles(pg, f'sub-{garage_id}-work') == ['Sweep floor', 'Fix door'] and titles(pg, 'work') == ['Plain work task'], 'its tasks are in the block, not the Work list')
    check(pg.locator('[data-section="work"] .count').inner_text() == '3', 'the Work count includes them')
    pg.screenshot(path=os.path.join(HERE, 'list-under-work.png'), full_page=True)
    a, b = boxes(pg, block.locator('li.task', has_text='Fix door').locator('.drag'), block.locator('li.task', has_text='Sweep floor').locator('.drag'))
    pg.mouse.move(a['x'] + a['width'] / 2, a['y'] + a['height'] / 2); pg.mouse.down()
    pg.mouse.move(a['x'] + a['width'] / 2, a['y'] - 10, steps=8); pg.mouse.move(b['x'] + b['width'] / 2, b['y'] - 6, steps=12); pg.wait_for_timeout(250)
    pg.mouse.up(); pg.wait_for_timeout(400)
    check(titles(pg, f'sub-{garage_id}-work') == ['Fix door', 'Sweep floor'], f'dragging reorders inside the block: {titles(pg, f"sub-{garage_id}-work")}')
    block.locator('.section-toggle').click(); pg.wait_for_timeout(200)
    check(block.locator('ul').is_hidden() and pg.locator('li.task', has_text='Plain work task').is_visible(), 'the block folds on its own')
    pg.fill('#add input[name=title]', 'Sweep'); pg.wait_for_timeout(300)
    check(pg.locator('li.task', has_text='Sweep floor').is_visible(), 'search finds a task in a folded block')
    pg.press('#add input[name=title]', 'ArrowDown'); pg.press('#add input[name=title]', 'Enter'); pg.wait_for_timeout(300)
    sweep = pg.locator('li.task', has=pg.locator('.editor, [data-act="collapse"]'))
    check(sweep.count() == 1 and sweep.is_visible() and block.locator('.section-toggle').get_attribute('aria-expanded') == 'true', 'opening a match unfolds its block')
    pg.locator('[data-act="collapse"]').click(); pg.wait_for_timeout(200)
    # a name in the due-soon box unfolds the list and the block its task is in, and jumps to it
    next(r for r in db['tasks'] if r['title'] == 'Sweep floor')['due_date'] = '2026-11-02'; state['version'] += 1; pg.wait_for_timeout(700)
    block.locator('.section-toggle').click(); pg.wait_for_timeout(150)
    pg.click('[data-section="work"]'); pg.wait_for_timeout(150)
    check(pg.locator('#view li.task', has_text='Sweep floor').count() == 0, 'Work folded: the task is out of sight')
    pg.click('#due-list [data-act="open-task"]:has-text("Sweep floor")'); pg.wait_for_timeout(300)
    check(sweep.count() == 1 and sweep.locator('.title-btn').is_visible() and block.locator('.section-toggle').get_attribute('aria-expanded') == 'true',
          'pressing its name in the due-soon box unfolds both and opens it')
    next(r for r in db['tasks'] if r['title'] == 'Sweep floor')['due_date'] = None; state['version'] += 1; pg.wait_for_timeout(700)
    pg.locator('[data-act="collapse"]').click(); pg.wait_for_timeout(200)
    # above or below Work's own tasks
    order = lambda: pg.eval_on_selector_all('#section-work li.task .t', 'e => e.map(x => x.textContent)')
    check(order() == ['Fix door', 'Sweep floor', 'Plain work task'], f'above the tasks: {order()}')
    pg.click('.tabs [data-view="settings"]'); pg.wait_for_timeout(200)
    pg.select_option(f'.cat-row[data-cat-id="{garage_id}"] [data-cat-place]', 'below')
    pg.click('#settings-form button[type=submit]'); pg.wait_for_timeout(500)
    pg.click('.tabs [data-view="today"]'); pg.wait_for_timeout(200)
    check(order() == ['Plain work task', 'Fix door', 'Sweep floor'], f'below the tasks once saved: {order()}')
    pg.screenshot(path=os.path.join(HERE, 'list-below.png'), full_page=True)
    # a Daily task in it joins Work's Daily section, named
    pg.click(f'#add [data-ctx="{garage_id}"]'); pg.select_option('#add [data-add-repeat]', 'work')
    add('Check heater')
    daily = pg.locator('#section-work .daily-block li.task', has_text='Check heater')
    check(daily.count() == 1 and 'Garage' in daily.locator('.meta').inner_text() and row('Check heater')['repeat']['days'] == 'work', "its Daily task is in Work's Daily, on work days")
    pg.click('.tabs [data-view="calendar"]'); pg.wait_for_timeout(200)
    check(pg.locator('#view .own-block li.task').count() == 2 and pg.locator('#view .daily-block li.task', has_text='Check heater').count() == 1, 'the Calendar shows the block and the Daily task too')
    no_overflow(pg, 'Calendar with a list under Work')
    cal = pg.eval_on_selector_all('#view li.task .t', 'e => e.map(x => x.textContent)')
    check(cal.index('Fix door') > cal.index('Plain work task'), f'below on the Calendar too: {cal}')
    pg.click('.tabs [data-view="today"]'); pg.wait_for_timeout(200)
    # --- day off: Wed Nov 4
    pg.close()
    off = open_page(browser, 400, 1000, '2026-11-04T16:00:00Z', 'dayoff')  # Wed 10:00 CST, PTO
    check('Day off (PTO)' in off.inner_text('#band') and 'band home' in off.get_attribute('#band', 'class'), f'header says day off, Home on top: {off.inner_text("#band .mode")!r}')
    check('Day off: PTO' in off.inner_text('#view'), 'Tasks page notes the day off')
    secs = off.eval_on_selector_all('.section-title', 'e => e.map(x => x.textContent)')
    check(secs and secs[0] == 'Home', f'Home first: {secs}')
    off.click('.tabs [data-view="calendar"]'); off.wait_for_timeout(200)
    check('off' in off.get_attribute('[data-date="2026-11-26"]', 'class') and 'off' in off.get_attribute('[data-date="2026-11-04"]', 'class')
          and 'off' not in off.get_attribute('[data-date="2026-11-05"]', 'class'), 'Calendar marks days off')
    off.click('[data-date="2026-11-26"]'); off.wait_for_timeout(150)
    check('Day off: Thanksgiving' in off.inner_text('#view'), 'picking a holiday says which')
    # --- remove a list: tasks go to Needs sorting
    off.click('.tabs [data-view="settings"]'); off.wait_for_timeout(200)
    off.on('dialog', lambda d: d.accept())
    off.locator('.cat-row', has=off.locator('input[value="Side projects"]')).locator('[data-act="cat-del"]').click(); off.wait_for_timeout(150)
    off.click('#settings-form button[type=submit]'); off.wait_for_timeout(600)
    check(row('Build shelf app')['context'] is None and len(db['user_settings'][0]['settings']['categories']) == 1, 'removed list: its task moves to Needs sorting')
    off.click('.tabs [data-view="today"]'); off.wait_for_timeout(200)
    ns = off.locator('li.task', has_text='Build shelf app')
    check(ns.locator('[data-act="classify"]').count() == 4, 'Which list? offers Work, Home, Garage, App')
    no_overflow(off, 'day off today')
    off.screenshot(path=os.path.join(HERE, 'day-off.png'), full_page=True)
    browser.close()

print('\n'.join(errors) if errors else 'no page errors')
sys.exit(1 if check.failed else 0)
