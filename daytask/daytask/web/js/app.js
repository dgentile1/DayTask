import * as store from './data/store.js'; // sign-in and live updates
import * as sync from './data/sync.js';   // all task/settings reads and writes (offline-first)
import {
  normalizeSettings, scheduleState, buildTodayView, listSiblings, dueStatus, dueSoonItems, dueSoonGroups, tasksForDay, dailyForDay, carryInfo, dragGroup, isAppTask, contextLabel, extendWorkDay, endWorkDayNow, extensionKeepsWorkOnTop, applyWorkHoursChange, workComesBack, collapsedAfterFlip,
  initialSortKey, sortKeyBetween, renormalizeKeys, bySortKey, resolveTimeZone, MAX_STATUS_LIST,
  subtasksToShow, allContexts, topLists, rootList, listHasTimers, listHasDaily, findCategory, newCategoryId, nextCategoryColor, MAX_CATEGORIES, MAX_CATEGORY_NAME,
  dayOffInfo, isWorkDate, holidayRule, holidayDate, US_HOLIDAYS,
  MAX_TIME_CARDS,
} from './core/schedule.js';
import { addDays, monthGrid, formatDay, formatClock } from './core/dates.js';
import {
  addSubtask, setSubtaskDone, setSubtaskArchived, archiveDoneSubtasks, renameSubtask, removeSubtask, reorderSubtasks, subtaskProgress, updateSubtask, nextDueSubtask, taskAsSubtasks, mergeNotes, sortSubtasks, subtaskGroup, cleanStatus, statusSuggestions, statusMenuGroups, COMMON_STATUSES, MAX_STATUS_LENGTH,
} from './core/subtasks.js';
import { runGranolaImport } from './integrations/granola/importer.js';
import { parseMcpMeetings, planGranolaSave, latestGranolaUpdate, shownSummary, editToStore, filterNotes, categoryCounts, groupNotesByDay, attendeesLine, reorderCategories, moveCategory, MAX_CATEGORIES as MAX_NOTE_CATEGORIES, MAX_CATEGORY_LENGTH as MAX_NOTE_CATEGORY_LENGTH, normalizeNoteCategories } from './integrations/granola/notes.js';
import { renderMarkdown } from './core/markdown.js';
import { GranolaMcp, registerClient, startDeviceSignIn, waitForApproval, refreshSignIn, revokeSignIn, runGranolaSync, granolaLoginStore, withGranolaLock } from './integrations/granola/mcp.js';
import { runSkylightImport, planSkylightSync, syncFingerprintsToCheck, titleFingerprint, noteFingerprint, splitSkylightNote } from './integrations/skylight/importer.js';
import { createSkylightPusher, skylightChoreRef, tasksDoneInSkylight, tasksReopenedInSkylight, doneFingerprint } from './integrations/skylight/push.js';
import { parseTrelloCardUrl, trelloCardUrl, fillFromCard, cardDaySeconds, formatHm, claudeTimePrompt, cardChoices, ACTIVE_BOARD, ACTIVE_LISTS } from './integrations/trello/trello.js';
import { host } from './host.js';
import { askGoToStaging } from './staging.js';
import { WEB_VERSION } from './version.js';
import { applyTheme, applyCachedTheme, activeTheme, onThemeChange } from './theme.js';
import {
  REPEAT_CHOICES, isDaily, isEveryDay, dailyDoneToday, dailyShowsToday, dailySubtasks, describeRepeat, newRepeat, nextRepeatDay, repeatMissedSince,
} from './core/daily.js';
import {
  startTimer, stopTimer, applyChanges, runningEntry, runningEntries, dayTotals, taskDaySeconds, setDayTotal, autoStopAt, timeKey, entryKey,
  formatDuration, parseDuration, weekDays,
} from './core/timer.js';
import { COLOR_KEYS, COLOR_LABELS, DEFAULT_COLORS } from './core/colors.js';
import { searchTerms, searchTasks, highlightParts } from './core/search.js';
import * as ck from './core/checklists.js';

// ---------------------------------------------------------------- state
const state = {
  settings: normalizeSettings({}),
  sched: null,
  tasks: [],
  view: 'today',
  expandedId: null,
  online: false,
  entries: [],         // time entries (last 9 weeks + anything running)
  timeWeek: null,      // Monday of the week shown on the Time tab
  timeEdit: null,      // { day, taskId } being edited on the Time tab
  timeAddDay: null,    // day with the "Add time" row open
  sync: sync.status(),
  topMost: false,
  desktopWidth: null,   // { value, min, max, default } from the desktop shell; null on phone/browser
  shellVersion: null,   // desktop shell build, e.g. "1.1.0 (abc1234)"; null on phone/browser
  cal: { year: 0, month0: 0, selected: null },
  addCtx: null,
  addPrio: 'normal',
  addRepeat: null,      // how the task being added repeats (core/daily.js), or null
  importDraft: { text: '', title: '', date: '' },
  importResult: null,
  importFrom: null,     // the notes that result came from, for Add anyway
  granolaWindow: null,  // the window on Notes: 'manual' (paste notes) or 'note' (a note's action items)
  importBusy: false,
  // Meeting notes (Notes tab)
  notes: [],            // every note's details, removed ones included (data/store.js loadNotes)
  notesLoaded: false,
  notesError: null,
  noteOpen: null,       // id of the note being read
  noteText: {},         // id -> { summary, privateNotes } | { loading } | { error }
  notesFilter: 'all',   // 'all' | 'none' | category id
  notesQuery: '',
  notesTextMatches: null, // Set of ids whose text matched the search on the server
  catEditing: false,
  notesPaneOpen: false, // phone: the folded categories pane is open
  noteEdit: null,       // { id, text, start } while a note's enhanced notes are being edited
  noteShowOriginal: false, // an edited note is showing Granola's version
  // Granola sync: through the desktop shell, or (phone, browser) from this page with its own sign-in.
  // signIn: the page's sign-in in progress { stage: 'starting'|'code'|'checking'|'error', userCode, url, verifyUri, error }.
  // manage: the page's "Granola account" panel is open.
  granola: { connected: false, plan: null, email: null, syncing: false, done: 0, total: 0, added: 0, lastSync: null, error: null, limited: false, signIn: null, manage: false },
  // Checklists tab (lists you keep and reuse). null: can't be used, and checklistsError says why.
  checklists: null,
  checklistsError: null, // 'setup': the database doesn't have what they need yet
  checklistLabel: null,  // id of the label being shown; null is the page with all of them
  checklistLabelEdit: false, // renaming or deleting that label
  checklistLabelNew: '',     // name being typed for a new label
  checklistPaneOpen: false,  // phone: the checklists are unfolded under the box that finds them
  checklistOpen: null,   // id of the one being looked at
  checklistEdit: false,  // renaming, reordering and deleting in it
  checklistDraft: '',    // half-typed new item or new checklist: a redraw keeps it
  checklistUnder: null,  // id of the item whose "add under it" box is open
  checklistUnderDraft: '',
  checklistQty: '',      // the quantities beside those two boxes
  checklistUnderQty: '',
  checklistHidden: false, // its Hidden section is open
  checklistItem: null,   // id of the item being changed where it is: its name, quantity
  skylightBusy: false,
  skylightResult: null, // { added, skipped, warnings, people, lists } from the last Skylight pull
  skylightError: null,  // last Skylight pull's error, shown in a red box above the due-soon list until closed
  skylightPushError: null, // last failed check-off in Skylight, shown the same way
};
let dragging = false;
let pointerHeld = false; // finger/mouse down on a drag handle: don't redraw the list under it
let settingsDirty = false;   // unsaved edits on the Settings screen: don't redraw it under the user
let focusAfterRender = null;
const subDrafts = {};
const statusOpen = new Set(); // 'task:<id>' / 'sub:<id>:<subId>' — Status toggled on, nothing typed yet
const showTaskStatus = (t) => !!t.status || statusOpen.has(`task:${t.id}`);
const showSubStatus = (t, s) => !!s.status || statusOpen.has(`sub:${t.id}:${s.id}`); // half-typed "Add a subtask" title/date per task, so a sync redraw can't wipe them // selector to refocus after a re-render (rapid subtask entry)

const archivedOpen = new Set(); // task ids showing their archived subtasks in the editor

// Tasks whose subtasks are all showing. Every task starts folded each time the app opens:
// only High priority and due-soon/overdue subtasks show until you press its x/y pill.
// Kept in memory only, so closing and reopening the app folds everything again.
const subsOpen = new Set();
try { localStorage.removeItem('daytask.foldedSubtasks'); } catch { /* the old per-device fold list isn't used any more */ }
// Which Today sections (work / home / app) are collapsed, and the mode they were last set for. Per device.
// Each time the app opens they're reset (see foldListsOnOpen), and again whenever Work and Home swap.
// Where a task's subtask pill (1/4 ▸) sits in its row. Per device, so a phone and a desktop can differ.
// 'end': end of the row; 'after': right after the name; 'before': before the name; 'aligned': before
// the name, with a blank space on tasks without subtasks so every name starts in the same place.
const SUB_PLACE_KEY = 'daytask.subTogglePlace';
const SUB_PLACES = ['end', 'after', 'before', 'aligned'];
function subTogglePlace() {
  try { const v = localStorage.getItem(SUB_PLACE_KEY); return SUB_PLACES.includes(v) ? v : 'end'; } catch { return 'end'; }
}
function setSubTogglePlace(v) {
  if (!SUB_PLACES.includes(v)) return;
  try { localStorage.setItem(SUB_PLACE_KEY, v); } catch { /* storage unavailable */ }
}
// Where the quantity box sits on a checklist item's line. Per device. 'right': lined up on the right;
// 'after': right after the item's name.
const QTY_PLACE_KEY = 'daytask.checklistQtyPlace';
const QTY_PLACES = ['right', 'after'];
function checklistQtyPlace() {
  try { const v = localStorage.getItem(QTY_PLACE_KEY); return QTY_PLACES.includes(v) ? v : 'right'; } catch { return 'right'; }
}
function setChecklistQtyPlace(v) {
  if (!QTY_PLACES.includes(v)) return;
  try { localStorage.setItem(QTY_PLACE_KEY, v); } catch { /* storage unavailable */ }
}
// The tabs along the top: which show, and in what order. Per device. Tasks is always first and
// Settings always last; the others can be hidden or moved. A hidden tab's page still opens from
// links that lead there (a date opens Calendar); only its tab goes.
const TABS_KEY = 'daytask.tabs';
const OPTIONAL_TABS = ['calendar', 'checklists', 'time', 'notes', 'import'];
function tabPrefs() {
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem(TABS_KEY)) || {}; } catch { /* storage unavailable */ }
  const order = (Array.isArray(raw.order) ? raw.order : []).filter((v, i, a) => OPTIONAL_TABS.includes(v) && a.indexOf(v) === i);
  for (const v of OPTIONAL_TABS) if (!order.includes(v)) order.push(v); // new or missing tabs show, at the end
  const hidden = new Set((Array.isArray(raw.hidden) ? raw.hidden : []).filter((v) => OPTIONAL_TABS.includes(v)));
  return { order, hidden };
}
function saveTabPrefs(order, hidden) {
  try { localStorage.setItem(TABS_KEY, JSON.stringify({ order, hidden: [...hidden] })); } catch { /* storage unavailable */ }
}
/** Put the tabs in the chosen order and hide the ones turned off. */
function applyTabs() {
  const nav = document.querySelector('.tabs');
  if (!nav) return;
  const { order, hidden } = tabPrefs();
  const btn = (v) => nav.querySelector(`[data-view="${v}"]`);
  for (const v of ['today', ...order, 'settings']) { const b = btn(v); if (b) nav.append(b); }
  for (const v of OPTIONAL_TABS) { const b = btn(v); if (b) b.hidden = hidden.has(v); }
}
const SECTIONS_KEY = 'daytask.collapsedSections';
const COLLAPSIBLE = ['work', 'home', 'app', 'skylight', 'trello']; // 'skylight' / 'trello': the blocks inside Home / Work
const isCollapsibleKey = (k) => COLLAPSIBLE.includes(k) || /^(sub-)?c-[a-z0-9]{4,16}$/.test(k); // plus your own lists ('sub-c-...': as a block inside Work or Home)
const sectionState = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(SECTIONS_KEY) || '{}');
    return { collapsed: new Set((raw.collapsed || []).filter(isCollapsibleKey)), mode: raw.mode || null };
  } catch { return { collapsed: new Set(), mode: null }; }
})();
function saveSections() {
  try { localStorage.setItem(SECTIONS_KEY, JSON.stringify({ collapsed: [...sectionState.collapsed], mode: sectionState.mode })); } catch { /* storage unavailable */ }
}
function setSectionCollapsed(key, isCollapsed) {
  if (isCollapsed) sectionState.collapsed.add(key); else sectionState.collapsed.delete(key);
  saveSections();
}
/** Each time the app opens: the list on top opens and every other list folds, as on a swap. */
function foldListsOnOpen() {
  const mode = state.sched?.mode;
  if (!mode) return;
  sectionState.collapsed = collapsedAfterFlip(sectionState.collapsed, null, mode, topLists(cats()));
  sectionState.mode = mode;
  saveSections();
}

/** When Work or Home goes on top, open that list and fold all the others. */
function syncSectionsToMode() {
  const mode = state.sched?.mode;
  if (!mode || mode === sectionState.mode) return;
  sectionState.collapsed = collapsedAfterFlip(sectionState.collapsed, sectionState.mode, mode, topLists(cats()));
  sectionState.mode = mode;
  saveSections();
}
let renderPending = false;
let unsubscribe = null;

const $ = (sel, root = document) => root.querySelector(sel);
const cats = () => state.settings.categories;                       // your own lists (Settings > Lists)
const ctxName = (c) => contextLabel(c, cats());                    // a list's name (user-typed for your own lists: escape it)
const rootCtx = (c) => rootList(c, cats());                        // Work or Home for a list inside it, else the list itself
const knownCtx = (c) => allContexts(cats()).includes(c);           // false for a list deleted on another device
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const find = (id) => state.tasks.find((t) => t.id === id);

// Search as you type in Add a task (wireAddSearch). terms: the words typed (none: not searching);
// hits: task id -> how it matched (core/search.js), worked out again on every render.
const addSearch = { query: '', terms: [], hits: new Map(), activeId: null, savedScroll: null, timer: 0 };
const searching = () => addSearch.terms.length > 0;
/** Escaped text, with the words being searched for marked. */
const hl = (s) => (searching()
  ? highlightParts(s, addSearch.terms).map((p) => (p.hit ? `<mark>${esc(p.text)}</mark>` : esc(p.text))).join('')
  : esc(s));

// ---------------------------------------------------------------- toast
let toastTimer;
function toast(msg, action) {
  const el = $('#toast');
  el.innerHTML = esc(msg) + (action ? ` <button type="button">${esc(action.label)}</button>` : '');
  if (action) el.querySelector('button').onclick = () => { el.classList.remove('show'); action.run(); };
  // A popover sits in the browser's top layer, so the message shows in front of an open popup too.
  if (typeof el.showPopover === 'function') {
    try { if (el.matches(':popover-open')) el.hidePopover(); el.showPopover(); } catch { /* not supported */ }
  }
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), action ? 6000 : 3500);
}
async function guarded(fn) {
  try { await fn(); } catch (err) {
    console.error(err);
    toast(`Couldn't save: ${err.message}. Reloading your list.`);
    await reload().catch(() => {});
  }
}

// ---------------------------------------------------------------- data flow
// Every change is saved on this device at once and sent to Supabase when there's a
// connection (data/sync.js). A refresh that overlaps a send is discarded and retried,
// so it can't paint older server data over a change that's just been made.
const db = sync;
let userId = null;
let loadedOnce = false;
let skylight = null; // check-offs waiting to go to Skylight (see integrations/skylight/push.js)
const SKYLIGHT_PUSH_KEY = 'daytask.skylightPush.v1';

async function reload() {
  if (loadedOnce && sync.isSending()) { scheduleReload(); return; }
  const seq = sync.writeSeq();
  const today = scheduleState(new Date(), state.settings).today;
  const loaded = await sync.loadAll(today);
  if (sync.isSending() || seq !== sync.writeSeq()) {
    scheduleReload();
    // Opening with changes still to send always lands here. What was loaded includes them, so show it.
    if (loadedOnce) return;
  }
  const settings = normalizeSettings(loaded.settings);
  const tasks = loaded.tasks;
  state.entries = loaded.entries || [];
  state.checklists = loaded.checklists && [...loaded.checklists].sort(ck.bySortKey);
  state.checklistsError = loaded.checklistsError;
  const prevSettings = loadedOnce ? state.settings : null;
  loadedOnce = true;
  state.settings = settings;
  if (!bannerStartApplied) { dueBannerOpen = settings.dueBannerStart !== 'hidden'; bannerStartApplied = true; }
  if (!(state.view === 'settings' && settingsDirty)) applyTheme(state.settings);
  state.sched = scheduleState(new Date(), state.settings);
  state.tasks = tasks;
  await applySchedule();
  render();
  // Hours pushed out on another device after this one switched to Home: ask.
  if (prevSettings) askIfWorkComesBack(prevSettings, settings);
}

/** Recompute the clock state (work or home mode) and send the daily due-date reminder. */
async function applySchedule() {
  const prevMode = state.sched?.mode;
  state.sched = scheduleState(new Date(), state.settings);
  // The list picked in Add a task stays until the app opens again or work hours switch Work/Home.
  if (prevMode && prevMode !== state.sched.mode) state.addCtx = state.sched.mode;
  syncSectionsToMode();
  maybeSendDailyReminder();
  maybeAutoStopTimer();
}

// ---------------------------------------------------------------- due-date reminders
// Nothing here is saved: every time the app is opened the banner starts open and the
// desktop notification is shown again. Within one run, Hide stays hidden until Show.
let dueBannerOpen = true;
let bannerStartApplied = false; // the "open or hidden when the app opens" setting is applied once per launch
let notifiedOn = null; // date of the last Windows notification in this run of the app

function dueLabel(t) {
  const st = dueStatus(t, state.sched.today, state.settings.dueSoonDays);
  const n = Math.abs(st.days ?? 0);
  switch (st.level) {
    case 'overdue': return { cls: 'due-overdue', text: `Overdue by ${n} day${n === 1 ? '' : 's'}` };
    case 'today': return { cls: 'due-today', text: 'Due today' };
    case 'soon': return { cls: 'due-soon', text: n === 1 ? 'Due tomorrow' : `Due in ${n} days` };
    case 'later': return { cls: 'due-later', text: `Due ${formatDay(t.dueDate)}` };
    default: return null;
  }
}

/**
 * Desktop only. One Windows notification each time the app is opened, never otherwise:
 * not when the window is restored from minimized, not on a new day while it stays open,
 * and not when tasks are added or edited.
 */
function maybeSendDailyReminder() {
  if (!host.available || !state.sched || notifiedOn !== null) return;
  const { today } = state.sched;
  notifiedOn = today;
  const list = dueSoonItems(state.tasks, today, state.settings.dueSoonDays);
  if (!list.length) return;
  // Same grouping and order as the lists on Tasks (Work first during work hours), each line naming its list.
  const groups = dueSoonGroups(list, state.sched.mode, cats());
  const lines = groups.flatMap((g) => g.items.map((i) => ({ g, i }))).slice(0, 4).map(({ g, i }) =>
    `${ctxName(g.key)}: ${i.priority === 'high' ? '(High) ' : ''}${i.subtask ? `${i.task.title} › ${i.title}` : i.title}, ${dueLabel(i).text.toLowerCase()}`);
  if (list.length > 4) lines.push(`and ${list.length - 4} more`);
  host.notify(`${list.length} item${list.length === 1 ? '' : 's'} due soon`, lines.join('\n'));
}

function skylightErrorHtml() {
  const box = (kind, title, msg) => `
  <div class="sky-error" role="alert">
    <span><strong>${title}</strong> ${esc(msg)}</span>
    <button class="link" data-act="skylight-error-close" data-kind="${kind}" aria-label="Close" title="Close">×</button>
  </div>`;
  return (state.skylightError ? box('pull', 'Skylight pull failed.', state.skylightError) : '')
    + (state.skylightPushError ? box('push', 'Skylight check-off failed.', state.skylightPushError) : '');
}

function dueBannerHtml() {
  const today = state.sched.today;
  const list = dueSoonItems(state.tasks, today, state.settings.dueSoonDays);
  if (!list.length) return '';
  const overdue = list.filter((i) => i.dueDate < today).length;
  const heading = overdue
    ? `${list.length} due soon, ${overdue} overdue`
    : `${list.length} item${list.length === 1 ? '' : 's'} due soon`;
  return `
  <div class="due-banner${overdue ? ' has-overdue' : ''}${dueBannerOpen ? '' : ' collapsed'}" role="status">
    <div class="due-banner-head">
      <strong>${esc(heading)}</strong>
      <button class="link" data-act="toggle-due-banner" aria-expanded="${dueBannerOpen}" aria-controls="due-list">${dueBannerOpen ? 'Hide' : 'Show'}</button>
    </div>
    <div id="due-list"${dueBannerOpen ? '' : ' hidden'}>${dueSoonGroups(list, state.sched.mode, cats()).map((g) => `
      <div class="due-group" data-due-group="${esc(g.key || 'none')}">
        <h3 class="due-group-head${g.key && /^c-/.test(g.key) ? ` ctx-${esc(g.key)}` : ''}">${esc(ctxName(g.key))} <span class="count">${g.items.length}</span></h3>
        <ul>${g.items.map((i) => {
      const d = dueLabel(i);
      return `<li><span class="due-item">
          <button class="link-plain" data-act="open-task" data-id="${esc(i.task.id)}">${esc(i.title)}</button>
          ${i.priority === 'high' ? '<span class="flag-inline">High</span>' : ''}
          ${i.subtask ? `<span class="parent">in ${esc(i.task.title)}</span>` : ''}
        </span>
        <span class="${d.cls}">${esc(d.text)}</span></li>`;
    }).join('')}</ul>
      </div>`).join('')}</div>
  </div>`;
}

let reloadTimer;
function scheduleReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => guarded(reload), 350);
}

// ---------------------------------------------------------------- mutations
async function addTask(fields) {
  const context = fields.context ?? null;
  const dailySibs = state.tasks.filter((x) => isDaily(x) && !x.completedAt && rootCtx(x.context) === rootCtx(context)).sort(bySortKey);
  const sortKey = fields.repeat
    ? (dailySibs.length ? dailySibs[dailySibs.length - 1].sortKey + 1000 : 1000) // new daily tasks go last in Daily
    : initialSortKey(fields, listSiblings(state.tasks, context));
  const saved = await db.insertTask({ ...fields, context, sortKey, source: fields.source || 'manual' });
  state.tasks.push(saved);
  await applySchedule();
  render();
  return saved;
}

async function patchTask(id, patch, { fromSkylight = false } = {}) {
  const t = find(id);
  if (!t) return;
  if ('context' in patch && patch.context !== t.context && patch.context) {
    if (t.repeat && !listHasDaily(patch.context, cats())) patch.repeat = null; // App (and lists without Daily) don't repeat
    if (!listHasTimers(patch.context, cats())) await stopTimerIfFor(id);       // ...or have timers
  }
  if ('context' in patch && patch.context !== t.context) {
    // Moving to the other list: place it there by due date, like a new task.
    patch.sortKey = initialSortKey({ ...t, ...patch }, listSiblings(state.tasks, patch.context, id));
  }
  Object.assign(t, patch);
  if (!fromSkylight) sendSkylightEdit(t, patch);
  await applySchedule();
  render();
  await db.updateTask(id, patch);
}

async function changeSubtasks(id, fn, { refocus = null } = {}) {
  const t = find(id);
  if (!t) return;
  const current = isDaily(t) ? dailySubtasks(t, state.sched.today) : (t.subtasks || []);
  const before = subtaskProgress(current);
  const next = sortSubtasks(fn(current));
  t.subtasks = next;
  const patch = { subtasks: next };
  if (isDaily(t)) { t.repeat = { ...t.repeat, subsOn: state.sched.today }; patch.repeat = t.repeat; } // ticks count for today
  if (refocus) { focusAfterRender = refocus; render({ force: true }); } else render();
  await db.updateTask(id, patch);
  const after = subtaskProgress(next);
  if (after.allDone && !before.allDone && !t.completedAt && !dailyDoneToday(t, state.sched.today)) {
    toast(`All subtasks done: ${t.title}`, { label: 'Mark task done', run: () => guarded(() => setDone(id, true)) });
  }
}

async function setDone(id, done) {
  const dt = find(id);
  if (done) await stopTimerIfFor(id);
  if (isDaily(dt)) {
    await patchTask(id, { repeat: { ...dt.repeat, doneOn: done ? state.sched.today : null } });
    const next = nextRepeatDay(dt.repeat, state.sched.today); // null for Daily ones: back tomorrow
    if (done) toast(next ? `Done: ${dt.title}. Next on ${formatDay(next)}` : `Done for today: ${dt.title}`, { label: 'Undo', run: () => guarded(() => setDone(id, false)) });
    return;
  }
  const patch = done
    ? { completedAt: new Date().toISOString(), completedOn: state.sched.today }
    : { completedAt: null, completedOn: null };
  await patchTask(id, patch);
  const skyRef = skylightChoreRef(dt);
  if (skyRef) skylight?.change(skyRef, done); // check it off (or back on) in Skylight too
  if (done) toast(`Done: ${find(id)?.title ?? ''}`, { label: 'Undo', run: () => guarded(() => setDone(id, false)) });
}

async function moveTask(id, aboveId, belowId) {
  const t = find(id);
  const above = aboveId ? find(aboveId) : null;
  const below = belowId ? find(belowId) : null;
  const { key, renormalize } = sortKeyBetween(above?.sortKey ?? null, below?.sortKey ?? null);
  t.sortKey = key;
  let updates = [{ id, sortKey: key }];
  if (renormalize) {
    const sibs = isDaily(t)
      ? state.tasks.filter((x) => isDaily(x) && rootCtx(x.context) === rootCtx(t.context)).sort(bySortKey)
      : listSiblings(state.tasks, t.context);
    updates = renormalizeKeys(sibs);
    for (const u of updates) find(u.id).sortKey = u.sortKey;
  }
  render();
  await db.updateMany(updates);
}

// ---------------------------------------------------------------- time tracking
const tz = () => resolveTimeZone(state.settings);
const entryId = () => globalThis.crypto?.randomUUID?.() ?? `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** Apply timer changes here at once and queue them for Supabase. */
async function commitTime(changes) {
  if (!changes.inserts.length && !changes.updates.length) return;
  state.entries = applyChanges(state.entries, changes);
  render();
  for (const u of changes.updates) await db.updateEntry(u.id, u.patch);
  for (const i of changes.inserts) await db.insertEntry(i);
}
// Several timers can run at once.
const runningKeys = () => new Set(runningEntries(state.entries).map(entryKey));
const isRunning = (key) => runningKeys().has(key);
const runningKey = () => { const r = runningEntry(state.entries); return r ? entryKey(r) : null; }; // newest
const runningTaskId = () => runningEntry(state.entries)?.taskId ?? null;
/** What a timer is for: the task itself, or (with subId) one of its subtasks. */
function timerTarget(taskId, subId = null) {
  const t = find(taskId);
  if (!t) return null;
  const st = subId ? (t.subtasks || []).find((x) => x.id === subId) : null;
  if (subId && !st) return null;
  return { id: t.id, subtaskId: subId, title: st ? st.title : t.title, context: t.context };
}
/** stop: 'none' (run alongside), 'all', or the keys of the running timers to stop first. */
async function startTimerFor(taskId, subId = null, stop = 'none') {
  const target = timerTarget(taskId, subId);
  if (target) await commitTime(startTimer(state.entries, target, new Date(), tz(), entryId, { stop }));
}
/** ▶ pressed: start at once if nothing's running; otherwise ask which running timers to stop. */
function requestStart(taskId, subId = null) {
  const running = runningEntries(state.entries);
  if (!running.length) { guarded(() => startTimerFor(taskId, subId, 'none')); return; }
  const target = timerTarget(taskId, subId);
  if (!target) return;
  const dlg = $('#timer-dialog');
  $('#timer-title').textContent = `Start timer for ${target.title}?`;
  // Ticked = keep running alongside (all ticked to start); untick the ones to stop.
  $('#timer-text').textContent = running.length === 1
    ? 'This timer is running. Keep it ticked to keep it running alongside, or untick it to stop it:'
    : 'These timers are running. Ticked ones keep running alongside; untick the ones to stop:';
  // With two or more, one box above them ticks or unticks them all.
  const all = running.length > 1 ? `
    <li class="tr-all"><label><input type="checkbox" data-keep-all checked>
      <span class="tr-name" data-keep-all-label>Unselect all</span></label></li>` : '';
  $('#timer-running').innerHTML = all + running.map((r) => `
    <li><label><input type="checkbox" data-keep-key="${esc(entryKey(r))}" checked>
      <span class="tr-name">Keep ${esc(timerLabel(r))} running</span>
      <span class="tr-time" data-live-time="${esc(entryKey(r))}">${esc(formatDuration(todaySeconds(r.taskId, r.subtaskId), { seconds: true }))}</span></label></li>`).join('');
  const go = $('#timer-go');
  const boxes = () => [...dlg.querySelectorAll('[data-keep-key]')];
  const toStop = () => boxes().filter((x) => !x.checked).map((x) => x.dataset.keepKey);
  const label = () => {
    const n = toStop().length;
    go.textContent = n ? `Stop ${n} and start` : 'Start alongside';
    const master = dlg.querySelector('[data-keep-all]');
    if (master) {
      master.checked = n === 0;
      master.indeterminate = n > 0 && n < running.length; // some ticked, some not
      dlg.querySelector('[data-keep-all-label]').textContent = n === 0 ? 'Unselect all' : 'Select all';
    }
  };
  label();
  dlg.onchange = (e) => {
    if (e.target.matches('[data-keep-all]')) for (const b of boxes()) b.checked = e.target.checked;
    label();
  };
  go.hidden = false; go.value = 'go';
  const stopAll = $('#timer-stopall');
  stopAll.hidden = false; stopAll.textContent = 'Stop all and start';
  dlg.returnValue = '';
  dlg.onclose = () => {
    if (dlg.returnValue === 'stopall') {
      // Make sure: this stops every running timer. Cancel goes back to the pop-up as it was.
      const n = running.length;
      if (!confirm(`Stop ${n === 1 ? 'the running timer' : `all ${n} running timers`} and start ${target.title}?`)) { dlg.returnValue = ''; dlg.showModal(); return; }
      guarded(() => startTimerFor(taskId, subId, 'all'));
      return;
    }
    if (dlg.returnValue !== 'go') return;
    const stop = toStop();
    guarded(() => startTimerFor(taskId, subId, stop.length ? stop : 'none'));
  };
  dlg.showModal();
  go.focus();
}
/** Header pressed with several timers running: pick which to stop. */
function showRunningTimers() {
  const running = runningEntries(state.entries);
  if (running.length <= 1) { guarded(() => stopRunningTimer()); return; }
  const dlg = $('#timer-dialog');
  $('#timer-title').textContent = 'Running timers';
  $('#timer-text').textContent = 'Stop any of these:';
  $('#timer-running').innerHTML = running.map((r) => `
    <li class="tr-stop"><span class="tr-name">${esc(timerLabel(r))}</span>
      <span class="tr-time" data-live-time="${esc(entryKey(r))}">${esc(formatDuration(todaySeconds(r.taskId, r.subtaskId), { seconds: true }))}</span>
      <button class="plain" value="stop:${esc(entryKey(r))}">Stop</button></li>`).join('');
  dlg.onchange = null;
  $('#timer-go').hidden = true;
  $('#timer-stopall').hidden = false;
  $('#timer-stopall').textContent = 'Stop all';
  dlg.returnValue = '';
  dlg.onclose = () => {
    const v = dlg.returnValue || '';
    if (v === 'stopall') {
      // Make sure: this stops every running timer. Cancel goes back to the list.
      if (!confirm(`Stop all ${running.length} running timers?`)) { dlg.returnValue = ''; dlg.showModal(); return; }
      guarded(() => stopRunningTimer());
    }
    else if (v.startsWith('stop:')) guarded(() => stopRunningTimer(v.slice(5)));
  };
  dlg.showModal();
}
/**
 * A timer still running when its work day ends is stopped at that moment (also when the app
 * was closed then: it's stopped at the end time, not when the app is next opened). Each
 * running timer is checked on its own.
 */
function maybeAutoStopTimer() {
  if (!state.sched) return;
  const now = new Date();
  for (const r of runningEntries(state.entries)) {
    const at = autoStopAt(r, state.settings, tz());
    if (!at || now < at) continue;
    const title = timerLabel(r);
    guarded(async () => {
      await commitTime(stopTimer(state.entries, at, tz(), entryId, entryKey(r)));
      const when = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: tz() });
      toast(`Timer stopped at ${when}, the end of work hours: ${title}`);
    });
  }
}

/** Stop one timer (by key) or, with no key, all of them. */
async function stopRunningTimer(key = 'all') { await commitTime(stopTimer(state.entries, new Date(), tz(), entryId, key)); }
/** Checking off, deleting or nesting a task stops its timer and its subtasks' timers. */
async function stopTimerIfFor(id) {
  const keys = runningEntries(state.entries).filter((r) => r.taskId === id).map(entryKey);
  if (keys.length) await stopRunningTimer(keys);
}
/** Checking off or deleting a subtask stops its timer. */
async function stopSubTimerIfFor(id, subId) { const k = timeKey(id, subId); if (isRunning(k)) await stopRunningTimer(k); }
const todaySeconds = (id, subId = null) => taskDaySeconds(state.entries, id, state.sched.today, new Date(), tz(), subId);

/** "Subtask (Task)" for a subtask's timer, the task name for a task's. */
function timerLabel(e) {
  const t = find(e.taskId);
  if (!e.subtaskId) return t?.title ?? e.title;
  const st = (t?.subtasks || []).find((x) => x.id === e.subtaskId);
  return st?.title ?? e.title;
}

function timerButton(t, st = null) {
  const key = timeKey(t.id, st?.id);
  const running = isRunning(key);
  const secs = todaySeconds(t.id, st?.id);
  const time = running ? formatDuration(secs, { seconds: true }) : secs ? formatDuration(secs) : '';
  const name = st ? st.title : t.title;
  return `<button class="timer-btn${st ? ' sub-timer' : ''}${running ? ' running' : ''}" data-act="timer"${st ? ` data-sub-timer="${esc(st.id)}"` : ''} data-timer-key="${esc(key)}"
    aria-label="${running ? 'Stop timer' : 'Start timer'} for ${esc(name)}" title="${running ? 'Stop timer' : 'Start timer (stops any other)'}"><span class="ti" aria-hidden="true">${running ? '■' : '▶'}</span>${time ? `<span class="tt">${esc(time)}</span>` : ''}</button>`;
}

function bandTimer() {
  const all = runningEntries(state.entries);
  const r = all[0];
  if (!r) return '';
  const title = timerLabel(r);
  const more = all.length - 1;
  return `<button class="band-timer" data-act="timer-stop" title="${more ? `${all.length} timers running` : `Stop timer: ${esc(title)}`}">■ <span class="bt-name">${esc(title)}</span>
    <span class="bt-time" data-live-time="${esc(entryKey(r))}">${esc(formatDuration(todaySeconds(r.taskId, r.subtaskId), { seconds: true }))}</span>${more ? `<span class="bt-more">+${more}</span>` : ''}</button>`;
}

/** Once a second: update only the running clocks' text (no redraws). */
function tickTimer() {
  if (!state.sched) return;
  for (const r of runningEntries(state.entries)) {
    const key = entryKey(r);
    const txt = formatDuration(todaySeconds(r.taskId, r.subtaskId), { seconds: true });
    for (const el of document.querySelectorAll(`[data-timer-key="${CSS.escape(key)}"] .tt, [data-live-time="${CSS.escape(key)}"]`)) el.textContent = txt;
  }
}

async function removeTask(id) {
  await stopTimerIfFor(id);
  const t = find(id);
  state.tasks = state.tasks.filter((x) => x.id !== id);
  state.expandedId = null;
  render();
  await db.deleteTask(id);
  toast(`Deleted: ${t.title}`, {
    label: 'Undo',
    run: () => guarded(async () => {
      const { id: _old, updatedAt, ...rest } = t;
      const saved = await db.insertTask(rest);
      // An imported task's record follows the restored copy, so the next pull doesn't add it again.
      if (t.sourceRef && t.source !== 'manual') db.logImport(t.sourceRef, saved.id);
      state.tasks.push(saved);
      render();
    }),
  });
}

// ---------------------------------------------------------------- render guard
// ---------------------------------------------------------------- clearing a date
// A phone's own date picker (the iPhone's especially) has no way to empty the box, so a date set
// by accident stuck. On touch screens an optional date gets a × beside it (styles.css shows it
// only there). Clearing works like picking: the box's own change handler saves the empty date.
function dateField(input, value) {
  return `<span class="date-field">${input}<button type="button" class="date-clear" data-date-clear aria-label="Clear the date" title="Clear the date"${value ? '' : ' hidden'}>×</button></span>`;
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-date-clear]');
  if (!btn) return;
  e.preventDefault(); // inside a <label>: don't also open the picker
  const input = btn.parentElement.querySelector('input[type=date]');
  btn.hidden = true;
  if (!input?.value) return;
  input.blur(); // done with the box, so the cleared date shows in the list right away
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
});
/** Show each × only while its box has a date; also after code sets a box (the add form's Starts). */
function syncDateClears(root = document) {
  for (const input of root.querySelectorAll('.date-field > input[type=date]')) {
    const btn = input.parentElement.querySelector('[data-date-clear]');
    if (btn) btn.hidden = !input.value;
  }
}
for (const type of ['input', 'change']) {
  document.addEventListener(type, (e) => {
    if (e.target.matches?.('.date-field > input[type=date]')) syncDateClears(e.target.parentElement);
  });
}

// A redraw replaces the date boxes, and the browser closes a date picker whose box is gone, so being
// in a date box counts as typing. Once a day is picked and the picker has closed, redraws go ahead
// again. Browsers that can't say whether the picker is open (iPhones, which also report a change
// while it's still open) wait until you leave the box. Dropdowns close the same way, but there's
// nothing to type in one, so only an open one holds redraws.
let datePicker = null; // date box whose picker was opened
let datePicked = null; // date box whose picker closed with a day picked
let menuTapped = null; // dropdown tapped and nothing picked yet: stands in for "open" where :open is unknown
let focusMoving = false; // a box just reported a change while focus was on its way elsewhere
for (const type of ['click', 'keydown']) {
  document.addEventListener(type, (e) => {
    datePicker = datePicked = null;
    menuTapped = type === 'click' && e.target.tagName === 'SELECT' ? e.target : null;
    if (!e.target.matches?.('input[type=date]')) return;
    setTimeout(() => { if (pickerOpen(e.target)) datePicker = e.target; }, 0);
  }, true);
}
document.addEventListener('change', (e) => {
  menuTapped = null;
  if (e.target === datePicker && !pickerOpen(e.target)) datePicked = e.target;
  // Clicking from one box to another (or typing a date, which goes from month to day by itself)
  // leaves an instant where no box has the cursor. Redrawing then would replace the box you're going to.
  if (document.activeElement !== e.target) {
    focusMoving = true;
    setTimeout(() => { focusMoving = false; if (renderPending) render(); }, 0);
  }
}, true); // before the box's own handler, which saves the date and redraws
const KNOWS_OPEN = !!window.CSS?.supports?.('selector(:open)');
function pickerOpen(input) { return KNOWS_OPEN && input.matches(':open'); }

function isTyping() {
  if (focusMoving) return true;
  const a = document.activeElement;
  if (a?.type === 'date' && a.closest('#view, #band')) return a !== datePicked;
  if (a?.tagName === 'SELECT' && a.closest('#view, #band')) return KNOWS_OPEN ? pickerOpen(a) : a === menuTapped;
  return !!(a && a.closest('#view, #band') && (a.tagName === 'TEXTAREA' ||
    (a.tagName === 'INPUT' && ['text', 'search', 'email', 'number', 'time', 'tel', 'url', ''].includes(a.type))));
}
function render({ force = false } = {}) {
  if (userId && state.sched) sync.snapshot(userId, state.tasks, state.settings, state.entries, state.checklists);
  if (dragging || pointerHeld || (!force && isTyping())) { renderPending = true; return; }
  renderPending = false;
  renderBand();
  addSearch.hits = searchTasks(state.tasks, addSearch.terms);
  renderAddForm();
  if (statusMenu.input && (!statusMenu.input.isConnected || !statusMenu.input.offsetParent)) closeStatusMenu(); // its Status box was redrawn or hidden away
  if (!(state.view === 'settings' && settingsDirty && !force)) renderView();
  renderAddMatches();
  syncAddPin();
  if (focusAfterRender) { document.querySelector(focusAfterRender)?.focus(); focusAfterRender = null; }
  syncDateClears();
}
document.addEventListener('focusout', () => setTimeout(() => { if (renderPending) render(); }, 0));
document.addEventListener('change', (e) => {
  if (!e.target.matches('#band [data-ext-amount]')) return;
  state.extChoice = e.target.value;
  renderBand();
  if (state.extChoice === 'custom') document.querySelector('[data-ext-custom]')?.select();
});
document.addEventListener('input', (e) => {
  if (e.target.matches('#band [data-ext-custom]')) state.extCustom = e.target.value;
});
// Also while a button is pressed: leaving a box you were typing in (say, a subtask's name) saves
// it and redraws, and a redraw between press and release swallowed the click (Close needed two).
document.addEventListener('pointerdown', (e) => { if (e.target.closest('.drag, .sub-drag, .ck-tick, button')) pointerHeld = true; }, true);
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, () => {
    if (!pointerHeld) return;
    pointerHeld = false;
    setTimeout(() => { if (renderPending && !dragging) render(); }, 0);
  }, true);
}

// ---------------------------------------------------------------- status dropdown
// Our own list instead of the browser's <datalist>, because a datalist can only ever show
// what matches. Here typing narrows the list as usual, and the whole list stays underneath
// past a divider, so a status you can't spell from memory is still one tap away. What's in
// it: your list from Settings > Statuses first, then the statuses already on your tasks.
// One floating menu is reused by every Status box (add form, task editor, subtask rows).
const statusMenu = { el: null, input: null, items: [], active: -1 };
const statusMenuOpen = () => !!statusMenu.el && !statusMenu.el.hidden;

function statusMenuEl() {
  if (!statusMenu.el) {
    const el = document.createElement('div');
    el.id = 'status-menu';
    el.className = 'status-menu';
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-label', 'Statuses');
    el.hidden = true;
    document.body.append(el);
    statusMenu.el = el;
  }
  return statusMenu.el;
}

/** Make this the Status box the list belongs to, without showing it yet. */
function attachStatusMenu(input) {
  if (statusMenu.input === input) return;
  hideStatusMenu();
  statusMenu.input = input;
  statusMenu.items = [];
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'status-menu');
  input.setAttribute('aria-expanded', 'false');
}

function drawStatusMenu() {
  const input = statusMenu.input;
  if (!input?.isConnected) return closeStatusMenu();
  const groups = statusMenuGroups(statusSuggestions(state.tasks, state.settings.statusList), input.value);
  statusMenu.items = groups.flatMap((g) => g.items);
  if (!statusMenu.items.length) return closeStatusMenu(); // nothing to offer at all
  if (statusMenu.active >= statusMenu.items.length) statusMenu.active = -1;
  const el = statusMenuEl();
  let i = -1;
  el.innerHTML = groups.map((g, gi) => {
    const head = g.label ? `<div class="status-menu-sep">${esc(g.label)}</div>` : '';
    const none = gi === 0 && !g.items.length ? '<div class="status-menu-none">No status matches what you typed</div>' : '';
    return head + none + g.items.map((x) => {
      i += 1;
      return `<button type="button" class="status-opt" role="option" id="status-opt-${i}" aria-selected="false" data-i="${i}" tabindex="-1">${esc(x)}</button>`;
    }).join('');
  }).join('');
  el.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  placeStatusMenu();
  markStatusActive();
}

/** Under the Status box, or above it when there's more room there. Always inside the window. */
function placeStatusMenu() {
  const { el, input } = statusMenu;
  if (!el || el.hidden || !input?.isConnected) return;
  const r = input.getBoundingClientRect();
  el.style.minWidth = `${Math.round(r.width)}px`;
  el.style.maxWidth = `${Math.round(Math.max(160, Math.min(window.innerWidth - 16, Math.max(r.width, 280))))}px`;
  const below = window.innerHeight - r.bottom;
  const top = below >= el.offsetHeight + 6 || below >= r.top ? r.bottom + 2 : Math.max(4, r.top - el.offsetHeight - 2);
  el.style.top = `${Math.round(top)}px`;
  el.style.left = `${Math.round(Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8)))}px`;
}

function markStatusActive() {
  for (const b of statusMenu.el?.querySelectorAll('.status-opt') || []) {
    const on = Number(b.dataset.i) === statusMenu.active;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
    if (on) b.scrollIntoView({ block: 'nearest' });
  }
  if (statusMenu.active < 0) statusMenu.input?.removeAttribute('aria-activedescendant');
  else statusMenu.input?.setAttribute('aria-activedescendant', `status-opt-${statusMenu.active}`);
}

/** Put the list away but stay attached to the box, so typing or an arrow key brings it back. */
function hideStatusMenu() {
  if (statusMenu.el) { statusMenu.el.hidden = true; statusMenu.el.innerHTML = ''; }
  statusMenu.input?.setAttribute('aria-expanded', 'false');
  statusMenu.input?.removeAttribute('aria-activedescendant');
  statusMenu.active = -1;
}

function closeStatusMenu() {
  hideStatusMenu();
  statusMenu.input = null;
  statusMenu.items = [];
}

/** Picking saves it the same way typing it would: the input's own change handler does the work. */
function pickStatus(i) {
  const input = statusMenu.input;
  const value = statusMenu.items[i];
  if (!input || value === undefined) return;
  input.value = value;
  closeStatusMenu();
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.focus();
  attachStatusMenu(input); // focus never left the box, so focusin won't fire to re-attach it
}

function wireStatusMenu() {
  // Like a browser's own list: landing in a Status box doesn't drop it open (that would bury the
  // Due date and the Work/Home buttons underneath). Tapping the box, typing, or ↓ asks for it.
  document.addEventListener('focusin', (e) => {
    const input = e.target.closest?.('[data-status-input]');
    if (input) attachStatusMenu(input);
    else if (!e.target.closest?.('#status-menu')) closeStatusMenu();
  });
  document.addEventListener('click', (e) => {
    const input = e.target.closest?.('[data-status-input]');
    if (!input) return;
    attachStatusMenu(input);
    drawStatusMenu();
  });
  document.addEventListener('input', (e) => { if (e.target === statusMenu.input) { statusMenu.active = -1; drawStatusMenu(); } });
  document.addEventListener('keydown', (e) => {
    // Enter in a task's or subtask's Status box: take the highlighted pick (if any), save, and leave the box.
    // (In the "Add a task" form, Enter still adds the task.)
    const box = e.target.closest?.('[data-status-input]');
    if (e.key === 'Enter' && box && !box.closest('#add')) {
      e.preventDefault();
      if (e.target === statusMenu.input && statusMenu.active >= 0) pickStatus(statusMenu.active);
      closeStatusMenu();
      box.blur(); // saves it (the change event), like Tab
      return;
    }
    if (e.target !== statusMenu.input) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!statusMenuOpen()) { drawStatusMenu(); return; } // closed or put away with Escape: ↓ brings it back
      const n = statusMenu.items.length;
      if (!n) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      statusMenu.active = statusMenu.active < 0 ? (step > 0 ? 0 : n - 1) : (statusMenu.active + step + n) % n;
      markStatusActive();
      return;
    }
    if (e.key === 'Enter' && statusMenu.active >= 0) { e.preventDefault(); pickStatus(statusMenu.active); return; }
    if (e.key === 'Escape' && statusMenuOpen()) {
      e.preventDefault(); e.stopPropagation(); // keep what's typed; just put the list away
      hideStatusMenu();
      return;
    }
    if (e.key === 'Tab') closeStatusMenu();
  });
  // pointerdown, not click: picking has to beat the blur that would close the menu first.
  document.addEventListener('pointerdown', (e) => {
    const opt = e.target.closest?.('.status-opt');
    if (opt) { e.preventDefault(); pickStatus(Number(opt.dataset.i)); return; }
    if (!e.target.closest?.('[data-status-input], #status-menu')) closeStatusMenu();
  });
  // The × beside a Status box acts on what's typed, so pressing it mustn't blur (and save) the box first.
  document.addEventListener('mousedown', (e) => { if (e.target.closest?.('.status-clear')) e.preventDefault(); });
  window.addEventListener('resize', placeStatusMenu);
  document.addEventListener('scroll', placeStatusMenu, true);
}

/** Work, Home, App and Needs sorting's colours as they show now: new lists start different from them. */
const fixedListColors = () => ['work', 'home', 'app', 'unsorted'].map((k) => state.settings.colors[k] || DEFAULT_COLORS[activeTheme(state.settings)][k]);

// ---------------------------------------------------------------- list picker (type to search)
// With many lists, a row of buttons gets too wide. In each place you pick a list (Add a task,
// "Which list?" on a task with none, the task editor) Settings > Lists chooses: 'buttons' (one
// per list) or 'search' (one button showing the list; it opens a menu you can type in to narrow).
const listPickStyle = (where) => state.settings.listPicker?.[where] || 'search';

/** The button that opens the menu. where: 'add' | 'classify' | 'editor'. */
function listPickHtml(where, current) {
  const has = !!current && knownCtx(current);
  return `<button type="button" class="list-pick" data-list-pick="${where}" data-val="${esc(has ? current : '')}"
    aria-haspopup="listbox" aria-expanded="false" aria-label="List: ${esc(has ? ctxName(current) : 'none')}. Choose a list">
    <span class="ctx-dot ctx-${esc(has ? current : 'none')}" aria-hidden="true"></span><span class="lp-name">${esc(has ? ctxName(current) : 'Choose a list')}</span><span class="lp-chev" aria-hidden="true">▾</span></button>`;
}

const listMenu = { el: null, where: null, taskId: null, current: null, items: [], active: 0 };

function listMenuEl() {
  if (!listMenu.el) {
    const el = document.createElement('div');
    el.id = 'list-menu';
    el.className = 'list-menu';
    el.hidden = true;
    el.innerHTML = `<input type="text" class="list-menu-search" placeholder="Type to find a list" aria-label="Find a list"
      role="combobox" aria-autocomplete="list" aria-controls="list-menu-opts" aria-expanded="true" autocomplete="off" spellcheck="false">
      <div class="list-menu-opts" id="list-menu-opts" role="listbox" aria-label="Lists"></div>`;
    document.body.append(el);
    listMenu.el = el;
  }
  return listMenu.el;
}

/** The button the open menu belongs to (found again if the page was redrawn while it was open). */
function listMenuAnchor() {
  const scope = listMenu.where === 'add' ? $('#add') : document.querySelector(`.task[data-id="${CSS.escape(listMenu.taskId || '')}"]`);
  return scope?.querySelector(`[data-list-pick="${listMenu.where}"]`) || null;
}

function openListMenu(btn) {
  const where = btn.dataset.listPick;
  const taskId = btn.closest('.task')?.dataset.id || null;
  if (listMenuOpen() && listMenu.where === where && listMenu.taskId === taskId) { closeListMenu(); return; }
  closeStatusMenu();
  Object.assign(listMenu, { where, taskId, current: btn.dataset.val || null });
  const el = listMenuEl();
  const input = el.querySelector('.list-menu-search');
  input.value = '';
  el.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  drawListMenu();
  input.focus({ preventScroll: true });
}

const listMenuOpen = () => !!listMenu.el && !listMenu.el.hidden;

/** Lists in Settings order; what's typed narrows them (names starting with it come first). */
function drawListMenu() {
  const el = listMenuEl();
  const q = el.querySelector('.list-menu-search').value.trim().toLowerCase();
  const all = allContexts(cats()).map((id) => ({ id, name: ctxName(id) }));
  const starts = all.filter((x) => x.name.toLowerCase().startsWith(q));
  const inside = q ? all.filter((x) => !x.name.toLowerCase().startsWith(q) && x.name.toLowerCase().includes(q)) : [];
  listMenu.items = [...starts, ...inside];
  if (q) listMenu.active = 0;
  else listMenu.active = Math.max(0, listMenu.items.findIndex((x) => x.id === listMenu.current));
  el.querySelector('.list-menu-opts').innerHTML = listMenu.items.length
    ? listMenu.items.map((x, i) => `<button type="button" class="list-opt" role="option" id="list-opt-${i}" data-i="${i}" tabindex="-1"
        aria-selected="false"><span class="ctx-dot ctx-${esc(x.id)}" aria-hidden="true"></span><span class="lo-name">${esc(x.name)}</span>${x.id === listMenu.current ? '<span class="lo-on" aria-label="(current)">✓</span>' : ''}</button>`).join('')
    : '<div class="list-menu-none">No list matches what you typed</div>';
  placeListMenu();
  markListActive();
}

function markListActive() {
  const input = listMenu.el?.querySelector('.list-menu-search');
  for (const b of listMenu.el?.querySelectorAll('.list-opt') || []) {
    const on = Number(b.dataset.i) === listMenu.active;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
    if (on) b.scrollIntoView({ block: 'nearest' });
  }
  if (listMenu.items.length) input?.setAttribute('aria-activedescendant', `list-opt-${listMenu.active}`);
  else input?.removeAttribute('aria-activedescendant');
}

/** Under its button, or above it when there's more room there. Always inside the window. */
function placeListMenu() {
  if (!listMenuOpen()) return;
  const anchor = listMenuAnchor();
  if (!anchor) { closeListMenu(); return; }
  const el = listMenu.el;
  const r = anchor.getBoundingClientRect();
  el.style.width = `${Math.round(Math.min(window.innerWidth - 16, Math.max(r.width, 240)))}px`;
  const below = window.innerHeight - r.bottom;
  const top = below >= el.offsetHeight + 6 || below >= r.top ? r.bottom + 2 : Math.max(4, r.top - el.offsetHeight - 2);
  el.style.top = `${Math.round(top)}px`;
  el.style.left = `${Math.round(Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8)))}px`;
}

function closeListMenu({ refocus = false } = {}) {
  if (!listMenuOpen()) return;
  const anchor = listMenuAnchor();
  listMenu.el.hidden = true;
  anchor?.setAttribute('aria-expanded', 'false');
  if (refocus) anchor?.focus();
  Object.assign(listMenu, { where: null, taskId: null, current: null, items: [], active: 0 });
}

function pickList(i) {
  const pick = listMenu.items[i];
  if (!pick) return;
  const { where, taskId } = listMenu;
  closeListMenu({ refocus: true });
  if (where === 'add') {
    state.addCtx = pick.id;
    renderAddForm();
    $('#add').querySelector('[data-list-pick]')?.focus();
    return;
  }
  if (!taskId || find(taskId)?.trelloCard) return; // Trello tasks stay in Work
  guarded(() => patchTask(taskId, { context: pick.id }));
}

function wireListMenu() {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-list-pick]');
    if (btn) { e.preventDefault(); openListMenu(btn); }
  });
  document.addEventListener('input', (e) => {
    if (e.target.closest?.('#list-menu') && e.target.matches('.list-menu-search')) drawListMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (!listMenuOpen() || !e.target.closest?.('#list-menu')) return;
    const n = listMenu.items.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (n) { listMenu.active = (listMenu.active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; markListActive(); }
    } else if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation(); // never submits Add a task
      if (n) pickList(listMenu.active);
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      closeListMenu({ refocus: true });
    } else if (e.key === 'Tab') closeListMenu();
  });
  // pointerdown, not click: picking has to beat the search box losing focus.
  document.addEventListener('pointerdown', (e) => {
    if (!listMenuOpen()) return;
    const opt = e.target.closest?.('.list-opt');
    if (opt) { e.preventDefault(); pickList(Number(opt.dataset.i)); return; }
    if (!e.target.closest?.('#list-menu, [data-list-pick]')) closeListMenu();
  });
  window.addEventListener('resize', placeListMenu);
  document.addEventListener('scroll', (e) => { if (!listMenu.el?.contains(e.target)) placeListMenu(); }, true);
}

// ---------------------------------------------------------------- band + add form
const fmtDur = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`);
const EXTEND_CHOICES = [15, 30, 45, 60, 90, 120];

function extendControls() {
  const def = state.settings.extendDefaultMinutes;
  const choice = state.extChoice || 'default';
  const opts = [`<option value="default"${choice === 'default' ? ' selected' : ''}>+${esc(fmtDur(def))} (default)</option>`,
    ...EXTEND_CHOICES.filter((m) => m !== def).map((m) => `<option value="${m}"${String(choice) === String(m) ? ' selected' : ''}>+${esc(fmtDur(m))}</option>`),
    `<option value="custom"${choice === 'custom' ? ' selected' : ''}>Custom…</option>`];
  // After an extension "Done for today" can be up on its own, before Extend day comes back.
  return `<div class="extend-row">
    ${state.sched.showExtend ? `<button class="extend-btn" data-act="extend-day">Extend day</button>
    <select data-ext-amount aria-label="How much to add">${opts.join('')}</select>
    ${choice === 'custom' ? `<label class="ext-custom"><input type="number" data-ext-custom min="1" max="480" step="5" value="${esc(state.extCustom ?? def)}" aria-label="Minutes to add"> min</label>` : ''}` : ''}
    ${state.sched.showEndDay ? `<button class="end-day-btn" data-act="end-day" title="Done for today: Home goes on top and Extend day doesn't come back today">Done for today <span aria-hidden="true">✕</span></button>` : ''}
  </div>`;
}

function renderBand() {
  // Don't redraw under someone typing a custom number of minutes.
  const a = document.activeElement;
  if (a && a.closest('#band') && a.tagName === 'INPUT') { renderPending = true; return; }
  const s = state.sched;
  const set = state.settings;
  let modeText;
  if (s.homeEarly) modeText = `Work hours ended ${formatClock(s.workEnd)}. Home is on top. Extend day by ${formatClock(s.switchAt)} to put Work back`;
  else if (s.isWorkTime && s.time >= s.workEnd) modeText = `Work hours ended ${formatClock(s.workEnd)}. Home at ${formatClock(s.switchAt)}`;
  else if (s.isWorkTime && s.extended) modeText = `Work hours until ${formatClock(s.workEnd)} (extended)`;
  else if (s.isWorkTime) modeText = `Work hours until ${formatClock(s.workEnd)}`;
  else if (s.beforeWork) modeText = `Before work, starts ${formatClock(set.workStart)}`;
  else if (s.dayOff) modeText = `Day off${s.dayOff.name ? ` (${s.dayOff.name})` : ''}. Work list is back ${s.workDate === addDays(s.today, 1) ? 'tomorrow' : formatDay(s.workDate, { weekday: 'long', month: 'short', day: 'numeric' })}`;
  else modeText = `After hours. Work list is back ${s.workDate === addDays(s.today, 1) ? 'tomorrow' : formatDay(s.workDate, { weekday: 'long' })}`;
  const band = $('#band');
  band.className = `band ${s.mode}`;
  document.body.classList.toggle('mode-home', s.mode === 'home');
  band.innerHTML = `
    <div class="day">${esc(formatDay(s.today, { weekday: 'long', month: 'short', day: 'numeric' }))}</div>
    <div class="mode">${esc(modeText)}</div>
    ${s.showExtend || s.showEndDay ? extendControls() : ''}
    <div class="sync-slot" aria-live="polite">${syncPill()}</div>
    <div class="tools">
      ${bandTimer()}
      <span class="conn ${state.online && state.sync.online ? '' : 'off'}" title="${state.online && state.sync.online ? 'Live sync on' : 'Not connected'}"></span>
      ${host.available ? `<button class="pin" data-act="pin" aria-pressed="${state.topMost}" title="Ctrl+Shift+T">${state.topMost ? 'On top' : 'Keep on top'}</button>` : ''}
    </div>`;
  document.querySelector('meta[name=theme-color]').content =
    getComputedStyle(document.documentElement).getPropertyValue(s.mode === 'work' ? '--work' : '--home').trim();
}

// Short status in a fixed spot (right column, level with the work-hours line) so it never
// changes the header's height. "Syncing" only shows if sending takes over a second.
let syncSlow = false;
let syncSlowTimer = null;
function trackSyncSpeed(st) {
  if (st.online && st.pending) {
    if (!syncSlowTimer && !syncSlow) syncSlowTimer = setTimeout(() => { syncSlow = true; syncSlowTimer = null; if (state.sched) renderBand(); }, 1200);
  } else {
    clearTimeout(syncSlowTimer); syncSlowTimer = null; syncSlow = false;
  }
}

function syncPill() {
  const { online, pending } = state.sync;
  const n = `${pending} change${pending === 1 ? '' : 's'}`;
  if (!online) {
    const title = pending ? `Offline: ${n} saved on this device, sent when you reconnect` : 'Offline: changes are saved on this device';
    return `<span class="sync-pill" title="${esc(title)}">Offline${pending ? ` · ${pending} saved` : ''}</span>`;
  }
  return pending && syncSlow ? `<span class="sync-pill" title="${esc(`Sending ${n}`)}">Syncing ${pending}</span>` : '';
}

function renderAddForm() {
  const form = $('#add');
  form.hidden = !(state.view === 'today' || state.view === 'calendar');
  if (!state.addCtx || !knownCtx(state.addCtx)) state.addCtx = state.sched.mode;
  // Work, Home, your own lists, App: a button each, or one button that opens the search menu
  // (Settings > Lists). Only redrawn when something it shows changes, so focus isn't lost.
  const seg = form.querySelector('.add-ctx');
  const style = listPickStyle('add');
  const sig = JSON.stringify([style, style === 'search' ? state.addCtx : '', cats().map((c) => [c.id, c.name, c.parent])]);
  if (seg.dataset.sig !== sig) {
    seg.dataset.sig = sig;
    seg.classList.toggle('seg', style === 'buttons');
    seg.innerHTML = style === 'search' ? listPickHtml('add', state.addCtx)
      : allContexts(cats()).map((c) => `<button type="button" data-ctx="${esc(c)}"${c === 'app' ? ' title="Ideas and updates for this app"' : rootCtx(c) !== c ? ` title="Shows under ${ctxName(rootCtx(c))}"` : ''}>${esc(ctxName(c))}</button>`).join('');
  }
  for (const b of form.querySelectorAll('[data-ctx]')) b.setAttribute('aria-pressed', String(b.dataset.ctx === state.addCtx));
  form.querySelector('[data-prio]').setAttribute('aria-pressed', String(state.addPrio === 'high'));
  if (!listHasDaily(state.addCtx, cats())) state.addRepeat = null; // App (and lists without Daily) don't repeat
  renderAddRepeat(form);
  form.querySelector('[data-status-toggle]').setAttribute('aria-pressed', String(!!state.addStatus));
  form.elements.status.hidden = !state.addStatus;
  form.querySelector('.due-pick').hidden = !!state.addRepeat; // repeating tasks have no due or start date
  form.elements.due.min = state.sched.today;
  form.elements.start.min = addDays(state.sched.today, 1);
  form.querySelector('.start-pick').hidden = !!state.addRepeat;
}

// ---------------------------------------------------------------- how a task repeats
// The same menu in the add form and a task's editor. Certain weekdays needs the days, and
// weekly or longer needs the first date, which also sets the weekday or date it keeps to.
const repeatOptions = (r) => `<option value="">Doesn't repeat</option>${REPEAT_CHOICES.map(([v, label]) =>
  `<option value="${v}"${r?.days === v ? ' selected' : ''}>${esc(label)}</option>`).join('')}`;

function repeatMoreHtml(r) {
  if (!r || isEveryDay(r)) return '';
  if (r.days === 'weekdays') {
    return `<span class="seg wd-pick" role="group" aria-label="Repeats on">${[0, 1, 2, 3, 4, 5, 6].map((d) => {
      const name = formatDay(addDays('2026-11-01', d), { weekday: 'long' }); // a Sunday
      return `<button type="button" data-act="repeat-wd" data-wd="${d}" aria-pressed="${r.on.includes(d)}" aria-label="${esc(name)}" title="${esc(name)}">${esc(name.charAt(0))}</button>`;
    }).join('')}</span>`;
  }
  return `<label class="date-pick">First on <input type="date" data-repeat-from value="${esc(r.from)}" min="${state.sched.today}" aria-label="First day it comes up"></label>`;
}

/** `r` with a weekday switched on or off. The last one can't be switched off. */
function toggleRepeatDay(r, wd) {
  const on = r.on.includes(wd) ? r.on.filter((d) => d !== wd) : [...r.on, wd];
  return on.length ? newRepeat('weekdays', { today: state.sched.today, on }) : r;
}

function renderAddRepeat(form) {
  const r = state.addRepeat;
  const pick = form.querySelector('[data-add-repeat]');
  const more = form.querySelector('[data-repeat-more]');
  if (!pick.options.length) pick.innerHTML = repeatOptions(null);
  pick.hidden = !listHasDaily(state.addCtx, cats());
  pick.value = r?.days || '';
  pick.classList.toggle('on', !!r);
  more.hidden = !r || isEveryDay(r);
  // Redrawn only for another kind of repeat, so the date box keeps the cursor while you type in it.
  if (more.dataset.kind !== (r?.days || '')) {
    more.dataset.kind = r?.days || '';
    more.innerHTML = more.hidden ? '' : `${repeatMoreHtml(r)}<span class="repeat-says"></span>`;
  }
  if (more.hidden) return;
  for (const b of more.querySelectorAll('[data-wd]')) b.setAttribute('aria-pressed', String(r.on.includes(Number(b.dataset.wd))));
  more.querySelector('.repeat-says').textContent = `Repeats ${describeRepeat(r)}`;
}

/** Say how a task repeats now and, if that takes it off today's list, when it's back. */
function toastRepeat(t, lead = '') {
  const next = dailyShowsToday(t, state.sched) ? null : nextRepeatDay(t.repeat, state.sched.today);
  toast(`${lead}Repeats ${describeRepeat(t.repeat)}${next ? `, next on ${formatDay(next)}` : ''}`,
    next ? { label: 'Show', run: () => showTask(t.id) } : undefined);
}

/** Change how an existing task repeats (null: it doesn't). Today's check-off and subtask ticks stay. */
function setRepeat(id, r) {
  const t = find(id);
  if (!t) return;
  const marks = { doneOn: t.repeat?.doneOn ?? null, subsOn: t.repeat?.subsOn ?? null };
  guarded(async () => {
    await patchTask(id, r ? { repeat: { ...r, ...marks }, dueDate: null, startDate: null } : { repeat: null });
    if (r) toastRepeat(find(id) || t); else toast('No longer repeats');
  });
}

// Add a task stays under the tabs while the list scrolls (Settings, Tasks). 'compact': once its own
// space has scrolled up under the tabs it shrinks to the box and Add, and the rest comes back as soon
// as you type or use it. 'full': all of it stays. 'off': it scrolls away with the list. While it's
// shrunk, a bottom margin keeps the space it takes in the page the same, so the list doesn't jump.
let addFullHeight = 0;
function syncAddPin() {
  const form = $('#add');
  const bar = document.querySelector('.topbar');
  const root = document.documentElement.style;
  if (!form || !bar) return;
  const barRect = bar.getBoundingClientRect();
  root.setProperty('--topbar-h', `${Math.round(barRect.height)}px`);
  const mode = state.settings.addPinned;
  const pinned = mode !== 'off' && !form.hidden;
  form.classList.toggle('pinned', pinned);
  if (!pinned) {
    form.classList.remove('compact', 'stuck');
    form.style.marginBottom = '';
    root.setProperty('--add-h', '0px');
    return;
  }
  const wasCompact = form.classList.contains('compact');
  if (!wasCompact) addFullHeight = form.offsetHeight;
  const spot = $('#add-spot').getBoundingClientRect().top; // where the form sits in the page
  form.classList.toggle('stuck', spot < barRect.bottom - 0.5);
  const f = form.elements;
  const a = document.activeElement;
  const inUse = !!(f.title.value || f.note.value || f.status.value) || (form.contains(a) && a !== f.title);
  const compact = mode === 'compact' && !inUse && spot + addFullHeight <= barRect.bottom;
  if (compact !== wasCompact) form.classList.toggle('compact', compact);
  form.style.marginBottom = compact ? `${Math.max(0, addFullHeight - form.offsetHeight)}px` : '';
  root.setProperty('--add-h', `${form.offsetHeight}px`);
}
let addPinFrame = 0;
const queueAddPin = () => { if (!addPinFrame) addPinFrame = requestAnimationFrame(() => { addPinFrame = 0; syncAddPin(); }); };
function wireAddPin() {
  const form = $('#add');
  window.addEventListener('scroll', queueAddPin, { passive: true });
  window.addEventListener('resize', queueAddPin);
  for (const ev of ['input', 'focusin', 'focusout', 'submit']) form.addEventListener(ev, queueAddPin);
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(queueAddPin);
    ro.observe(document.querySelector('.topbar'));
    ro.observe(form);
  }
}

function wireAddForm() {
  const form = $('#add');
  form.addEventListener('click', (e) => {
    const ctx = e.target.closest('[data-ctx]');
    if (ctx) { state.addCtx = ctx.dataset.ctx; renderAddForm(); }
    if (e.target.closest('[data-prio]')) { state.addPrio = state.addPrio === 'high' ? 'normal' : 'high'; renderAddForm(); }
    const wd = e.target.closest('[data-wd]');
    if (wd && state.addRepeat?.on) { state.addRepeat = toggleRepeatDay(state.addRepeat, Number(wd.dataset.wd)); renderAddForm(); }
    if (e.target.closest('[data-status-toggle]')) {
      state.addStatus = !state.addStatus;
      if (!state.addStatus) form.elements.status.value = '';
      renderAddForm();
      if (state.addStatus) form.elements.status.focus();
    }
    if (e.target.closest('[data-toggle-note]')) {
      const note = form.elements.note;
      note.hidden = !note.hidden;
      e.target.textContent = note.hidden ? 'Add note' : 'Hide note';
      if (!note.hidden) note.focus();
    }
  });
  form.addEventListener('change', (e) => {
    const today = state.sched.today;
    if (e.target.matches('[data-add-repeat]')) {
      // A later day already in Starts (on the Calendar, the selected day) is the first one.
      const start = form.elements.start.value > today ? form.elements.start.value : today;
      state.addRepeat = e.target.value ? newRepeat(e.target.value, { today, from: state.addRepeat?.from || start }) : null;
      renderAddForm();
    } else if (e.target.matches('[data-repeat-from]') && state.addRepeat) {
      if (!e.target.value) e.target.value = today;
      state.addRepeat = newRepeat(state.addRepeat.days, { today, from: e.target.value });
      renderAddForm();
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = form.elements.title.value.trim();
    if (!title) return;
    const cardRef = parseTrelloCardUrl(title); // a pasted Trello card link: the task is filled from the card
    const fields = {
      title,
      status: state.addStatus ? cleanStatus(form.elements.status.value) : null,
      note: form.elements.note.value.trim(),
      dueDate: state.addRepeat && !cardRef ? null : form.elements.due.value || null,
      repeat: state.addRepeat, // (a card link: none, set below)
      // Starts: only for a future day (today or earlier = on the list now).
      startDate: (!state.addRepeat || cardRef) && form.elements.start.value > state.sched.today ? form.elements.start.value : null,
      priority: state.addPrio,
      context: state.addCtx,
    };
    form.elements.title.value = '';
    clearTimeout(addSearch.timer);
    setAddQuery('');
    form.elements.status.value = '';
    state.addStatus = false;
    form.elements.note.value = '';
    form.elements.due.value = '';
    // On the Calendar, Starts stays on the selected day so several tasks can go there. On Tasks it
    // clears, so the next task doesn't stay off your list by accident.
    if (state.view !== 'calendar') form.elements.start.value = '';
    syncDateClears(form);
    form.elements.note.hidden = true;
    form.querySelector('[data-toggle-note]').textContent = 'Add note';
    state.addPrio = 'normal';
    state.addRepeat = null;
    guarded(async () => {
      if (cardRef) {
        const card = await getTrelloCard(cardRef);
        if (!card) { if (!form.elements.title.value) form.elements.title.value = title; return; } // keep the link to try again
        const already = state.tasks.find((x) => x.trelloCard === card.shortLink && !x.completedAt);
        if (already) { state.expandedId = already.id; render(); toast(`Already a task: ${already.title}`); return; }
        Object.assign(fields, fillFromCard({ note: fields.note }, card)); // always Work, never repeating
        const t = await addTask(fields);
        toast(`Added to Work from Trello: ${t.title}`);
        return;
      }
      const t = await addTask(fields);
      if (t.repeat) toastRepeat(t, 'Added. ');
      else if (t.startDate) toast(`Added. On your list from ${formatDay(t.startDate)}${t.dueDate ? `, due ${formatDay(t.dueDate)}` : ''}`);
      else if (t.dueDate) toast(`Added, due ${formatDay(t.dueDate)}`);
    });
    form.elements.title.focus();
  });
}

// ---------------------------------------------------------------- search as you type in Add a task
// Typing two or more characters in the Add box narrows the Tasks tab to the tasks that match
// (todayHtml), and lists the matches that aren't on screen (starting later, or on the Calendar tab,
// any match) at the bottom of the form, just above the list (renderAddMatches). Enter still adds the task; ↓ ↑ pick a match and Enter
// opens it; Escape steps back (drops the pick, then clears the box). Matching: core/search.js.
const MAX_ADD_MATCHES = 5;

/** Search for what's in the box (or stop, for a Trello link, a web address or too little text). */
function setAddQuery(value, { restoreScroll = true } = {}) {
  const was = searching();
  const v = String(value ?? '');
  const terms = parseTrelloCardUrl(v) || /^\s*https?:\/\//i.test(v) ? [] : searchTerms(v);
  addSearch.query = v;
  if (terms.join(' ') === addSearch.terms.join(' ')) return;
  addSearch.terms = terms;
  addSearch.activeId = null;
  if (!was && searching()) addSearch.savedScroll = window.scrollY;
  render();
  if (searching()) { if (state.view === 'today') window.scrollTo(0, 0); return; } // matches start at the top
  if (was && restoreScroll && addSearch.savedScroll != null) window.scrollTo(0, addSearch.savedScroll); // back where you were
  addSearch.savedScroll = null;
}

/** Empty the Add box and show everything again. */
function clearAddSearch(opts) {
  const box = $('#add').elements.title;
  box.value = '';
  clearTimeout(addSearch.timer);
  setAddQuery('', opts);
  queueAddPin();
}

function addMatchWhere(t) {
  const bits = [];
  if (t.context && knownCtx(t.context)) bits.push(ctxName(t.context));
  if (t.completedAt) bits.push('Done today');
  else if (isDaily(t)) {
    const next = dailyShowsToday(t, state.sched) ? null : nextRepeatDay(t.repeat, state.sched.today);
    bits.push(isEveryDay(t.repeat) ? 'Daily' : `Repeats ${describeRepeat(t.repeat)}`);
    if (next) bits.push(`Next ${formatDay(next)}`);
  }
  else if (t.startDate && t.startDate > state.sched.today) bits.push(`Starts ${formatDay(t.startDate)}`);
  else { const d = dueLabel(t); if (d) bits.push(d.text); }
  return bits.join(' · ');
}

/** The matches that aren't drawn in the view, under the Add box. */
function renderAddMatches() {
  const box = $('#add-matches');
  const form = $('#add');
  if (!box) return;
  const onScreen = new Set([...document.querySelectorAll('#view .task[data-id]')].map((li) => li.dataset.id));
  const rest = searching() && !form.hidden
    ? [...addSearch.hits].filter(([id]) => !onScreen.has(id)).map(([id, hit]) => ({ t: find(id), hit })).filter((x) => x.t)
      .sort((a, b) => Number(b.hit.title) - Number(a.hit.title)) // name matches first
    : [];
  box.hidden = !rest.length;
  box.innerHTML = rest.length ? `
    <div class="add-matches-head">Already added${state.view === 'today' ? ', not on the list today' : ''}</div>
    ${rest.slice(0, MAX_ADD_MATCHES).map(({ t, hit }) => {
      const sub = hit.title ? null : (t.subtasks || []).find((x) => x.id === hit.subs[0]);
      const where = addMatchWhere(t);
      return `<button type="button" class="add-match" data-act="search-open" data-id="${esc(t.id)}">
        <span class="t">${hl(t.title)}</span>
        ${sub ? `<span class="sub-hit">Subtask: ${hl(sub.title)}</span>` : ''}
        ${where ? `<span class="where">${esc(where)}</span>` : ''}</button>`;
    }).join('')}
    ${rest.length > MAX_ADD_MATCHES ? `<div class="add-matches-more">and ${rest.length - MAX_ADD_MATCHES} more: keep typing to narrow it down</div>` : ''}` : '';
  markAddPick();
}

/** What ↓ ↑ move through, top to bottom: the matches under the box, then the narrowed Tasks list. */
function addPickIds() {
  const rows = state.view === 'today' && searching() ? [...document.querySelectorAll('#view .task[data-id]')].map((li) => li.dataset.id) : [];
  return [...[...document.querySelectorAll('#add-matches [data-id]')].map((b) => b.dataset.id), ...rows];
}

function markAddPick(scroll = false) {
  if (addSearch.activeId && !addPickIds().includes(addSearch.activeId)) addSearch.activeId = null;
  for (const el of document.querySelectorAll('.search-pick')) el.classList.remove('search-pick');
  const id = addSearch.activeId;
  if (!id) return;
  const sel = `[data-id="${CSS.escape(id)}"]`;
  const el = (state.view === 'today' && document.querySelector(`#view .task${sel}`)) || document.querySelector(`#add-matches ${sel}`);
  el?.classList.add('search-pick');
  if (scroll) el?.scrollIntoView({ block: 'nearest' });
}

/** Open a match: clear the search and show the task. */
function openMatch(id) {
  if (!find(id)) return;
  clearAddSearch({ restoreScroll: false });
  showTask(id);
}

/** Show a task opened, on Tasks (or on the Calendar, if it starts later or next comes up another day). */
function showTask(id) {
  const t = find(id);
  if (!t) return;
  // Unfold the list (and block) it's in, so it's there to open. Trello tasks are always in Work's block.
  for (const k of t.trelloCard ? ['work', 'trello'] : [rootCtx(t.context), `sub-${t.context}`, t.source === 'skylight' ? 'skylight' : null]) {
    if (k && sectionState.collapsed.has(k)) setSectionCollapsed(k, false);
  }
  state.expandedId = id;
  const later = t.completedAt ? null
    : isDaily(t) ? (dailyShowsToday(t, state.sched) ? null : nextRepeatDay(t.repeat, state.sched.today))
      : t.startDate > state.sched.today ? t.startDate : null;
  if (later) {
    const [y, m] = later.split('-').map(Number);
    state.view = 'calendar';
    state.cal.year = y; state.cal.month0 = m - 1; state.cal.selected = later;
    $('#add').elements.start.value = later;
  } else {
    if (state.view === 'calendar') $('#add').elements.start.value = ''; // the Calendar's day doesn't come along (as in switchView)
    state.view = 'today';
  }
  render({ force: true });
  const row = document.querySelector(`#view .task[data-id="${CSS.escape(id)}"]`);
  if (row) {
    row.scrollIntoView({ block: 'center' });
    // Opened, it can be taller than the space under the tabs and Add form: then start at its name.
    const covered = Math.max(document.querySelector('.topbar').getBoundingClientRect().bottom, $('#add').getBoundingClientRect().bottom);
    if (row.getBoundingClientRect().top < covered) row.scrollIntoView({ block: 'start' });
  } else toast(`Not on the list today: ${t.title}`);
}

function wireAddSearch() {
  const box = $('#add').elements.title;
  box.setAttribute('aria-controls', 'add-matches');
  box.addEventListener('input', () => {
    clearTimeout(addSearch.timer);
    addSearch.timer = setTimeout(() => setAddQuery(box.value), box.value.trim() ? 120 : 0);
  });
  box.addEventListener('keydown', (e) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && searching()) {
      const ids = addPickIds();
      if (!ids.length) return;
      e.preventDefault();
      const i = ids.indexOf(addSearch.activeId);
      const next = e.key === 'ArrowDown' ? Math.min(i + 1, ids.length - 1) : i - 1; // ↑ past the first: back to just the box
      addSearch.activeId = next >= 0 ? ids[next] : null;
      markAddPick(true);
    } else if (e.key === 'Enter' && addSearch.activeId) {
      e.preventDefault(); // open the pick instead of adding
      openMatch(addSearch.activeId);
    } else if (e.key === 'Escape') {
      if (addSearch.activeId) { e.preventDefault(); addSearch.activeId = null; markAddPick(); }
      else if (box.value) { e.preventDefault(); clearAddSearch(); }
    }
  });
}

// ---------------------------------------------------------------- task rows
function taskRow(t, { drag = true, showDate = false, showContext = false, grouped = false, dailyDay = null, block = null } = {}) {
  if (searching()) drag = false; // the list is narrowed to what matches: no reordering against hidden neighbours
  const daily = isDaily(t);
  // On the Calendar, a repeating task on a day other than today can't be checked off from there.
  const otherDay = daily && dailyDay && dailyDay !== state.sched.today;
  const dailyDone = daily && !otherDay && dailyDoneToday(t, state.sched.today);
  const carry = carryInfo(t, state.sched);
  const ctx = t.context && knownCtx(t.context) ? `ctx-${t.context}` : 'ctx-none';
  const timers = listHasTimers(t.context, cats());
  const meta = [];
  if (carry.carried) meta.push('<span class="carried">Carried over</span>');
  if (daily && t.repeat.days === 'work') meta.push('<span class="daily-days">Work days</span>');
  else if (daily && !isEveryDay(t.repeat)) {
    const missed = otherDay ? null : repeatMissedSince(t, state.sched.today);
    if (missed) meta.push(`<span class="carried">From ${esc(formatDay(missed))}</span>`);
    const says = describeRepeat(t.repeat);
    meta.push(`<span class="daily-days">${esc(says.charAt(0).toUpperCase() + says.slice(1))}</span>`);
  }
  if (!t.completedAt && t.startDate && t.startDate > state.sched.today) meta.push(`<span class="starts">Starts ${esc(formatDay(t.startDate))}</span>`);
  if (t.priority === 'high') meta.push('<span class="flag">High</span>');
  if (showContext && t.context) meta.push(`<span class="ctx-${esc(t.context)}">${esc(ctxName(t.context))}</span>`);
  if (t.completedAt) { if (showDate && t.dueDate) meta.push(`<span>Due ${esc(formatDay(t.dueDate))}</span>`); }
  else if (!grouped && !daily) { const d = dueLabel(t); if (d) meta.push(`<span class="${d.cls}">${esc(d.text)}</span>`); }
  if (!t.completedAt && !t.dueDate && state.expandedId !== t.id) {
    const next = nextDueSubtask(t.subtasks);
    if (next) {
      const d = dueLabel(next);
      meta.push(`<span class="${d.cls} next-sub">Next: ${esc(next.title)}, ${esc(d.text.charAt(0).toLowerCase() + d.text.slice(1))}</span>`);
    }
  }
  if (t.source === 'granola') meta.push('<span class="src">Granola</span>');
  if (t.source === 'skylight') meta.push('<span class="src">Skylight</span>');
  if (t.trelloCard) meta.push('<span class="src trello-src">Trello</span>'); // phones only: the row's ↗ button is just the arrow there
  if (t.note && state.expandedId !== t.id) meta.push('<span>Note</span>');
  const open = state.expandedId === t.id;
  const subs = daily ? dailySubtasks(t, otherDay ? dailyDay : state.sched.today) : (t.subtasks || []); // fresh on other days
  const prog = subtaskProgress(subs);
  const live = subs.filter((s) => !s.archived); // archived ones are kept, just not listed
  // Folded (the default): only High priority and due-soon or overdue subtasks show. The pill unfolds the rest.
  const unfolded = subsOpen.has(t.id);
  let shown = subtasksToShow(subs, { expanded: unfolded, today: state.sched.today, dueSoonDays: state.settings.dueSoonDays });
  const hitSubs = new Set(searching() ? addSearch.hits.get(t.id)?.subs : []); // subtasks that match what's typed show too
  if (hitSubs.size) { const ids = new Set(shown.map((s) => s.id)); shown = live.filter((s) => ids.has(s.id) || hitSubs.has(s.id)); }
  const hiddenCount = live.length - shown.length;
  const showSubs = shown.length && !open && !t.completedAt && !dailyDone;
  const place = subTogglePlace();
  const subPill = prog.total ? `<button class="sub-toggle${prog.allDone ? ' all-done' : ''}" data-act="toggle-subs"
        ${!open && !t.completedAt && !dailyDone && !unfolded && hiddenCount ? `data-more="+${hiddenCount}"` : ''}
        aria-expanded="${unfolded}" aria-label="${prog.done} of ${prog.total} subtasks done, ${unfolded ? 'show only important subtasks' : 'show all subtasks'}"
        title="${unfolded ? 'Show only High priority and due-soon subtasks' : 'Show all subtasks'}"
        ${open || t.completedAt || dailyDone ? 'disabled' : ''}>${prog.done}/${prog.total}</button>` : '';
  // In 'aligned', a task with no subtasks keeps an empty slot the size of the pill so its name lines up.
  const pillFront = place === 'end' || place === 'after' ? '' : subPill || (place === 'aligned' ? '<span class="sub-slot" aria-hidden="true"></span>' : '');
  return `
  <li class="task ${ctx}${live.length ? ' has-subs' : ''}${t.completedAt ? ' done' : ''}${daily ? ' is-daily' : ''}${dailyDone ? ' daily-done' : ''}${drag ? '' : ' no-drag'}${carry.carried && !block ? ' is-carried' : ''}" data-id="${esc(t.id)}" data-group="${esc(daily ? 'daily' : block || dragGroup(t, state.sched))}">
    <div class="row${place === 'aligned' ? ' sub-aligned' : ''}">
      ${drag ? '<span class="drag" aria-hidden="true" title="Drag to reorder">⋮⋮</span>' : ''}
      <input type="checkbox" class="check" data-act="done" ${t.completedAt || dailyDone ? 'checked' : ''}${otherDay ? ' disabled title="Repeating tasks are checked off on the day"' : ''} aria-label="Mark ${esc(t.title)} done${daily ? ' for today' : ''}">
      ${pillFront}
      ${place === 'after' && subPill ? `<div class="title-wrap">
        <div class="title-line">
          <button class="title-btn" data-act="expand" aria-expanded="${open}"><span class="t">${hl(t.title)}</span></button>
          ${subPill}
        </div>
        ${meta.length ? `<span class="meta" data-act="expand">${meta.join('')}</span>` : ''}
      </div>` : `<button class="title-btn" data-act="expand" aria-expanded="${open}">
        <span class="t">${hl(t.title)}</span>
        ${meta.length ? `<span class="meta">${meta.join('')}</span>` : ''}
      </button>`}
      ${!t.completedAt && !dailyDone && !otherDay && timers ? timerButton(t) : ''}
      ${t.trelloCard ? `<a class="trello-open" data-act="trello-open" href="${esc(trelloCardUrl(t.trelloCard))}" target="_blank" rel="noopener"
        aria-label="Open the Trello card for ${esc(t.title)}" title="Open the Trello card"><span class="to-name">Trello </span>↗</a>` : ''}
      ${t.status ? `<button class="status-pill" data-act="edit-status" title="Status: ${esc(t.status)} (tap to change)">${esc(t.status)}</button>` : ''}
      ${place === 'end' ? subPill : ''}
    </div>
    ${showSubs ? `<ul class="subtasks">${shown.map((s) => `
      <li class="sub${s.done ? ' done' : ''}" data-sub="${esc(s.id)}">
        <input type="checkbox" class="sub-check" data-act="sub-done" ${s.done ? 'checked' : ''}${otherDay ? ' disabled' : ''} aria-label="Mark ${esc(s.title)} done">
        <button class="sub-title-btn" data-act="sub-rename" title="Change this name">
          <span class="sub-body"><span class="sub-title">${hl(s.title)}</span>${subMeta(s)}</span></button>
        ${!s.done && !otherDay && !t.completedAt && timers ? timerButton(t, s) : ''}
        ${s.done && !otherDay && !t.completedAt ? `<button class="sub-archive" data-act="sub-archive"
          title="Archive: take it off the list, keep the record" aria-label="Archive subtask ${esc(s.title)}">Archive</button>` : ''}
        ${s.status ? `<button class="status-pill sub-status" data-act="edit-sub-status" title="Status: ${esc(s.status)} (tap to change)">${esc(s.status)}</button>` : ''}
      </li>`).join('')}</ul>` : ''}
    ${(!t.context || !knownCtx(t.context)) && !t.completedAt ? `
      <div class="classify">Which list?
        ${listPickStyle('classify') === 'search' ? listPickHtml('classify', null)
          : allContexts(cats()).map((c) => `<button data-act="classify" data-val="${esc(c)}">${esc(ctxName(c))}</button>`).join('')}
      </div>` : ''}
    ${open ? editor(t) : ''}
  </li>`;
}

function subMeta(st) {
  const bits = [];
  if (st.priority === 'high') bits.push('<span class="flag">High</span>');
  if (!st.done) { const d = dueLabel(st); if (d) bits.push(`<span class="${d.cls}">${esc(d.text)}</span>`); }
  else if (st.dueDate) bits.push(`<span>Due ${esc(formatDay(st.dueDate))}</span>`);
  return bits.length ? `<span class="meta">${bits.join('')}</span>` : '';
}

function editor(t) {
  const pressed = (a, b) => `aria-pressed="${a === b}"`;
  const subs = isDaily(t) ? dailySubtasks(t, state.sched.today) : (t.subtasks || []);
  const live = subs.filter((s) => !s.archived);
  const archived = subs.filter((s) => s.archived);
  const doneCount = live.filter((s) => s.done).length;
  const showArchived = archivedOpen.has(t.id);
  return `
    <div class="editor">
      <div class="name-status">
        <label class="name-field">Task<input type="text" data-field="title" value="${esc(t.title)}" maxlength="500"></label>
        ${showTaskStatus(t)
          ? `<label class="status-field">Status<input type="text" data-field="status" value="${esc(t.status || '')}" data-status-input maxlength="60" placeholder="e.g. Waiting" autocomplete="off"></label>
        <button type="button" class="status-clear" data-act="status-clear" aria-label="Clear the status, or remove it when empty" title="Clear the status (when empty, remove it)">×</button>`
          : '<button class="toggle status-toggle" data-act="status-toggle" aria-pressed="false" title="Show a status beside the name">Status</button>'}
      </div>
      <label>Note<textarea data-field="note" rows="3" placeholder="Context, links, who asked">${esc(t.note)}</textarea></label>
      ${t.trelloCard ? trelloLine(t) : ''}
      <div class="line">
        ${(!listHasDaily(t.context, cats()) || t.trelloCard) && !isDaily(t) ? '' : `<label>Repeats<select data-repeat>${repeatOptions(t.repeat)}</select></label>${repeatMoreHtml(t.repeat)}`}
        ${isDaily(t) ? '' : `<label>Starts (optional)${dateField(`<input type="date" data-field="startDate" value="${esc(t.startDate || '')}" title="The day it joins your Tasks list">`, t.startDate)}</label>
        <label>Due (optional)${dateField(`<input type="date" data-field="dueDate" value="${esc(t.dueDate || '')}">`, t.dueDate)}</label>`}
        ${t.trelloCard ? '' : listPickStyle('editor') === 'search' ? `<label class="list-pick-field">List${listPickHtml('editor', t.context)}</label>`
          : `<div class="seg" role="group" aria-label="List">
          ${allContexts(cats()).map((c) => `<button data-act="ctx" data-val="${esc(c)}" ${pressed(t.context, c)}>${esc(ctxName(c))}</button>`).join('')}
        </div>`}
        <div class="seg" role="group" aria-label="Priority">
          <button data-act="prio" data-val="normal" ${pressed(t.priority, 'normal')}>Normal</button>
          <button data-act="prio" data-val="high" ${pressed(t.priority, 'high')}>High</button>
        </div>
      </div>
      <div class="sub-editor">
        <div class="sub-editor-head">Subtasks
          ${doneCount ? `<button class="link" data-act="archive-done">Archive ${doneCount} done</button>` : ''}
        </div>
        ${live.some((x) => x.dueDate) ? '<p class="sub-hint">A due date slots a subtask in by date; drag to put them in any order.</p>' : ''}
        ${live.length ? `<ul class="sub-edit-list" data-for="${esc(t.id)}">${live.map((s) => `
          <li class="sub-edit${s.done ? ' done' : ''}" data-sub="${esc(s.id)}" data-group="${esc(subtaskGroup(s))}">
            <span class="sub-drag" aria-hidden="true" title="Drag to reorder">⋮⋮</span>
            <input type="checkbox" class="sub-check" data-act="sub-done" ${s.done ? 'checked' : ''} aria-label="Done">
            <input type="text" data-sub-title value="${esc(s.title)}" maxlength="500" aria-label="Subtask">
            ${showSubStatus(t, s)
              ? `<input type="text" data-sub-status data-status-input value="${esc(s.status || '')}" maxlength="60" placeholder="Status" aria-label="Status for ${esc(s.title)}" autocomplete="off">
            <button type="button" class="status-clear" data-act="sub-status-clear" aria-label="Clear the status for ${esc(s.title)}, or remove it when empty" title="Clear the status (when empty, remove it)">×</button>`
              : '<button class="toggle status-toggle" data-act="sub-status-toggle" aria-pressed="false" title="Show a status beside the name">Status</button>'}
            <div class="sub-opts">
              <label class="date-pick">Due ${dateField(`<input type="date" data-sub-due value="${esc(s.dueDate || '')}" aria-label="Subtask due date (optional)">`, s.dueDate)}</label>
              <button class="toggle" data-act="sub-prio" aria-pressed="${s.priority === 'high'}" title="High priority">High</button>
              ${s.done ? '<button class="toggle" data-act="sub-archive" title="Archive: take it off the list, keep the record">Archive</button>' : ''}
              ${(() => { const d = !s.done && dueLabel(s); return d && d.cls !== 'due-later' ? `<span class="meta"><span class="${d.cls}">${esc(d.text)}</span></span>` : ''; })()}
              <button class="sub-delete" data-act="sub-del" aria-label="Delete subtask ${esc(s.title)}" title="Delete this subtask for good">Delete</button>
            </div>
          </li>`).join('')}</ul>` : ''}
        ${archived.length ? `
          <div class="sub-archived">
            <button class="link" data-act="toggle-archived" aria-expanded="${showArchived}">
              ${showArchived ? 'Hide' : 'Show'} archived (${archived.length})</button>
            ${showArchived ? `<ul class="sub-archived-list">${archived.map((s) => `
              <li class="sub-archived-item" data-sub="${esc(s.id)}">
                <span class="sub-title">${esc(s.title)}</span>
                <button class="plain" data-act="sub-restore" aria-label="Put ${esc(s.title)} back on the list">Restore</button>
                <button class="sub-del" data-act="sub-del" aria-label="Delete subtask ${esc(s.title)} for good" title="Delete for good">×</button>
              </li>`).join('')}</ul>` : ''}
          </div>` : ''}
        <div class="sub-new">
          <input type="text" data-sub-new="${esc(t.id)}" value="${esc(subDrafts[t.id]?.title || '')}" placeholder="Add a subtask" maxlength="500" aria-label="New subtask">
          ${dateField(`<input type="date" data-sub-new-due value="${esc(subDrafts[t.id]?.due || '')}" aria-label="New subtask due date (optional)" title="Due date (optional)">`, subDrafts[t.id]?.due)}
          <button class="plain" data-act="sub-add">Add</button>
        </div>
      </div>
      <div class="line end">
        <button class="danger" data-act="delete">Delete</button>
        <button class="plain" data-act="collapse">Close</button>
      </div>
    </div>`;
}

/** In a linked task's editor: open the card, today's time on the task (to enter on the card), and Unlink. */
function trelloLine(t) {
  const secs = cardDaySeconds(state.entries, t.id, state.sched.today, new Date(), tz());
  const running = runningEntries(state.entries).some((r) => r.taskId === t.id);
  return `
      <div class="line trello-line">
        <a class="plain trello-card" data-act="trello-open" href="${esc(trelloCardUrl(t.trelloCard))}" target="_blank" rel="noopener">Open Trello card ↗</a>
        ${secs ? `<span class="trello-today" title="Time tracked today on this task and its subtasks, to enter on the card">Today: ${esc(formatHm(secs))}${running ? ' so far' : ''}</span>` : ''}
        <button class="toggle" data-act="time-card-pin" data-card="${esc(t.trelloCard)}" aria-pressed="${isTimeCard(t.trelloCard)}" title="Always offer this card in the Time tab's card list, even after this task is finished">Always in Time list</button>
        <button class="link" data-act="trello-unlink" title="Stop linking this task to the Trello card">Unlink</button>
      </div>`;
}

/**
 * A block of tasks inside a list, right after Daily (Skylight in Home, Trello in Work, your own lists in either): only drawn when it
 * has tasks, reordered among themselves, and folds up on its own (remembered on this device, the same on
 * Tasks and the Calendar). Overdue ones stay in it rather than being pinned with the list's carried-over tasks.
 * `list` is your own list's id: its block uses that list's colour and pins its carried-over tasks on top of the block.
 */
function taskBlock(name, cls, label, key, tasks, list = null) {
  if (!tasks.length) return '';
  const folded = sectionState.collapsed.has(name) && !searching(); // matches are never folded away
  const id = `${list ? name : cls}-list-${key}`;
  return `
    <div class="${cls}-block${folded ? ' collapsed' : ''}">
      <h3 class="${cls}-head"><button class="section-toggle" data-act="toggle-section" data-section="${esc(name)}" aria-expanded="${!folded}" aria-controls="${esc(id)}">
        <span class="chev" aria-hidden="true">▾</span><span${list ? ` class="ctx-${esc(list)}"` : ''}>${esc(label)}</span> <span class="count">${tasks.length}</span></button></h3>
      <ul class="tasks sortable ${cls}-list" id="${esc(id)}" data-list="${esc(name)}-${esc(key)}"${folded ? ' hidden' : ''}>${tasks.map((t) => taskRow(t, { drag: true, block: list ? null : name })).join('')}</ul>
    </div>`;
}

function section(key, title, tasks, { secondary = false, emptyText = null, sortable = true, daily = [], dailyDone = 0, dailyDay = null, collapsible = false, skylight = [], trello = [], lists = [] } = {}) {
  const inLists = lists.reduce((n, l) => n + l.tasks.length, 0); // tasks in your own lists inside this one
  if (!tasks.length && !daily.length && !skylight.length && !trello.length && !inLists && !emptyText) return '';
  // Your own lists inside this one: each above or below its tasks (Settings > Lists).
  const ownBlocks = (place) => lists.filter((l) => findCategory(l.id, cats())?.place === place)
    .map((l) => taskBlock(`sub-${l.id}`, 'own', ctxName(l.id), key, l.tasks, l.id)).join('');
  // Repeating tasks: their own block at the top of the list, only once there's at least one. It's
  // called Daily until one that's weekly, monthly, ... is in it.
  const allDaily = daily.every((t) => isEveryDay(t.repeat));
  const dailyBlock = daily.length ? `
    <div class="daily-block">
      <h3 class="daily-head">${allDaily ? 'Daily' : 'Repeating'} <span class="count">${!dailyDay || dailyDay === state.sched.today
        ? `${dailyDone} of ${daily.length} done today` : `${daily.length} ${allDaily ? 'daily' : 'repeating'}`}</span></h3>
      <ul class="tasks sortable daily-list" data-list="daily-${key}">${daily.map((t) => taskRow(t, { drag: true, dailyDay, showContext: rootCtx(t.context) !== t.context })).join('')}</ul>
    </div>` : '';
  const blocks = dailyBlock + taskBlock('skylight', 'sky', 'Skylight', key, skylight) + taskBlock('trello', 'trello', 'Trello', key, trello)
    + ownBlocks('above');
  const blocksBelow = ownBlocks('below');
  const hasBlocks = daily.length || skylight.length || trello.length || inLists;
  // Today's Work, Home and App lists fold up under their heading; the count stays visible.
  if (collapsible) {
    const isCollapsed = sectionState.collapsed.has(key) && !searching();
    const count = tasks.length + daily.length + skylight.length + trello.length + inLists;
    const head = `<h2><button class="section-toggle" data-act="toggle-section" data-section="${esc(key)}" aria-expanded="${!isCollapsed}" aria-controls="section-${esc(key)}">
      <span class="chev" aria-hidden="true">▾</span><span class="section-title${/^c-/.test(key) ? ` ctx-${esc(key)}` : ''}">${esc(title)}</span> <span class="count">${count || ''}</span></button></h2>`;
    if (isCollapsed) return `<section class="section collapsed${secondary ? ' secondary' : ''}">${head}<div id="section-${esc(key)}" hidden></div></section>`;
    return `
  <section class="section${secondary ? ' secondary' : ''}">
    ${head}
    <div id="section-${esc(key)}">
    ${blocks}
    ${tasks.length
      ? `<ul class="tasks${sortable ? ' sortable' : ''}" data-list="${key}">${tasks.map((t) => taskRow(t, { drag: sortable })).join('')}</ul>`
      : hasBlocks ? '' : `<p class="empty">${esc(emptyText)}</p>`}
    ${blocksBelow}
    </div>
  </section>`;
  }
  return `
  <section class="section${secondary ? ' secondary' : ''}">
    <h2>${esc(title)} <span class="count">${tasks.length || ''}</span></h2>
    ${blocks}
    ${tasks.length
      ? `<ul class="tasks${sortable ? ' sortable' : ''}" data-list="${key}">${tasks.map((t) => taskRow(t, { drag: sortable })).join('')}</ul>`
      : hasBlocks ? '' : `<p class="empty">${esc(emptyText)}</p>`}
    ${blocksBelow}
  </section>`;
}

// ---------------------------------------------------------------- views
function renderView() {
  for (const b of document.querySelectorAll('.tabs button')) {
    if (b.dataset.view === state.view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  const view = $('#view');
  if (state.view === 'today') view.innerHTML = todayHtml();
  else if (state.view === 'calendar') view.innerHTML = calendarHtml();
  else if (state.view === 'import') view.innerHTML = skylightHtml();
  else if (state.view === 'time') view.innerHTML = timeHtml();
  else if (state.view === 'checklists') view.innerHTML = checklistsHtml();
  else if (state.view === 'notes') {
    const scrolled = $('#granola-dlg .settings-dlg-body')?.scrollTop;
    view.innerHTML = (state.noteOpen ? noteDetailHtml() : notesHtml()) + granolaWindowHtml();
    showGranolaWindow();
    if (scrolled) $('#granola-dlg .settings-dlg-body')?.scrollTo(0, scrolled); // a redraw keeps your place
  }
  else { view.innerHTML = settingsHtml(); showSettingsDialog(); }
  initSortables(view);
  initSubtaskSortables(view);
  initCategorySortable(view);
  initChecklistSortables(view);
  filterChecklist();
}

/** Notes > Edit: drag categories into your order. */
function initCategorySortable(root) {
  const ul = root.querySelector('ul.notecat-sort');
  if (!ul) return;
  window.Sortable.create(ul, {
    handle: '.notecat-drag',
    animation: 150,
    forceFallback: true,
    onStart: () => { dragging = true; },
    onEnd: (e) => {
      dragging = false;
      if (e.oldIndex === e.newIndex) { if (renderPending) render(); return; }
      const ids = [...ul.querySelectorAll('li[data-notecat-id]')].map((li) => li.dataset.notecatId);
      saveCategories(reorderCategories(state.settings.noteCategories, ids));
      render({ force: true });
    },
  });
}

/** Your own lists inside Work or Home, for section(): [{ id, tasks }]. `f` narrows them to what matches a search. */
const listsIn = (v, key, f = (l) => l) => (v.under[key] || []).map((id) => ({ id, tasks: f(v[id]) }));

function todayHtml() {
  const v = buildTodayView(state.tasks, state.sched, { categories: cats() });
  // Typing in Add a task narrows every list to what matches; tasks that aren't on this list
  // (starting later) are offered under the Add box instead (renderAddMatches).
  if (searching()) return searchTodayHtml(v, (l) => l.filter((t) => addSearch.hits.has(t.id)));
  const parts = [skylightErrorHtml(), dueBannerHtml()];
  if (state.sched.dayOff) parts.push(`<p class="day-off-note">Day off${state.sched.dayOff.name ? `: ${esc(state.sched.dayOff.name)}` : ''}. Home stays on top today.</p>`);
  if (v.startsLater.length) {
    const first = v.startsLater[0];
    parts.push(`<p class="hint starts-later">${v.startsLater.length === 1
      ? `1 task starts later (${esc(first.title)}, ${esc(formatDay(first.startDate))}).`
      : `${v.startsLater.length} tasks start later, the next on ${esc(formatDay(first.startDate))}.`}
      <button class="link" data-act="go-calendar" data-date="${esc(first.startDate)}">See Calendar</button></p>`);
  }
  if (v.unsorted.length) {
    parts.push(section('none', 'Needs sorting', v.unsorted));
  }
  for (const key of v.order) {
    const primary = key === state.sched.mode;
    const list = v[key];
    const label = ctxName(key);
    if (key === 'app') { parts.push(section('app', 'App', list, { secondary: true, collapsible: true })); continue; } // shown once it has tasks
    if (findCategory(key, cats())) { // your own lists: shown once they have tasks, below Work and Home
      const daily = v.dailyFor(key);
      parts.push(section(key, label, list, { secondary: true, collapsible: true, daily, dailyDone: v.dailyDone(daily) }));
      continue;
    }
    const daily = key === 'work' ? v.dailyWork : v.dailyHome;
    const opts = { daily, dailyDone: v.dailyDone(daily), collapsible: true, skylight: key === 'home' ? v.skylightHome : [], trello: key === 'work' ? v.trelloWork : [], lists: listsIn(v, key) };
    if (primary) parts.push(section(key, label, list, { ...opts, emptyText: key === 'work' ? 'No work tasks left today.' : 'Nothing on the home list.' }));
    // "for the next work day" only once today's work is over (or on a day off), not before work starts.
    else parts.push(section(key, key === 'work' && (state.sched.workDayOver || !state.sched.isWorkday) ? 'Work, for the next work day' : label, list, { ...opts, secondary: true }));
  }
  if (v.done.length) {
    parts.push(`<section class="section secondary"><h2>Done today <span class="count">${v.done.length}</span></h2>
      <ul class="tasks">${v.done.map((t) => taskRow(t, { drag: false, showContext: true })).join('')}</ul></section>`);
  }
  return parts.join('');
}

/** The Tasks tab while searching: only what matches, every list open, no banners or hints. */
function searchTodayHtml(v, f) {
  const n = addSearch.hits.size;
  const quoted = `“${esc(addSearch.query.trim())}”`;
  const parts = [`<p class="search-summary" role="status">${n
    ? `${n} task${n === 1 ? '' : 's'} match${n === 1 ? 'es' : ''} ${quoted}. <span class="keys">↓ to pick one, Enter adds a new task, Esc clears.</span>`
    : `Nothing matches ${quoted}. <span class="keys">Enter adds it as a new task, Esc clears.</span>`}
    <button type="button" class="link" data-act="search-clear">Clear</button></p>`];
  if (f(v.unsorted).length) parts.push(section('none', 'Needs sorting', f(v.unsorted)));
  for (const key of v.order) {
    const label = ctxName(key);
    const secondary = key !== state.sched.mode;
    if (key === 'app') { parts.push(section('app', 'App', f(v.app), { secondary: true, collapsible: true })); continue; }
    if (findCategory(key, cats())) {
      const daily = f(v.dailyFor(key));
      parts.push(section(key, label, f(v[key]), { secondary: true, collapsible: true, daily, dailyDone: v.dailyDone(daily) }));
      continue;
    }
    const daily = f(key === 'work' ? v.dailyWork : v.dailyHome);
    parts.push(section(key, label, f(v[key]), {
      secondary, collapsible: true, daily, dailyDone: v.dailyDone(daily),
      skylight: key === 'home' ? f(v.skylightHome) : [], trello: key === 'work' ? f(v.trelloWork) : [], lists: listsIn(v, key, f),
    }));
  }
  const done = f(v.done);
  if (done.length) {
    parts.push(`<section class="section secondary"><h2>Done today <span class="count">${done.length}</span></h2>
      <ul class="tasks">${done.map((t) => taskRow(t, { drag: false, showContext: true })).join('')}</ul></section>`);
  }
  return parts.join('');
}

function calendarHtml() {
  const c = state.cal;
  if (!c.year) {
    const [y, m] = state.sched.today.split('-').map(Number);
    c.year = y; c.month0 = m - 1; c.selected = state.sched.today;
  }
  const mode = state.settings.calendarMode;
  const dayOpts = {
    mode, today: state.sched.today, timeZone: resolveTimeZone(state.settings),
    workDate: state.sched.workDate, workDayOver: state.sched.workDayOver, workLists: state.sched.workLists,
  };
  const previewDay = state.sched.workDate > state.sched.today ? state.sched.workDate : null;
  const grid = monthGrid(c.year, c.month0).flat();
  const counts = {};
  const dailyOpts = { timeZone: dayOpts.timeZone, workDays: state.settings.workDays, settings: state.settings, today: state.sched.today };
  for (const d of grid) {
    const k = { w: 0, h: 0, a: 0, c: {}, n: 0, d: dailyForDay(state.tasks, d, dailyOpts).length };
    for (const t of tasksForDay(state.tasks, d, dayOpts)) {
      if (t.context === 'home') k.h++; else if (t.context === 'app') k.a++;
      else if (findCategory(t.context, cats())) { k.c[t.context] = (k.c[t.context] || 0) + 1; k.n++; } else k.w++;
    }
    if (k.w || k.h || k.a || k.n || k.d) counts[d] = k;
  }
  const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' })
    .format(new Date(c.year, c.month0, 1));
  const dows = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => `<div class="dow" aria-hidden="true">${d}</div>`).join('');
  const days = grid.map((d) => {
    const n = counts[d];
    // One Daily dot (not one per daily task) so dated tasks stay easy to spot.
    const dots = n ? `${n.d ? '<i class="dly"></i>' : ''}${'<i class="w"></i>'.repeat(Math.min(n.w, 3))}${'<i class="h"></i>'.repeat(Math.min(n.h, 3))}${Object.keys(n.c).map((id) => `<i class="ctx-${esc(id)}"></i>`).join('')}${'<i class="ap"></i>'.repeat(Math.min(n.a, 2))}` : '';
    const inMonth = Number(d.slice(5, 7)) === c.month0 + 1;
    const total = n ? n.w + n.h + n.a + n.n + n.d : 0;
    const off = dayOffInfo(d, state.settings);
    return `<button class="cal-day${inMonth ? '' : ' out'}${d === state.sched.today ? ' today' : ''}${off ? ' off' : ''}" data-act="pick-day" data-date="${d}"
      aria-pressed="${d === c.selected}" aria-label="${esc(formatDay(d, { weekday: 'long', month: 'long', day: 'numeric' }))}${off ? `, day off${off.name ? ` (${esc(off.name)})` : ''}` : ''}, ${total} open"${off ? ` title="Day off${off.name ? `: ${esc(off.name)}` : ''}"` : ''}>
      <span>${Number(d.slice(8))}</span><span class="dots">${dots}</span></button>`;
  }).join('');
  // Same lists and order as the Tasks page: Needs sorting, then Work/Home by work hours, each in your order.
  const v = buildTodayView(tasksForDay(state.tasks, c.selected, dayOpts), state.sched, { includeNotStarted: true, categories: cats() });
  const dayDaily = dailyForDay(state.tasks, c.selected, dailyOpts);
  const isToday = c.selected === state.sched.today;
  const total = [...v.order, ...v.under.work, ...v.under.home].reduce((sum, key) => sum + v[key].length, v.unsorted.length) + dayDaily.length + v.skylightHome.length + v.trelloWork.length;
  const lists = [section('cal-none', 'Needs sorting', v.unsorted)];
  const dailyKey = (t) => (knownCtx(t.context) && t.context !== 'app' ? rootCtx(t.context) : 'home'); // a daily task's list on the Calendar
  for (const key of v.order) {
    const daily = key === 'app' ? [] : dayDaily.filter((t) => dailyKey(t) === key);
    lists.push(section(`cal-${key}`, ctxName(key), v[key], {
      daily,
      dailyDone: isToday ? daily.filter((t) => dailyDoneToday(t, state.sched.today)).length : 0,
      dailyDay: c.selected,
      skylight: key === 'home' ? v.skylightHome : [],
      trello: key === 'work' ? v.trelloWork : [],
      lists: listsIn(v, key),
    }));
  }
  const pressed = (m) => `aria-pressed="${mode === m}"`;
  return `
  <div class="cal">
    <div class="cal-head">
      <h2>${esc(monthLabel)}</h2>
      <div class="nav">
        <button class="plain" data-act="cal-prev" aria-label="Previous month">‹</button>
        <button class="plain" data-act="cal-today">Today</button>
        <button class="plain" data-act="cal-next" aria-label="Next month">›</button>
      </div>
    </div>
    <div class="seg cal-mode" role="group" aria-label="Show tasks on the calendar">
      <button data-act="cal-mode" data-val="until-due" ${pressed('until-due')}>Every day until due</button>
      <button data-act="cal-mode" data-val="due-only" ${pressed('due-only')}>Due date only</button>
    </div>
    <div class="cal-grid">${dows}${days}</div>
  </div>
  <div class="cal-day-head">
    <h2>${esc(formatDay(c.selected, { weekday: 'long', month: 'short', day: 'numeric' }))} <span class="count">${total || ''}</span></h2>
    ${(() => { const off = dayOffInfo(c.selected, state.settings); return off ? `<p class="day-off-note" style="margin:0 14px 4px">Day off${off.name ? `: ${esc(off.name)}` : ''}</p>` : ''; })()}
    <p class="hint">${mode === 'until-due'
      ? 'Open tasks from the day they start (or were added) through their due date.'
      : 'Tasks due or starting this day.'}${c.selected === previewDay
      ? ' Also unfinished tasks with no due date and tasks carried over, since they move to this day\'s list.'
      : ''} ${c.selected > state.sched.today
        ? 'Tasks you add above join your Tasks list on this day; set Due as well if there\'s a deadline.'
        : 'Tasks you add above go on your Tasks list now.'}</p>
  </div>
  ${total ? lists.join('') : `<p class="empty">${mode === 'until-due' ? 'No open tasks run through this day.' : 'Nothing due this day.'}</p>`}`;
}

// ---------------------------------------------------------------- Time tab
/** Display name and list for a time line: subtasks show under their task. */
function timeLineInfo(x) {
  const t = find(x.taskId);
  const st = x.subtaskId ? (t?.subtasks || []).find((s2) => s2.id === x.subtaskId) : null;
  return {
    title: x.subtaskId ? (st?.title ?? x.title) : (t?.title ?? x.title ?? 'Task'),
    taskTitle: t?.title ?? null,
    context: t?.context ?? x.context ?? null,
  };
}
const lineFor = (key, day) => Object.values(dayTotals(state.entries, new Date(), tz())[day] || {}).find((x) => x.key === key);
const splitKey = (key) => { const [taskId, subId] = key.split('|'); return { taskId, subtaskId: subId || null }; };

/** Group a day's lines: each task's own time, then its subtasks' times indented under it. */
function groupLines(lines) {
  const groups = new Map();
  for (const x of lines) {
    const g = groups.get(x.taskId) || { taskId: x.taskId, own: null, subs: [], total: 0 };
    if (x.subtaskId) g.subs.push(x); else g.own = x;
    g.total += x.seconds;
    groups.set(x.taskId, g);
  }
  return [...groups.values()].sort((a, b) => b.total - a.total);
}

function timeHtml() {
  const today = state.sched.today;
  const days = weekDays(state.timeWeek || today);
  const totals = dayTotals(state.entries, new Date(), tz());
  const runKeys = runningKeys();
  let weekTotal = 0;
  const perLine = {};
  const lineRow = (x, d, isSub) => {
    const editing = state.timeEdit && state.timeEdit.day === d && state.timeEdit.key === x.key;
    const live = runKeys.has(x.key) && d === today;
    return `<li class="time-row${isSub ? ' time-sub' : ''}${live ? ' running' : ''}">
      <span class="time-title">${isSub ? '<span class="sub-mark" aria-hidden="true">›</span>' : `<span class="ctx-dot ctx-${esc(x.context || 'none')}"></span>`}${esc(x.title)}</span>
      ${editing ? `<span class="time-edit">
          <input type="text" data-time-input value="${esc(formatDuration(x.seconds))}" aria-label="Time for ${esc(x.title)} (h:mm)">
          <button class="primary" data-act="time-save">Save</button><button class="plain" data-act="time-cancel">Cancel</button></span>`
        : `<button class="time-val" data-act="time-edit" data-day="${d}" data-key="${esc(x.key)}" title="Change this time"${live ? ` data-live-time="${esc(x.key)}"` : ''}>${esc(formatDuration(x.seconds, { seconds: live }))}</button>`}
    </li>`;
  };
  lookUpWeekTasks(days, totals);
  const cardGroups = timeCardGroups(days, totals);
  const always = state.settings.timeCards || [];
  const dayBlocks = days.map((d) => {
    const lines = Object.values(totals[d] || {})
      .filter((x) => x.seconds > 0 || (runKeys.has(x.key) && d === today))
      .map((x) => ({ ...x, ...timeLineInfo(x) }));
    const dayTotal = lines.reduce((n, x) => n + x.seconds, 0); // task and subtask time: all of it
    weekTotal += dayTotal;
    for (const x of lines) (perLine[x.key] ||= { ...x, seconds: 0 }).seconds += x.seconds;
    const rows = groupLines(lines).map((g) => {
      const own = g.own || { key: timeKey(g.taskId), taskId: g.taskId, subtaskId: null, seconds: 0, ...timeLineInfo({ taskId: g.taskId, title: g.subs[0]?.taskTitle }) };
      const ownRow = g.own ? lineRow(own, d, false)
        : `<li class="time-row"><span class="time-title"><span class="ctx-dot ctx-${esc(own.context || 'none')}"></span>${esc(g.subs[0]?.taskTitle ?? own.title)}</span><span class="time-none">–</span></li>`;
      return ownRow + assignRow(g.taskId, own.title, own.context, d, cardGroups) + g.subs.sort((a, b) => b.seconds - a.seconds).map((x) => lineRow(x, d, true)).join('');
    }).join('');
    const addOpen = state.timeAddDay === d;
    // Choices for "+ Add time": open Work tasks (your lists inside Work too, if they have timers) and their open subtasks, plus Work time already on this week. A to Z.
    const choices = [];
    for (const t of state.tasks.filter((x) => rootCtx(x.context) === 'work' && listHasTimers(x.context, cats()) && (!x.completedAt || x.completedOn === today))) {
      choices.push({ key: timeKey(t.id), label: t.title });
      for (const st of (t.subtasks || []).filter((x) => !x.archived)) choices.push({ key: timeKey(t.id, st.id), label: `${t.title} › ${st.title}` });
    }
    for (const x of Object.values(perLine)) if (rootCtx(x.context) === 'work' && !choices.some((c) => c.key === x.key)) choices.push({ key: x.key, label: x.subtaskId ? `${x.taskTitle ?? 'Task'} › ${x.title}` : x.title });
    choices.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }));
    return `<section class="time-day${d === today ? ' today' : ''}">
      <h3><span>${esc(formatDay(d, { weekday: 'long', month: 'short', day: 'numeric' }))}</span><span class="time-total">${dayTotal ? esc(formatDuration(dayTotal)) : ''}</span></h3>
      ${rows ? `<ul class="time-list">${rows}</ul>` : '<p class="empty">No time logged.</p>'}
      ${addOpen ? (choices.length ? `<div class="time-add">
          <select data-time-task aria-label="Work task or subtask">${choices.map((c) => `<option value="${esc(c.key)}">${esc(c.label)}</option>`).join('')}</select>
          <input type="text" data-time-add-input placeholder="1:30" aria-label="Time to add (h:mm)">
          <button class="primary" data-act="time-add-save" data-day="${d}">Add</button><button class="plain" data-act="time-cancel">Cancel</button>
        </div>` : `<div class="time-add"><p class="hint" style="margin:0">No open Work tasks to add time to.</p><button class="plain" data-act="time-cancel">Cancel</button></div>`) : `<div class="time-day-actions"><button class="link" data-act="time-add" data-day="${d}">+ Add time</button>${cardTimeOn([d]) ? `<button class="link" data-act="time-claude" data-day="${d}" title="Copy a prompt for Claude that enters this day's Trello time on this date">Copy for Claude</button>` : ''}</div>`}
    </section>`;
  }).join('');
  const taskTotals = Object.values(perLine).sort((a, b) => b.seconds - a.seconds)
    .map((x) => `<li><span class="time-title"><span class="ctx-dot ctx-${esc(x.context || 'none')}"></span>${esc(x.subtaskId ? `${x.taskTitle ?? 'Task'} › ${x.title}` : x.title)}</span><span>${esc(formatDuration(x.seconds))}</span></li>`).join('');
  const isThisWeek = days.includes(today);
  return `
  <div class="panel time-panel">
    <div class="time-head">
      <h2>${isThisWeek ? 'This week' : `Week of ${esc(formatDay(days[0], { month: 'short', day: 'numeric' }))}`}</h2>
      <div class="nav">
        <button class="plain" data-act="time-prev" aria-label="Previous week">‹</button>
        ${isThisWeek ? '' : '<button class="plain" data-act="time-this-week">This week</button>'}
        <button class="plain" data-act="time-next" aria-label="Next week"${isThisWeek ? ' disabled' : ''}>›</button>
      </div>
    </div>
    <div class="time-week-row"><p class="time-week-total">Week total <strong>${esc(formatDuration(weekTotal))}</strong></p>${cardTimeOn(days) ? `<button class="plain" data-act="time-claude" title="Copy a prompt for Claude that enters this week's Trello time, each on its own day">Copy for Claude</button>` : ''}</div>
    ${taskTotals ? `<details class="time-by-task"${state.timeByTaskOpen ? ' open' : ''}><summary>By task</summary><ul>${taskTotals}</ul></details>` : ''}
    ${days.some((d) => Object.values(state.settings.timeAssign?.[d] || {}).includes('split')) ? `<label class="time-split-count">Split time goes to
      <input type="number" min="1" max="10" step="1" data-split-cards value="${esc(String(state.settings.splitCards ?? 2))}" aria-label="How many active cards split time is shared between"> random active cards each day</label>` : ''}
    ${always.length ? `<div class="time-cards"><span>Always in the card list:</span> ${always.map((c) => `<span class="time-card">${esc(timeCardName(c))}<button class="link" data-act="time-card-pin" data-card="${esc(c.card)}" aria-label="Stop always showing ${esc(timeCardName(c))}" title="Stop always showing this card">×</button></span>`).join(' ')}</div>` : ''}
    <p class="hint" style="margin:0">Tap a time to correct it. Subtasks have their own times, shown under their task. A timer still running when work hours end stops by itself at that time. Copy for Claude copies a prompt to paste into Claude in your browser: it enters the time on each Trello card, on the day it was tracked. For a task with no card, pick under it where that day's time goes: a card, or split between active cards (in the ${esc(ACTIVE_LISTS.length)} working lists on the ${esc(ACTIVE_BOARD)} board). To keep a card in that list all the time, open its task on the Tasks tab and press Always in Time list.</p>
  </div>
  ${dayBlocks}`;
}

/** The Claude prompt for the Trello time on `days` (see claudeTimePrompt). */
const cardTimePrompt = (days, { tasks = [...state.tasks, ...[...lookedUp.values()].filter(Boolean)], cardNames, activeCards = null } = {}) =>
  claudeTimePrompt({ days, entries: state.entries, tasks, now: new Date(), tz: tz(), cardNames, activeCards,
    assign: state.settings.timeAssign || {}, splitCount: state.settings.splitCards ?? 2 });
/** Show Copy for Claude: time on a card or to split, or on a Work task finished on an earlier day (it may have one: looked up when copying). */
const cardTimeOn = (days) => {
  const r = cardTimePrompt(days);
  return r.count > 0 || r.splitUsed || r.skipped.some((x) => x.reason === 'unknown' && rootCtx(x.context) === 'work');
};

// Tasks finished on an earlier day aren't loaded; the Time tab looks up the ones with time in the
// week shown (in the background), so it knows their cards. id -> task, or null if there's none.
const lookedUp = new Map();
const lookupTried = new Map(); // id -> when a failed lookup was tried (tried again after a minute)
const knownTask = (id) => find(id) || lookedUp.get(id) || null;
function lookUpWeekTasks(days, totals) {
  const now = Date.now();
  const ids = [...new Set(days.flatMap((d) => Object.values(totals[d] || {}).map((x) => x.taskId)))]
    .filter((id) => !find(id) && !lookedUp.has(id) && !(now - (lookupTried.get(id) || 0) < 60000));
  if (!ids.length) return;
  for (const id of ids) lookupTried.set(id, now);
  lookUpTasks(ids).then((found) => {
    if (!found) return; // offline: tried again later
    for (const id of ids) lookedUp.set(id, found.find((t) => t.id === id) || null);
    if (state.view === 'time') render({ force: true });
  });
}

/** Trello cards with time on `days` (from their linked tasks), A to Z: [{ card, label }]. */
function cardsWorkedOn(days, totals) {
  const out = new Map();
  for (const d of days) for (const x of Object.values(totals[d] || {})) {
    const t = knownTask(x.taskId);
    if (t?.trelloCard && x.seconds > 0 && !out.has(t.trelloCard)) out.set(t.trelloCard, t.title);
  }
  return [...out].map(([card, label]) => ({ card, label })).sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }));
}

// The active cards, for the Time tab's card list: read from Trello in the background when the tab
// is shown, again after 5 minutes (a minute after a failure). The last ones read stay meanwhile.
const activeList = { cards: null, error: null, at: 0, busy: false };
function loadActiveCards() {
  if (activeList.busy || Date.now() - activeList.at < (activeList.error ? 60000 : 300000)) return;
  activeList.busy = true;
  activeCardsFromTrello().then((r) => {
    activeList.busy = false;
    activeList.at = Date.now();
    activeList.error = r.cards ? null : r.error || 'Trello request failed';
    if (r.cards) activeList.cards = r.cards.map((c) => ({ card: c.shortLink, label: c.name || `Card ${c.shortLink}` }));
    if (state.view === 'time') render(); // not forced: a list you have open stays open
  });
}

const isTimeCard = (card) => (state.settings.timeCards || []).some((c) => c.card === card);
/** An always-shown card's name: its task's while there is one, else the one saved with it. */
const timeCardName = (c) => state.tasks.find((t) => t.trelloCard === c.card)?.title ?? c.name;

/** The Time tab's card list (see cardChoices). */
const timeCardGroups = (days, totals) => cardChoices({
  always: (state.settings.timeCards || []).map((c) => ({ card: c.card, label: timeCardName(c) })),
  tasks: state.tasks.filter((t) => t.trelloCard).map((t) => ({ card: t.trelloCard, label: t.title })),
  active: activeList.cards || [],
  worked: cardsWorkedOn(days, totals),
});

// Names of cards picked earlier that aren't in the list any more (moved on in Trello, say). card -> name, or null while it isn't known.
const pickedNames = new Map();
function pickedCardName(card) {
  if (!pickedNames.has(card)) {
    pickedNames.set(card, null);
    trelloCardNames([card]).then((names) => {
      if (!names[card]) { setTimeout(() => pickedNames.delete(card), 60000); return; } // tried again later
      pickedNames.set(card, names[card]);
      if (state.view === 'time') render();
    });
  }
  return pickedNames.get(card) ?? `Card ${card}`;
}

/** Always offer a card on the Time tab, or stop. */
function toggleTimeCard(card) {
  const cur = state.settings.timeCards || [];
  const was = cur.find((c) => c.card === card);
  if (!was && cur.length >= MAX_TIME_CARDS) { toast(`You can always show up to ${MAX_TIME_CARDS} cards. Remove one on the Time tab first.`); return; }
  const save = (timeCards) => {
    const next = normalizeSettings({ ...state.settings, timeCards });
    state.settings = next;
    render();
    guarded(() => db.saveSettings(next));
  };
  const name = was ? timeCardName(was) : state.tasks.find((t) => t.trelloCard === card)?.title ?? '';
  save(was ? cur.filter((c) => c !== was) : [...cur, { card, name }]);
  if (was) toast(`No longer always in the Time tab's card list: ${name}`, { label: 'Undo', run: () => { if (!isTimeCard(card)) save([...(state.settings.timeCards || []), was]); } });
  else toast(`Always in the Time tab's card list: ${name}`);
}

/** Under a task with no card of its own (not Home): where its time on day `d` goes for Copy for Claude. */
function assignRow(taskId, title, context, d, groups) {
  const t = knownTask(taskId);
  const cur = state.settings.timeAssign?.[d]?.[taskId] || '';
  // One picked before its list moved into Home still shows, so it can be changed.
  if (t?.trelloCard || (!cur && rootCtx(t?.context ?? context) === 'home')) return '';
  loadActiveCards();
  const opt = (v, label) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
  const listed = !cur || cur === 'split' || groups.some((g) => g.cards.some((c) => c.card === cur));
  const note = activeList.cards ? '' : activeList.error ? `Couldn't load active cards: ${activeList.error}` : 'Loading active cards…';
  return `<li class="time-assign"><select data-time-assign data-day="${d}" data-task="${esc(taskId)}" aria-label="Trello card for ${esc(title)} on ${esc(formatDay(d))}">
    ${opt('', 'Not sent to Trello')}${opt('split', 'Split between active cards')}
    ${listed ? '' : opt(cur, `→ ${[...lookedUp.values()].find((x) => x?.trelloCard === cur)?.title ?? pickedCardName(cur)}`)}
    ${groups.map((g) => `<optgroup label="${esc(g.label)}">${g.cards.map((c) => opt(c.card, `→ ${c.label}`)).join('')}</optgroup>`).join('')}
    ${note ? `<option disabled>${esc(note)}</option>` : ''}</select></li>`;
}

/** Save where a task's time on a day goes (value '' = nowhere). */
function setTimeAssign(day, taskId, value) {
  const all = { ...(state.settings.timeAssign || {}) };
  const forDay = { ...(all[day] || {}) };
  if (value) forDay[taskId] = value; else delete forDay[taskId];
  if (Object.keys(forDay).length) all[day] = forDay; else delete all[day];
  const next = normalizeSettings({ ...state.settings, timeAssign: all });
  state.settings = next;
  render({ force: true });
  guarded(() => db.saveSettings(next));
}

/** The active cards to split time between, from Trello: { cards, missingLists } or { error }. */
async function activeCardsFromTrello() {
  try {
    return await Promise.race([store.trelloActiveCards(ACTIVE_BOARD, [...ACTIVE_LISTS]),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Trello took too long')), 12000))]);
  } catch (err) { return { error: err.message || 'Trello request failed' }; }
}

/** Finished tasks from earlier days, read from the database (only open tasks and today's done ones are loaded). null if it can't be read. */
async function lookUpTasks(ids) {
  if (!ids.length) return [];
  try {
    return await Promise.race([store.loadTasksByIds(ids), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))]);
  } catch { return null; }
}

/** Each card's name as it is in Trello now (so Claude's title check matches), by short link. Cards it can't read are left out. */
async function trelloCardNames(cards) {
  const names = {};
  const timeout = new Promise((res) => setTimeout(res, 8000));
  await Promise.race([timeout, Promise.all([...new Set(cards)].map(async (c) => {
    try { const card = await store.trelloCard(c); if (card?.name) names[c] = card.name; } catch { /* the task's name is used */ }
  }))]);
  return names;
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.append(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* not allowed */ }
  ta.remove();
  return ok;
}

/** Copy for Claude: one day (data-day) or the week shown. */
async function copyTimePrompt(day) {
  const days = day ? [day] : weekDays(state.timeWeek || state.sched.today).filter((d) => d <= state.sched.today);
  const first = cardTimePrompt(days);
  const missing = [...new Set(first.skipped.filter((x) => x.reason === 'unknown').map((x) => x.taskId))];
  if (!first.count && !missing.length) { toast('No time on Trello cards to enter.'); return; }
  toast('Getting the cards from Trello…');
  // Tasks finished on an earlier day aren't loaded: read them, for their card links.
  const found = await lookUpTasks(missing);
  for (const t of found || []) lookedUp.set(t.id, t);
  const tasks = [...state.tasks, ...[...lookedUp.values()].filter(Boolean)];
  // Split time: read the active cards from Trello (only when some time is to be split).
  const active = cardTimePrompt(days, { tasks }).splitUsed ? await activeCardsFromTrello() : null;
  const activeCards = active?.cards ?? null;
  const withCards = cardTimePrompt(days, { tasks, activeCards });
  const activeNames = new Set((activeCards || []).map((c) => c.shortLink));
  const names = await trelloCardNames(withCards.cards.filter((c) => !activeNames.has(c)));
  // A card Trello couldn't name now: the name it had in the Time tab's list, not the name of the task sent to it.
  const known = Object.fromEntries([...(state.settings.timeCards || []).map((c) => [c.card, timeCardName(c)]),
    ...tasks.filter((t) => t.trelloCard).map((t) => [t.trelloCard, t.title]),
    ...[...pickedNames].filter(([, name]) => name), ...(activeList.cards || []).map((c) => [c.card, c.label]),
    ...(activeCards || []).filter((c) => c.name).map((c) => [c.shortLink, c.name])]);
  const { text, count, skipped, running } = cardTimePrompt(days, { tasks, cardNames: { ...known, ...names }, activeCards });
  if (!text) { toast(`No time on Trello cards to enter.${found ? '' : ' Tasks finished on earlier days couldn\'t be looked up: are you online?'}`); return; }
  if (!(await copyText(text))) { toast('Couldn\'t copy to the clipboard.'); return; }
  const n = (reason) => skipped.filter((x) => x.reason === reason).length;
  const notes = [
    n('no-card') ? `${n('no-card')} left out: no Trello card` : '',
    n('unknown') ? `${n('unknown')} left out: ${found ? 'task deleted' : 'finished tasks couldn\'t be looked up (offline?)'}` : '',
    n('under') ? `${n('under')} left out: 10 minutes or less` : '',
    n('no-active-cards') ? `${n('no-active-cards')} left out: no active cards to split between (${active?.error || `none in those lists on ${ACTIVE_BOARD}`})` : '',
    active?.missingLists?.length ? `lists not found on ${ACTIVE_BOARD}: ${active.missingLists.join(', ')}` : '',
    running ? 'a timer is still running, so today is the time so far' : '',
    withCards.cards.some((c) => !names[c] && !activeNames.has(c)) ? 'some card names couldn\'t be read from Trello, so the names DayTask has are used' : '',
  ].filter(Boolean);
  toast(`Copied ${count} ${count === 1 ? 'entry' : 'entries'} for Claude.${notes.length ? ` ${notes.join('; ')}.` : ''}`);
}

function timeTarget(key, line) {
  const { taskId, subtaskId } = splitKey(key);
  const live = timerTarget(taskId, subtaskId);
  return live || { id: taskId, subtaskId, title: line?.title ?? 'Task', context: line?.context ?? null };
}

async function saveTimeEdit() {
  const input = document.querySelector('input[data-time-input]');
  const secs = parseDuration(input?.value);
  if (secs === null) { toast('Enter a time like 1:30, 90m or 1.5h.'); return; }
  const { day, key } = state.timeEdit;
  const info = timeTarget(key, lineFor(key, day));
  state.timeEdit = null;
  document.activeElement?.blur();
  await guarded(() => commitTime(setDayTotal(state.entries, info, day, secs, new Date(), tz(), entryId)));
  toast(`${info.title}: ${formatDuration(secs)} on ${formatDay(day)}`);
}

async function saveTimeAdd() {
  const day = state.timeAddDay;
  const key = document.querySelector('select[data-time-task]')?.value;
  const secs = parseDuration(document.querySelector('input[data-time-add-input]')?.value);
  if (!key) return;
  if (secs === null || secs <= 0) { toast('Enter a time like 1:30, 90m or 1.5h.'); return; }
  const existing = lineFor(key, day);
  const info = timeTarget(key, existing);
  state.timeAddDay = null;
  document.activeElement?.blur();
  await guarded(() => commitTime(setDayTotal(state.entries, info, day, (existing?.seconds || 0) + secs, new Date(), tz(), entryId)));
  toast(`Added ${formatDuration(secs)} to ${info.title}`);
}

const REASONS = {
  other: 'Assigned to someone else',
  unassigned: 'No owner named',
  duplicate: 'Already imported',
  done: 'Already checked off in Granola',
};

/** What a Granola import did: added, other people's items, and skipped ones. */
function importResultHtml() {
  const r = state.importResult;
  if (!r) return '';
  const addable = r.skipped.filter((s) => s.reason === 'other' || s.reason === 'unassigned');
  const rest = r.skipped.filter((s) => s.reason !== 'other' && s.reason !== 'unassigned');
  const needsSort = r.added.filter((t) => !t.context).length;
  return `
  <div class="result">
    <h3>${r.added.length ? `Added ${r.added.length} from “${esc(r.meetingTitle)}”` : `Nothing new for you in “${esc(r.meetingTitle)}”`}</h3>
    ${!r.foundSection ? '<p class="why">No action items heading found, so only checkbox lines were read.</p>' : ''}
    ${r.added.length ? `<ul>${r.added.map((t) => `<li>${esc(t.title)}</li>`).join('')}</ul>` : ''}
    ${needsSort ? `<p class="why">${needsSort} need a work or home choice. They're at the top of Tasks under Needs sorting.</p>` : ''}
  </div>
  ${addable.length ? `<div class="result"><h3>Not assigned to you</h3><ul>${addable.map((s) =>
    `<li>${esc(s.item.title)} <span class="why">${esc(s.item.owner ? `Owner: ${s.item.owner}` : REASONS[s.reason])}</span>
     <button class="plain add-anyway" data-act="force-import" data-fp="${esc(s.item.fingerprint)}">Add anyway</button></li>`).join('')}</ul></div>` : ''}
  ${rest.length ? `<div class="result"><h3>Skipped</h3><ul>${rest.map((s) =>
    `<li>${esc(s.item.title)} <span class="why">${esc(REASONS[s.reason])}</span></li>`).join('')}</ul></div>` : ''}`;
}

/**
 * Notes > Manual: paste notes in place of a sync. A note's Add my action items to Tasks shows its result
 * here too, without the paste boxes.
 */
function granolaWindowHtml() {
  if (!state.granolaWindow) return '';
  const d = state.importDraft;
  const fromNote = state.granolaWindow === 'note';
  const body = fromNote ? (state.importResult ? '' : '<p class="hint" role="status" style="margin:0">Looking for your action items…</p>') : `
        <ol class="steps">
          <li>Open the meeting in Granola once the enhanced notes are ready.</li>
          <li>Copy all of the notes (desktop or phone) and paste them below.</li>
          <li>Items assigned to ${esc(state.settings.granolaAliases.join(' or '))} are added to your tasks straight away. Re-pasting the same notes won't duplicate them.</li>
        </ol>
        <label>Notes<textarea data-draft="text" rows="8" placeholder="Paste Granola notes here">${esc(d.text)}</textarea></label>
        <div class="two">
          <label>Meeting title (optional)<input type="text" data-draft="title" value="${esc(d.title)}" placeholder="Read from the notes"></label>
          <label>Meeting date<input type="date" data-draft="date" value="${esc(d.date || state.sched.today)}"></label>
        </div>
        <p class="hint" style="margin:0">This only adds tasks. The notes themselves aren't saved to this tab.</p>`;
  return `
    <dialog class="settings-dlg" id="granola-dlg" aria-labelledby="granola-dlg-title">
      <div class="settings-dlg-head">
        <h2 id="granola-dlg-title">${fromNote ? 'Action items' : 'Add Granola notes manually'}</h2>
        <button type="button" class="link settings-x" data-act="granola-window-close" aria-label="Close" title="Close">×</button>
      </div>
      <div class="settings-dlg-body">${body}
        ${importResultHtml()}
      </div>
      <div class="settings-dlg-foot">
        <button type="button" class="${fromNote ? 'primary' : 'plain'}" data-act="granola-window-close">Close</button>
        ${fromNote ? '' : `<button type="button" class="primary" data-act="import" ${state.importBusy ? 'disabled' : ''}>${state.importBusy ? 'Importing…' : 'Import action items'}</button>`}
      </div>
    </dialog>`;
}
function showGranolaWindow() {
  const dlg = $('#granola-dlg');
  if (dlg && !dlg.open) dlg.showModal();
}
function openGranolaWindow() {
  state.granolaWindow = 'manual';
  state.importResult = null;
  render({ force: true });
  $('#granola-dlg textarea')?.focus();
}
/** Notes you've pasted but not imported yet are kept for next time. */
function closeGranolaWindow() {
  if (state.importResult && state.granolaWindow === 'manual') state.importDraft = { text: '', title: '', date: '' };
  state.granolaWindow = null;
  state.importResult = null;
  render({ force: true });
}

function skylightHtml() {
  const r = state.skylightResult;
  const s = state.settings;
  const lists = s.skylightLists.length ? ` and items on ${s.skylightLists.map((l) => `“${esc(l)}”`).join(', ')}` : '';
  let result = '';
  if (r) {
    result = `
    <div class="result">
      <h3>${r.added.length ? `Added ${r.added.length} to Home` : 'Nothing new from Skylight'}</h3>
      ${r.added.length ? `<ul>${r.added.map((t) => `<li>${esc(t.title)}${t.dueDate ? ` <span class="why">${esc(formatDay(t.dueDate))}</span>` : ''}</li>`).join('')}</ul>` : ''}
      ${r.skipped.length ? `<p class="why">${r.skipped.length} already imported, skipped.</p>` : ''}
      ${r.warnings.map((w) => `<p class="why">${esc(w)}</p>`).join('')}
    </div>`;
  }
  return `
  <div class="panel">
    <h2>Skylight</h2>
    <p class="hint" style="margin:0">Pulls unfinished chores for ${esc(s.granolaAliases.join(' or ') || 'you')} from Skylight's chore chart${lists} into Home as High priority. Pressing it again only adds new ones. Names and lists are set in Settings &gt; Imports.</p>
    <div><button class="primary" data-act="skylight-pull" ${state.skylightBusy ? 'disabled' : ''}>${state.skylightBusy ? 'Pulling…' : 'Pull from Skylight'}</button></div>
    ${result}
  </div>`;
}

// ---------------------------------------------------------------- Settings: your own lists and days off
// Both are edited in the Settings form like everything else there, and kept by Save settings.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function catRowHtml(c) {
  return `<li class="cat-row" data-cat-id="${esc(c.id)}" style="--cat:${esc(c.color)}">
    <input type="color" data-cat-color value="${esc(c.color.toLowerCase())}" aria-label="Color for ${esc(c.name)}">
    <input type="text" data-cat-name value="${esc(c.name)}" maxlength="${MAX_CATEGORY_NAME}" aria-label="List name">
    <span class="cat-tools">
      <button type="button" class="plain" data-act="cat-up" aria-label="Move ${esc(c.name)} up" title="Move up">↑</button>
      <button type="button" class="plain" data-act="cat-down" aria-label="Move ${esc(c.name)} down" title="Move down">↓</button>
      <button type="button" class="danger" data-act="cat-del" aria-label="Remove the list ${esc(c.name)}">Remove</button>
    </span>
    <span class="cat-checks">
    <label class="chk" title="Start/stop timers on its tasks, counted on the Time tab"><input type="checkbox" data-cat-timers ${c.timers ? 'checked' : ''}>Timers</label>
    <label class="chk" title="Its tasks can repeat (daily, weekly, monthly and so on)"><input type="checkbox" data-cat-daily ${c.daily ? 'checked' : ''}>Daily / Repeats</label>
    </span>
    <span class="cat-where">
    <label class="where" title="On its own below Work and Home, or as a block inside one of them">Show <select data-cat-parent aria-label="Where ${esc(c.name)} shows">
      ${[['', 'On its own'], ['work', 'Under Work'], ['home', 'Under Home']].map(([v, l]) => `<option value="${v}"${(c.parent || '') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="where" data-cat-place-wrap title="Above or below the other tasks in Work or Home"${c.parent ? '' : ' hidden'}><select data-cat-place aria-label="${esc(c.name)}: above or below the other tasks">
      ${[['above', 'Above its tasks'], ['below', 'Below its tasks']].map(([v, l]) => `<option value="${v}"${(c.place || 'above') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    </span>
  </li>`;
}

/** Your lists as they stand in the Settings form (not yet saved). */
function formCategories(form) {
  return [...form.querySelectorAll('.cat-row')].map((li) => ({
    id: li.dataset.catId,
    name: li.querySelector('[data-cat-name]').value.replace(/\s+/g, ' ').trim(),
    color: li.querySelector('[data-cat-color]').value.toUpperCase(),
    timers: li.querySelector('[data-cat-timers]').checked,
    daily: li.querySelector('[data-cat-daily]').checked,
    parent: li.querySelector('[data-cat-parent]').value || null,
    place: li.querySelector('[data-cat-place]').value,
  }));
}

const fmtRange = (d) => (d.start === d.end
  ? formatDay(d.start, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  : `${formatDay(d.start, { month: 'short', day: 'numeric' })} – ${formatDay(d.end, { month: 'short', day: 'numeric', year: 'numeric' })}`);

function offRowHtml(d) {
  const past = d.end < state.sched.today;
  return `<li class="off-item${past ? ' past' : ''}" data-off="${esc(JSON.stringify(d))}">
    <span class="off-when">${esc(fmtRange(d))}</span><span class="off-name">${esc(d.name)}${past ? ' (past)' : ''}</span>
    <button type="button" class="plain off-del" data-act="off-del" aria-label="Remove the day off ${esc(fmtRange(d))}">×</button>
  </li>`;
}

/** The next date a yearly holiday falls on (today counts). */
function nextHoliday(h) {
  const y = Number(state.sched.today.slice(0, 4));
  for (const year of [y, y + 1, y + 2]) { const d = holidayDate(h, year); if (d && d >= state.sched.today) return d; }
  return null;
}

function holRowHtml(h) {
  const next = nextHoliday(h);
  return `<li class="off-item" data-hol="${esc(JSON.stringify(h))}">
    <span class="off-when">${esc(h.name || holidayRule(h))}</span>
    <span class="off-name">${esc(h.name ? holidayRule(h) : '')}${next ? `${h.name ? ' · ' : ''}next ${esc(formatDay(next, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }))}` : ''}</span>
    <button type="button" class="plain off-del" data-act="hol-del" aria-label="Remove the holiday ${esc(h.name || holidayRule(h))}">×</button>
  </li>`;
}

const formDaysOff = (form) => [...form.querySelectorAll('[data-off]')].map((li) => JSON.parse(li.dataset.off));
const formHolidays = (form) => [...form.querySelectorAll('[data-hol]')].map((li) => JSON.parse(li.dataset.hol));

/** Redraw the two lists from what's in them now, tidied (sorted, no repeats). */
function redrawOffLists(form, { daysOff = formDaysOff(form), holidays = formHolidays(form) } = {}) {
  const n = normalizeSettings({ daysOff, holidays });
  form.querySelector('#days-off-list').innerHTML = n.daysOff.map(offRowHtml).join('');
  form.querySelector('#holiday-list').innerHTML = n.holidays.map(holRowHtml).join('');
  form.querySelector('#days-off-empty').hidden = n.daysOff.length > 0;
  form.querySelector('#holiday-empty').hidden = n.holidays.length > 0;
  settingsDirty = true;
}

function listsSettingsHtml(s) {
  return `
    <h2>Lists</h2>
    <p class="hint" style="margin:0">Work and Home swap places with your work hours, and App holds ideas for this app. Lists you add here show below Work and Home, or as a block inside one of them (like Trello and Skylight) if you pick Under Work or Under Home; then also pick whether it goes above or below that list's own tasks. They keep this order (use the arrows to change it). Choose for each list whether its tasks get timers and can repeat.</p>
    <ul class="cat-list" id="cat-list">${s.categories.map(catRowHtml).join('')}</ul>
    <div class="cat-add">
      <input type="text" data-cat-new maxlength="${MAX_CATEGORY_NAME}" placeholder="New list, e.g. Side projects" aria-label="New list name">
      <button type="button" class="plain" data-act="cat-add">Add list</button>
    </div>
    <h2>Picking a list</h2>
    <p class="hint" style="margin:0">A search box is one button that opens your lists; type to narrow them. Buttons show every list side by side, which gets wide as you add lists.</p>
    <div class="list-pick-settings">
      ${[['add', 'Add a task'], ['classify', 'Tasks with no list ("Which list?")'], ['editor', 'Editing a task']].map(([k, label]) =>
        `<label>${label}<select name="listPicker-${k}">
          <option value="search"${s.listPicker[k] === 'search' ? ' selected' : ''}>Search box</option>
          <option value="buttons"${s.listPicker[k] === 'buttons' ? ' selected' : ''}>Buttons</option>
        </select></label>`).join('')}
    </div>`;
}

function daysOffSettingsHtml(s) {
  const months = MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('');
  return `
    <h2>Days off</h2>
    <p class="hint" style="margin:0">Days you won't be working, like vacation or a holiday. On these days Home stays on top all day, Work waits for your next work day, timers don't stop at your usual end time, and "Work days only" Daily tasks are skipped.</p>
    <ul class="off-list" id="days-off-list">${s.daysOff.map(offRowHtml).join('')}</ul>
    <p class="hint" id="days-off-empty" style="margin:0"${s.daysOff.length ? ' hidden' : ''}>No days off added.</p>
    <div class="off-add">
      <label>From<input type="date" data-off-start></label>
      <label>To (optional)${dateField('<input type="date" data-off-end>')}</label>
      <label class="grow">Name (optional)<input type="text" data-off-name maxlength="60" placeholder="e.g. Vacation"></label>
      <button type="button" class="plain" data-act="off-add">Add</button>
    </div>
    <h2 style="font-size:1rem">Every year</h2>
    <ul class="off-list" id="holiday-list">${s.holidays.map(holRowHtml).join('')}</ul>
    <p class="hint" id="holiday-empty" style="margin:0"${s.holidays.length ? ' hidden' : ''}>No yearly holidays added.</p>
    <div class="off-add">
      <label class="grow">Name<input type="text" data-hol-name maxlength="60" placeholder="e.g. Independence Day"></label>
      <label>Month<select data-hol-month>${months}</select></label>
      <label>Falls on<select data-hol-kind>
        <option value="date">A date</option><option value="weekday">A weekday</option></select></label>
      <label data-hol-date-wrap>Date<input type="number" data-hol-day min="1" max="31" value="1" style="width:5em"></label>
      <label data-hol-nth-wrap hidden>Which<select data-hol-nth>
        <option value="1">1st</option><option value="2">2nd</option><option value="3">3rd</option><option value="4">4th</option><option value="-1">Last</option></select></label>
      <label data-hol-wd-wrap hidden>Day<select data-hol-wd>${WEEKDAYS.map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select></label>
      <button type="button" class="plain" data-act="hol-add">Add</button>
    </div>
    <div><button type="button" class="plain" data-act="hol-us">Add common US holidays</button></div>
    <p class="hint" style="margin:0">A holiday that lands on a weekend isn't moved. If you get the Friday or Monday off instead, add that day above.</p>`;
}

/** The Settings groups: each is a button on the Settings page that opens a popup. */
const SETTINGS_GROUPS = [
  { id: 'hours', title: 'Work hours & time off' },
  { id: 'tasks', title: 'Tasks' },
  { id: 'imports', title: 'Imports' },
  { id: 'look', title: 'Appearance' },
  { id: 'account', title: 'Account & About' },
];
let settingsGroup = null; // the open Settings popup, kept open across redraws (e.g. a sync update)

function settingsSummary(id, s) {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  if (id === 'hours') {
    const d = s.workDays;
    const run = d.length > 2 && d.every((x, i) => i === 0 || x === d[i - 1] + 1);
    const days = !d.length ? 'No work days' : run ? `${names[d[0]]}–${names[d[d.length - 1]]}` : d.map((x) => names[x]).join(', ');
    const off = s.daysOff.length + s.holidays.length;
    return `${days}, ${formatClock(s.workStart)}–${formatClock(s.workEnd)}${off ? ` · ${off} day${off === 1 ? '' : 's'} off` : ''}`;
  }
  if (id === 'tasks') {
    const lists = s.categories.length;
    return `${lists ? `${lists} list${lists === 1 ? '' : 's'} of your own` : 'Work, Home and App'} · statuses · reminders ${s.dueSoonDays ? `${s.dueSoonDays} day${s.dueSoonDays === 1 ? '' : 's'} ahead` : 'on the day'}`;
  }
  if (id === 'imports') return `Granola and Skylight · pull on open ${s.skylightAutoPull ? 'on' : 'off'}`;
  if (id === 'look') return `Colors · ${{ auto: 'match device', light: 'light', dark: 'dark' }[s.theme]} · tabs${host.available ? ' · desktop window' : ''}`;
  return `Sign out · version ${WEB_VERSION}`;
}

function settingsHtml() {
  const s = state.settings;
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const body = {
    hours: `
    <h2>Work hours</h2>
    <div class="two">
      <label>Start<input type="time" name="workStart" value="${esc(s.workStart)}" required></label>
      <label>End<input type="time" name="workEnd" value="${esc(s.workEnd)}" required></label>
    </div>
    <div class="days" role="group" aria-label="Work days">
      ${names.map((n, i) => `<label><input type="checkbox" name="workDays" value="${i}" ${s.workDays.includes(i) ? 'checked' : ''}>${n}</label>`).join('')}
    </div>
    <label>Time zone<input type="text" name="timezone" value="${esc(resolveTimeZone(s))}"></label>
    <p class="hint" style="margin:0">During work hours your work list is on top. After hours the home list moves to the top and work waits below for the next work day. Due dates never change on their own.</p>
    <h2>End of the work day</h2>
    <label>Show the Extend day button this many minutes before work ends
      <input type="number" name="extendPromptMinutes" min="1" max="120" step="1" value="${esc(s.extendPromptMinutes)}" required></label>
    <label>Keep the button up this many minutes after work ends (0 = it goes away when work ends)
      <input type="number" name="extendAfterMinutes" min="0" max="240" step="1" value="${esc(s.extendAfterMinutes)}" required></label>
    <label>Default time Extend day adds (minutes)
      <input type="number" name="extendDefaultMinutes" min="5" max="480" step="5" value="${esc(s.extendDefaultMinutes)}" required></label>
    <fieldset class="radio-set">
      <legend>Home tasks go on top</legend>
      <label><input type="radio" name="homeOnTopAt" value="button" ${s.homeOnTopAt !== 'workEnd' ? 'checked' : ''}> When the Extend day button goes away</label>
      <label><input type="radio" name="homeOnTopAt" value="workEnd" ${s.homeOnTopAt === 'workEnd' ? 'checked' : ''}> When work hours end (the button stays up, and pressing it puts Work back on top)</label>
    </fieldset>
    <p class="hint" style="margin:0">${esc((() => {
      const end = s.workEnd.split(':').map(Number); const e = end[0] * 60 + end[1];
      const at = (m) => formatClock(`${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
      const shown = e - s.extendPromptMinutes, gone = e + s.extendAfterMinutes;
      if (s.homeOnTopAt === 'workEnd' && gone > e) return `With these settings the button appears at ${at(shown)}, Home goes on top at ${at(e)}, and the button stays up until ${at(gone)}. Pressing it before then puts Work back on top.`;
      return `With these settings the button appears at ${at(shown)} and Home goes on top at ${at(gone)} unless you extend.`;
    })())}</p>
    <div class="reset-day">
      <p class="hint" style="margin:0" id="day-order-now">Right now: ${esc(dayOrderSummary())}</p>
      <div><button type="button" class="plain" data-act="reset-day-order">Reset lists for today's hours</button></div>
      <p class="hint" style="margin:0">Clears today's Extend day or Switch to Home choice so Work and Home follow your work hours above (saving any changes here first). Your own task order isn't changed.</p>
    </div>
    ${daysOffSettingsHtml(s)}
`,
    tasks: `
    ${listsSettingsHtml(s)}
    <h2>Statuses</h2>
    <label>Your statuses, one per line
      <textarea name="statusList" rows="5" placeholder="In progress&#10;Waiting" spellcheck="false">${esc(s.statusList.join('\n'))}</textarea></label>
    <p class="hint" style="margin:0">Offered first, in this order, whenever you type a status on a task or subtask; statuses already in use follow them. Leave it empty to be offered only the ones you've used. ${esc(String(MAX_STATUS_LIST))} at most, ${esc(String(MAX_STATUS_LENGTH))} characters each.</p>
    <div><button type="button" class="plain" data-act="status-list-reset">Reset to the standard list</button></div>
    <h2>Due date reminders</h2>
    <label>Remind me this many days before a due date
      <input type="number" name="dueSoonDays" min="0" max="30" step="1" value="${esc(s.dueSoonDays)}" required></label>
    <p class="hint" style="margin:0">Tasks inside this window are listed at the top of Tasks each day and marked on the task.${host.available ? ' The desktop app also shows a Windows notification each time it is opened.' : ''} 0 means only on the due date.</p>
    <fieldset class="radio-set">
      <legend>When the app opens, the due-soon list is</legend>
      <label><input type="radio" name="dueBannerStart" value="open" ${s.dueBannerStart !== 'hidden' ? 'checked' : ''}> Shown</label>
      <label><input type="radio" name="dueBannerStart" value="hidden" ${s.dueBannerStart === 'hidden' ? 'checked' : ''}> Hidden until I press Show</label>
    </fieldset>
    <p class="hint" style="margin:0">Applies the next time you open the app. While it's open, Hide and Show work the same either way.</p>
    <h2>Add a task</h2>
    <fieldset class="radio-set">
      <legend>While you scroll Tasks and Calendar, Add a task</legend>
      <label><input type="radio" name="addPinned" value="compact" ${s.addPinned === 'compact' ? 'checked' : ''}> Stays at the top, just the box and Add until you start typing</label>
      <label><input type="radio" name="addPinned" value="full" ${s.addPinned === 'full' ? 'checked' : ''}> Stays at the top, all of it</label>
      <label><input type="radio" name="addPinned" value="off" ${s.addPinned === 'off' ? 'checked' : ''}> Scrolls away with the list</label>
    </fieldset>
    <h2>Subtasks</h2>
    <fieldset class="radio-set">
      <legend>The subtask button (like 1/4 ▸) goes</legend>
      ${[['end', 'At the end of the row'], ['after', 'Right after the task name'], ['before', 'Before the task name'], ['aligned', 'Before the task name, with names lined up']]
        .map(([v, label]) => `<label><input type="radio" name="subTogglePlace" value="${v}" ${subTogglePlace() === v ? 'checked' : ''}> ${label}</label>`).join('')}
    </fieldset>
    <p class="hint" style="margin:0">Saved on this device only.</p>
`,
    imports: `
    <h2>Names</h2>
    <label>Names that mean you (comma separated)<input type="text" name="aliases" value="${esc(s.granolaAliases.join(', '))}"></label>
    <p class="hint" style="margin:0">Granola adds action items for these names. Skylight pulls chores for the chore-chart profiles with these names.</p>
    <label>Skylight lists to include (comma separated)<input type="text" name="skylightLists" value="${esc(s.skylightLists.join(', '))}" placeholder="None: chores only"></label>
    <p class="hint" style="margin:0">Unfinished items on these Skylight lists come in along with your chores. Use the list names exactly as Skylight shows them.</p>
    <label class="chk"><input type="checkbox" name="skylightAutoPull" ${s.skylightAutoPull ? 'checked' : ''}>Pull from Skylight when the app opens</label>
    <h2>Meeting notes</h2>
    <div class="granola-key-row">
      <span>Meeting notes: <strong>${state.granola.connected ? `Granola connected${state.granola.plan ? ` (${esc(state.granola.plan)} plan)` : ''}` : 'Granola not connected'}</strong></span>
      <button type="button" class="plain" data-act="granola-connect">${state.granola.connected ? 'Manage' : 'Connect Granola'}</button>
    </div>
    <p class="hint" style="margin:0">${host.available
    ? "The desktop app pulls your enhanced notes into the Notes tab when it opens and every 15 minutes, through Granola's official MCP connection. The sign-in is kept on this computer only, encrypted with your Windows sign-in."
    : "This device pulls your enhanced notes into the Notes tab when DayTask opens, when you come back to it and every 15 minutes while it's open, through Granola's official MCP connection. The sign-in is kept in this browser only. Each device you use connects on its own."}${state.granola.plan === 'free' ? " Granola's free plan shares the last 30 days of meetings and up to 10 reads an hour." : ''}</p>
`,
    look: `
    <h2>Colors</h2>
    <div class="seg theme-seg" role="group" aria-label="Theme">
      ${[['auto', 'Match device'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) =>
        `<button type="button" data-act="theme-pick" data-val="${v}" aria-pressed="${s.theme === v}">${l}</button>`).join('')}
    </div>
    <input type="hidden" name="theme" value="${esc(s.theme)}">
    <div class="color-grid">
      ${COLOR_KEYS.map((k) => {
        const custom = !!s.colors[k];
        const value = s.colors[k] || DEFAULT_COLORS[activeTheme(s)][k];
        return `<div class="color-row">
          <input type="color" data-key="${k}" data-custom="${custom ? 1 : 0}" value="${esc(value.toLowerCase())}" aria-label="${esc(COLOR_LABELS[k])} color">
          <span class="name">${esc(COLOR_LABELS[k])}</span>
          <span class="default-tag"${custom ? ' hidden' : ''}>Default</span>
          <button type="button" class="link" data-act="color-reset" data-key="${k}"${custom ? '' : ' hidden'}>Reset</button>
        </div>`;
      }).join('')}
    </div>
    <div class="swatch-preview" aria-label="Preview">
      <span style="color:var(--work-text)">Work</span><span style="color:var(--home-text)">Home</span><span style="color:var(--app-text)">App</span><span style="color:var(--daily-text);border-left:4px solid var(--daily)">Daily</span><span style="color:var(--status);border-color:var(--status);font-weight:700">Waiting</span>
      <span style="color:var(--flag);font-weight:700">High</span><span style="color:var(--soon);font-weight:700">Due in 2 days</span>
      <span style="color:var(--today);font-weight:700">Due today</span><span style="color:var(--danger);font-weight:700">Overdue</span>
      <span style="border-left:4px solid var(--sort)">Needs sorting</span>
    </div>
    <p class="hint" style="margin:0">Changes preview right away; Save settings keeps them on all your devices. Colours are adjusted slightly where needed so text stays readable.</p>
    <div><button type="button" class="plain" data-act="color-reset-all">Reset all colors</button></div>
    ${tabsSettingsHtml()}
    <h2>Checklists</h2>
    <fieldset class="radio-set">
      <legend>An item's quantity box goes</legend>
      ${[['right', 'On the right, lined up'], ['after', "Right after the item's name"]]
        .map(([v, label]) => `<label><input type="radio" name="checklistQtyPlace" value="${v}" ${checklistQtyPlace() === v ? 'checked' : ''}> ${label}</label>`).join('')}
    </fieldset>
    <p class="hint" style="margin:0">Saved on this device only.</p>
    ${host.available ? desktopSettingsHtml() : ''}
`,
    account: `
    <h2>Account</h2>
    <div><button type="button" class="plain" data-act="signout">Sign out</button></div>
    <h2>About</h2>
    <dl class="about">
      <dt>Web app</dt><dd>${esc(WEB_VERSION)}</dd>
      ${host.available ? `<dt>Desktop app</dt><dd>${esc(state.shellVersion || 'older than 1.1.0')}</dd>` : ''}
      <dt>Loaded from</dt><dd>${esc(location.host)}</dd>
    </dl>
    ${store.otherSite ? `<h2>Live and staging</h2>
    <p class="hint" style="margin:0">${store.isStaging
      ? 'You\'re on staging, the copy for trying changes out. Your real tasks are on live.'
      : 'Staging is a separate copy for trying changes out, with its own tasks and sign-in. Skylight is the same one, so changes to chores there are real.'}</p>
    <div><a class="plain" href="${esc(store.otherSite)}"${store.isStaging ? '' : ' data-act="go-staging"'}>${store.isStaging ? 'Go to live' : 'Go to staging'}</a></div>` : ''}
`,
  };
  const dialog = (g) => `
    <dialog class="settings-dlg" id="sdlg-${g.id}" aria-labelledby="sdlg-${g.id}-title">
      <div class="settings-dlg-head">
        <h2 id="sdlg-${g.id}-title">${esc(g.title)}</h2>
        <button type="button" class="link settings-x" data-act="settings-cancel" aria-label="Close" title="Close">×</button>
      </div>
      <div class="settings-dlg-body">${body[g.id]}</div>
      <div class="settings-dlg-foot">
        ${g.id === 'account'
          ? '<button type="button" class="primary" data-act="settings-cancel">Close</button>'
          : '<button type="button" class="plain" data-act="settings-cancel">Cancel</button><button class="primary" type="submit">Save</button>'}
      </div>
    </dialog>`;
  return `
  <form class="panel" id="settings-form">
    <div class="settings-menu">
      ${SETTINGS_GROUPS.map((g) => `
      <button type="button" class="settings-btn" data-act="settings-open" data-group="${g.id}">
        <span class="t">${esc(g.title)}</span><span class="d">${esc(settingsSummary(g.id, s))}</span><span class="chev" aria-hidden="true">›</span>
      </button>`).join('')}
    </div>
    ${SETTINGS_GROUPS.map(dialog).join('')}
  </form>`;
}

/** Shows the Settings popup that's meant to be open (after a redraw replaced it). */
function showSettingsDialog() {
  if (state.view !== 'settings' || !settingsGroup) return;
  const dlg = document.getElementById(`sdlg-${settingsGroup}`);
  if (dlg && !dlg.open) dlg.showModal();
}

/** Cancel / × / Esc: close the popup and throw away its unsaved edits (and color preview). */
function cancelSettingsDialog() {
  settingsGroup = null;
  if (settingsDirty) applyTheme(state.settings);
  settingsDirty = false;
  renderView();
}

// ---------------------------------------------------------------- drag and drop
// Dropping a task on the middle of another task offers to make it a subtask of that task.
// The top and bottom quarters of a row still mean "reorder".
const nest = { dragId: null, target: null };

function nestTargetAt(x, y) {
  const li = document.elementFromPoint(x, y)?.closest('li.task');
  if (!li || li.dataset.id === nest.dragId || li.classList.contains('done') || li.classList.contains('sortable-chosen')) return null;
  if (li.classList.contains('is-daily') || isDaily(find(nest.dragId))) return null; // daily tasks don't nest
  const r = li.querySelector('.row').getBoundingClientRect();
  return y > r.top + r.height * 0.25 && y < r.bottom - r.height * 0.25 ? li : null;
}
function trackNestTarget(e) {
  const p = e.touches ? e.touches[0] : e;
  if (!p) return;
  const li = nestTargetAt(p.clientX, p.clientY);
  if (li === nest.target) return;
  nest.target?.classList.remove('nest-target');
  nest.target = li;
  li?.classList.add('nest-target');
}

function initSortables(root) {
  for (const ul of root.querySelectorAll('ul.sortable')) {
    window.Sortable.create(ul, {
      handle: '.drag',
      animation: 150,
      forceFallback: true, // pointer-based dragging: same behaviour in every browser and the desktop shell
      invertSwap: true,    // reorder near a row's edges; its middle is the "add as subtask" zone
      swapThreshold: 0.5,
      // Carried-over tasks stay pinned on top: reorder only among tasks in the same group,
      // except that dropping right after the last carried-over task means "first of the rest".
      onMove: (e) => {
        if (e.related.dataset.group === e.dragged.dataset.group) return true;
        const next = e.related.nextElementSibling === e.dragged ? e.dragged.nextElementSibling : e.related.nextElementSibling;
        return e.willInsertAfter && (!next || next.dataset.group === e.dragged.dataset.group);
      },
      group: { name: ul.dataset.list, pull: false, put: false }, // reorder within work / home only
      onStart: (e) => {
        dragging = true;
        nest.dragId = e.item.dataset.id;
        nest.target = null;
        document.addEventListener('pointermove', trackNestTarget, true);
        document.addEventListener('touchmove', trackNestTarget, { capture: true, passive: true });
      },
      onEnd: (e) => {
        dragging = false;
        document.removeEventListener('pointermove', trackNestTarget, true);
        document.removeEventListener('touchmove', trackNestTarget, { capture: true });
        const target = nest.target;
        nest.target?.classList.remove('nest-target');
        nest.target = null;
        if (target) {
          render({ force: true }); // put the list back as it was; nothing moves unless confirmed
          askToNest(e.item.dataset.id, target.dataset.id);
          return;
        }
        if (e.oldIndex === e.newIndex) { if (renderPending) render(); return; }
        const li = e.item;
        // Only neighbours in the same group count. Carried-over tasks are pinned on top whatever
        // their place in your order, so a task dropped just below them goes first among the rest.
        const same = (n) => (n && n.dataset.group === li.dataset.group ? n.dataset.id : null);
        guarded(() => moveTask(li.dataset.id, same(li.previousElementSibling), same(li.nextElementSibling)));
      },
    });
  }
}

function initSubtaskSortables(root) {
  for (const ul of root.querySelectorAll('ul.sub-edit-list')) {
    window.Sortable.create(ul, {
      handle: '.sub-drag',
      animation: 150,
      forceFallback: true,
      // Only between subtasks with the same due date (or both undated / both done).
      onMove: (e) => e.related.dataset.group === e.dragged.dataset.group,
      group: { name: `subs-${ul.dataset.for}`, pull: false, put: false },
      onStart: () => { dragging = true; },
      onEnd: (e) => {
        dragging = false;
        if (e.oldIndex === e.newIndex) { if (renderPending) render(); return; }
        const ids = [...ul.querySelectorAll('li[data-sub]')].map((li) => li.dataset.sub);
        guarded(() => changeSubtasks(ul.dataset.for, (l) => reorderSubtasks(l, ids)));
      },
    });
  }
}

function askToNest(srcId, targetId) {
  const src = find(srcId), tgt = find(targetId);
  if (!src || !tgt) return;
  const dlg = $('#nest-dialog');
  $('#nest-text').innerHTML = `Make <strong>${esc(src.title)}</strong> a subtask of <strong>${esc(tgt.title)}</strong>?`;
  const notes = [];
  const kept = [src.dueDate ? `due date (${esc(formatDay(src.dueDate))})` : '', src.priority === 'high' ? 'High priority' : ''].filter(Boolean);
  if (kept.length) notes.push(`It keeps its ${kept.join(' and ')}.`);
  const n = (src.subtasks || []).length;
  if (n) notes.push(`Its ${n} subtask${n === 1 ? '' : 's'} move${n === 1 ? 's' : ''} with it.`);
  if (src.note?.trim()) notes.push(`Its note is added to ${esc(tgt.title)}'s note.`);
  if (src.context !== tgt.context && tgt.context) notes.push(`It joins the ${esc(ctxName(tgt.context))} list with ${esc(tgt.title)}.`);
  $('#nest-details').innerHTML = notes.map((x) => `<li>${x}</li>`).join('');
  $('#nest-details').hidden = !notes.length;
  dlg.returnValue = '';
  dlg.onclose = () => { if (dlg.returnValue === 'add') guarded(() => nestTask(srcId, targetId)); };
  dlg.showModal();
  dlg.querySelector('[value="add"]').focus();
}

async function nestTask(srcId, targetId) {
  const src = find(srcId), tgt = find(targetId);
  if (!src || !tgt) return;
  await stopTimerIfFor(srcId);
  const before = { subtasks: tgt.subtasks || [], note: tgt.note || '' };
  const after = {
    subtasks: sortSubtasks([...before.subtasks, ...taskAsSubtasks(src)]),
    note: mergeNotes(before.note, src.title, src.note),
  };
  Object.assign(tgt, after);
  state.tasks = state.tasks.filter((t) => t.id !== srcId);
  if (state.expandedId === srcId) state.expandedId = null;
  subsOpen.add(targetId); // show everything it now holds (folds again next time the app opens)
  render();
  await db.updateTask(targetId, after);
  sendSkylightEdit(tgt, after);
  await db.deleteTask(srcId);
  toast(`Added to ${tgt.title}`, {
    label: 'Undo',
    run: () => guarded(async () => {
      const { id: _old, updatedAt, ...rest } = src;
      const restored = await db.insertTask(rest);
      Object.assign(tgt, before);
      await db.updateTask(targetId, before);
      sendSkylightEdit(tgt, before);
      state.tasks.push(restored);
      render();
    }),
  });
}

// ---------------------------------------------------------------- events in #view and band
function wireView() {
  const view = $('#view');

  document.body.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.closest('.task')?.dataset.id;
    switch (act) {
      case 'pin': host.toggleTopMost(); break;
      case 'search-clear': clearAddSearch(); $('#add').elements.title.focus(); break;
      case 'search-open': openMatch(btn.dataset.id); break;
      case 'expand': state.expandedId = state.expandedId === id ? null : id; render(); break;
      case 'collapse': state.expandedId = null; render(); break;
      case 'classify': case 'ctx':
        if (find(id)?.trelloCard) break; // Trello tasks stay in Work
        guarded(() => patchTask(id, { context: btn.dataset.val })); break;
      case 'repeat-wd': {
        const r = find(id)?.repeat;
        if (r?.on) { const next = toggleRepeatDay(r, Number(btn.dataset.wd)); if (next !== r) setRepeat(id, next); else toast('Pick at least one day'); }
        break;
      }
      case 'prio': guarded(() => patchTask(id, { priority: btn.dataset.val })); break;
      case 'delete': guarded(() => removeTask(id)); break;
      case 'trello-open': { // the link opens the card; this only says today's time, to enter there
        const secs = id ? cardDaySeconds(state.entries, id, state.sched.today, new Date(), tz()) : 0;
        if (secs) toast(`Today on this task: ${formatHm(secs)}`);
        break;
      }
      case 'time-card-pin': toggleTimeCard(btn.dataset.card); break;
      case 'trello-unlink': {
        const card = find(id)?.trelloCard;
        if (!card) break;
        guarded(() => patchTask(id, { trelloCard: null }));
        toast('Unlinked from the Trello card', { label: 'Undo', run: () => guarded(() => patchTask(id, { trelloCard: card })) });
        break;
      }
      case 'pick-day':
        state.cal.selected = btn.dataset.date;
        $('#add').elements.start.value = btn.dataset.date > state.sched.today ? btn.dataset.date : '';
        render(); break;
      case 'cal-prev': case 'cal-next': {
        const d = new Date(state.cal.year, state.cal.month0 + (act === 'cal-next' ? 1 : -1), 1);
        state.cal.year = d.getFullYear(); state.cal.month0 = d.getMonth(); render(); break;
      }
      case 'go-calendar': {
        const [y, m] = btn.dataset.date.split('-').map(Number);
        state.view = 'calendar'; state.expandedId = null;
        state.cal.year = y; state.cal.month0 = m - 1; state.cal.selected = btn.dataset.date;
        $('#add').elements.start.value = btn.dataset.date > state.sched.today ? btn.dataset.date : '';
        render(); break;
      }
      case 'cal-today': state.cal.year = 0; $('#add').elements.start.value = ''; render(); break;
      case 'cal-mode': {
        const next = normalizeSettings({ ...state.settings, calendarMode: btn.dataset.val });
        state.settings = next;
        render();
        guarded(() => db.saveSettings(next));
        break;
      }
      case 'theme-pick': {
        const form = btn.closest('#settings-form');
        form.elements.theme.value = btn.dataset.val;
        settingsDirty = true;
        previewSettingsForm();
        break;
      }
      case 'color-reset': case 'color-reset-all': {
        const form = btn.closest('#settings-form');
        const sel = act === 'color-reset' ? `input[data-key="${btn.dataset.key}"]` : 'input[data-key]';
        for (const inp of form.querySelectorAll(sel)) inp.dataset.custom = '0';
        settingsDirty = true;
        previewSettingsForm();
        break;
      }
      case 'cat-add': {
        const form = btn.closest('#settings-form');
        const input = form.querySelector('[data-cat-new]');
        const name = input.value.replace(/\s+/g, ' ').trim();
        const current = formCategories(form);
        if (!name) { input.focus(); break; }
        if (current.length >= MAX_CATEGORIES) { toast(`${MAX_CATEGORIES} lists at most.`); break; }
        if (['work', 'home', 'app', 'needs sorting', 'daily', ...current.map((c) => c.name.toLowerCase())].includes(name.toLowerCase())) {
          toast(`There's already a list called ${name}.`); break;
        }
        const c = { id: newCategoryId(), name: name.slice(0, MAX_CATEGORY_NAME), color: nextCategoryColor(current, fixedListColors()), timers: true, daily: true, parent: null, place: 'above' };
        form.querySelector('#cat-list').insertAdjacentHTML('beforeend', catRowHtml(c));
        input.value = '';
        settingsDirty = true;
        previewSettingsForm();
        input.focus();
        break;
      }
      case 'tab-up': case 'tab-down': {
        const li = btn.closest('.tab-row');
        const other = act === 'tab-up' ? li.previousElementSibling : li.nextElementSibling;
        if (other) { if (act === 'tab-up') other.before(li); else other.after(li); settingsDirty = true; btn.focus(); }
        break;
      }
      case 'cat-up': case 'cat-down': {
        const li = btn.closest('.cat-row');
        const other = act === 'cat-up' ? li.previousElementSibling : li.nextElementSibling;
        if (other) { if (act === 'cat-up') other.before(li); else other.after(li); settingsDirty = true; btn.focus(); }
        break;
      }
      case 'cat-del': {
        const li = btn.closest('.cat-row');
        const cid = li.dataset.catId;
        const name = li.querySelector('[data-cat-name]').value.trim() || 'this list';
        const open = state.tasks.filter((t) => t.context === cid && !t.completedAt).length;
        if (open && !confirm(`Remove ${name}? Its ${open} open task${open === 1 ? '' : 's'} will move to Needs sorting, where you can pick another list. Nothing is deleted.`)) break;
        li.remove();
        settingsDirty = true;
        previewSettingsForm();
        break;
      }
      case 'off-add': {
        const form = btn.closest('#settings-form');
        const start = form.querySelector('[data-off-start]').value;
        const end = form.querySelector('[data-off-end]').value || start;
        if (!start) { toast('Pick the first day off.'); form.querySelector('[data-off-start]').focus(); break; }
        if (end < start) { toast('The last day can\'t be before the first.'); break; }
        redrawOffLists(form, { daysOff: [...formDaysOff(form), { start, end, name: form.querySelector('[data-off-name]').value }] });
        for (const sel of ['[data-off-start]', '[data-off-end]', '[data-off-name]']) form.querySelector(sel).value = '';
        syncDateClears(form);
        break;
      }
      case 'off-del': { const form = btn.closest('#settings-form'); btn.closest('li').remove(); redrawOffLists(form); break; }
      case 'hol-del': { const form = btn.closest('#settings-form'); btn.closest('li').remove(); redrawOffLists(form); break; }
      case 'hol-add': {
        const form = btn.closest('#settings-form');
        const q = (sel) => form.querySelector(sel);
        const kind = q('[data-hol-kind]').value;
        const h = { name: q('[data-hol-name]').value, month: Number(q('[data-hol-month]').value), kind };
        if (kind === 'weekday') Object.assign(h, { nth: Number(q('[data-hol-nth]').value), weekday: Number(q('[data-hol-wd]').value) });
        else {
          h.day = Number(q('[data-hol-day]').value);
          const max = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][h.month - 1];
          if (!(h.day >= 1 && h.day <= max)) { toast(`${MONTHS[h.month - 1]} has ${max} days.`); break; }
        }
        redrawOffLists(form, { holidays: [...formHolidays(form), h] });
        q('[data-hol-name]').value = '';
        break;
      }
      case 'hol-us': {
        const form = btn.closest('#settings-form');
        const have = formHolidays(form);
        const key = (h) => JSON.stringify([h.month, h.kind, h.day, h.nth, h.weekday, h.plusDays || 0]);
        const added = US_HOLIDAYS.filter((h) => !have.some((x) => key(x) === key(h)));
        redrawOffLists(form, { holidays: [...have, ...added] });
        toast(added.length ? `Added ${added.length} holiday${added.length === 1 ? '' : 's'}. Remove any you work, then Save settings.` : 'Those are already in your list.');
        break;
      }
      case 'status-list-reset': {
        const box = btn.closest('#settings-form').elements.statusList;
        box.value = COMMON_STATUSES.join('\n');
        settingsDirty = true;
        box.focus();
        break;
      }
      case 'extend-day': {
        const choice = state.extChoice || 'default';
        const minutes = choice === 'default' ? state.settings.extendDefaultMinutes
          : choice === 'custom' ? Math.round(Number(document.querySelector('[data-ext-custom]')?.value ?? state.extCustom)) : Number(choice);
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 480) { toast('Enter between 1 and 480 minutes.'); break; }
        document.activeElement?.blur();
        const ext = extendWorkDay(state.settings, new Date(), minutes);
        guarded(async () => { await saveExtension(ext); toast(`Work day extended to ${formatClock(ext.endTime)}`); });
        break;
      }
      case 'end-day': {
        // Done for today: the work day ends now, so Home goes on top and the button stays away.
        document.activeElement?.blur();
        guarded(async () => { await saveExtension(endWorkDayNow(state.settings, new Date())); toast('Done for today. Home tasks are on top'); });
        break;
      }
      case 'reset-day-order': guarded(resetDayOrder); break;
      case 'status-toggle': {
        const t = find(id); const key = `task:${id}`;
        if (showTaskStatus(t)) {            // off: remove the status
          statusOpen.delete(key);
          if (t.status) guarded(() => patchTask(id, { status: null })); else render();
        } else {                            // on: open the box next to the name
          statusOpen.add(key);
          focusAfterRender = `.task[data-id="${CSS.escape(id)}"] input[data-field="status"]`;
          render({ force: true });
        }
        break;
      }
      case 'status-clear': {
        // × beside the Status box: text in it → empty it (box stays, ready for another);
        // already empty → remove the status and bring the Status button back.
        const t = find(id); const key = `task:${id}`;
        const input = btn.closest('.name-status')?.querySelector('input[data-field="status"]');
        const sel = `.task[data-id="${CSS.escape(id)}"] input[data-field="status"]`;
        if (input && input.value.trim()) {
          input.value = '';
          statusOpen.add(key);
          if (t.status) { focusAfterRender = sel; guarded(async () => { await patchTask(id, { status: null }); render({ force: true }); }); }
          if (statusMenu.input === input && statusMenuOpen()) drawStatusMenu();
          input.focus();
        } else {
          statusOpen.delete(key);
          closeStatusMenu();
          if (t.status) guarded(async () => { await patchTask(id, { status: null }); render({ force: true }); });
          else render({ force: true });
        }
        break;
      }
      case 'sub-status-toggle': {
        const t = find(id); const subId = btn.closest('[data-sub]').dataset.sub;
        const st = (t.subtasks || []).find((x) => x.id === subId); const key = `sub:${id}:${subId}`;
        if (showSubStatus(t, st)) {
          statusOpen.delete(key);
          if (st.status) guarded(() => changeSubtasks(id, (l) => updateSubtask(l, subId, { status: null }))); else render();
        } else {
          statusOpen.add(key);
          focusAfterRender = `.task[data-id="${CSS.escape(id)}"] li.sub-edit[data-sub="${CSS.escape(subId)}"] input[data-sub-status]`;
          render({ force: true });
        }
        break;
      }
      case 'edit-status':
        state.expandedId = id;
        focusAfterRender = `.task[data-id="${CSS.escape(id)}"] input[data-field="status"]`;
        render({ force: true });
        break;
      case 'sub-rename': {
        const subId = btn.closest('[data-sub]').dataset.sub;
        state.expandedId = id;
        focusAfterRender = `.task[data-id="${CSS.escape(id)}"] li.sub-edit[data-sub="${CSS.escape(subId)}"] input[data-sub-title]`;
        render({ force: true });
        break;
      }
      case 'edit-sub-status': {
        const subId = btn.closest('[data-sub]').dataset.sub;
        state.expandedId = id;
        focusAfterRender = `.task[data-id="${CSS.escape(id)}"] li.sub-edit[data-sub="${CSS.escape(subId)}"] input[data-sub-status]`;
        render({ force: true });
        break;
      }
      case 'timer': {
        const subId = btn.dataset.subTimer || null;
        const key = timeKey(id, subId);
        if (isRunning(key)) guarded(() => stopRunningTimer(key)); // ■ stops just this one
        else requestStart(id, subId);
        break;
      }
      case 'timer-stop': showRunningTimers(); break;
      case 'time-prev': case 'time-next':
        state.timeWeek = addDays(weekDays(state.timeWeek || state.sched.today)[0], act === 'time-next' ? 7 : -7);
        state.timeEdit = null; state.timeAddDay = null; render(); break;
      case 'time-this-week': state.timeWeek = null; state.timeEdit = null; state.timeAddDay = null; render(); break;
      case 'time-edit':
        state.timeEdit = { day: btn.dataset.day, key: btn.dataset.key }; state.timeAddDay = null;
        focusAfterRender = 'input[data-time-input]'; render({ force: true }); break;
      case 'time-cancel': state.timeEdit = null; state.timeAddDay = null; render({ force: true }); break;
      case 'time-save': saveTimeEdit(); break;
      case 'time-add':
        state.timeAddDay = btn.dataset.day; state.timeEdit = null;
        focusAfterRender = 'select[data-time-task]'; render({ force: true }); break;
      case 'time-add-save': saveTimeAdd(); break;
      case 'time-claude': copyTimePrompt(btn.dataset.day || null); break;
      case 'toggle-subs': if (subsOpen.has(id)) subsOpen.delete(id); else subsOpen.add(id); render(); break;
      case 'toggle-section': {
        const key = btn.dataset.section;
        setSectionCollapsed(key, !sectionState.collapsed.has(key));
        focusAfterRender = `[data-act="toggle-section"][data-section="${key}"]`;
        render();
        break;
      }
      case 'sub-del': {
        const subId = btn.closest('[data-sub]').dataset.sub;
        // Delete for good, with a moment to take it back (same place, same id, so its time still matches).
        const t = find(id);
        const list = isDaily(t) ? dailySubtasks(t, state.sched.today) : (t.subtasks || []);
        const at = list.findIndex((x) => x.id === subId); const gone = list[at];
        if (!gone) break;
        guarded(async () => {
          await stopSubTimerIfFor(id, subId);
          await changeSubtasks(id, (l) => removeSubtask(l, subId));
          toast(`Deleted: ${gone.title}`, { label: 'Undo', run: () => guarded(() => changeSubtasks(id, (l) => {
            if (l.some((x) => x.id === subId)) return l;
            const c = [...l]; c.splice(Math.min(at, c.length), 0, gone); return c;
          })) });
        });
        break;
      }
      case 'sub-status-clear': {
        // × beside a subtask's Status box: same as the task's — empty it, then (when empty) remove it.
        const t = find(id); const subId = btn.closest('[data-sub]').dataset.sub;
        const st = (t.subtasks || []).find((x) => x.id === subId); const key = `sub:${id}:${subId}`;
        const input = btn.closest('[data-sub]').querySelector('input[data-sub-status]');
        const sel = `.task[data-id="${CSS.escape(id)}"] li.sub-edit[data-sub="${CSS.escape(subId)}"] input[data-sub-status]`;
        const clear = (l) => updateSubtask(l, subId, { status: null });
        if (input && input.value.trim()) {
          input.value = '';
          statusOpen.add(key);
          if (st?.status) guarded(() => changeSubtasks(id, clear, { refocus: sel }));
          input.focus();
        } else {
          statusOpen.delete(key);
          closeStatusMenu();
          if (st?.status) guarded(async () => { await changeSubtasks(id, clear); render({ force: true }); });
          else render({ force: true });
        }
        break;
      }
      case 'sub-archive': {
        const subId = btn.closest('[data-sub]').dataset.sub;
        guarded(async () => {
          await stopSubTimerIfFor(id, subId);
          const title = find(id)?.subtasks.find((x) => x.id === subId)?.title ?? '';
          await changeSubtasks(id, (l) => setSubtaskArchived(l, subId, true));
          toast(`Archived: ${title}`, { label: 'Undo', run: () => guarded(() => changeSubtasks(id, (l) => setSubtaskArchived(l, subId, false))) });
        });
        break;
      }
      case 'sub-restore': {
        const subId = btn.closest('[data-sub]').dataset.sub;
        guarded(() => changeSubtasks(id, (l) => setSubtaskArchived(l, subId, false)));
        break;
      }
      case 'archive-done': {
        const t = find(id);
        const subs = (isDaily(t) ? dailySubtasks(t, state.sched.today) : (t.subtasks || [])).filter((s) => s.done && !s.archived);
        if (!subs.length) break;
        const before = subs.map((s) => s.id);
        guarded(async () => {
          for (const st of subs) await stopSubTimerIfFor(id, st.id);
          await changeSubtasks(id, archiveDoneSubtasks);
          toast(`Archived ${before.length} subtask${before.length === 1 ? '' : 's'}`, {
            label: 'Undo',
            run: () => guarded(() => changeSubtasks(id, (l) => before.reduce((acc, sid) => setSubtaskArchived(acc, sid, false), l))),
          });
        });
        break;
      }
      case 'toggle-archived': {
        if (archivedOpen.has(id)) archivedOpen.delete(id); else archivedOpen.add(id);
        render({ force: true });
        break;
      }
      case 'sub-prio': {
        const subId = btn.closest('[data-sub]').dataset.sub;
        const cur = find(id)?.subtasks.find((x) => x.id === subId);
        guarded(() => changeSubtasks(id, (l) => updateSubtask(l, subId, { priority: cur?.priority === 'high' ? 'normal' : 'high' })));
        break;
      }
      case 'sub-add': addSubtaskFromInput(btn.closest('.task').querySelector('[data-sub-new]')); break;
      case 'toggle-due-banner': dueBannerOpen = !dueBannerOpen; render(); break;
      case 'open-task':
        showTask(btn.dataset.id); // unfolds the list it's in
        break;
      case 'import': doImport([]); break;
      case 'granola-new': toast('Opening Granola. Nothing happening? Check that Granola is installed on this device.'); break; // the link does the rest
      case 'granola-manual': openGranolaWindow(); break;
      case 'granola-window-close': closeGranolaWindow(); break;
      case 'ck-list-add': addChecklist(); break;
      case 'ck-label': showLabel(btn.dataset.ck || null); break;
      case 'ck-pane': showChecklistPane(!state.checklistPaneOpen); break;
      case 'ck-label-add': addLabelFromBox(); break;
      case 'ck-label-edit': state.checklistLabelEdit = !state.checklistLabelEdit; render({ force: true }); break;
      case 'ck-label-delete': deleteLabel(); break;
      case 'ck-pick': addToLabel(btn.dataset.ck); break;
      case 'ck-paste': pasteList(); break;
      case 'ck-copy': pickLabels(); break;
      case 'ck-label-uncheck': uncheckAll(checklistsAt(state.checklistLabel)); break;
      case 'ck-open': openChecklist(btn.dataset.ck); break;
      case 'ck-back': openChecklist(null); break;
      case 'ck-edit': state.checklistEdit = !state.checklistEdit; render({ force: true }); break;
      case 'ck-add': addChecklistItem(); break;
      case 'ck-under': toggleUnder(btn.dataset.ck); break;
      case 'ck-under-add': addChecklistItem(state.checklistUnder); break;
      case 'ck-indent': moveChecklistItem(btn, ck.indentItem); break;
      case 'ck-outdent': moveChecklistItem(btn, ck.outdentItem); break;
      case 'ck-uncheck-all': uncheckAll([openList()]); break;
      case 'ck-item-delete': deleteChecklistItem(btn); break;
      case 'ck-item-hide': hideChecklistItem(btn); break;
      case 'ck-item-show': showChecklistItem(btn); break;
      case 'ck-show-all': showAllItems(); break;
      case 'ck-hidden': state.checklistHidden = !state.checklistHidden; render({ force: true }); break;
      case 'ck-item-edit': editChecklistItem(btn.closest('[data-ck-item]').dataset.ckItem); break;
      case 'ck-item-done': closeItemEditor(); break;
      case 'ck-qty': stepQty(btn, Number(btn.dataset.step)); break;
      case 'ck-delete': deleteChecklist(); break;
      case 'note-open': openNote(btn.dataset.note); break;
      case 'note-back': if (!leaveNoteEdit()) break; state.noteOpen = null; render({ force: true }); window.scrollTo(0, 0); break;
      case 'note-edit': startNoteEdit(btn.dataset.note); break;
      case 'note-edit-save': saveNoteEdit(); break;
      case 'note-edit-cancel': cancelNoteEdit(); break;
      case 'note-revert': revertNoteEdit(state.noteOpen); break;
      case 'note-show-original': state.noteShowOriginal = !state.noteShowOriginal; render({ force: true }); break;
      case 'notes-filter': state.notesFilter = btn.dataset.val; state.notesPaneOpen = false; render({ force: true }); break;
      case 'notes-pane-toggle': state.notesPaneOpen = !state.notesPaneOpen; render({ force: true }); break;
      case 'notecats-edit': state.catEditing = !state.catEditing; render({ force: true }); break;
      case 'notecat-add': addCategory(btn.closest('.notes-pane').querySelector('[data-notecat-new]')); break;
      case 'notecat-delete': deleteCategory(btn.dataset.notecat); break;
      case 'notecat-move': saveCategories(moveCategory(state.settings.noteCategories, btn.dataset.notecat, Number(btn.dataset.dir))); render({ force: true }); break;
      case 'note-remove': removeNote(btn.dataset.note); break;
      case 'note-tasks': noteToTasks(btn.dataset.note); break;
      case 'granola-sync': requestGranolaSync({ manual: true }); break;
      case 'granola-connect': granolaConnect(); break;
      case 'granola-signin-cancel': cancelWebGranolaSignIn(); break;
      case 'granola-disconnect': disconnectWebGranola(); break;
      case 'granola-manage-close': state.granola.manage = false; render(); break;
      case 'force-import': doImport([btn.dataset.fp]); break;
      case 'skylight-pull': doSkylightPull(); break;
      case 'skylight-error-close':
        if (btn.dataset.kind === 'push') state.skylightPushError = null; else state.skylightError = null;
        render(); break;
      case 'settings-open': settingsGroup = btn.dataset.group; showSettingsDialog(); break;
      case 'settings-cancel': cancelSettingsDialog(); break;
      case 'go-staging': e.preventDefault(); askGoToStaging({ pending: () => sync.status().pending }); break;
      case 'signout': {
        const n = sync.status().pending;
        if (n && !confirm(`${n} change${n === 1 ? ' hasn\'t' : 's haven\'t'} reached Supabase yet and will be lost if you sign out now. Sign out anyway?`)) break;
        guarded(async () => { unsubscribe?.(); sync.clearDevice(); localStorage.removeItem(SKYLIGHT_PUSH_KEY); granolaLogin()?.remove(); await store.signOut().catch(() => {}); location.reload(); });
        break;
      }
    }
  });

  view.addEventListener('change', (e) => {
    const el = e.target;
    if (el.matches('select[data-time-assign]')) { setTimeAssign(el.dataset.day, el.dataset.task, el.value); return; }
    if (el.matches('input[data-split-cards]')) {
      const next = normalizeSettings({ ...state.settings, splitCards: el.value });
      state.settings = next;
      render({ force: true });
      guarded(() => db.saveSettings(next));
      return;
    }
    if (el.matches('select[data-note-cat]')) {
      setNoteCategory(el.dataset.noteCat, el.value || null);
      if (!state.noteOpen) render({ force: true }); // the list: counts, the pill, and the note may leave this category
      return;
    }
    if (el.matches('input[data-notecat-name]')) { renameCategory(el.dataset.notecatName, el); return; }
    if (el.matches('input[data-ck-done]')) { checkChecklistItem(el); return; }
    if (el.closest('.ck-editor')) { saveItemEditor(); return; }
    if (el.matches('input[data-ck-qty]')) { saveQtyBox(el); return; }
    if (el.matches('input[data-ck-title]')) { renameChecklistItem(el); return; }
    if (el.matches('input[data-ck-qty-always]')) { setQtyAlways(state.checklistOpen, el.checked); return; }
    if (el.matches('input[data-ck-name]')) { renameChecklist(el); return; }
    if (el.matches('input[data-ck-label-name]')) { renameLabel(el); return; }
    const id = el.closest('.task')?.dataset.id;
    if (el.dataset.act === 'done') { guarded(() => setDone(id, el.checked)); return; }
    if (el.dataset.act === 'sub-done') {
      const subId = el.closest('[data-sub]').dataset.sub;
      guarded(async () => {
        if (el.checked) await stopSubTimerIfFor(id, subId);
        await changeSubtasks(id, (l) => setSubtaskDone(l, subId, el.checked));
      });
      return;
    }
    if (el.matches('select[data-repeat]') && id) {
      const today = state.sched.today;
      setRepeat(id, el.value ? newRepeat(el.value, { today, from: find(id)?.repeat?.from || today }) : null);
      return;
    }
    if (el.matches('input[data-repeat-from]') && id) {
      const r = find(id)?.repeat;
      if (!r?.from) return;
      if (!el.value) { el.value = r.from; return; }
      setRepeat(id, newRepeat(r.days, { today: state.sched.today, from: el.value }));
      return;
    }
    if (el.hasAttribute('data-sub-status')) {
      const subId = el.closest('[data-sub]').dataset.sub;
      if (!cleanStatus(el.value)) statusOpen.delete(`sub:${id}:${subId}`);
      guarded(() => changeSubtasks(id, (l) => updateSubtask(l, subId, { status: el.value })));
      return;
    }
    if (el.hasAttribute('data-sub-due')) {
      const subId = el.closest('[data-sub]').dataset.sub;
      guarded(() => changeSubtasks(id, (l) => updateSubtask(l, subId, { dueDate: el.value || null })));
      return;
    }
    if (el.hasAttribute('data-sub-title')) {
      const subId = el.closest('[data-sub]').dataset.sub;
      if (!el.value.trim()) { el.value = find(id).subtasks.find((s) => s.id === subId)?.title ?? ''; return; }
      guarded(() => changeSubtasks(id, (l) => renameSubtask(l, subId, el.value)));
      return;
    }
    if (el.hasAttribute('data-sub-new') || el.hasAttribute('data-sub-new-due')) return; // added on Enter / Add, not on blur
    if (el.dataset.field && id) {
      let value = el.value;
      if (el.dataset.field === 'title') { value = value.trim(); if (!value) { el.value = find(id).title; return; } }
      if (el.dataset.field === 'title' && parseTrelloCardUrl(value)) { // a Trello card link pasted as the name: fill the task from the card
        el.value = find(id).title;
        fillTaskFromTrello(id, parseTrelloCardUrl(value));
        return;
      }
      if (el.dataset.field === 'status') { value = cleanStatus(value); if (!value) statusOpen.delete(`task:${id}`); } // blank = no status
      if (el.dataset.field === 'dueDate' && !value) value = null; // cleared: no deadline
      if (el.dataset.field === 'startDate' && (!value || value <= state.sched.today)) value = null; // on the list now
      guarded(async () => {
        await patchTask(id, { [el.dataset.field]: value });
        if (el.dataset.field === 'startDate' && value && state.view === 'today') toast(`Off your list until ${formatDay(value)}`);
      });
    }
  });

  // Enter in "Add a subtask" adds it and keeps the cursor there for the next one.
  view.addEventListener('keydown', (e) => {
    if (e.target.matches('input[data-time-input]')) {
      if (e.key === 'Enter') { e.preventDefault(); saveTimeEdit(); }
      if (e.key === 'Escape') { state.timeEdit = null; document.activeElement.blur(); render({ force: true }); }
    }
    if (e.target.matches('input[data-time-add-input]') && e.key === 'Enter') { e.preventDefault(); saveTimeAdd(); }
    if (e.target.matches('input[data-notecat-new]') && e.key === 'Enter') { e.preventDefault(); addCategory(e.target); }
    if (e.target.matches('input[data-ck-new]') && e.key === 'Enter') { e.preventDefault(); if (openList()) addChecklistItem(); else addChecklist(); }
    if (e.target.matches('input[data-ck-under]')) {
      if (e.key === 'Enter') { e.preventDefault(); addChecklistItem(state.checklistUnder); }
      if (e.key === 'Escape') toggleUnder(state.checklistUnder);
    }
    if (e.target.matches('.ck-home input[data-ck-new]') && e.key === 'Escape' && !e.target.value) showChecklistPane(false); // the first Escape clears it
    if (e.target.closest('.ck-home .notes-pane') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { // the box, then each list
      const stops = [...e.target.closest('.notes-pane').querySelectorAll('input[data-ck-new], .notes-cat')].filter((el) => el.offsetParent);
      const to = stops[stops.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (stops.includes(e.target) && to) {
        e.preventDefault();
        if (renderPending) focusAfterRender = to.dataset.ck ? `.ck-home [data-ck="${CSS.escape(to.dataset.ck)}"]` : '.ck-home input[data-ck-new]'; // leaving the box redraws
        to.focus();
      }
    }
    if (e.target.matches('input[data-ck-new]') && e.key === 'Escape') { state.checklistDraft = e.target.value = ''; filterChecklist(); }
    if (e.target.matches('input[data-ck-new-qty]') && e.key === 'Enter') { e.preventDefault(); addChecklistItem(); }
    if (e.target.matches('input[data-ck-under-qty]') && e.key === 'Enter') { e.preventDefault(); addChecklistItem(state.checklistUnder); }
    if (e.target.matches('input[data-ck-qty]')) { // leaving it saves it
      if (e.key === 'Escape') e.target.value = e.target.defaultValue;
      if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.target.blur(); }
    }
    if (e.target.matches('.ck-editor input')) {
      if (e.key === 'Enter') { e.preventDefault(); saveItemEditor(); closeItemEditor(); }
      if (e.key === 'Escape') closeItemEditor(); // without what's typed in this box
    }
    if (e.target.matches('input[data-ck-label-new]')) {
      if (e.key === 'Enter') { e.preventDefault(); addLabelFromBox(); }
      if (e.key === 'Escape') state.checklistLabelNew = e.target.value = '';
    }
    if (e.target.matches('input[data-ck-title], input[data-ck-name], input[data-ck-label-name]') && e.key === 'Enter') { e.preventDefault(); e.target.blur(); } // blur saves it
    if (e.target.matches('textarea[data-note-edit]') && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveNoteEdit(); }
    if (e.target.matches('input[data-notecat-name]') && e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
    if (e.key === 'Enter' && e.target.hasAttribute('data-sub-title')) { e.preventDefault(); e.target.blur(); } // blur saves the new name
    if (e.key === 'Enter' && e.target.hasAttribute('data-sub-new')) { e.preventDefault(); addSubtaskFromInput(e.target); }
    if (e.key === 'Enter' && e.target.hasAttribute('data-sub-new-due')) {
      e.preventDefault(); addSubtaskFromInput(e.target.closest('.sub-new').querySelector('[data-sub-new]'));
    }
  });

  // Remember whether "By task" is open, so refreshes don't fold it away.
  view.addEventListener('toggle', (e) => { if (e.target.matches?.('.time-by-task')) state.timeByTaskOpen = e.target.open; }, true);

  view.addEventListener('change', (e) => { // above / below only means something inside Work or Home
    if (e.target.matches('#settings-form [data-cat-parent]')) e.target.closest('.cat-row').querySelector('[data-cat-place-wrap]').hidden = !e.target.value;
  });
  view.addEventListener('change', (e) => {
    if (!e.target.matches('#settings-form [data-hol-kind]')) return;
    const form = e.target.closest('#settings-form');
    const weekday = e.target.value === 'weekday';
    form.querySelector('[data-hol-date-wrap]').hidden = weekday;
    form.querySelector('[data-hol-nth-wrap]').hidden = !weekday;
    form.querySelector('[data-hol-wd-wrap]').hidden = !weekday;
  });
  view.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const map = { 'data-cat-new': 'cat-add', 'data-off-name': 'off-add', 'data-hol-name': 'hol-add' };
    const attr = Object.keys(map).find((a) => e.target.hasAttribute?.(a));
    if (!attr) return;
    e.preventDefault(); // don't submit the whole Settings form
    e.target.closest('#settings-form').querySelector(`[data-act="${map[attr]}"]`).click();
  });

  view.addEventListener('input', (e) => {
    const draftFor = e.target.closest('.sub-new')?.querySelector('[data-sub-new]')?.dataset.subNew;
    if (draftFor) {
      const d = (subDrafts[draftFor] ||= { title: '', due: '' });
      if (e.target.hasAttribute('data-sub-new')) d.title = e.target.value;
      if (e.target.hasAttribute('data-sub-new-due')) d.due = e.target.value;
    }
    if (e.target.closest('#settings-form')) {
      settingsDirty = true;
      if (e.target.matches('input[type=color]')) { e.target.dataset.custom = '1'; previewSettingsForm(); }
    }
    const k = e.target.dataset.draft;
    if (k) state.importDraft[k] = e.target.value;
    if (e.target.matches('input[data-notes-query]')) onNotesSearch(e.target.value);
    if (e.target.matches('input[data-ck-new]')) state.checklistDraft = e.target.value;
    if (e.target.matches('input[data-ck-under]')) state.checklistUnderDraft = e.target.value;
    if (e.target.matches('.ck-home input[data-ck-new]')) showChecklistPane(true);
    if (e.target.matches('input[data-ck-new], input[data-ck-under]')) filterChecklist();
    if (e.target.matches('input[data-ck-label-new]')) state.checklistLabelNew = e.target.value;
    if (e.target.matches('input[data-ck-new-qty]')) state.checklistQty = e.target.value;
    if (e.target.matches('input[data-ck-under-qty]')) state.checklistUnderQty = e.target.value;
    if (e.target.matches('textarea[data-note-edit]') && state.noteEdit) state.noteEdit.text = e.target.value; // a redraw keeps the draft
  });

  // Esc on a Settings popup works like Cancel ('cancel' doesn't bubble, so listen while capturing).
  view.addEventListener('cancel', (e) => {
    if (!e.target.classList?.contains('settings-dlg')) return;
    e.preventDefault();
    if (e.target.id === 'granola-dlg') closeGranolaWindow(); else cancelSettingsDialog();
  }, true);

  view.addEventListener('submit', (e) => {
    if (e.target.id !== 'settings-form') return;
    e.preventDefault();
    let next = readSettingsForm(e.target);
    if (!next) return;
    const desktopWidth = readDesktopWidth(e.target);
    if (desktopWidth === null) return;
    if (desktopWidth !== undefined) host.setMaxWidth(desktopWidth); // the shell saves it and replies with maxWidth
    if (e.target.elements.subTogglePlace) setSubTogglePlace(e.target.elements.subTogglePlace.value); // this device only
    if (e.target.elements.checklistQtyPlace) setChecklistQtyPlace(e.target.elements.checklistQtyPlace.value); // this device only
    const tabRows = [...e.target.querySelectorAll('.tab-row')];
    if (tabRows.length) { // this device only
      saveTabPrefs(tabRows.map((li) => li.dataset.tab), new Set(tabRows.filter((li) => !li.querySelector('[data-tab-shown]').checked).map((li) => li.dataset.tab)));
      applyTabs();
    }
    const prevSettings = state.settings;
    next = applyWorkHoursChange(prevSettings, next, new Date());
    guarded(async () => {
      await db.saveSettings(next);
      state.settings = next;
      await tidyTasksForLists(prevSettings, next);
      settingsDirty = false;
      settingsGroup = null;
      applyTheme(next);
      document.activeElement?.blur();
      await applySchedule();
      render();
      if (!askIfWorkComesBack(prevSettings, next, { fromSave: true })) toast('Settings saved');
    });
  });
}

/**
 * After lists change in Settings: tasks in a removed list move to Needs sorting (nothing is
 * deleted), and a list that no longer has timers stops any timer running on its tasks.
 * Daily tasks in a list that lost Daily keep repeating until you change them (their editor
 * still shows Repeats so you can).
 */
async function tidyTasksForLists(prev, next) {
  const ids = new Set(next.categories.map((c) => c.id));
  const removed = prev.categories.filter((c) => !ids.has(c.id)).map((c) => c.id);
  const moved = state.tasks.filter((t) => removed.includes(t.context));
  for (const t of moved) { t.context = null; await db.updateTask(t.id, { context: null }); }
  if (moved.some((t) => !t.completedAt)) toast(`${moved.filter((t) => !t.completedAt).length} task(s) moved to Needs sorting.`);
  for (const c of next.categories) {
    if (c.timers) continue;
    for (const t of state.tasks.filter((x) => x.context === c.id)) await stopTimerIfFor(t.id);
  }
}

/** Settings > Appearance > Tabs: tick the tabs to show and move them with the arrows. Saved on this device. */
function tabsSettingsHtml() {
  const { order, hidden } = tabPrefs();
  const name = (v) => document.querySelector(`.tabs [data-view="${v}"]`)?.textContent.trim() || v;
  return `<h2>Tabs</h2>
    <ul class="cat-list" id="tab-list">${order.map((v) => `
      <li class="tab-row" data-tab="${v}">
        <label class="chk"><input type="checkbox" data-tab-shown ${hidden.has(v) ? '' : 'checked'}> ${esc(name(v))}</label>
        <span class="cat-tools">
          <button type="button" class="plain" data-act="tab-up" aria-label="Move ${esc(name(v))} left" title="Move left">↑</button>
          <button type="button" class="plain" data-act="tab-down" aria-label="Move ${esc(name(v))} right" title="Move right">↓</button>
        </span>
      </li>`).join('')}</ul>
    <p class="hint" style="margin:0">Untick a tab to hide it; the arrows change the order (top of this list is leftmost). Tasks is always first and Settings always last. A hidden tab's page still opens from links that lead to it. Saved on this device only.</p>`;
}

/** Settings > Desktop: only in the Windows shell, and saved on this computer rather than synced. */
function desktopSettingsHtml() {
  const w = state.desktopWidth;
  return `<h2>Desktop</h2>
    <div><button type="button" class="plain" data-act="pin">${state.topMost ? 'Turn off keep on top' : 'Keep window on top'}</button></div>
    ${w ? `<label>Maximum width (pixels)
      <input type="number" name="desktopMaxWidth" min="${w.min}" max="${w.max}" step="10" value="${esc(w.value)}" required></label>
    <p class="hint" style="margin:0">How wide the window and list can get on this computer (${w.min} to ${w.max}, default ${w.default}). Saved on this computer only.</p>` : ''}`;
}

/** The desktop width in the Settings form, or undefined if absent/unchanged, or null (with a message) if invalid. */
function readDesktopWidth(form) {
  const inp = form.elements.desktopMaxWidth;
  const w = state.desktopWidth;
  if (!inp || !w) return undefined;
  const px = Number(inp.value);
  if (!Number.isFinite(px) || px < w.min || px > w.max) { toast(`Maximum width must be ${w.min} to ${w.max} pixels.`); return null; }
  return Math.round(px) === w.value ? undefined : Math.round(px);
}

/** The Settings form's values as settings, or null (with a message) if something's invalid. */
function readSettingsForm(form) {
    const f = form.elements;
    const next = normalizeSettings({
      ...state.settings,
      workStart: f.workStart.value,
      workEnd: f.workEnd.value,
      extendPromptMinutes: Number(f.extendPromptMinutes.value),
      extendAfterMinutes: Number(f.extendAfterMinutes.value),
      extendDefaultMinutes: Number(f.extendDefaultMinutes.value),
      workDays: [...form.querySelectorAll('input[name=workDays]:checked')].map((x) => Number(x.value)),
      timezone: f.timezone.value.trim() || null,
      granolaAliases: f.aliases.value.split(',').map((a) => a.trim()).filter(Boolean),
      skylightLists: f.skylightLists.value.split(','),
      skylightAutoPull: f.skylightAutoPull.checked,
      dueSoonDays: Number(f.dueSoonDays.value),
      dueBannerStart: f.dueBannerStart.value,
      addPinned: f.addPinned.value,
      listPicker: { add: f['listPicker-add'].value, classify: f['listPicker-classify'].value, editor: f['listPicker-editor'].value },
      homeOnTopAt: f.homeOnTopAt.value,
      statusList: f.statusList.value.split('\n'), // normalizeSettings tidies, de-duplicates and caps it
      theme: f.theme.value,
      colors: formColors(form),
      categories: formCategories(form),
      daysOff: formDaysOff(form),
      holidays: formHolidays(form),
    });
    if (next.timezone) {
      try { new Intl.DateTimeFormat('en-US', { timeZone: next.timezone }); } catch { toast(`Unknown time zone: ${next.timezone}`); return null; }
    }
    if (f.workEnd.value <= f.workStart.value) { toast('Work end must be after work start.'); return null; }
    const typed = formCategories(form);
    const seen = new Set(['work', 'home', 'app', 'needs sorting', 'daily']);
    for (const c of typed) {
      if (!c.name) { toast('Give every list a name.'); return null; }
      if (seen.has(c.name.toLowerCase())) { toast(`There's already a list called ${c.name}.`); return null; }
      seen.add(c.name.toLowerCase());
    }
    return next;
}

function formColors(form) {
  const colors = {};
  for (const inp of form.querySelectorAll('input[data-key]')) if (inp.dataset.custom === '1') colors[inp.dataset.key] = inp.value;
  return colors;
}

/** Apply what's in the Settings form without saving, and keep the pickers in step. */
function previewSettingsForm() {
  const form = document.getElementById('settings-form');
  if (!form) return;
  const preview = normalizeSettings({ ...state.settings, theme: form.elements.theme.value, colors: formColors(form), categories: formCategories(form) });
  for (const li of form.querySelectorAll('.cat-row')) li.style.setProperty('--cat', li.querySelector('[data-cat-color]').value);
  applyTheme(preview, { remember: false });
  const theme = activeTheme(preview);
  for (const inp of form.querySelectorAll('input[data-key]')) {
    const custom = inp.dataset.custom === '1';
    if (!custom) inp.value = DEFAULT_COLORS[theme][inp.dataset.key].toLowerCase();
    const row = inp.closest('.color-row');
    row.querySelector('.default-tag').hidden = custom;
    row.querySelector('[data-act="color-reset"]').hidden = !custom;
  }
  for (const b of form.querySelectorAll('[data-act="theme-pick"]')) b.setAttribute('aria-pressed', String(b.dataset.val === form.elements.theme.value));
}

function dayOrderSummary() {
  const st = state.sched, set = state.settings;
  const ext = set.workExtension && set.workExtension.date === st.today ? set.workExtension : null;
  if (st.mode === 'work') return `Work is on top until ${formatClock(st.workEnd)}${st.extended ? ' (extended today)' : ''}.`;
  if (st.dayOff) return `Home is on top. Today is a day off${st.dayOff.name ? ` (${st.dayOff.name})` : ''}.`;
  if (!st.isWorkday) return 'Home is on top. Today isn\'t a work day.';
  if (st.beforeWork) return `Home is on top until work starts at ${formatClock(set.workStart)}.`;
  if (ext?.ended) return `Home is on top. You switched to Home at ${formatClock(ext.endTime)}.`;
  if (st.homeEarly) return `Home is on top. Work ended at ${formatClock(st.workEnd)}; Extend day until ${formatClock(st.switchAt)} puts Work back.`;
  return `Home is on top. Work ended at ${formatClock(st.switchAt === '24:00' ? '23:59' : st.switchAt)}.`;
}

/** Settings button: drop today's extend / switch-to-Home choice so the lists follow the work hours (saving form edits first). */
async function resetDayOrder() {
  const form = document.getElementById('settings-form');
  const base = settingsDirty && form ? readSettingsForm(form) : state.settings;
  if (!base) return;
  const next = normalizeSettings({ ...base, workExtension: null });
  await db.saveSettings(next);
  state.settings = next;
  settingsDirty = false;
  applyTheme(next);
  document.activeElement?.blur();
  await applySchedule();
  render();
  toast(`Lists reset. ${dayOrderSummary()}`);
}

async function saveExtension(workExtension) {
  const next = normalizeSettings({ ...state.settings, workExtension });
  state.settings = next;
  await applySchedule();
  render();
  await db.saveSettings(next);
}

/** The work day had switched to Home and new hours put us back in work time: ask before moving Work up. */
/**
 * fromSave: the change was just saved here, so closing (×, Cancel or Escape) undoes it and
 * leaves what was typed in Settings to fix. From the other device there's nothing to undo:
 * closing just leaves Work on top. Returns true if it asked.
 */
function askIfWorkComesBack(prev, next, { fromSave = false } = {}) {
  const now = new Date();
  const dlg = $('#workback-dialog');
  if (dlg.open || !workComesBack(prev, next, now)) return false;
  const st = scheduleState(now, next);
  const end = formatClock(st.workEnd);
  const nowText = formatClock(st.time);
  $('#workback-text').innerHTML = fromSave
    ? `Work now ends at <strong>${esc(end)}</strong>. It's ${esc(nowText)}, so that puts you back in work hours.`
    : `Your work hours were changed on your other device. Work now ends at <strong>${esc(end)}</strong>, so it's work time again (it's ${esc(nowText)}).`;
  $('#workback-question').textContent = 'Move your Work tasks back to the top?';
  $('#workback-cancel').hidden = !fromSave;
  dlg.querySelector('.dialog-x').setAttribute('aria-label', fromSave ? 'Cancel, undo this change' : 'Close');
  dlg.returnValue = '';
  dlg.onclose = () => {
    const choice = dlg.returnValue || 'cancel'; // Escape closes with no value
    if (choice === 'home') {
      guarded(async () => { await saveExtension(endWorkDayNow(state.settings, new Date())); toast('Staying on Home tasks'); });
    } else if (choice === 'work') {
      toast(`Settings saved. Work is on top until ${end}`);
    } else if (fromSave) {
      guarded(async () => {
        // Put the previous hours back; keep the Settings form as typed so the time can be fixed.
        state.settings = prev;
        await applySchedule();
        settingsDirty = true;
        renderBand();
        await db.saveSettings(prev);
        toast('Not saved. Fix the time and press Save settings.');
        document.querySelector('#settings-form input[name=workEnd]')?.focus();
      });
    }
  };
  dlg.showModal();
  dlg.querySelector('[value="work"]').focus(); // Enter: Work goes back to the top
  return true;
}

/** Reopened while an extension is the only thing keeping Work on top: ask how to carry on. */
function askAboutExtension() {
  if (!extensionKeepsWorkOnTop(new Date(), state.settings)) return;
  const dlg = $('#ext-dialog');
  const end = formatClock(state.sched.workEnd);
  $('#ext-text').textContent = `You extended today's work hours to ${end}. Keep going with work, or switch to your Home tasks now?`;
  dlg.querySelector('[value="keep"]').textContent = `Keep working until ${end}`;
  dlg.returnValue = '';
  dlg.onclose = () => {
    if (dlg.returnValue === 'home') {
      guarded(async () => { await saveExtension(endWorkDayNow(state.settings, new Date())); toast('Switched to Home tasks'); });
    }
  };
  dlg.showModal();
  dlg.querySelector('[value="keep"]').focus(); // Enter or Escape: carry on as extended
}

function addSubtaskFromInput(input) {
  if (!input || !input.value.trim()) return;
  const id = input.dataset.subNew;
  const title = input.value;
  const dueInput = input.closest('.sub-new').querySelector('[data-sub-new-due]');
  const dueDate = dueInput?.value || null;
  input.value = '';
  if (dueInput) dueInput.value = '';
  delete subDrafts[id];
  guarded(() => changeSubtasks(id, (l) => addSubtask(l, title, { dueDate }), { refocus: `[data-sub-new="${CSS.escape(id)}"]` }));
}

// ---------------------------------------------------------------- Checklists tab
// Lists you keep and reuse. Checking an item off moves it to Checked; it stays there until you uncheck
// it (or Uncheck all). They have nothing to do with tasks: no dates, timers or reminders.
// A list is in All checklists or under a label (settings.checklistLabels). Adding a list to a label
// copies it there, so the copy can be changed without touching the original.
const CHECKLIST_CLOSED = { checklistOpen: null, checklistEdit: false, checklistDraft: '', checklistUnder: null, checklistUnderDraft: '', checklistQty: '', checklistUnderQty: '', checklistItem: null, checklistHidden: false, checklistLabelEdit: false, checklistLabelNew: '', checklistPaneOpen: false };
const openList = () => (state.checklists || []).find((l) => l.id === state.checklistOpen) || null;

function checklistsHtml() {
  if (!state.checklists) {
    return `<div class="ck"><p class="empty">${state.checklistsError === 'setup'
      ? "Checklists aren't set up in the database yet. Run supabase/migrations/015_checklists.sql and then 016_checklist_labels.sql in the Supabase SQL Editor (running one again does no harm), then reload DayTask."
      : state.checklistsError ? `Couldn't load your checklists: ${esc(state.checklistsError)}`
        : 'Checklists need a connection the first time on this device.'}</p></div>`;
  }
  const list = openList();
  if (!list) return allChecklistsHtml();
  return state.checklistEdit ? checklistEditHtml(list) : checklistHtml(list);
}

const checklistAddHtml = () => `<div class="cat-add">
    <input type="text" data-ck-new value="${esc(state.checklistDraft)}" maxlength="${ck.MAX_ITEM}" placeholder="Add an item" aria-label="Add an item" autocomplete="off">
    ${ckQtyInput('data-ck-new-qty', state.checklistQty, 'Quantity')}<button type="button" class="primary" data-act="ck-add">Add</button>
  </div>`;
const checklistCount = (list) => {
  const done = ck.doneItems(list.items).length, all = ck.countedItems(list.items).length;
  return `<span class="ck-count${done && done === all ? ' all-done' : ''}" aria-label="${done} of ${all} checked">${done}/${all}</span>`;
};

const labelName = (id) => state.settings.checklistLabels.find((l) => l.id === id)?.name ?? 'All checklists';
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
const labelsByName = () => [...state.settings.checklistLabels].sort(byName);
const checklistsAt = (labelId) => state.checklists.filter((l) => ck.placeOf(l, state.settings.checklistLabels) === labelId);
const hasQtyAlways = (listId) => state.settings.checklistQtyAlways.includes(listId); // a quantity box on every unchecked item
// An item that holds others shows no quantity: the ones under it have their own. One it had before is kept, and shows again when nothing is under it.
const ckQty = (i) => (i.qty && !i.items.length ? ` <span class="ck-qty">×${i.qty}</span>` : '');
const ckQtyInput = (attrs, value, label, hint = 'Qty') => `<input type="text" inputmode="numeric" class="ck-qty-box" ${attrs} value="${esc(value)}" maxlength="3" placeholder="${hint}" aria-label="${label}" autocomplete="off">`;
const CK_HIDE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.6 6.1A9.7 9.7 0 0 1 12 6c5 0 8.5 4 9.5 6a14 14 0 0 1-2.6 3.4M6.3 7.6A14.5 14.5 0 0 0 2.5 12c1 2 4.5 6 9.5 6a9.6 9.6 0 0 0 4.5-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2M4 4l16 16"/></svg>';
/** An item's line: the box checks it, its name opens it for changes (Delete is there), its quantity is a box (if it has one, or on every item when the list is set to: qtyAlways; never on one that holds others), the eye hides it. more: what goes before the eye. */
function ckRow(i, qtyAlways, more = '') {
  const id = esc(i.id), title = esc(i.title);
  if (state.checklistItem === i.id) {
    const step = (by, sign, label) => `<button type="button" class="ck-step" data-act="ck-qty" data-step="${by}" aria-label="${label}">${sign}</button>`;
    return `<div class="ck-row ck-editor" data-ck-item="${id}">
      <input type="text" data-ck-item-title value="${title}" maxlength="${ck.MAX_ITEM}" aria-label="Item" autocomplete="off">
      ${i.items.length ? '' : `<span class="ck-steps">${step(-1, '−', 'One fewer')}${ckQtyInput('data-ck-item-qty', i.qty ?? '', 'Quantity')}${step(1, '+', 'One more')}</span>`}
      <button type="button" class="plain danger-text" data-act="ck-item-delete">Delete</button>
      <button type="button" class="primary" data-act="ck-item-done">Done</button>
    </div>`;
  }
  const box = !i.done && !i.items.length && (i.qty || qtyAlways);
  return `<div class="ck-row${box && checklistQtyPlace() === 'after' ? ' qty-after' : ''}" data-ck-item="${id}">
      <label class="ck-tick"><input type="checkbox" class="check" data-ck-done="${id}" ${i.done ? 'checked' : ''} aria-label="${title}"></label>
      <button type="button" class="ck-text" data-act="ck-item-edit" title="Change this item">${title}${i.done ? ckQty(i) : ''}</button>
      ${box ? ckQtyInput('data-ck-qty', i.qty ?? '', `Quantity of ${title}`, '') : ''}${more}<button type="button" class="ck-hide" data-act="ck-item-hide" aria-label="Hide ${title}" title="Hide${i.items.length ? ', with everything under it' : ''}">${CK_HIDE_ICON}</button>
    </div>`;
}

/** A checklist to pick. Pressing it opens it, or (add) puts a copy of it on the label you're on. note: small, after its name. */
const checklistPick = (l, note = '', add = false) => `<button type="button" class="notes-cat" data-act="${add ? 'ck-pick' : 'ck-open'}" data-ck="${esc(l.id)}"${add ? ` title="Add a copy to ${esc(labelName(state.checklistLabel))}"` : ''}><span class="cat-name">${esc(l.name)}${note ? `<small> ${esc(note)}</small>` : ''}</span>${add ? '<span class="ck-plus-mark" aria-hidden="true">+</span>' : l.items.length ? checklistCount(l) : ''}</button>`;

/**
 * What can be picked on a label, A to Z: your own lists, the ones only on other labels, and the ones only here.
 * A list that's already here (by name) is the one on this label, to open rather than add again.
 * @returns {{ list, here: boolean, note: string }[]}
 */
function labelPicks(at) {
  const pick = (l) => { const here = listNamed(l.name, at); return here ? { list: here, here: true, note: 'already here' } : { list: l, here: false, note: l.labelId ? `on ${labelName(l.labelId)}` : '' }; };
  const mine = checklistsAt(null);
  const others = labelsByName().filter((l) => l.id !== at).flatMap((l) => checklistsAt(l.id)).filter((l) => !listNamed(l.name, null) && !listNamed(l.name, at));
  const onlyHere = checklistsAt(at).filter((l) => !listNamed(l.name, null));
  return [...mine, ...others, ...onlyHere].map(pick).sort((a, b) => byName(a.list, b.list));
}

/** The box that finds or adds a checklist, with the lists under it (a dropdown on a phone). rows: '' when there are none. */
function checklistPaneHtml({ title, what, empty, rows }) {
  const open = state.checklistPaneOpen || !rows; // none yet: show where to start
  const label = rows ? `Find or add a ${what}` : `New ${what}`;
  return `<nav class="notes-pane${open ? ' open' : ''}" aria-label="${title}">
      <div class="notes-pane-head ck-head"><h2>${title}</h2></div>
      <div class="ck-find">
        <div class="ck-combo">
          <input type="text" data-ck-new value="${esc(state.checklistDraft)}" maxlength="${ck.MAX_NAME}" placeholder="${label}" aria-label="${label}" aria-controls="ck-pane-list" aria-describedby="ck-find-note" autocomplete="off">
          <button type="button" class="ck-chev" data-act="ck-pane" aria-expanded="${open}" aria-controls="ck-pane-list" aria-label="Show all checklists" ${rows ? '' : 'hidden'}><span aria-hidden="true">▾</span></button>
        </div>
        <button type="button" class="primary" data-act="ck-list-add" hidden>Add</button>
      </div>
      <p class="hint" id="ck-find-note" role="status" hidden></p>
      <div class="notes-cats" id="ck-pane-list">
        ${rows || `<p class="hint">${empty}</p>`}
        <ul class="ck-all" id="ck-on-labels" hidden></ul>
        <div><button type="button" class="plain" data-act="ck-paste">Paste a list</button></div>
      </div>
    </nav>`;
}

/** The tab's first page: your checklists in a pane on the left (a dropdown on a phone), as on Notes, and your labels beside it. */
function allChecklistsHtml() {
  if (state.checklistLabel && !state.settings.checklistLabels.some((l) => l.id === state.checklistLabel)) state.checklistLabel = null; // deleted elsewhere
  if (state.checklistLabel) return labelHtml(state.checklistLabel);
  const lists = checklistsAt(null);
  const labels = labelsByName().map((l) => ({ ...l, items: checklistsAt(l.id).flatMap((c) => c.items) }));
  return `<div class="notes-shell ck-home"><div class="notes-grid">
    ${checklistPaneHtml({
    title: 'Checklists', what: 'checklist', empty: 'Make lists you use again, like Clothes or Groceries.',
    rows: lists.length ? `<ul class="ck-all" data-ck-sort>${lists.map((l) => `<li data-ck-card="${esc(l.id)}"><span class="drag" aria-hidden="true" title="Drag to reorder">⋮⋮</span>${checklistPick(l)}</li>`).join('')}</ul>` : '',
  })}
    <section class="notes-main" aria-label="Labels">
      <div class="ck-head"><h2>Labels</h2></div>
      <div class="cat-add">
        <input type="text" data-ck-label-new value="${esc(state.checklistLabelNew)}" maxlength="${MAX_NOTE_CATEGORY_LENGTH}" placeholder="New label" aria-label="New label" autocomplete="off">
        <button type="button" class="primary" data-act="ck-label-add">Add</button>
      </div>
      ${labels.length ? `<ul class="ck-label-list">${labels.map((l) => `<li class="ck-card"><button type="button" class="ck-open" data-act="ck-label" data-ck="${esc(l.id)}">${esc(l.name)}</button>${l.items.length ? checklistCount(l) : ''}</li>`).join('')}</ul>`
        : '<p class="empty">No labels yet. Make one, like Cabin Trip, and add lists to it: each gets its own copy there.</p>'}
    </section>
  </div></div>`;
}

/** A label's own page: the lists on it, and the same box as on the first page to add more. */
function labelHtml(at) {
  const lists = checklistsAt(at);
  const picks = labelPicks(at);
  return `<div class="notes-shell ck-home ck-label-page">
    <div><button type="button" class="link" data-act="ck-label">‹ Checklists</button></div>
    ${state.checklistLabelEdit ? `<div class="ck-label-edit">
      <label class="ck-rename">Label name<input type="text" data-ck-label-name value="${esc(labelName(at))}" maxlength="${MAX_NOTE_CATEGORY_LENGTH}" autocomplete="off"></label>
      <div class="ck-tools"><button type="button" class="danger" data-act="ck-label-delete">Delete label</button><button type="button" class="primary" data-act="ck-label-edit">Done</button></div>
    </div>` : `<div class="ck-head"><h2>${esc(labelName(at))} ${lists.length ? checklistCount({ items: lists.flatMap((l) => l.items) }) : ''}</h2><button type="button" class="link" data-act="ck-label-edit">Edit label</button></div>`}
    <div class="notes-grid">
    ${checklistPaneHtml({
    title: 'Add lists', what: 'list', empty: 'You have no checklists yet.',
    rows: picks.length ? `<ul class="ck-all">${picks.map((p) => `<li data-ck-card="${esc(p.list.id)}">${checklistPick(p.list, p.note, !p.here)}</li>`).join('')}</ul>` : '',
  })}
    <section class="notes-main" aria-label="Lists on ${esc(labelName(at))}">
      ${lists.length ? `<ul class="ck-cards" data-ck-sort>${lists.map(checklistCardHtml).join('')}</ul>` : '<p class="empty">Nothing here yet. Pick lists you have to put a copy of them here, or type a name to start a new one.</p>'}
      ${lists.some((l) => ck.doneItems(l.items).length) ? '<div><button type="button" class="plain" data-act="ck-label-uncheck">Uncheck all</button></div>' : ''}
    </section>
  </div></div>`;
}

/** A list as a card: its name, which opens it, and how much of it is checked. */
const checklistCardHtml = (l) => `<li class="ck-card" data-ck-card="${esc(l.id)}">
    <span class="drag" aria-hidden="true" title="Drag to reorder">⋮⋮</span><button type="button" class="ck-open" data-act="ck-open" data-ck="${esc(l.id)}">${esc(l.name)}</button>${l.items.length ? checklistCount(l) : ''}
  </li>`;

function checklistHtml(list) {
  // "+" adds under an item. A checked item without any gets none: uncheck it first.
  const plus = (t) => `<button type="button" class="ck-plus" data-act="ck-under" data-ck="${esc(t.id)}" aria-expanded="${state.checklistUnder === t.id}" aria-label="Add items under ${esc(t.title)}" title="Add items under ${esc(t.title)}">+</button>`;
  const underBox = (t) => (state.checklistUnder !== t.id ? '' : `<div class="cat-add ck-under">
      <input type="text" data-ck-under value="${esc(state.checklistUnderDraft)}" maxlength="${ck.MAX_ITEM}" placeholder="Add under ${esc(t.title)}" aria-label="Add under ${esc(t.title)}" aria-describedby="ck-under-note" autocomplete="off">
      ${ckQtyInput('data-ck-under-qty', state.checklistUnderQty, 'Quantity')}<button type="button" class="primary" data-act="ck-under-add">Add</button>
    </div><p class="hint ck-note ck-under-note" id="ck-under-note" role="status" hidden></p>`);
  const sub = (rows) => (rows.length ? `<ul class="ck-sub">${rows.join('')}</ul>` : '');
  // under: which of the items under it show with it (the open ones, or all when it's checked)
  const row = (t, depth, under) => {
    const holds = t.items.length > 0;
    const more = depth < ck.MAX_DEPTH && (holds || !t.done) ? plus(t) : '';
    return `<li class="ck-item${t.done ? ' done' : ''}${holds ? ' ck-holder' : ''}">${ckRow(t, hasQtyAlways(list.id), more)}${sub(under(t.items, depth + 1))}${underBox(t)}</li>`;
  };
  const openRows = (items, depth = 1) => items.filter((t) => !t.done).map((t) => row(t, depth, openRows));
  const allRows = (items, depth) => items.map((t) => row(t, depth, allRows));
  // An item with some of the ones under it checked is in both groups; here its name is only a heading.
  const doneRows = (items, depth = 1) => items.map((t) => {
    if (t.done) return row(t, depth, allRows);
    const checked = doneRows(t.items, depth + 1);
    return checked.length ? `<li class="ck-item"><div class="ck-part">${esc(t.title)}</div>${sub(checked)}</li>` : '';
  }).filter(Boolean);
  // Everything out of sight, under the names of what still shows. Each can be shown on its own.
  const hiddenRows = (items, away = false) => items.map((t) => {
    const under = sub(hiddenRows(t.items, away || t.hidden));
    if (away || t.hidden) {
      return `<li class="ck-item"><div class="ck-row" data-ck-item="${esc(t.id)}"><span class="ck-hidden-name">${esc(t.title)}${ckQty(t)}</span><button type="button" class="link" data-act="ck-item-show" aria-label="Show ${esc(t.title)}">Show</button></div>${under}</li>`;
    }
    return under && `<li class="ck-item"><div class="ck-part">${esc(t.title)}</div>${under}</li>`;
  }).filter(Boolean);
  const tree = ck.itemTree(ck.visibleItems(list.items));
  const open = openRows(tree);
  const done = doneRows(tree);
  const hidden = hiddenRows(ck.itemTree(list.items));
  const hiddenCount = ck.countedItems(ck.showAll(list.items)).length - ck.countedItems(list.items).length;
  const others = sameLists(list);
  const inAll = others.some((l) => !labelOf(l));
  const onLabels = new Intl.ListFormat('en').format([...new Set(others.filter(labelOf).map((l) => labelName(labelOf(l))))]);
  return `<div class="ck">
    <div><button type="button" class="link" data-act="ck-back">‹ ${esc(state.checklistLabel ? labelName(state.checklistLabel) : 'Checklists')}</button></div>
    <div class="ck-head ck-list-head"><h2>${esc(list.name)} ${checklistCount(list)}</h2><span class="ck-head-tools">${list.items.length ? '<button type="button" class="link" data-act="ck-copy">Add to label</button>' : ''}<button type="button" class="link" data-act="ck-edit">Edit</button><button type="button" class="link" data-act="ck-delete">Delete list</button></span></div>
    ${checklistAddHtml()}
    <p class="hint ck-note" id="ck-new-note" role="status" hidden></p>
    ${open.length ? `<ul class="ck-list" data-ck-group="open">${open.join('')}</ul>`
      : `<p class="empty">${done.length ? 'Everything is checked. Uncheck all to use the list again.' : hidden.length ? 'Everything on this list is hidden.' : 'Nothing on this list yet.'}</p>`}
    ${done.length ? `<div class="ck-head"><h3>Checked <span class="count">${ck.doneItems(list.items).length}</span></h3><button type="button" class="plain" data-act="ck-uncheck-all">Uncheck all</button></div>
    <ul class="ck-list" data-ck-group="done">${done.join('')}</ul>` : ''}
    ${hidden.length ? `<div class="ck-head"><h3><button type="button" class="ck-fold" data-act="ck-hidden" aria-expanded="${state.checklistHidden}"><span aria-hidden="true">${state.checklistHidden ? '▾' : '▸'}</span> Hidden <span class="count">${Math.max(1, hiddenCount)}</span></button></h3>${state.checklistHidden ? '<button type="button" class="plain" data-act="ck-show-all">Show all</button>' : ''}</div>
    <ul class="ck-list" data-ck-group="hidden" ${state.checklistHidden ? '' : 'hidden'}>${hidden.join('')}</ul>` : ''}
    ${others.length ? `<p class="hint">Items you add here also go to ${esc(list.name)} in ${inAll ? `All checklists${onLabels ? `. They go to ${esc(onLabels)} too` : '.'}` : esc(onLabels)}${onLabels ? ', hidden there until you show them.' : ''}</p>` : ''}
  </div>`;
}

function checklistEditHtml(list) {
  const row = (i, move) => `<div class="ck-edit-row${i.hidden ? ' ck-is-hidden' : ''}">
        <span class="drag" aria-hidden="true" title="Drag to reorder">⋮⋮</span>
        <input type="text" data-ck-title value="${esc(i.title)}" maxlength="${ck.MAX_ITEM}" aria-label="${i.hidden ? 'Hidden item' : 'Item'}" autocomplete="off">${i.hidden ? '<span class="hint">hidden</span>' : ''}
        ${move}
        <button type="button" class="icon-btn danger-text" data-act="ck-item-delete" aria-label="Delete ${esc(i.title)}" title="Delete this item${i.items?.length ? ' and the ones under it' : ''}">×</button>
      </div>`;
  const move = (i, act, arrow, label) => `<button type="button" class="icon-btn" data-act="${act}" aria-label="${esc(i.title)}: ${esc(label)}" title="${esc(label)}">${arrow}</button>`;
  const rows = (group, holder = null) => group.map((t, at) => `<li data-ck-item="${esc(t.id)}">
      ${row(t, (holder ? move(t, 'ck-outdent', '←', `Take out from under ${holder.title}`) : '')
        + (ck.canIndent(list.items, t.id) ? move(t, 'ck-indent', '→', `Put under ${group[at - 1].title}`) : ''))}
      ${t.items.length ? `<ul class="ck-sub">${rows(t.items, t).join('')}</ul>` : ''}
    </li>`);
  const tree = ck.itemTree(list.items);
  return `<div class="ck">
    <div class="ck-head"><h2>Edit list</h2><button type="button" class="primary" data-act="ck-edit">Done</button></div>
    <label class="ck-rename">Name<input type="text" data-ck-name value="${esc(list.name)}" maxlength="${ck.MAX_NAME}" autocomplete="off"></label>
    <label class="ck-option"><input type="checkbox" class="check" data-ck-qty-always ${hasQtyAlways(list.id) ? 'checked' : ''}><span>Always show the quantity box<small>Off: only items with a quantity have one</small></span></label>
    ${tree.length ? `<ul class="ck-list ck-edit-items">${rows(tree).join('')}</ul>
    <p class="hint">Drag to reorder. → puts an item under the one above it, ← takes it back out.</p>` : ''}
    <div><button type="button" class="danger" data-act="ck-delete">Delete list</button></div>
  </div>`;
}

/** Redraw right away, keeping the cursor in an Add box if that's where it is. */
function redrawChecklists() {
  const at = document.activeElement;
  const qty = at?.matches('input[data-ck-qty]') && `[data-ck-item="${CSS.escape(at.closest('[data-ck-item]').dataset.ckItem)}"] input[data-ck-qty]`;
  const box = qty || ['input[data-ck-new]', 'input[data-ck-under]', 'input[data-ck-new-qty]', 'input[data-ck-under-qty]', 'input[data-ck-label-new]'].find((sel) => at?.matches(sel));
  if (box) focusAfterRender = box;
  render({ force: true });
  if (qty) document.querySelector(qty)?.select();
}
/** Change a checklist's items here and on the server. False if there was nothing to change. */
function changeItems(listId, fn) {
  const list = state.checklists?.find((l) => l.id === listId);
  const items = list && fn(list.items);
  if (!list || items === list.items) return false;
  list.items = items;
  sync.updateChecklist(listId, { items });
  return true;
}

function openChecklist(id) {
  const list = state.checklists.find((l) => l.id === id);
  Object.assign(state, CHECKLIST_CLOSED, { checklistOpen: id }, list && { checklistLabel: ck.placeOf(list, state.settings.checklistLabels) }); // where the link back goes
  render({ force: true });
  window.scrollTo(0, 0);
}
/** Turn the quantity box on every item of a list on or off. Kept in your settings, so it's the same on all your devices. */
function setQtyAlways(listId, on) {
  if (on === hasQtyAlways(listId)) return;
  const ids = state.settings.checklistQtyAlways.filter((id) => id !== listId);
  const next = normalizeSettings({ ...state.settings, checklistQtyAlways: on ? [...ids, listId] : ids });
  state.settings = next;
  guarded(() => db.saveSettings(next));
}
/** A new list where you're looking (All checklists or a label), at the end. copyOf: the id of the list it's a copy of, to show quantities the same way. */
function createChecklist(name, items, labelId, copyOf = null) {
  const list = { id: entryId(), name, items, labelId, sortKey: ck.nextSortKey(state.checklists), createdAt: new Date().toISOString() };
  state.checklists.push(list);
  sync.insertChecklist({ ...list });
  if (hasQtyAlways(copyOf)) setQtyAlways(list.id, true);
  return list;
}
function removeChecklist(id) {
  state.checklists = state.checklists.filter((l) => l.id !== id);
  sync.deleteChecklist(id);
  setQtyAlways(id, false); // nothing left behind in your settings
}
const listNamed = (name, labelId) => checklistsAt(labelId).find((l) => l.name.toLowerCase() === name.toLowerCase());
function addChecklist() {
  const name = ck.cleanName(state.checklistDraft);
  if (!name) { $('input[data-ck-new]')?.focus(); return; }
  const same = listNamed(name, state.checklistLabel);
  if (same) { // not a second one
    openChecklist(same.id);
    toast(`You already have ${same.name}, so here it is.`);
    return;
  }
  const at = state.checklistLabel;
  const have = at && labelPicks(at).find((p) => p.list.name.toLowerCase() === name.toLowerCase());
  if (have) { addToLabel(have.list.id); return; }
  if (at) createChecklist(name, [], null); // in All checklists too, for the next label
  const list = createChecklist(name, [], at);
  focusAfterRender = 'input[data-ck-new]'; // straight on to its first item
  openChecklist(list.id);
  if (at) toast(`Added ${list.name} here and to All checklists`);
}

// ---- labels
/** A label's page, or (null) the one with all of them. pane: with All checklists unfolded on a phone. */
function showLabel(id, pane = false) {
  Object.assign(state, CHECKLIST_CLOSED, { checklistLabel: id, checklistPaneOpen: pane });
  render({ force: true });
  window.scrollTo(0, 0);
}
function saveLabels(list) {
  const next = normalizeSettings({ ...state.settings, checklistLabels: list });
  state.settings = next;
  return guarded(() => db.saveSettings(next));
}
const labelNamed = (name) => state.settings.checklistLabels.find((l) => l.name.toLowerCase() === name.toLowerCase());
/** The id of the label called this, made if there isn't one. Null (and why) if it can't be. */
function ensureLabel(raw) {
  const [label] = normalizeNoteCategories([{ id: entryId(), name: raw }]); // tidied the way it's stored
  if (!label) return null;
  const same = labelNamed(label.name);
  if (same) return same.id;
  if (state.settings.checklistLabels.length >= MAX_NOTE_CATEGORIES) { toast(`${MAX_NOTE_CATEGORIES} labels at most.`); return null; }
  saveLabels([...state.settings.checklistLabels, label]);
  return label.id;
}
function addLabelFromBox() {
  const id = ensureLabel(state.checklistLabelNew);
  if (id) showLabel(id); else $('input[data-ck-label-new]')?.focus();
}
function renameLabel(input) {
  const id = state.checklistLabel;
  const [label] = normalizeNoteCategories([{ id, name: input.value }]);
  const same = label && labelNamed(label.name);
  if (!label || (same && same.id !== id)) {
    if (same) toast(`“${same.name}” is already a label.`);
    input.value = labelName(id);
    return;
  }
  if (label.name !== labelName(id)) saveLabels(state.settings.checklistLabels.map((l) => (l.id === id ? label : l)));
  render();
}
function deleteLabel() {
  const id = state.checklistLabel;
  const lists = checklistsAt(id);
  const n = lists.length;
  if (n && !confirm(`Delete ${labelName(id)} and the ${n === 1 ? 'list' : `${n} lists`} under it (${lists.map((l) => l.name).join(', ')})? This can't be undone. Lists in other places stay as they are.`)) return;
  for (const l of lists) removeChecklist(l.id);
  saveLabels(state.settings.checklistLabels.filter((l) => l.id !== id));
  showLabel(null);
}

/** The window to pick from. rows: [{ value, name, note }]. go(values, typed) runs on Add. */
function openCkDialog({ title, text, rows, typed = '', go }) {
  const dlg = $('#ck-dialog');
  $('#ck-dialog-title').textContent = title;
  $('#ck-dialog-text').textContent = text;
  $('#ck-dialog-list').innerHTML = rows.map((r) => `<label><input type="checkbox" class="check" value="${esc(r.value)}"><span>${esc(r.name)}${r.note ? `<small>${esc(r.note)}</small>` : ''}</span></label>`).join('')
    + (typed ? `<input type="text" maxlength="${MAX_NOTE_CATEGORY_LENGTH}" placeholder="${esc(typed)}" aria-label="${esc(typed)}" autocomplete="off">` : '');
  $('#ck-dialog-close').onclick = () => dlg.close('cancel');
  dlg.onclose = () => {
    if (dlg.returnValue !== 'go') return;
    go([...dlg.querySelectorAll('input[type=checkbox]:checked')].map((b) => b.value), dlg.querySelector('input[type=text]')?.value.trim() || '');
  };
  dlg.returnValue = ''; // Escape keeps the last one
  dlg.showModal();
  $('#ck-dialog-list').scrollTop = 0;
}
/** Make a new list, where you're looking, from one copied somewhere else (Google Keep). What will be added shows as you paste. */
function pasteList() {
  const dlg = $('#ck-paste'), box = $('#ck-paste-in'), nameBox = $('#ck-paste-name'), rows = $('#ck-paste-list');
  const at = state.checklistLabel;
  let found = ck.parsePasted('');
  let named = false; // a name you typed stays when the text changes
  const row = (t) => `<li>${esc(t.title)}${ckQty(t)}${t.items.length ? `<ul>${t.items.map(row).join('')}</ul>` : ''}</li>`;
  const check = () => {
    const name = ck.cleanName(nameBox.value);
    const n = ck.countedItems(found.items).length; // as the list will count them
    const same = name && checklistsAt(at).some((l) => l.name.toLowerCase() === name.toLowerCase());
    $('#ck-paste-note').textContent = [
      n ? `${n} item${n === 1 ? '' : 's'} to add.` : box.value.trim() ? 'No items found in that.' : '',
      found.left ? `A checklist holds ${ck.MAX_ITEMS} at most, so the last ${found.left} won't be added.` : '',
      n && !name ? 'Give the list a name.' : '',
      n && same ? `There's already a list called ${name} here. This makes a second one.` : '',
      n && name && at && !listNamed(name, null) ? 'It goes in All checklists too.' : '',
    ].filter(Boolean).join(' ');
    $('#ck-paste-go').disabled = !n || !name;
  };
  box.oninput = () => {
    found = ck.parsePasted(box.value);
    if (!named) nameBox.value = found.name;
    rows.innerHTML = ck.itemTree(found.items).map(row).join('');
    rows.hidden = !found.items.length;
    check();
  };
  nameBox.maxLength = ck.MAX_NAME;
  nameBox.oninput = () => { named = !!nameBox.value.trim(); check(); };
  $('#ck-paste-close').onclick = () => dlg.close('cancel');
  dlg.onclose = () => {
    if (dlg.returnValue !== 'go') return;
    const name = ck.cleanName(nameBox.value);
    const own = at && !listNamed(name, null) ? createChecklist(name, ck.copyItems(found.items), null) : null; // in All checklists too
    const list = createChecklist(name, found.items, at);
    openChecklist(list.id);
    toast(`Added ${list.name}${own ? ' here and to All checklists' : ''}`, { label: 'Undo', run: () => { for (const l of [own, list]) if (l) removeChecklist(l.id); if (state.checklistOpen === list.id) openChecklist(null); else render({ force: true }); } });
  };
  box.value = nameBox.value = '';
  box.oninput();
  dlg.returnValue = ''; // Escape keeps the last one
  dlg.showModal();
}
/** On a label: put a copy of a list on it. The lists stay open to pick more. */
function addToLabel(id) {
  const from = state.checklists.find((l) => l.id === id);
  const at = state.checklistLabel;
  if (!from || !at) return;
  const list = createChecklist(from.name, ck.copyItems(from.items), at, from.id);
  state.checklistDraft = '';
  focusAfterRender = `.notes-pane [data-ck="${list.id}"]`; // the same line: it's "already here" now
  render({ force: true });
  toast(`Added ${list.name} to ${labelName(at)}`, { label: 'Undo', run: () => { removeChecklist(list.id); if (state.checklistOpen === list.id) openChecklist(null); else render({ force: true }); } });
}
/** On a list: pick labels to put a copy of it under. */
function pickLabels() {
  const list = openList();
  if (!list) return;
  const from = ck.placeOf(list, state.settings.checklistLabels);
  const rows = [null, ...labelsByName().map((l) => l.id)].filter((id) => id !== from && (id || from)).map((id) => ({
    value: id || '', name: labelName(id), note: checklistsAt(id).some((l) => l.name.toLowerCase() === list.name.toLowerCase()) ? `already has ${list.name}` : '',
  }));
  openCkDialog({
    title: `Add ${list.name} to`, rows, typed: 'New label', text: "Each label gets its own copy, with nothing checked. Changing a copy doesn't change this list.",
    go: (ids, name) => {
      const made = name ? ensureLabel(name) : null;
      const to = [...new Set([...ids.map((id) => id || null), ...(made ? [made] : [])])];
      if (!to.length) return;
      for (const id of to) createChecklist(list.name, ck.copyItems(list.items), id, list.id);
      render({ force: true });
      toast(`Added ${list.name} to ${to.length === 1 ? labelName(to[0]) : `${to.length} labels`}`, { label: 'Show', run: () => showLabel(to[0], !to[0]) });
    },
  });
}

function renameChecklist(input) {
  const list = openList();
  const name = ck.cleanName(input.value);
  if (!list || !name) { input.value = list?.name ?? ''; return; }
  if (name !== list.name) {
    const old = list.name;
    const had = sameLists(list).length;
    list.name = name;
    sync.updateChecklist(list.id, { name });
    if (had && !sameLists(list).length) toast(`Items you add here won't go to the other ${old} lists any more, as their names differ.`);
  }
  render();
}
function deleteChecklist() {
  const list = openList();
  const n = list?.items.length;
  if (!list || (n && !confirm(`Delete ${list.name} and its ${n} item${n === 1 ? '' : 's'}? This can't be undone.`))) return;
  removeChecklist(list.id);
  openChecklist(null);
}

/** Add what's typed in the Add box, or (parent) in the box under an item. */
function addChecklistItem(parent = null) {
  const list = openList();
  if (!list) return;
  const draft = parent ? 'checklistUnderDraft' : 'checklistDraft';
  const qty = parent ? 'checklistUnderQty' : 'checklistQty';
  const { items, result, item } = ck.addItem(list.items, state[draft], parent, state[qty]);
  focusAfterRender = parent ? 'input[data-ck-under]' : 'input[data-ck-new]'; // ready for the next one
  const called = item && `${item.title}${item.qty ? ` ×${item.qty}` : ''}`;
  if (result === 'full') toast(`A checklist holds ${ck.MAX_ITEMS} items at most.`);
  else if (result !== 'empty') { // a quantity with no name yet stays
    state[draft] = '';
    state[qty] = '';
    if (result === 'shown') toast(`Showing again: ${called}`);
    if (result === 'unchecked') toast(`Back on the list: ${called}`);
    if (result === 'already') toast(`Already on the list: ${called}`);
    changeItems(list.id, () => items);
    if (result === 'added') for (const l of sameLists(list)) changeItems(l.id, (theirs) => ck.shareItem(theirs, ck.pathOf(items, item.id), item.title, !!labelOf(l))); // All checklists has everything; a label only what you show there
  }
  render({ force: true });
}
/** The other copies of a list: the ones with the same name, in All checklists or under any label. */
/** The id of the label a list is on, or null: it's in All checklists. */
const labelOf = (list) => ck.placeOf(list, state.settings.checklistLabels);
const sameLists = (list) => state.checklists.filter((l) => l !== list && l.name.toLowerCase() === list.name.toLowerCase());

/**
 * While a new item is being typed, show only what's like it, hidden and checked ones too, and say what Add
 * would do. Done on the page as it is, not by redrawing, so typing isn't disturbed.
 */
function filterChecklist() {
  const list = openList();
  if (!list) { filterChecklists(); return; }
  const root = document.querySelector('#view .ck');
  const main = root?.querySelector('input[data-ck-new]');
  if (!list || !main || !root.querySelector('#ck-new-note')) return;
  const under = root.querySelector('input[data-ck-under]');
  const box = under?.value.trim() ? under : main;
  const typed = ck.typedName(box.value);
  const found = new Set(ck.findItems(list.items, typed).map((i) => i.id));
  for (const li of root.querySelectorAll('.ck-list li.ck-item')) {
    li.hidden = !!typed && !li.querySelector('.ck-under, .ck-editor') && ![...li.querySelectorAll('[data-ck-item]')].some((el) => found.has(el.dataset.ckItem));
  }
  for (const ul of root.querySelectorAll('ul[data-ck-group]')) {
    const any = [...ul.children].some((li) => !li.hidden);
    ul.hidden = typed ? !any : ul.dataset.ckGroup === 'hidden' && !state.checklistHidden;
    const head = ul.previousElementSibling;
    if (ul.dataset.ckGroup === 'open' || !head) continue;
    head.hidden = !!typed && !any;
    for (const b of head.querySelectorAll('button.plain')) b.hidden = !!typed; // Uncheck all, Show all: they'd change ones not in view
  }
  for (const p of root.querySelectorAll('p.empty')) p.hidden = !!typed;
  const { result, item } = ck.addItem(list.items, box.value, box === under ? state.checklistUnder : null);
  const says = !typed ? '' : result === 'already' ? `${item.title} is already on this list.`
    : result === 'unchecked' ? `${item.title} is on this list, checked. Add unchecks it.`
      : result === 'shown' ? `${item.title} is on this list, hidden. Add shows it again.`
        : found.size ? 'Is it one of these? If not, Add makes a new one.' : 'Not on this list yet.';
  for (const [input, note] of [[main, root.querySelector('#ck-new-note')], [under, root.querySelector('#ck-under-note')]]) {
    if (!note) continue;
    note.textContent = input === box ? says : '';
    note.hidden = !note.textContent;
  }
}
/**
 * While you type in the box over the checklists, show only the ones like it, and say what Add would do. On the first
 * page that brings in the ones that are only on a label. Done on the page as it is, as in filterChecklist.
 */
function filterChecklists() {
  const pane = $('.ck-home .notes-pane');
  if (!pane) return;
  const at = state.checklistLabel;
  const name = ck.cleanName(state.checklistDraft);
  const lists = at ? labelPicks(at).map((p) => p.list) : checklistsAt(null);
  const found = new Set(ck.similarLists(lists, name).map((l) => l.id));
  for (const li of pane.querySelectorAll('li[data-ck-card]')) li.hidden = !!name && !found.has(li.dataset.ckCard);
  const elsewhere = at ? [] : ck.similarLists(labelsByName().flatMap((l) => checklistsAt(l.id)), name).filter((l) => !listNamed(l.name, null));
  const rows = pane.querySelector('#ck-on-labels');
  rows.innerHTML = elsewhere.map((l) => `<li>${checklistPick(l, `on ${labelName(l.labelId)}`)}</li>`).join('');
  rows.hidden = !elsewhere.length;
  const same = name && lists.find((l) => l.name.toLowerCase() === name.toLowerCase());
  const note = pane.querySelector('#ck-find-note');
  note.textContent = !name || !lists.length ? ''
    : same ? (!at ? `You already have ${same.name}. Add opens it.` : listNamed(name, at) ? `${same.name} is already here. Add opens it.` : `You already have ${same.name}. Add puts a copy of it here.`)
      : found.size || elsewhere.length ? 'Is it one of these? If not, Add makes a new one.'
        : `You don't have one like this yet. Add makes it${at ? ', here and in All checklists' : ''}.`;
  note.hidden = !note.textContent;
  pane.querySelector('[data-act="ck-list-add"]').hidden = !name && lists.length > 0;
}
/** Phone: unfold your checklists under the box, or fold them away, without a redraw (you may be typing in it). */
function showChecklistPane(open) {
  state.checklistPaneOpen = open;
  const pane = $('.ck-home .notes-pane');
  pane?.classList.toggle('open', open || !pane.querySelector('li[data-ck-card]')); // nothing in it: always open
  pane?.querySelector('.ck-chev').setAttribute('aria-expanded', open);
}
document.addEventListener('focusin', (e) => { if (e.target.matches('.ck-home input[data-ck-new]')) showChecklistPane(true); });
document.addEventListener('keyup', (e) => { if (e.key === 'Tab' && state.checklistPaneOpen && !e.target.closest?.('.notes-pane')) showChecklistPane(false); }); // tabbed past it
// Not as the press starts: folding the lists away would move what's being pressed.
document.addEventListener('click', (e) => {
  if (e.target.matches('.ck-home input[data-ck-new]')) showChecklistPane(true); // closed with Escape, and pressed again
  else if (state.checklistPaneOpen && !e.target.closest('.notes-pane, #toast')) showChecklistPane(false);
});
/** The + on an item: open its box for adding under it, or close it. */
function toggleUnder(id) {
  state.checklistUnder = state.checklistUnder === id ? null : id;
  state.checklistUnderDraft = '';
  state.checklistUnderQty = '';
  if (state.checklistUnder) focusAfterRender = 'input[data-ck-under]';
  render({ force: true });
}

// Changing an item where it is: its name opens a box with its name, quantity and Delete. What's typed is
// saved on leaving a box; pressing anything else on the page saves and closes it.
const itemEditor = () => $('#view .ck-editor');
function editChecklistItem(id) {
  state.checklistItem = id;
  state.checklistUnder = null;
  render({ force: true });
  const box = itemEditor()?.querySelector('input[data-ck-item-title]');
  box?.focus();
  box?.setSelectionRange(box.value.length, box.value.length);
}
function saveItemEditor() {
  const el = itemEditor();
  const list = el && state.checklistItem && openList();
  if (!list) return;
  const title = el.querySelector('[data-ck-item-title]').value;
  const qty = el.querySelector('[data-ck-item-qty]'); // none on an item that holds others
  changeItems(list.id, (items) => ck.editItem(items, el.dataset.ckItem, { title, ...(qty ? { qty: qty.value } : {}) }));
}
function closeItemEditor() {
  const id = state.checklistItem;
  state.checklistItem = null;
  focusAfterRender = `[data-ck-item="${CSS.escape(id)}"] .ck-text`;
  render({ force: true });
}
function stepQty(btn, by) {
  const box = itemEditor().querySelector('[data-ck-item-qty]');
  box.value = ck.cleanQty((ck.cleanQty(box.value) || 0) + by) ?? ''; // below 1: no quantity
  saveItemEditor();
}
/** The quantity box on an item's line. Blank or 0 takes the quantity off; anything that isn't a number is put back. */
function saveQtyBox(box) {
  const list = openList();
  const id = box.closest('[data-ck-item]').dataset.ckItem;
  const typed = box.value.trim();
  if (typed && !ck.cleanQty(typed) && Number(typed) !== 0) box.value = list?.items.find((i) => i.id === id)?.qty ?? '';
  else if (list) changeItems(list.id, (items) => ck.editItem(items, id, { qty: typed }));
  setTimeout(() => render(), 0); // not now: leaving the box by pressing something mustn't redraw that away first
}
document.addEventListener('click', (e) => { if (e.target.matches?.('input[data-ck-qty]')) e.target.select(); }); // so typing replaces it
document.addEventListener('click', (e) => {
  if (!state.checklistItem || !itemEditor()) return;
  saveItemEditor();
  if (e.target.closest('.ck-editor')) return;
  const was = state.checklistItem;
  state.checklistItem = null;
  setTimeout(() => { if (itemEditor()?.dataset.ckItem === was && !state.checklistItem) redrawChecklists(); }, 0); // after whatever was pressed has done its part
}, true);

function checkChecklistItem(box) {
  const list = openList();
  const id = box.dataset.ckDone;
  const done = box.checked;
  if (box.matches(':focus-visible')) { // checked from the keyboard: on to the next one, as this one moves away
    const boxes = [...box.closest('[data-ck-group]').querySelectorAll('input[data-ck-done]')];
    const at = boxes.indexOf(box);
    const next = boxes[at + 1] || boxes[at - 1];
    if (next) focusAfterRender = `input[data-ck-done="${CSS.escape(next.dataset.ckDone)}"]`;
  }
  if (list) {
    // One that holds others takes them with it: say so, with a way back to how they were.
    const ids = ck.idsWith(ck.visibleItems(list.items), id);
    const changed = ck.countedItems(list.items).filter((i) => ids.includes(i.id) && i.done !== done).map((i) => i.id);
    changeItems(list.id, (items) => ck.setItemDone(items, id, done));
    if (ids.length > 1) {
      toast(`${done ? 'Checked' : 'Unchecked'} ${changed.length} under ${list.items.find((i) => i.id === id).title}`, { label: 'Undo', run: () => {
        changeItems(list.id, (items) => ck.setItemsDone(items, changed, !done));
        redrawChecklists();
      } });
    }
  }
  redrawChecklists();
}
function uncheckAll(lists) {
  const was = lists.filter(Boolean).map((l) => ({ id: l.id, ids: ck.doneItems(l.items).map((i) => i.id) })).filter((w) => w.ids.length);
  const set = (done) => { for (const w of was) changeItems(w.id, (items) => ck.setItemsDone(items, w.ids, done)); redrawChecklists(); };
  const n = was.reduce((sum, w) => sum + w.ids.length, 0);
  if (!n) return;
  set(false);
  toast(`Unchecked ${n} item${n === 1 ? '' : 's'}`, { label: 'Undo', run: () => set(true) });
}
function renameChecklistItem(input) {
  const list = openList();
  const item = list?.items.find((i) => i.id === input.closest('[data-ck-item]').dataset.ckItem);
  if (!item || !input.value.trim()) { input.value = item?.title ?? ''; return; }
  if (input.value !== item.title) changeItems(list.id, (items) => ck.editItem(items, item.id, { title: input.value }));
  render();
}
function deleteChecklistItem(btn) {
  const id = btn.closest('[data-ck-item]').dataset.ckItem;
  const list = openList();
  const item = list?.items.find((i) => i.id === id);
  if (!item) return;
  if (state.checklistItem === id) state.checklistItem = null; // Undo brings it back closed
  const { items: left, removed } = ck.removeItem(list.items, id);
  changeItems(list.id, () => left);
  render({ force: true });
  toast(`Deleted: ${item.title}${removed.length > 1 ? ` and ${removed.length - 1} under it` : ''}`, { label: 'Undo', run: () => {
    changeItems(list.id, (items) => ck.restoreItems(items, removed));
    render({ force: true });
  } });
}
/** Hide an item on this copy of the list only, with everything under it. */
function hideChecklistItem(btn) {
  const id = btn.closest('[data-ck-item]').dataset.ckItem;
  const list = openList();
  const item = list?.items.find((i) => i.id === id);
  if (!item) return;
  if (state.checklistUnder && ck.idsWith(list.items, id).includes(state.checklistUnder)) state.checklistUnder = null;
  changeHidden(list, (items) => ck.hideItem(items, id), `Hidden: ${item.title}`);
}
function showChecklistItem(btn) {
  const id = btn.closest('[data-ck-item]').dataset.ckItem;
  const list = openList();
  const item = list?.items.find((i) => i.id === id);
  if (!item) return;
  // Found by typing its name: that's done now.
  Object.assign(state, { checklistDraft: '', checklistQty: '', checklistUnderDraft: '', checklistUnderQty: '' });
  changeHidden(list, (items) => ck.showItem(items, id), `Showing again: ${item.title}`);
}
function showAllItems() {
  const list = openList();
  if (list) changeHidden(list, ck.showAll, 'Showing everything');
}
function changeHidden(list, fn, message) {
  const was = list.items;
  changeItems(list.id, fn);
  redrawChecklists();
  toast(message, { label: 'Undo', run: () => { changeItems(list.id, (items) => ck.putBack(items, was)); redrawChecklists(); } });
}
/** → and ← in Edit: put an item under the one above it, or take it back out. */
function moveChecklistItem(btn, move) {
  const id = btn.closest('[data-ck-item]').dataset.ckItem;
  if (openList()) changeItems(state.checklistOpen, (items) => move(items, id));
  render({ force: true });
}

/** Drag checklists into your order, and (Edit) the items in one: also in and out from under another. */
function initChecklistSortables(root) {
  const sortable = (ul, onSorted, options = {}) => ul && window.Sortable.create(ul, {
    handle: '.drag',
    animation: 150,
    forceFallback: true,
    onStart: () => { dragging = true; },
    onEnd: (e) => {
      dragging = false;
      const moved = e.oldIndex !== e.newIndex || e.from !== e.to;
      if (moved) onSorted();
      if (moved || renderPending) render();
    },
    ...options,
  });
  const cards = root.querySelector('ul[data-ck-sort]');
  sortable(cards, () => {
    const ids = [...cards.children].map((li) => li.dataset.ckCard);
    for (const l of state.checklists) { // only the ones in this place: order means nothing between places
      const at = ids.indexOf(l.id);
      if (at < 0) continue;
      const sortKey = (at + 1) * 1000;
      if (sortKey !== l.sortKey) { l.sortKey = sortKey; sync.updateChecklist(l.id, { sortKey }); }
    }
    state.checklists.sort(ck.bySortKey);
  });
  const items = root.querySelector('ul.ck-edit-items');
  if (!items) return;
  const onSorted = () => {
    const layout = [...items.querySelectorAll('li[data-ck-item]')].map((li) => ({ id: li.dataset.ckItem, parent: li.parentElement.closest('li[data-ck-item]')?.dataset.ckItem || null }));
    if (openList()) changeItems(state.checklistOpen, (list) => ck.arrangeItems(list, layout));
  };
  // No deeper than the rules allow, counting what's under the one being dragged.
  const depthOf = (ul) => (ul === items ? 1 : 1 + depthOf(ul.parentElement.closest('ul')));
  const levels = (li) => (li.querySelector('.ck-sub .ck-sub li') ? 3 : li.querySelector('.ck-sub li') ? 2 : 1);
  const put = (to, _from, li) => depthOf(to.el) - 1 + levels(li) <= ck.MAX_DEPTH;
  for (const ul of [items, ...items.querySelectorAll('ul.ck-sub')]) sortable(ul, onSorted, { group: { name: 'ck-items', put }, fallbackOnBody: true, swapThreshold: 0.65 });
}

// ---------------------------------------------------------------- Notes tab (meeting notes)
// Granola's enhanced notes, pulled by the desktop app (it holds the Granola sign-in), kept in Supabase
// so they can be read on any device, and sorted into categories (settings.noteCategories).
const GRANOLA_SYNC_MS = 15 * 60_000;
const GRANOLA_RESUME_MS = 5 * 60_000; // coming back to the page checks Granola again, at most this often
let granolaChain = Promise.resolve(); // batches from the shell are saved one after another
let granolaBatchFailed = null;        // a batch couldn't be saved: skip the rest, so the next sync resumes after the last good one
let notesReloadTimer;
let notesSearchTimer;
let notesSearchSeq = 0;
const noteById = (id) => state.notes.find((n) => n.id === id);
const categoryName = (id) => state.settings.noteCategories.find((c) => c.id === id)?.name || null;

async function loadNotes() {
  try {
    state.notes = await sync.loadNotes();
    state.notesLoaded = true;
    state.notesError = null;
  } catch (err) {
    console.warn('Meeting notes not loaded', err);
    state.notesError = navigator.onLine ? `Couldn't load notes: ${err.message}` : 'Meeting notes need a connection.';
  }
  if (state.noteOpen && !noteById(state.noteOpen)) state.noteOpen = null;
  if (state.sched && state.view === 'notes') render();
}
function scheduleNotesReload() {
  clearTimeout(notesReloadTimer);
  notesReloadTimer = setTimeout(() => {
    if (state.granola.syncing) return; // the sync reloads when it's done
    const reread = state.noteOpen && !state.noteEdit; // not while you're editing it
    if (reread) delete state.noteText[state.noteOpen]; // the open note may have new text
    loadNotes().then(() => { if (reread && state.noteOpen) openNote(state.noteOpen, { keepScroll: true }); });
  }, 600);
}

const noteWhen = (iso, withTime = false) => {
  if (!iso) return 'No date';
  const opts = { timeZone: tz(), weekday: 'short', month: 'short', day: 'numeric' };
  if (withTime) Object.assign(opts, { year: 'numeric', hour: 'numeric', minute: '2-digit' });
  try { return new Date(iso).toLocaleString(undefined, opts); } catch { return iso.slice(0, 10); }
};
const peopleLabel = (n) => {
  const count = (n.attendees || []).length;
  return count ? `${count} ${count === 1 ? 'person' : 'people'}` : '';
};
const clockOf = (d) => formatClock(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);

/** The page's own Granola sign-in (phone, browser): the code to check and the link to approve it. */
function granolaSignInHtml() {
  const s = state.granola.signIn;
  const cancel = '<button type="button" class="plain" data-act="granola-signin-cancel">Cancel</button>';
  if (s.stage === 'code') {
    return `<div class="result granola-setup granola-signin" role="status">
      <p>Approve DayTask in Granola, and check that Granola shows this code:</p>
      <p class="granola-code">${esc(s.userCode)}</p>
      <div class="granola-signin-actions">
        <a class="primary" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">Open Granola to approve</a>
        ${cancel}
      </div>
      <p class="hint">Waiting for you to approve… Then come back here; it carries on by itself. The link doesn't open? Go to ${esc(s.verifyUri)} and enter the code.</p>
    </div>`;
  }
  if (s.stage === 'error') {
    return `<div class="result granola-setup granola-signin">
      <p class="why">Not connected: ${esc(s.error)}.</p>
      <div class="granola-signin-actions"><button type="button" class="primary" data-act="granola-connect">Try again</button>${cancel}</div>
    </div>`;
  }
  const line = s.stage === 'checking' ? 'Connected. Checking your Granola account…' : 'Starting the sign-in…';
  return `<div class="result granola-setup granola-signin" role="status"><p>${line}</p><div>${cancel}</div></div>`;
}

/** The page's "Granola account" panel: who's connected, and Disconnect. */
function granolaManageHtml() {
  const g = state.granola;
  return `<div class="result granola-setup">
    <p>This device is connected to Granola${g.email ? ` as <strong>${esc(g.email)}</strong>` : ''}${g.plan ? ` (${esc(g.plan)} plan)` : ''}. It checks for new enhanced notes when DayTask opens, when you come back to it and every 15 minutes while it's open.</p>
    ${g.plan === 'free' ? "<p class=\"hint\">Granola's free plan shares the last 30 days of meetings and up to 10 reads an hour, so a long backlog arrives over a few syncs.</p>" : ''}
    <div class="granola-signin-actions">
      <button type="button" class="plain danger-text" data-act="granola-disconnect">Disconnect this device</button>
      <button type="button" class="plain" data-act="granola-manage-close">Done</button>
    </div>
  </div>`;
}

function granolaStatusHtml() {
  const g = state.granola;
  const manual = '<button type="button" class="plain" data-act="granola-manual" title="Paste notes copied from Granola">Manual</button>';
  if (!host.available && g.signIn) return granolaSignInHtml();
  if (!g.connected) {
    const why = g.error ? `${g.error.charAt(0).toUpperCase()}${g.error.slice(1)}${/[.!?]$/.test(g.error) ? '' : '.'}` : '';
    return `<div class="result granola-setup">
      ${why ? `<p class="why">${esc(why)}</p>` : ''}
      <p>${host.available
    ? "Connect Granola to pull your enhanced notes in automatically. You approve DayTask once in your browser; it works with every Granola plan."
    : "Connect Granola to pull your enhanced notes in on this device. You approve DayTask once in Granola's page; it works with every Granola plan. (Notes the desktop app already pulled in show here either way.)"}</p>
      <div class="granola-signin-actions"><button type="button" class="primary" data-act="granola-connect">Connect Granola</button>${manual}</div>
    </div>`;
  }
  if (!host.available && g.manage) return granolaManageHtml();
  let line;
  if (g.syncing) line = g.total ? `Getting notes from Granola… ${g.done} of ${g.total}` : 'Checking Granola for new notes…';
  else if (g.error) line = `Granola sync failed: ${g.error}`;
  else if (g.lastSync) {
    line = `Checked Granola at ${clockOf(g.lastSync)}${g.added ? ` · ${g.added} new` : ''}`;
    if (g.limited) line += ". Granola's hourly limit was reached; the rest comes in a later sync";
  } else line = 'Granola is connected.';
  return `<div class="granola-bar${g.error ? ' error' : ''}" role="status">
    <span>${esc(line)}</span>
    <span class="granola-tools">
      <button type="button" class="plain" data-act="granola-sync" ${g.syncing ? 'disabled' : ''}>Sync now</button>
      ${manual}
      <button type="button" class="link" data-act="granola-connect">Granola account</button>
    </span>
  </div>`;
}

// Small line icons for the Notes tab (stroke follows the text color).
const NOTE_ICONS = {
  all: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16M4 12h16M4 19h16"/></svg>',
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  none: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" stroke-dasharray="3 3"/></svg>',
  doc: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg>',
  drag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="3"/></svg>',
};

/** A meeting's clock time in your time zone, in your 12/24-hour style. */
function noteClock(iso) {
  if (!iso) return '';
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
    return formatClock(`${p.hour}:${p.minute}`);
  } catch { return ''; }
}

/** The category pill on a note in the list: shows the category (or "Add to…"), and is a picker. */
function noteCatPickHtml(n) {
  const cats = state.settings.noteCategories;
  const name = categoryName(n.categoryId);
  return `<label class="cat-pill${name ? '' : ' empty'}">
    ${name ? NOTE_ICONS.folder : ''}<span>${name ? esc(name) : 'Add to…'}</span>
    <select data-note-cat="${esc(n.id)}" aria-label="Category for ${esc(n.title || 'Untitled meeting')}">
      <option value="">No category</option>
      ${cats.map((c) => `<option value="${esc(c.id)}" ${n.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
    </select>
  </label>`;
}

function notesListHtml() {
  const cats = state.settings.noteCategories;
  const list = filterNotes(state.notes, { category: state.notesFilter, query: state.notesQuery, categories: cats, textMatches: state.notesTextMatches });
  if (!list.length) {
    const any = state.notes.some((n) => !n.deletedAt);
    return `<p class="empty">${!any ? 'No meeting notes yet.' : state.notesQuery.trim() ? 'No notes match that search.' : 'No notes in this category.'}</p>`;
  }
  return groupNotesByDay(list, tz(), state.sched.today).map((g) => `
    <section class="note-day">
      <h3>${esc(g.label)}</h3>
      <ul class="note-list">${g.notes.map((n) => {
        const who = attendeesLine(n.attendees);
        return `<li class="note-item">
          <button type="button" class="note-row" data-act="note-open" data-note="${esc(n.id)}">
            <span class="note-ico">${NOTE_ICONS.doc}</span>
            <span class="note-text"><span class="note-title">${esc(n.title || 'Untitled meeting')}</span>${who ? `<span class="note-meta">${esc(who)}</span>` : ''}</span>
          </button>
          <span class="note-side">${noteCatPickHtml(n)}<span class="note-time">${esc(noteClock(n.meetingAt))}</span></span>
        </li>`;
      }).join('')}</ul>
    </section>`).join('');
}

/** The left pane: your categories to filter by, or (Edit) to rename, reorder, add and delete. */
function notesPaneHtml() {
  const cats = state.settings.noteCategories;
  const counts = categoryCounts(state.notes, cats);
  const f = state.notesFilter;
  const current = f === 'all' ? { icon: NOTE_ICONS.all, name: 'All notes', n: counts.all }
    : f === 'none' ? { icon: NOTE_ICONS.none, name: 'Uncategorized', n: counts.none }
      : { icon: NOTE_ICONS.folder, name: categoryName(f) || 'All notes', n: counts[f] || 0 };
  // On a phone the pane is folded into this button; on a computer it's hidden and the list shows.
  const toggle = state.catEditing ? '' : `<button type="button" class="notes-pane-toggle" data-act="notes-pane-toggle" aria-expanded="${state.notesPaneOpen}" aria-label="Category: ${esc(current.name)}. Show categories">
      <span class="cat-ico">${current.icon}</span><span class="cat-name">${esc(current.name)}</span><span class="count">${current.n}</span>
      <span class="chev" aria-hidden="true">▾</span>
    </button>`;
  const head = `<div class="notes-pane-head">
      <h2>Categories</h2>
      ${toggle}
      <button type="button" class="link" data-act="notecats-edit" aria-expanded="${state.catEditing}">${state.catEditing ? 'Done' : cats.length ? 'Edit' : 'Add'}</button>
    </div>`;
  if (state.catEditing) {
    return `<nav class="notes-pane editing" aria-label="Edit note categories">${head}
      ${cats.length ? `<ul class="notecat-sort">${cats.map((c, i) => `<li data-notecat-id="${esc(c.id)}">
        <span class="notecat-drag" title="Drag to reorder">${NOTE_ICONS.drag}</span>
        <input type="text" data-notecat-name="${esc(c.id)}" value="${esc(c.name)}" maxlength="${MAX_NOTE_CATEGORY_LENGTH}" aria-label="Category name">
        <button type="button" class="icon-btn" data-act="notecat-move" data-notecat="${esc(c.id)}" data-dir="-1" aria-label="Move ${esc(c.name)} up" title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="icon-btn" data-act="notecat-move" data-notecat="${esc(c.id)}" data-dir="1" aria-label="Move ${esc(c.name)} down" title="Move down" ${i === cats.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="icon-btn danger-text" data-act="notecat-delete" data-notecat="${esc(c.id)}" aria-label="Delete ${esc(c.name)}" title="Delete (its notes become Uncategorized)">×</button>
      </li>`).join('')}</ul>` : '<p class="why">No categories yet.</p>'}
      <div class="notecat-new">
        <input type="text" data-notecat-new placeholder="New category" maxlength="${MAX_NOTE_CATEGORY_LENGTH}" aria-label="New category name">
        <button type="button" class="primary" data-act="notecat-add">Add</button>
      </div>
      <p class="why">Drag the dots or use the arrows to reorder. Edit a name to rename it. A new note in a Granola folder with the same name as a category goes into it on its own.</p>
    </nav>`;
  }
  const item = (val, icon, label, n) => `<li><button type="button" class="notes-cat" data-act="notes-filter" data-val="${esc(val)}" aria-pressed="${state.notesFilter === val}">
      <span class="cat-ico">${icon}</span><span class="cat-name">${esc(label)}</span><span class="count">${n}</span></button></li>`;
  return `<nav class="notes-pane${state.notesPaneOpen ? ' open' : ''}" aria-label="Note categories">${head}
    <ul class="notes-cats">
      ${item('all', NOTE_ICONS.all, 'All notes', counts.all)}
      ${cats.map((c) => item(c.id, NOTE_ICONS.folder, c.name, counts[c.id] || 0)).join('')}
      ${item('none', NOTE_ICONS.none, 'Uncategorized', counts.none)}
    </ul>
  </nav>`;
}

// Opens the Granola app on a new note, which starts transcribing (add &auto_transcribe=0 for one that doesn't).
// Not in Granola's docs; read from its Windows app. In the desktop app it must open as a new window: the shell
// hands those to Windows, but takes a plain link to another app for a page that failed to load.
const GRANOLA_NEW_NOTE = 'granola://new-document?creation_source=daytask';

function notesHtml() {
  const cats = state.settings.noteCategories;
  if (state.notesFilter !== 'all' && state.notesFilter !== 'none' && !cats.some((c) => c.id === state.notesFilter)) state.notesFilter = 'all';
  const body = !state.notesLoaded
    ? `<p class="empty">${esc(state.notesError || 'Loading notes…')}</p>`
    : notesListHtml();
  return `
  <div class="notes-shell"><div class="notes-grid${state.catEditing ? ' editing' : ''}">
    ${notesPaneHtml()}
    <section class="notes-main" aria-label="Meeting notes">
      <div class="notes-top">
        <div class="notes-search">
          <input type="search" data-notes-query value="${esc(state.notesQuery)}" placeholder="Search titles, people and note text" aria-label="Search meeting notes">
          <a class="primary" data-act="granola-new" href="${GRANOLA_NEW_NOTE}"${host.available ? ' target="_blank" rel="noopener noreferrer"' : ''} title="Start a new note in Granola">New note</a>
        </div>
        ${granolaStatusHtml()}
      </div>
      <div id="notes-list">${body}</div>
    </section>
  </div></div>`;
}

function noteDetailHtml() {
  const n = noteById(state.noteOpen);
  if (!n) return '';
  const t = state.noteText[n.id];
  const ready = t && !t.loading && !t.error;
  const cats = state.settings.noteCategories;
  const people = (n.attendees || []).map((a) => a.name || a.email).filter(Boolean);
  const editing = state.noteEdit?.id === n.id;
  const edited = ready && typeof t.editedSummary === 'string';
  let text;
  if (!t || t.loading) text = '<p class="empty">Loading the notes…</p>';
  else if (t.error) text = `<p class="empty">${esc(t.error)}</p>`;
  else if (editing) {
    const draft = state.noteEdit.text;
    text = `<div class="note-edit">
      <textarea data-note-edit aria-label="Edit the enhanced notes" spellcheck="true" rows="${Math.min(40, Math.max(10, draft.split('\n').length + 2))}">${esc(draft)}</textarea>
      <p class="hint">Fix names, add or change action items. Bullets start with “- ”, headings with “### ”, and an action item is yours when it reads like “${esc(state.settings.granolaAliases[0] || 'Your name')}: do the thing”. Your edits stay in DayTask; Granola isn't changed.</p>
      <div class="note-edit-buttons">
        <button type="button" class="primary" data-act="note-edit-save">Save</button>
        <button type="button" class="plain" data-act="note-edit-cancel">Cancel</button>
      </div>
    </div>`;
  } else {
    const showOriginal = edited && state.noteShowOriginal;
    const body = showOriginal ? t.summary : shownSummary(t);
    text = edited ? `<p class="note-edited">${showOriginal ? "Showing Granola's version." : 'Edited in DayTask.'}
        <button type="button" class="link" data-act="note-show-original">${showOriginal ? 'Show my edits' : "Show Granola's version"}</button>
        <button type="button" class="link" data-act="note-revert">Undo my edits</button></p>` : '';
    text += `<article class="md">${renderMarkdown(body) || '<p class="empty">No enhanced notes for this meeting yet. Use Edit to add some.</p>'}</article>`;
    if (t.privateNotes.trim()) text += `<details class="my-notes"><summary>My notes</summary><article class="md">${renderMarkdown(t.privateNotes)}</article></details>`;
  }
  return `
  <div class="panel note-detail">
    <div><button type="button" class="link" data-act="note-back">‹ All notes</button></div>
    <h2>${esc(n.title || 'Untitled meeting')}</h2>
    <p class="note-sub">${esc(noteWhen(n.meetingAt, true))}${people.length ? `<br>${esc(people.join(', '))}` : ''}</p>
    <label class="note-cat-pick">Category
      <select data-note-cat="${esc(n.id)}">
        <option value="">Uncategorized</option>
        ${cats.map((c) => `<option value="${esc(c.id)}" ${n.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
      </select>
    </label>
    ${editing ? '' : `<div class="note-actions">
      <button type="button" class="plain" data-act="note-edit" data-note="${esc(n.id)}" ${ready ? '' : 'disabled'}>Edit</button>
      <button type="button" class="plain" data-act="note-tasks" data-note="${esc(n.id)}" ${ready ? '' : 'disabled'}>Add my action items to Tasks</button>
      ${n.webUrl ? `<a class="plain" href="${esc(n.webUrl)}" target="_blank" rel="noopener noreferrer">Open in Granola</a>` : ''}
      <button type="button" class="plain danger-text" data-act="note-remove" data-note="${esc(n.id)}">Remove</button>
    </div>`}
    ${text}
  </div>`;
}

async function openNote(id, { keepScroll = false } = {}) {
  if (!noteById(id)) return;
  state.noteOpen = id;
  state.catEditing = false;
  if (!state.noteText[id] || state.noteText[id].error) {
    state.noteText[id] = { loading: true };
    render({ force: true });
    try { state.noteText[id] = await sync.loadNoteText(id); } catch (err) {
      state.noteText[id] = { error: navigator.onLine ? `Couldn't load the notes: ${err.message}` : 'Reading a note needs a connection.' };
    }
  }
  if (state.noteOpen === id) { render({ force: true }); if (!keepScroll) window.scrollTo(0, 0); }
}

function setNoteCategory(id, categoryId) {
  const n = noteById(id);
  if (!n || n.categoryId === categoryId) return;
  n.categoryId = categoryId;
  sync.updateNote(id, { categoryId });
  toast(categoryId ? `Moved to ${categoryName(categoryId)}` : 'Moved to Uncategorized');
}

function removeNote(id) {
  const n = noteById(id);
  if (!n) return;
  n.deletedAt = new Date().toISOString();
  sync.updateNote(id, { deletedAt: n.deletedAt });
  state.noteOpen = null;
  render({ force: true });
  toast('Note removed from DayTask. It stays in Granola.', { label: 'Undo', run: () => {
    n.deletedAt = null;
    sync.updateNote(id, { deletedAt: null });
    render({ force: true });
  } });
}

/** Run the note's text through the Granola import, as if it had been pasted in Manual. The result shows in the same window. */
function noteToTasks(id) {
  const n = noteById(id);
  const t = state.noteText[id];
  if (!n || !t || t.loading || t.error) return;
  const day = n.meetingAt ? new Date(n.meetingAt).toLocaleDateString('en-CA', { timeZone: tz() }) : state.sched.today;
  state.granolaWindow = 'note';
  state.importResult = null;
  doImport([], { text: shownSummary(t), meetingTitle: n.title, meetingDate: day }); // your edits, if you made any
}

// ---- Editing a note's enhanced notes. The edit is saved beside Granola's text (edited_summary),
// so a later Granola sync never overwrites it, and Undo my edits brings Granola's version back.
function startNoteEdit(id) {
  const t = state.noteText[id];
  if (!t || t.loading || t.error) return;
  state.noteEdit = { id, text: shownSummary(t), start: shownSummary(t) };
  focusAfterRender = 'textarea[data-note-edit]';
  render({ force: true });
}
/** Leaving the note: fine unless there are unsaved edits and the person wants to keep them. */
function leaveNoteEdit() {
  const e = state.noteEdit;
  if (!e) return true;
  if (e.text !== e.start && !confirm('Discard your changes to these notes?')) return false;
  state.noteEdit = null;
  return true;
}
function cancelNoteEdit() {
  const e = state.noteEdit;
  if (e && e.text !== e.start && !confirm('Discard your changes to these notes?')) return;
  state.noteEdit = null;
  render({ force: true });
}
function saveNoteEdit() {
  const e = state.noteEdit;
  const t = e && state.noteText[e.id];
  if (!t) return;
  const box = document.querySelector('textarea[data-note-edit]');
  if (box) e.text = box.value;
  const editedSummary = editToStore(e.text, t.summary);
  t.editedSummary = editedSummary;
  sync.updateNote(e.id, { editedSummary });
  state.noteEdit = null;
  state.noteShowOriginal = false;
  document.activeElement?.blur();
  render({ force: true });
  toast(editedSummary === null ? "Back to Granola's version" : 'Notes saved');
}
function revertNoteEdit(id) {
  const t = state.noteText[id];
  if (!t || typeof t.editedSummary !== 'string') return;
  if (!confirm("Undo your edits and go back to Granola's version of these notes?")) return;
  const mine = t.editedSummary;
  t.editedSummary = null;
  sync.updateNote(id, { editedSummary: null });
  state.noteShowOriginal = false;
  render({ force: true });
  toast("Back to Granola's version", { label: 'Undo', run: () => {
    t.editedSummary = mine;
    sync.updateNote(id, { editedSummary: mine });
    render({ force: true });
  } });
}

function onNotesSearch(value) {
  state.notesQuery = value;
  state.notesTextMatches = null;
  const list = $('#notes-list');
  if (list && state.notesLoaded) list.innerHTML = notesListHtml(); // just the list, so the search box keeps its cursor
  clearTimeout(notesSearchTimer);
  const q = value.trim();
  const mine = ++notesSearchSeq;
  if (q.length < 3) return;
  notesSearchTimer = setTimeout(async () => {
    try {
      const ids = await sync.searchNoteText(q);
      if (mine !== notesSearchSeq) return; // typed more since
      state.notesTextMatches = new Set(ids);
      const el = $('#notes-list');
      if (el && state.view === 'notes' && !state.noteOpen) el.innerHTML = notesListHtml();
    } catch { /* offline: titles and people still match */ }
  }, 350);
}

// Categories are part of settings, so they reach every device the usual way.
function saveCategories(list) {
  const next = normalizeSettings({ ...state.settings, noteCategories: list });
  state.settings = next;
  return guarded(() => db.saveSettings(next));
}
function addCategory(input) {
  const name = input.value.replace(/\s+/g, ' ').trim();
  const cats = state.settings.noteCategories;
  if (!name) { input.focus(); return; }
  if (cats.length >= MAX_NOTE_CATEGORIES) { toast(`${MAX_NOTE_CATEGORIES} categories at most.`); return; }
  const same = cats.find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (same) { toast(`“${same.name}” is already a category.`); return; }
  saveCategories([...cats, { id: entryId(), name }]);
  input.value = '';
  focusAfterRender = '[data-notecat-new]';
  render({ force: true });
}
function renameCategory(id, input) {
  const name = input.value.replace(/\s+/g, ' ').trim();
  const cats = state.settings.noteCategories;
  const cat = cats.find((c) => c.id === id);
  if (!cat || name === cat.name) return;
  const same = cats.find((c) => c.id !== id && c.name.toLowerCase() === name.toLowerCase());
  if (!name || same) {
    toast(same ? `“${same.name}” is already a category.` : 'A category needs a name. Use Delete to remove it.');
    input.value = cat.name;
    return;
  }
  saveCategories(cats.map((c) => (c.id === id ? { ...c, name } : c)));
  render({ force: true });
}
function deleteCategory(id) {
  const cat = state.settings.noteCategories.find((c) => c.id === id);
  if (!cat) return;
  const inIt = state.notes.filter((n) => n.categoryId === id && !n.deletedAt);
  if (inIt.length && !confirm(`Delete the ${cat.name} category? Its ${inIt.length} note${inIt.length === 1 ? '' : 's'} will be Uncategorized.`)) return;
  for (const n of state.notes.filter((x) => x.categoryId === id)) { n.categoryId = null; sync.updateNote(n.id, { categoryId: null }); }
  if (state.notesFilter === id) state.notesFilter = 'all';
  saveCategories(state.settings.noteCategories.filter((c) => c.id !== id));
  render({ force: true });
}

// ---- Granola sync. The page says where to resume; the desktop shell (or, on a phone or in a
// browser, this page itself) fetches and hands over batches oldest change first, so a sync that
// stops halfway picks up after the last saved note.
function requestGranolaSync({ manual = false } = {}) {
  const g = state.granola;
  if (g.syncing) return;
  if (!g.connected) { if (manual) granolaConnect(); return; }
  if (!state.notesLoaded) { if (manual) toast(state.notesError || 'Notes are still loading.'); return; }
  if (!navigator.onLine) { if (manual) toast("You're offline."); return; }
  Object.assign(g, { syncing: true, done: 0, total: 0, added: 0, error: null, limited: false });
  granolaBatchFailed = null;
  const since = latestGranolaUpdate(state.notes);
  if (host.available) host.granolaSync(since);
  else runWebGranolaSync(since);
  if (state.view === 'notes') render();
}

/** Connect Granola / Manage: the desktop shell's window, or the page's own sign-in on the Notes tab. */
function granolaConnect() {
  if (host.available) { host.granolaConnect(); return; }
  if (state.view !== 'notes') switchView('notes');
  state.noteOpen = null;
  if (state.granola.connected) { state.granola.manage = !state.granola.manage; render(); return; }
  startWebGranolaSignIn();
}

// ---- Granola from the page (phone, browser): the same sign-in and sync the desktop shell does.
let granolaLoginCache = null;
function granolaLogin() {
  if (!userId) return null;
  if (granolaLoginCache?.userId !== userId) granolaLoginCache = { userId, store: granolaLoginStore(userId) };
  return granolaLoginCache.store;
}

/** At startup: is this device signed in to Granola? */
function loadWebGranolaLogin() {
  if (host.available) return;
  const login = granolaLogin()?.load();
  Object.assign(state.granola, { connected: !!login, email: login?.email || null, plan: login?.plan || null });
}

/** Granola's sign-in server, reached through the granola-auth Edge Function (see store.granolaAuth). */
const granolaAuth = (path, payload) => store.granolaAuth(path, payload);

let granolaSignInAbort = null;
async function startWebGranolaSignIn() {
  const g = state.granola;
  granolaSignInAbort?.abort();
  const ac = new AbortController();
  granolaSignInAbort = ac;
  g.signIn = { stage: 'starting' };
  g.error = null;
  render();
  try {
    const logins = granolaLogin();
    let clientId = logins.clientId();
    if (!clientId) { clientId = await registerClient(granolaAuth); logins.saveClientId(clientId); }
    const code = await startDeviceSignIn(clientId, granolaAuth);
    if (ac.signal.aborted) return;
    g.signIn = { stage: 'code', userCode: code.userCode, url: code.verificationUriComplete, verifyUri: code.verificationUri };
    render();
    const tokens = await waitForApproval(clientId, code, { auth: granolaAuth, signal: ac.signal });
    if (!tokens.refreshToken) throw new Error("Granola didn't allow DayTask to stay signed in");
    g.signIn = { stage: 'checking' };
    render();
    let email = null; let plan = null;
    try {
      const mcp = new GranolaMcp(tokens.accessToken, { version: WEB_VERSION });
      await mcp.initialize();
      const info = JSON.parse(await mcp.callTool('get_account_info', {}));
      email = typeof info?.email === 'string' ? info.email : null;
      plan = typeof info?.mcp_plan === 'string' ? info.mcp_plan : null;
    } catch { /* only for display */ }
    if (ac.signal.aborted) return;
    logins.save({ clientId, refreshToken: tokens.refreshToken, email, plan });
    Object.assign(g, { connected: true, email, plan, signIn: null, error: null, manage: false });
    granolaSignInAbort = null;
    render();
    requestGranolaSync();
  } catch (err) {
    if (ac.signal.aborted) return;
    g.signIn = { stage: 'error', error: err?.message || String(err) };
    render();
  }
}

function cancelWebGranolaSignIn() {
  granolaSignInAbort?.abort();
  granolaSignInAbort = null;
  state.granola.signIn = null;
  render();
}

async function disconnectWebGranola() {
  const logins = granolaLogin();
  const login = logins?.load();
  logins?.remove();
  Object.assign(state.granola, { connected: false, email: null, plan: null, manage: false, error: null, lastSync: null });
  render();
  if (login) await revokeSignIn(login, granolaAuth);
  toast('Granola disconnected on this device.');
}

/** Fetch from Granola in the page, handing batches to the same code the desktop shell's go through. */
async function runWebGranolaSync(since) {
  const logins = granolaLogin();
  const done = (m) => { granolaChain = granolaChain.then(() => finishGranolaSync(m)); };
  try {
    const result = await withGranolaLock(async () => {
      const login = logins.load(); // read inside the lock: another tab may have just replaced it
      if (!login) throw Object.assign(new Error("Granola isn't connected"), { kind: 'signedOut' });
      const tokens = await refreshSignIn(login, granolaAuth);
      if (tokens.refreshToken && tokens.refreshToken !== login.refreshToken) logins.save({ ...login, refreshToken: tokens.refreshToken }); // Granola may rotate it
      const mcp = new GranolaMcp(tokens.accessToken, { version: WEB_VERSION });
      await mcp.initialize();
      return runGranolaSync((name, args) => mcp.callTool(name, args), since, async (meetings, doneCount, total) => {
        granolaChain = granolaChain.then(() => saveGranolaBatch({ meetings, done: doneCount, total }));
        await granolaChain;
        if (granolaBatchFailed) throw granolaBatchFailed; // stop reading: the next sync resumes after the last saved note
      });
    });
    done({ count: result.fetched, limited: result.limited });
  } catch (err) {
    if (err?.kind === 'limited') { done({ count: 0, limited: true }); return; }
    if (err?.kind === 'signedOut') {
      logins?.remove();
      Object.assign(state.granola, { connected: false, email: null, plan: null, manage: false });
    }
    done({ count: 0, error: granolaBatchFailed ? null : (err?.message || String(err)) });
  }
}

async function saveGranolaBatch(m) {
  const g = state.granola;
  if (granolaBatchFailed) return;
  const plan = planGranolaSave(parseMcpMeetings(m.meetings), state.notes, state.settings.noteCategories, entryId);
  try {
    await sync.saveGranolaNotes(plan);
    // Keep the list current without a reload: its newest update is where the next sync resumes.
    for (const row of plan.inserts) state.notes.push({ ...row, deletedAt: null });
    for (const { id, patch } of plan.updates) {
      const n = noteById(id);
      if (n) Object.assign(n, patch);
      const t = state.noteText[id];
      if (t && !t.loading && !t.error) Object.assign(t, { summary: patch.summary, privateNotes: patch.privateNotes }); // your edit (editedSummary) stays
    }
    g.added += plan.inserts.length;
  } catch (err) {
    granolaBatchFailed = err;
  }
  g.done = m.done ?? g.done;
  g.total = m.total ?? g.total;
  if (state.view === 'notes') render();
}

async function finishGranolaSync(m) {
  const g = state.granola;
  g.syncing = false;
  g.lastSync = new Date();
  g.error = granolaBatchFailed ? `couldn't save to Supabase (${granolaBatchFailed.message})` : (m.error || null);
  g.limited = !g.error && !!m.limited;
  granolaBatchFailed = null;
  if (g.added) toast(`${g.added} new meeting note${g.added === 1 ? '' : 's'} from Granola`);
  await loadNotes();
  render();
}

// ---------------------------------------------------------------- Granola import
async function doImport(force, payload = null) {
  const input = force.length ? state.importFrom : payload || {
    text: state.importDraft.text,
    meetingTitle: state.importDraft.title,
    meetingDate: state.importDraft.date || state.sched.today,
  };
  if (!input.text.trim()) { toast('Paste the meeting notes first.'); return; }
  state.importBusy = true;
  document.activeElement?.blur();
  render();
  await guarded(async () => {
    const result = await runGranolaImport({ ...input, force }, {
      aliases: state.settings.granolaAliases,
      today: state.sched.today,
      existingFingerprints: sync.existingImportFingerprints,
      addTask,
      logImport: db.logImport,
    });
    if (force.length && state.importResult) {
      // Keep the earlier summary, fold in the item just added.
      const prev = state.importResult;
      prev.added.push(...result.added);
      prev.skipped = prev.skipped.filter((s) => !force.includes(s.item.fingerprint));
    } else {
      state.importResult = result;
      state.importFrom = input;
    }
    if (!state.granolaWindow) toast(`Granola: added ${result.added.length} item${result.added.length === 1 ? '' : 's'}`); // sent by the desktop app
  });
  state.importBusy = false;
  if (state.granolaWindow === 'note' && !state.importResult) state.granolaWindow = null; // it failed, and a message says why
  render();
  if (!force.length) $('#granola-dlg .result')?.scrollIntoView({ block: 'nearest' });
}

// ---------------------------------------------------------------- Trello
/** The card for a pasted link, or null (with a message) when Trello can't be reached or has no such card. */
async function getTrelloCard(ref) {
  toast('Getting the Trello card…');
  try {
    return await store.trelloCard(ref);
  } catch (err) {
    toast(`Trello: ${err.message}`);
    return null;
  }
}

/** A Trello card link pasted as a task's name: the card's name and description fill the task, and it's linked. */
async function fillTaskFromTrello(id, ref) {
  const card = await getTrelloCard(ref);
  const t = find(id);
  if (!card || !t) return;
  const before = { title: t.title, note: t.note, trelloCard: t.trelloCard ?? null, context: t.context, repeat: t.repeat ?? null };
  await guarded(() => patchTask(id, fillFromCard(t, card)));
  toast(`Filled from Trello${before.context !== 'work' ? ' and moved to Work' : ''}: ${find(id)?.title ?? card.name}`, { label: 'Undo', run: () => guarded(() => patchTask(id, before)) });
}

// ---------------------------------------------------------------- Skylight import
/**
 * Pulls from Skylight. `auto` (when the app opens) stays quiet: a message only when tasks
 * were added, and nothing at all if there's nothing to pull for or the device is offline.
 * Any failure shows in the red box at the top of Tasks until closed or the next pull works.
 */
async function doSkylightPull({ auto = false } = {}) {
  if (state.skylightBusy) return;
  if (!state.settings.granolaAliases.length && !state.settings.skylightLists.length) {
    if (!auto) toast('Add your name (or a Skylight list) in Settings > Imports first.');
    return;
  }
  if (auto && !navigator.onLine) return;
  state.skylightBusy = true;
  if (!auto) render();
  let res = null;
  const doneTasks = await doneSkylightChores();
  try {
    res = await store.pullSkylight({
      people: state.settings.granolaAliases,
      lists: state.settings.skylightLists,
      today: state.sched.today,
      // Open chores, so the reply says which were checked off in Skylight and their names and notes.
      // Ones with a change still waiting to be sent there are skipped on the way back: DayTask's newer change wins.
      check: [...openSkylightChoreRefs(), ...doneTasks.map((t) => t.sourceRef)],
    });
  } catch (err) {
    state.skylightError = err.message;
    state.skylightResult = { added: [], skipped: [], warnings: [`Skylight: ${err.message}`] };
    if (!auto) toast(`Skylight: ${err.message}`);
  }
  if (res) await guarded(async () => {
    const result = await runSkylightImport(res.items, {
      userId,
      // Skipped only while its task still exists: a deleted Skylight task comes back on the next pull.
      existingFingerprints: async (fps) => {
        const live = await sync.liveImportFingerprints(fps);
        for (const t of state.tasks) if (t.source === 'skylight' && fps.includes(t.sourceRef)) live.add(t.sourceRef);
        return live;
      },
      addTask,
      logImport: sync.logImport,
    });
    const closed = await closeDoneInSkylight(res.done);
    const reopened = await reopenUncheckedInSkylight(doneTasks, res.open);
    const updated = await syncSkylightDetails(res);
    state.skylightError = null;
    state.skylightResult = { ...result, warnings: res.warnings || [] };
    const said = [];
    if (!auto || result.added.length) said.push(`added ${result.added.length} task${result.added.length === 1 ? '' : 's'} to Home`);
    if (closed) said.push(`checked off ${closed} done in Skylight`);
    if (reopened) said.push(`reopened ${reopened} un-checked in Skylight`);
    if (updated) said.push(`updated ${updated} name${updated === 1 ? '' : 's'} or note${updated === 1 ? '' : 's'} changed in Skylight`);
    if (said.length) toast(`Skylight: ${said.join(', ')}`);
  });
  state.skylightBusy = false;
  render();
}

// ---------------------------------------------------------------- Skylight check-offs
/** Check-offs and un-checks of Skylight chores go to Skylight from a small queue of their own. */
function startSkylightPusher() {
  if (skylight) return;
  skylight = createSkylightPusher({
    load: () => { try { return JSON.parse(localStorage.getItem(SKYLIGHT_PUSH_KEY)) || []; } catch { return []; } },
    save: (q) => { try { localStorage.setItem(SKYLIGHT_PUSH_KEY, JSON.stringify(q)); } catch { /* storage full */ } },
    send: (changes) => store.pushSkylight(changes, state.sched?.today),
    online: () => navigator.onLine,
    onError: (message, change) => {
      const t = change && state.tasks.find((x) => x.sourceRef === change.ref);
      state.skylightPushError = t ? `“${t.title}”: ${message}` : message;
      render();
    },
    onSent: () => { if (state.skylightPushError) { state.skylightPushError = null; render(); } },
    // A check-off that reached Skylight: un-checking it there may now reopen the task.
    onDelivered: (c) => {
      const t = c.done === true && state.tasks.find((x) => x.sourceRef === c.ref && x.completedAt);
      if (t) sync.logImport(doneFingerprint(t.id, t.completedAt), t.id);
    },
  });
  window.addEventListener('online', () => skylight.flush());
  skylight.flush(); // anything left from last time
}

function openSkylightChoreRefs() {
  return state.tasks.filter((t) => !t.completedAt && skylightChoreRef(t)).map((t) => t.sourceRef);
}

/** Skylight chores checked off in the last LOOKBACK days (as far back as the pull looks in Skylight). */
const SKYLIGHT_LOOKBACK_DAYS = 90;
async function doneSkylightChores() {
  try {
    const loaded = await store.loadDoneSkylightTasks(addDays(state.sched.today, -SKYLIGHT_LOOKBACK_DAYS));
    const byId = new Map(loaded.map((t) => [t.id, t]));
    for (const t of state.tasks) if (t.completedAt && skylightChoreRef(t)) byId.set(t.id, t); // this device's newest copy
    return [...byId.values()].filter((t) => skylightChoreRef(t));
  } catch { return []; } // not reachable: nothing gets reopened this time
}

/** Reopens tasks whose chores were un-checked in Skylight (only check-offs that had reached Skylight). Returns how many. */
async function reopenUncheckedInSkylight(doneTasks, openRefs) {
  if (!openRefs?.length) return 0;
  const written = await sync.existingImportFingerprints(doneTasks.map((t) => doneFingerprint(t.id, t.completedAt)));
  const list = tasksReopenedInSkylight(doneTasks, openRefs, written, skylight?.pendingRefs('done') || []);
  for (const t of list) {
    if (!find(t.id)) state.tasks.push({ ...t }); // checked off on an earlier day: not on hand yet
    await patchTask(t.id, { completedAt: null, completedOn: null }, { fromSkylight: true });
  }
  return list.length;
}

/**
 * A Skylight chore's name or note was changed in DayTask: send it to Skylight (only the part of the
 * note under the "From Skylight" line), and remember it as the agreed version.
 */
function sendSkylightEdit(t, patch) {
  const ref = skylightChoreRef(t);
  if (!ref || !skylight) return;
  const edit = {};
  if ('title' in patch) { edit.title = t.title; sync.logImport(titleFingerprint(t.id, t.title), t.id); }
  if ('note' in patch) { edit.description = splitSkylightNote(t.note).description; sync.logImport(noteFingerprint(t.id, t.note), t.id); }
  if (Object.keys(edit).length) skylight.edit(ref, edit);
}

/**
 * After a pull: names and notes changed in Skylight come into DayTask, and ones edited in DayTask
 * that never reached Skylight are sent (see planSkylightSync). A task open in the editor waits.
 * Returns how many tasks were updated from Skylight.
 */
async function syncSkylightDetails(res) {
  if (!res?.titles && !res?.notes) return 0;
  const tasks = state.tasks.filter((t) => t.id !== state.expandedId);
  const written = await sync.existingImportFingerprints(syncFingerprintsToCheck(tasks));
  const plan = planSkylightSync(tasks, { titles: res.titles, notes: res.notes }, written, skylight?.pendingRefs('edit') || []);
  for (const { id, patch } of plan.patches) await patchTask(id, patch, { fromSkylight: true });
  for (const { fingerprint, id } of plan.log) sync.logImport(fingerprint, id);
  for (const { ref, edit } of plan.pushes) skylight?.edit(ref, edit);
  return plan.patches.length;
}

/** Checks off open tasks whose chores were checked off in Skylight. Returns how many. */
async function closeDoneInSkylight(doneRefs) {
  const list = tasksDoneInSkylight(state.tasks, doneRefs, skylight?.pendingRefs('done') || []);
  for (const t of list) {
    await stopTimerIfFor(t.id);
    // Not through setDone: that would send the check-off straight back to Skylight.
    const completedAt = new Date().toISOString();
    await patchTask(t.id, { completedAt, completedOn: state.sched.today }, { fromSkylight: true });
    sync.logImport(doneFingerprint(t.id, completedAt), t.id); // in Skylight too: un-checking there reopens it
  }
  return list.length;
}

// ---------------------------------------------------------------- startup
async function startApp(uid) {
  userId = uid;
  // A different account than the one cached on this device: start clean.
  if (sync.cachedUserId() && sync.cachedUserId() !== uid) { sync.clearDevice(); localStorage.removeItem(SKYLIGHT_PUSH_KEY); }
  startSkylightPusher();
  $('#signin').hidden = true;
  $('#app').hidden = false;
  sync.onStatus((st) => {
    const cameBack = st.online && !state.sync.online;
    state.sync = st;
    trackSyncSpeed(st);
    if (state.sched) renderBand();
    if (cameBack) scheduleReload(); // pick up what changed elsewhere while we were offline
  });
  sync.onRejected((err) => {
    toast(`A change couldn't be saved (${err.message}). Showing what's stored.`);
    scheduleReload();
  });
  window.addEventListener('online', scheduleReload);
  window.addEventListener('online', () => { if (!state.notesLoaded) scheduleNotesReload(); });
  await reload();
  foldListsOnOpen(); // after loading, so your own lists are known
  render();
  askAboutExtension();
  loadWebGranolaLogin();
  loadNotes().then(() => requestGranolaSync());
  if (state.settings.skylightAutoPull) doSkylightPull({ auto: true }); // once per app open, in the background
  unsubscribe?.();
  unsubscribe = store.subscribe(
    (change) => (change?.table === 'meeting_notes' ? scheduleNotesReload() : scheduleReload()),
    (ok) => { state.online = ok; renderBand(); });
  // The page's own sync only while it's on screen: a phone in a pocket shouldn't spend Granola's hourly reads.
  setInterval(() => { if (host.available || !document.hidden) requestGranolaSync(); }, GRANOLA_SYNC_MS);
  setInterval(() => guarded(async () => { await applySchedule(); render(); }), 60_000);
  setInterval(tickTimer, 1000);
  setInterval(scheduleReload, 5 * 60_000);
  // Coming back to the window (restored from minimized, switched back to on the phone) just
  // refreshes the data. The banner stays the way you left it; only opening the app resets it.
  // Meeting notes too: realtime updates stop while a phone has the app in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    scheduleReload();
    scheduleNotesReload();
    const last = state.granola.lastSync?.getTime() || 0;
    if (!host.available && Date.now() - last > GRANOLA_RESUME_MS) requestGranolaSync();
  });
}

/** Go to a tab (the caller renders). Leaving Settings without saving discards its edits and color preview. */
function switchView(view) {
  const from = state.view;
  state.view = view;
  state.expandedId = null;
  if (settingsDirty) applyTheme(state.settings);
  settingsGroup = null;
  settingsDirty = false;
  state.checklistEdit = false;
  // Starts follows the selected day on the Calendar; a day filled in there doesn't come along to Tasks.
  if (from === 'calendar' && view !== 'calendar') $('#add').elements.start.value = '';
  if (view === 'calendar') $('#add').elements.start.value = state.cal.selected > state.sched.today ? state.cal.selected : '';
}

function showSignIn(message) {
  $('#app').hidden = true;
  $('#signin').hidden = false;
  if (message) $('#signin-msg').textContent = message;
}

/** Staging looks different everywhere, so it's never mistaken for the real app. */
function markStaging() {
  document.title = 'DayTask (staging)';
  const bar = `<div class="staging-bar"><span>Staging. Skylight changes are real.</span>${
    store.otherSite ? `<a href="${esc(store.otherSite)}">Go to live</a>` : ''}</div>`;
  $('#signin-form').insertAdjacentHTML('afterbegin', bar);
  document.querySelector('.topbar').insertAdjacentHTML('afterbegin', bar);
}

async function main() {
  applyCachedTheme();
  if (store.isStaging) markStaging();
  onThemeChange(() => { if (state.sched && !$('#app').hidden) renderBand(); });
  wireAddForm();
  wireAddSearch();
  wireAddPin();
  wireView();
  wireStatusMenu();
  wireListMenu();
  applyTabs();
  for (const b of document.querySelectorAll('.tabs button')) {
    b.addEventListener('click', () => {
      if (state.noteEdit && !leaveNoteEdit()) return; // unsaved edits: stay
      if (b.dataset.view === 'notes' && state.view === 'notes') state.noteOpen = null; // Notes again: back to the list
      if (b.dataset.view === 'checklists' && state.view === 'checklists') Object.assign(state, CHECKLIST_CLOSED, { checklistLabel: null });
      switchView(b.dataset.view);
      render();
    });
  }
  host.listen({
    topMost: (v) => { state.topMost = v; if (state.sched) render(); },
    shell: (m) => { state.shellVersion = String(m.version || ''); if (state.sched) render(); },
    maxWidth: (m) => { state.desktopWidth = { value: m.value, min: m.min, max: m.max, default: m.default }; if (state.sched) render(); },
    // Reserved hook for a future automatic Granola source in the desktop shell.
    granolaNotes: (m) => doImport([], { text: m.text || '', meetingTitle: m.title || '', meetingDate: m.date || state.sched?.today }),
    granolaStatus: (m) => {
      const was = state.granola.connected;
      state.granola.connected = !!m.connected;
      state.granola.plan = m.plan || null;
      if (m.connected && !was) state.granola.error = null; // a fresh connection clears "sign-in expired"
      if (state.sched) render();
      if (!was && m.connected) requestGranolaSync(); // just connected: fetch now (at startup, once notes have loaded)
    },
    granolaApiNotes: (m) => { granolaChain = granolaChain.then(() => saveGranolaBatch(m)); },
    granolaApiDone: (m) => { granolaChain = granolaChain.then(() => finishGranolaSync(m)); },
  });

  if (!store.isConfigured()) {
    showSignIn(store.isStaging ? 'Setup needed: the staging database isn\'t connected yet. Add its Supabase URL and anon key to STAGING in web/config.js.'
      : 'Setup needed: add your Supabase URL and anon key to web/config.js.');
    for (const el of $('#signin-form').querySelectorAll('label, button')) el.hidden = true; // nothing to sign in to yet
    return;
  }
  $('#signin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    try {
      const s = await store.signIn(f.email.value.trim(), f.password.value);
      await startApp(s.user.id);
    } catch (err) {
      $('#signin-msg').textContent = `Sign-in failed: ${err.message}`;
    }
  });
  const session = await store.getSession().catch(() => null);
  const fail = (err) => showSignIn(`Couldn't load your tasks: ${err.message}`);
  if (session) await startApp(session.user.id).catch(fail);
  // Offline (or the sign-in couldn't be refreshed without a connection): open from this device.
  else if (sync.cachedUserId()) await startApp(sync.cachedUserId()).catch(fail);
  else showSignIn(navigator.onLine ? null : "You're offline. Signing in for the first time needs a connection.");
}

// Keep the app's own files on the device so it opens offline (needs https or localhost).
if ('serviceWorker' in navigator && window.isSecureContext) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    // A phone keeps the app open for days, so look for a new version each time it comes back too.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch((err) => console.warn('Offline support unavailable', err));
  // A new version has taken over (it caches its own files first): switch to it, unless you're
  // in the middle of something, in which case it loads the next time you open DayTask.
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    if (!state.noteEdit && !settingsDirty && !isTyping() && !dragging) { reloading = true; location.reload(); return; }
    toast('A new version of DayTask is ready. It loads the next time you open the app.');
  });
}

main();
