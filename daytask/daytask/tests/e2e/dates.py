"""Date boxes and dropdowns stay open while the app redraws behind them, and typing a date keeps the cursor.
Run like run.py: python dates.py (CHROMIUM=path uses another Chromium). Needs one that knows :open (133+).
"""
import json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
from playwright.sync_api import sync_playwright

WEB = os.path.join(HERE, '..', '..', 'web')
TYPES = {'js': 'text/javascript', 'css': 'text/css', 'html': 'text/html', 'svg': 'image/svg+xml', 'woff2': 'font/woff2'}
task = {'id': 'a', 'title': 'Order relay', 'note': '', 'priority': 'normal', 'context': 'work', 'completed_at': None,
        'completed_on': None, 'source': 'manual', 'source_ref': None, 'created_at': '2026-11-02T14:00:00Z', 'subtasks': [],
        'start_date': None, 'repeat': None, 'status': None, 'updated_at': 'now', 'due_date': '2026-11-20', 'sort_key': 1000}
added = []
version = 0
failed = False

def check(ok, msg):
    global failed
    print(('PASS ' if ok else 'FAIL ') + msg)
    failed = failed or not ok

def handle(raw):
    global version
    p = json.loads(raw)
    if p.get('t') == '__version': return json.dumps(version)
    if p['t'] == 'tasks' and p['action'] == 'update': task.update(p['payload']); version += 1
    if p['t'] == 'tasks' and p['action'] == 'insert':
        added.append({**task, 'repeat': None, 'start_date': None, 'due_date': None, **p['payload']}); version += 1
        return json.dumps({'data': added[-1], 'error': None})
    return json.dumps({'data': [task, *added] if p['t'] == 'tasks' and p['action'] == 'select' else [], 'error': None})

def route(r):
    path = r.request.url.split('http://app.test/')[1].split('?')[0] or 'index.html'
    if path == 'vendor/supabase.js': return r.fulfill(path=os.path.join(HERE, 'fake-supabase.js'), content_type=TYPES['js'])
    if path == 'config.js':
        return r.fulfill(body="export const DAYTASK_CONFIG={supabaseUrl:'https://fake.supabase.co',supabaseAnonKey:'x'};", content_type=TYPES['js'])
    r.fulfill(path=f'{WEB}/{path}', content_type=TYPES.get(path.rsplit('.', 1)[-1], 'application/json'))

with sync_playwright() as p:
    exe = os.environ.get('CHROMIUM')
    browser = p.chromium.launch(**({'executable_path': exe} if exe else {}))
    pg = browser.new_context(viewport={'width': 700, 'height': 900}, timezone_id='America/Chicago').new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.clock.set_fixed_time('2026-11-02T16:00:00Z')  # Mon 10:00 CST
    pg.expose_function('__db', handle)
    pg.route('**/*', route)
    pg.goto('http://app.test/index.html')
    pg.click('li.task [data-act=expand]')

    def change_elsewhere():
        """Another device edits the task; this page picks it up and redraws."""
        global version
        task['note'] += 'x'; version += 1
        pg.wait_for_timeout(1000)
    def open_picker(sel):
        b = pg.locator(sel).bounding_box()
        pg.mouse.click(b['x'] + b['width'] - 16, b['y'] + b['height'] / 2)
        pg.wait_for_timeout(300)
    def is_open(sel): return pg.evaluate("s => document.querySelector(s).matches(':open')", sel)
    def row(): return pg.locator('li.task .title-btn').first.inner_text()

    for name, sel in (('Starts', '[data-field=startDate]'), ('Due', '[data-field=dueDate]'), ('Repeats', '[data-repeat]')):
        open_picker(sel)
        check(is_open(sel), f'{name}: it opens')
        change_elsewhere()
        check(is_open(sel), f'{name}: it stays open when a change arrives from another device')
        pg.keyboard.press('Escape'); pg.locator('#band').click(position={'x': 3, 'y': 3}); pg.wait_for_timeout(300)
        title = f'Order relay {name}'
        pg.click('li.task [data-field=title]'); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.type(title)  # real keys: leaving the box saves it
        open_picker(sel)
        pg.wait_for_timeout(1000)
        check(is_open(sel) and task['title'] == title, f'{name}: opened straight from the name box, it stays open and the name is saved')
        pg.keyboard.press('Escape'); pg.locator('#band').click(position={'x': 3, 'y': 3}); pg.wait_for_timeout(300)

    open_picker('[data-field=dueDate]')
    pg.keyboard.press('ArrowRight'); pg.keyboard.press('Enter'); pg.wait_for_timeout(700)
    check(task['due_date'] == '2026-11-21' and 'Nov 21' in row(), f'a picked day is saved and shown right away: {task["due_date"]}, {row()!r}')

    pg.locator('[data-field=dueDate]').focus()
    pg.keyboard.type('12242026', delay=60); pg.wait_for_timeout(1000)
    check(pg.evaluate("document.activeElement.dataset.field") == 'dueDate' and task['due_date'] == '2026-12-24',
          f'typing a whole date keeps the cursor in the box: {task["due_date"]}')
    pg.locator('#band').click(position={'x': 3, 'y': 3}); pg.wait_for_timeout(300)
    check('Dec 24' in row(), f'the typed date shows once you leave the box: {row()!r}')

    pg.locator('[data-repeat]').focus()
    task['title'] = 'Renamed on the phone'; change_elsewhere()
    check('Renamed on the phone' in row(), f'a closed dropdown with the cursor on it doesn\'t hold back changes: {row()!r}')

    # Last: a repeating task has no dates.
    open_picker('[data-repeat]')
    pg.keyboard.press('ArrowDown'); pg.keyboard.press('Enter'); pg.wait_for_timeout(700)
    check(bool(task['repeat']) and pg.locator('[data-field=dueDate]').count() == 0,
          f'a picked repeat is saved and shown right away: {task["repeat"]}')

    # The add form's Starts, on Tasks and on the Calendar.
    start = '#add input[name=start]'
    def add(title):
        pg.fill('#add input[name=title]', title); pg.press('#add input[name=title]', 'Enter'); pg.wait_for_timeout(700)
        return next(t for t in added if t['title'] == title)
    check(pg.locator(start).is_visible() and pg.input_value(start) == '', 'Tasks: the add form has Starts, blank')
    open_picker(start); change_elsewhere()
    check(is_open(start), 'its picker stays open too')
    pg.keyboard.press('Escape')
    pg.fill(start, '2026-11-05'); pg.fill('#add input[name=due]', '2026-11-12')
    t = add('Order filters')
    check((t['start_date'], t['due_date']) == ('2026-11-05', '2026-11-12') and 'Order filters' not in pg.inner_text('#view ul.tasks')
          and '1 task starts later' in pg.inner_text('.starts-later'), f'saved, and off the list until then: {t["start_date"]}, {t["due_date"]}')
    check(pg.input_value(start) == '' and add('Call vendor')['start_date'] is None and 'Call vendor' in pg.inner_text('#view'),
          'Starts clears, so the next task goes on the list now')
    pg.fill(start, '2026-11-20')
    pg.click('.tabs [data-view=calendar]')
    check(pg.input_value(start) == '', 'a day picked on Tasks is not carried to the Calendar')
    pg.click('[data-date="2026-11-09"]')
    check(add('Draft plan')['start_date'] == '2026-11-09' and pg.input_value(start) == '2026-11-09', 'Calendar: still fills in the selected day and keeps it')
    pg.click('.tabs [data-view=today]')
    check(pg.input_value(start) == '', 'nor from the Calendar to Tasks')
    check(not errors, f'no page errors {errors}')
    browser.close()
sys.exit(1 if failed else 0)
