// Pure scheduling rules. No I/O here, so every rule is unit-tested in tests/.
import { normalizeNoteCategories } from '../integrations/granola/notes.js';
import { addDays, localParts, weekdayOf } from './dates.js';
import { normalizeColors } from './colors.js';
import { isDaily, isEveryDay, dailyShowsToday, dailyDoneToday, repeatFallsOn } from './daily.js';
import { isOpenSubtask, cleanStatus, COMMON_STATUSES } from './subtasks.js';
import { isHex } from './colors.js';
export { dailyDoneToday };

export const DEFAULT_SETTINGS = Object.freeze({
  workStart: '08:00',
  workEnd: '17:00',
  workDays: [1, 2, 3, 4, 5], // 0 = Sunday
  timezone: null,            // null = this device's time zone
  granolaAliases: ['Derrick'],
  skylightLists: [],         // Skylight list names to pull along with your chores (Import > Skylight)
  skylightAutoPull: true,    // pull from Skylight each time the app opens
  dueSoonDays: 3,            // remind this many days before a due date (0 = only on the day)
  calendarMode: 'due-only',  // 'due-only' | 'until-due'
  theme: 'auto',             // 'auto' (follow the device) | 'light' | 'dark'
  dueBannerStart: 'open',    // due-soon banner when the app opens: 'open' | 'hidden' (until Show)
  addPinned: 'compact',      // Add a task while scrolling: 'compact' (pinned, just the box and Add until you type)
                             // | 'full' (pinned, all of it) | 'off' (scrolls away with the list)
  listPicker: { add: 'search', classify: 'search', editor: 'search' }, // how a list is picked in each place:
                             // 'search' (one button that opens a type-to-search menu) | 'buttons' (a button per list)
  statusList: [...COMMON_STATUSES], // the statuses offered first in every Status box; empty = only ones in use
  extendPromptMinutes: 15,   // "Extend day" button appears this long before work ends
  extendAfterMinutes: 0,     // ...and stays up this long after work ends; when it goes, lists switch to Home
  extendDefaultMinutes: 30,  // default time the button adds
  homeOnTopAt: 'button',     // 'button': Home goes on top when the Extend day button goes away
                             // 'workEnd': Home goes on top when work hours end; the button stays up
                             //            its usual time and pressing it puts Work back on top
  workExtension: null,       // today's extension: { date, endTime: 'HH:MM', ended: bool }
  colors: {},                // custom colours by key (see core/colors.js); missing = default
  categories: [],            // your own lists besides Work, Home and App: [{ id, name, color, timers, daily, parent, place }]
  daysOff: [],               // days you're not working: [{ start, end, name }] (one day: start = end)
  holidays: [],              // yearly days off: [{ name, month, kind: 'date', day }] or
                             //                  [{ name, month, kind: 'weekday', nth: 1-4 | -1 (last), weekday: 0-6 }]
  noteCategories: [],        // meeting-note categories: [{ id, name }], in the order you set
  checklistLabels: [],       // labels on the Checklists tab: [{ id, name }]
  checklistQtyAlways: [],    // ids of the checklists with a quantity box on every item, not only those with a quantity
  timeAssign: {},            // Time tab: where a task's time goes on a day, for Copy for Claude:
                             //   { 'YYYY-MM-DD': { taskId: 'split' | '<Trello card short link>' } }
  splitCards: 2,             // ...and how many random active cards a day's "split" time is shared between
  timeCards: [],             // ...and the Trello cards always offered there: [{ card: '<short link>', name }]
});

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The statuses you listed in Settings: tidied like any status, no blanks, no repeats, 40 at most. */
export const MAX_STATUS_LIST = 40;
function normalizeStatusList(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const v = cleanStatus(raw);
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
    if (out.length === MAX_STATUS_LIST) break;
  }
  return out;
}

export function normalizeSettings(raw = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  if (!HHMM.test(s.workStart)) s.workStart = DEFAULT_SETTINGS.workStart;
  if (!HHMM.test(s.workEnd)) s.workEnd = DEFAULT_SETTINGS.workEnd;
  if (s.workEnd <= s.workStart) s.workEnd = DEFAULT_SETTINGS.workEnd; // overnight shifts unsupported in MVP
  s.workDays = Array.isArray(s.workDays)
    ? [...new Set(s.workDays.map(Number).filter((d) => d >= 0 && d <= 6))].sort()
    : [...DEFAULT_SETTINGS.workDays];
  if (!Array.isArray(s.granolaAliases)) s.granolaAliases = [...DEFAULT_SETTINGS.granolaAliases];
  s.granolaAliases = s.granolaAliases.map((a) => String(a).trim()).filter(Boolean);
  s.skylightLists = Array.isArray(s.skylightLists)
    ? [...new Set(s.skylightLists.map((l) => String(l).trim()).filter(Boolean))].slice(0, 20)
    : [];
  s.skylightAutoPull = s.skylightAutoPull !== false;
  const soon = Math.round(Number(s.dueSoonDays));
  s.dueSoonDays = Number.isFinite(soon) ? Math.min(30, Math.max(0, soon)) : DEFAULT_SETTINGS.dueSoonDays;
  if (!['due-only', 'until-due'].includes(s.calendarMode)) s.calendarMode = DEFAULT_SETTINGS.calendarMode;
  if (!['auto', 'light', 'dark'].includes(s.theme)) s.theme = DEFAULT_SETTINGS.theme;
  if (!['open', 'hidden'].includes(s.dueBannerStart)) s.dueBannerStart = DEFAULT_SETTINGS.dueBannerStart;
  if (!['compact', 'full', 'off'].includes(s.addPinned)) s.addPinned = DEFAULT_SETTINGS.addPinned;
  s.listPicker = Object.fromEntries(Object.keys(DEFAULT_SETTINGS.listPicker).map((k) =>
    [k, ['search', 'buttons'].includes(s.listPicker?.[k]) ? s.listPicker[k] : DEFAULT_SETTINGS.listPicker[k]]));
  if (!['button', 'workEnd'].includes(s.homeOnTopAt)) s.homeOnTopAt = DEFAULT_SETTINGS.homeOnTopAt;
  // An empty list is a choice (offer only the statuses in use), so only a missing one falls back.
  s.statusList = normalizeStatusList(Array.isArray(s.statusList) ? s.statusList : DEFAULT_SETTINGS.statusList);
  const mins = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  s.extendPromptMinutes = mins(s.extendPromptMinutes, 1, 120, DEFAULT_SETTINGS.extendPromptMinutes);
  // Until v1.11 this was extendVisibleMinutes, counted from when the button appeared: convert it
  // so the switch time stays where it was (appears 15 before, up 15 -> 0 minutes after work ends).
  const r = raw || {};
  if (r.extendAfterMinutes == null && r.extendVisibleMinutes != null) {
    s.extendAfterMinutes = Number(r.extendVisibleMinutes) - s.extendPromptMinutes;
  }
  s.extendAfterMinutes = mins(s.extendAfterMinutes, 0, 240, DEFAULT_SETTINGS.extendAfterMinutes);
  delete s.extendVisibleMinutes;
  s.extendDefaultMinutes = mins(s.extendDefaultMinutes, 5, 480, DEFAULT_SETTINGS.extendDefaultMinutes);
  const x = s.workExtension;
  s.workExtension = x && /^\d{4}-\d{2}-\d{2}$/.test(x.date) && HHMM.test(x.endTime)
    ? { date: x.date, endTime: x.endTime, ended: !!x.ended } : null;
  s.colors = normalizeColors(s.colors);
  s.categories = normalizeCategories(s.categories);
  s.daysOff = normalizeDaysOff(s.daysOff);
  s.holidays = normalizeHolidays(s.holidays);
  s.noteCategories = normalizeNoteCategories(s.noteCategories);
  s.checklistLabels = normalizeNoteCategories(s.checklistLabels); // the same shape and rules
  s.checklistQtyAlways = Array.isArray(s.checklistQtyAlways)
    ? [...new Set(s.checklistQtyAlways.filter((id) => typeof id === 'string' && id && id.length <= 64))] : [];
  s.timeAssign = normalizeTimeAssign(s.timeAssign);
  s.splitCards = mins(s.splitCards, 1, 10, DEFAULT_SETTINGS.splitCards);
  s.timeCards = normalizeTimeCards(s.timeCards);
  return s;
}

/** Time tab card choices: valid days and values only, the newest 120 days that have any. */
const ASSIGN_VALUE = /^(split|[A-Za-z0-9]{8}|[0-9a-f]{24})$/;
function normalizeTimeAssign(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  const days = Object.keys(raw).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse();
  for (const d of days) {
    const day = {};
    for (const [taskId, v] of Object.entries(raw[d] || {})) {
      if (typeof taskId === 'string' && taskId.length <= 64 && typeof v === 'string' && ASSIGN_VALUE.test(v)) day[taskId] = v;
    }
    if (Object.keys(day).length) out[d] = day;
    if (Object.keys(out).length === 120) break;
  }
  return out;
}

/** The Trello cards always offered on the Time tab: valid cards only, each once, 50 at most. */
export const MAX_TIME_CARDS = 50;
function normalizeTimeCards(raw) {
  const out = new Map();
  for (const c of Array.isArray(raw) ? raw : []) {
    const card = String(c?.card ?? '');
    if (!/^([A-Za-z0-9]{8}|[0-9a-f]{24})$/.test(card) || out.has(card)) continue;
    out.set(card, { card, name: String(c.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 500) || `Card ${card}` });
    if (out.size === MAX_TIME_CARDS) break;
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- your own lists (categories)
// Work and Home follow your work hours and App is for ideas for this app; these are fixed.
// You can add more lists in Settings. Each gets an id like 'c-k3x9q2' (what's stored on the
// task as its context), a name, a colour, whether its tasks get timers and Daily/Repeats, and
// where it shows: on its own below Work and Home (parent null), or as a block inside one of them,
// above or below that list's own tasks (place).
export const MAX_CATEGORIES = 50;
export const MAX_CATEGORY_NAME = 30;
export const CATEGORY_ID = /^c-[a-z0-9]{4,16}$/;
const CATEGORY_PALETTE = ['#B7791F', '#6B46C1', '#C05621', '#2B6CB0', '#9C4221', '#276749', '#97266D', '#4A5568'];
export const LIST_PARENTS = ['work', 'home']; // the lists yours can sit inside
const RESERVED_NAMES = ['work', 'home', 'app', 'needs sorting', 'daily'];

export function newCategoryId() {
  // Random letters and digits. (crypto.randomUUID only exists on https pages, so fall back to Math.random.)
  const r = globalThis.crypto?.randomUUID?.().replace(/-/g, '') ?? `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  return `c-${r.slice(0, 10).toLowerCase()}`;
}

function normalizeCategories(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const ids = new Set();
  const names = new Set(RESERVED_NAMES);
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id || '');
    const name = String(raw.name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_CATEGORY_NAME);
    if (!CATEGORY_ID.test(id) || ids.has(id) || !name || names.has(name.toLowerCase())) continue;
    ids.add(id); names.add(name.toLowerCase());
    out.push({
      id, name,
      color: isHex(raw.color) ? raw.color.toUpperCase() : CATEGORY_PALETTE[out.length % CATEGORY_PALETTE.length],
      timers: raw.timers !== false,  // default on, like Work and Home
      daily: raw.daily !== false,
      parent: LIST_PARENTS.includes(raw.parent) ? raw.parent : null,
      place: raw.place === 'below' ? 'below' : 'above', // only used inside Work or Home
    });
    if (out.length === MAX_CATEGORIES) break;
  }
  return out;
}

/**
 * A colour for the next new list. The first 8 lists get the palette's colours in turn; after
 * that each new list gets the colour that's furthest from every colour already in use (your
 * lists, plus `avoid`: Work, Home, App and Needs sorting), so no two lists start the same.
 * The candidates are mid-dark shades all round the colour wheel, so a list's name stays
 * readable in its colour on both light and dark backgrounds (core/colors.js nudges it if not).
 */
export function nextCategoryColor(categories, avoid = []) {
  const used = new Set((categories || []).map((c) => String(c.color).toUpperCase()));
  const fromPalette = CATEGORY_PALETTE.find((c) => !used.has(c));
  if (fromPalette) return fromPalette;
  const taken = [...used, ...avoid.map((c) => String(c).toUpperCase())].filter(isHex).map(hexRgb);
  let best = null, bestGap = -1;
  for (const hex of colorCandidates()) {
    if (used.has(hex)) continue;
    const rgb = hexRgb(hex);
    const gap = Math.min(...taken.map((t) => colorGap(rgb, t)));
    if (gap > bestGap) { best = hex; bestGap = gap; }
  }
  return best;
}

let candidates = null;
function colorCandidates() {
  if (!candidates) {
    candidates = [];
    for (const [sat, light] of [[0.6, 0.42], [0.55, 0.32], [0.5, 0.52]]) {
      for (let h = 0; h < 360; h += 6) candidates.push(hslHex(h, sat, light));
    }
  }
  return candidates;
}
const hexRgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
/** How different two colours look (a cheap approximation that weights red and blue by how much red there is). */
function colorGap([r1, g1, b1], [r2, g2, b2]) {
  const rm = (r1 + r2) / 2, dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
}
function hslHex(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return `#${[f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

export const findCategory = (ctx, categories) => (Array.isArray(categories) ? categories.find((c) => c.id === ctx) : null) || null;

/** Every list a task can be in, in the order they're offered: Work, Home, your lists, App. */
export function allContexts(categories) {
  return ['work', 'home', ...(categories || []).map((c) => c.id), 'app'];
}

/** The list this one shows inside ('work' or 'home'), or null when it stands on its own. */
export const parentList = (ctx, categories) => findCategory(ctx, categories)?.parent || null;

/** The list a task shows under: Work or Home for a list inside one of them, otherwise the list itself. */
export const rootList = (ctx, categories) => parentList(ctx, categories) || ctx;

/** The lists with a heading of their own (every list except the ones inside Work or Home). */
export const topLists = (categories) => allContexts(categories).filter((c) => !parentList(c, categories));

/** Your lists that show inside `parent`, in the order set in Settings. */
export const listsUnder = (parent, categories) => (categories || []).filter((c) => c.parent === parent).map((c) => c.id);

/** Whether tasks in this list can have timers. App never does; your lists do if you ticked Timers. */
export function listHasTimers(ctx, categories) {
  if (ctx === 'app') return false;
  const c = findCategory(ctx, categories);
  return c ? c.timers : true;
}

/** Whether tasks in this list can repeat (Daily). App never does; your lists do if you ticked Daily. */
export function listHasDaily(ctx, categories) {
  if (ctx === 'app') return false;
  const c = findCategory(ctx, categories);
  return c ? c.daily : true;
}

// ---------------------------------------------------------------- days off
// One-off days (or a run of days, like a vacation) and yearly holidays. On a day off the
// app treats the day like a weekend: Home stays on top all day and Work waits for the next work day.
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const cleanName = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);

function normalizeDaysOff(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    if (!raw || !YMD_RE.test(raw.start)) continue;
    let end = YMD_RE.test(raw.end) ? raw.end : raw.start;
    if (end < raw.start) end = raw.start;
    out.push({ start: raw.start, end, name: cleanName(raw.name) });
  }
  const seen = new Set();
  return out
    .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))
    .filter((d) => { const k = `${d.start}|${d.end}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 300);
}

function normalizeHolidays(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const int = (v) => Math.round(Number(v));
  for (const raw of list) {
    if (!raw) continue;
    const month = int(raw.month);
    if (!(month >= 1 && month <= 12)) continue;
    const name = cleanName(raw.name);
    if (raw.kind === 'weekday') {
      const nth = int(raw.nth), weekday = int(raw.weekday);
      if (![1, 2, 3, 4, -1].includes(nth) || !(weekday >= 0 && weekday <= 6)) continue;
      const plusDays = int(raw.plusDays) === 1 ? 1 : 0; // 1 = the day after (e.g. the day after Thanksgiving)
      out.push({ name, month, kind: 'weekday', nth, weekday, ...(plusDays ? { plusDays } : {}) });
    } else {
      const day = int(raw.day);
      if (!(day >= 1 && day <= 31)) continue;
      out.push({ name, month, kind: 'date', day });
    }
    if (out.length === 60) break;
  }
  return out;
}

const pad2 = (n) => String(n).padStart(2, '0');
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The date a yearly holiday falls on in `year` (null if, say, Feb 30). */
export function holidayDate(h, year) {
  if (h.plusDays) { const d = holidayDate({ ...h, plusDays: 0 }, year); return d ? addDays(d, h.plusDays) : null; }
  if (h.kind === 'date') return h.day <= daysInMonth(year, h.month) ? `${year}-${pad2(h.month)}-${pad2(h.day)}` : null;
  const first = `${year}-${pad2(h.month)}-01`;
  const firstWd = weekdayOf(first);
  if (h.nth === -1) {
    const lastDay = daysInMonth(year, h.month);
    const lastWd = weekdayOf(`${year}-${pad2(h.month)}-${pad2(lastDay)}`);
    return `${year}-${pad2(h.month)}-${pad2(lastDay - ((lastWd - h.weekday + 7) % 7))}`;
  }
  const day = 1 + ((h.weekday - firstWd + 7) % 7) + (h.nth - 1) * 7;
  return day <= daysInMonth(year, h.month) ? `${year}-${pad2(h.month)}-${pad2(day)}` : null;
}

/** Plain-English rule for a yearly holiday, e.g. "Every Jul 4" or "4th Thursday of November". */
export function holidayRule(h) {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  if (h.kind === 'date') return `Every ${months[h.month - 1]} ${h.day}`;
  const nth = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', '-1': 'Last' }[h.nth];
  return `${h.plusDays ? 'Day after the ' : ''}${h.plusDays ? nth.toLowerCase() : nth} ${days[h.weekday]} of ${months[h.month - 1]}`;
}

/** Common US holidays, offered as a one-tap starting point in Settings. */
export const US_HOLIDAYS = [
  { name: "New Year's Day", month: 1, kind: 'date', day: 1 },
  { name: 'Memorial Day', month: 5, kind: 'weekday', nth: -1, weekday: 1 },
  { name: 'Independence Day', month: 7, kind: 'date', day: 4 },
  { name: 'Labor Day', month: 9, kind: 'weekday', nth: 1, weekday: 1 },
  { name: 'Thanksgiving', month: 11, kind: 'weekday', nth: 4, weekday: 4 },
  { name: 'Day after Thanksgiving', month: 11, kind: 'weekday', nth: 4, weekday: 4, plusDays: 1 },
  { name: 'Christmas Eve', month: 12, kind: 'date', day: 24 },
  { name: 'Christmas Day', month: 12, kind: 'date', day: 25 },
];

/** Why `ymd` is a day off, or null. Returns { name } ('' when you didn't name it). */
export function dayOffInfo(ymd, settings) {
  const s = settings || {};
  for (const d of s.daysOff || []) if (ymd >= d.start && ymd <= d.end) return { name: d.name || '' };
  const year = Number(ymd.slice(0, 4));
  for (const h of s.holidays || []) {
    if (holidayDate(h, year) === ymd) return { name: h.name || '' };
  }
  return null;
}

/** A work day: one of your work days in Settings, and not a day off. */
export function isWorkDate(ymd, settings) {
  const s = settings || {};
  return (s.workDays || []).includes(weekdayOf(ymd)) && !dayOffInfo(ymd, s);
}

export function resolveTimeZone(settings) {
  return settings.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function nextWorkday(ymd, settingsOrWorkDays) {
  const s = Array.isArray(settingsOrWorkDays) ? { workDays: settingsOrWorkDays } : settingsOrWorkDays;
  if (!s.workDays?.length) return addDays(ymd, 1); // no work days configured
  for (let i = 1; i <= 400; i++) { // long enough to get past any vacation
    const d = addDays(ymd, i);
    if (isWorkDate(d, s)) return d;
  }
  return addDays(ymd, 1); // every day for a year is off
}

/**
 * Where "now" sits relative to work hours.
 *  mode     'work' during work hours, otherwise 'home' (home tasks go on top)
 *  workDate the date unfinished work tasks belong to: today until work ends,
 *           then the next work day.
 */
const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const toHHMM = (min) => { const m = Math.max(0, Math.min(23 * 60 + 59, Math.round(min))); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

/**
 * Where "now" sits relative to work hours.
 *  mode       'work' during work hours, otherwise 'home' (home tasks go on top)
 *  workDate   the date unfinished work tasks belong to: today until work ends, then the next work day
 *  workEnd    today's end of work: the setting, or the extended time if the day was extended
 *  switchAt   when the lists actually switch to Home today: the "Extend day" button appears
 *             extendPromptMinutes before workEnd and stays up until extendAfterMinutes after it; when
 *             it goes, Home goes on top. With 0 that's exactly workEnd. Ending a day early switches at once.
 *  homeEarly  homeOnTopAt 'workEnd' and work hours have ended but the button is still up: Home is
 *             already on top (mode 'home') while the work day itself stays open until switchAt
 *  showExtend whether the "Extend day" button is up right now
 *  showEndDay whether "Done for today" is up: from your usual end time (the setting, not an
 *             extension) until the work day ends, whether by pressing it or by the Extend day button
 *             going away unpressed. Extending doesn't hide it.
 *  workLists  Work and your own lists inside it: their tasks carry over when the work day ends
 */
export function scheduleState(instant, settings) {
  const s = normalizeSettings(settings);
  const now = localParts(instant, resolveTimeZone(s));
  const dayOff = dayOffInfo(now.date, s);
  const isWorkday = s.workDays.includes(now.weekday) && !dayOff;
  const ext = s.workExtension && s.workExtension.date === now.date ? s.workExtension : null;
  const workEnd = ext ? ext.endTime : s.workEnd;
  const promptAt = toMin(workEnd) - s.extendPromptMinutes;
  const switchMin = ext?.ended ? toMin(workEnd) : toMin(workEnd) + s.extendAfterMinutes;
  const switchAt = switchMin >= 24 * 60 ? '24:00' : toHHMM(switchMin);
  const t = toMin(now.time);
  const isWorkTime = isWorkday && now.time >= s.workStart && now.time < switchAt;
  const workDayStillOpen = isWorkday && now.time < switchAt;
  const homeEarly = isWorkTime && s.homeOnTopAt === 'workEnd' && now.time >= workEnd;
  return {
    today: now.date,
    time: now.time,
    isWorkday,
    isWorkTime,
    beforeWork: isWorkday && now.time < s.workStart,
    workDayOver: isWorkday && now.time >= switchAt, // today's work day has ended (lists switched to Home)
    mode: isWorkTime && !homeEarly ? 'work' : 'home',
    workDate: workDayStillOpen ? now.date : nextWorkday(now.date, s),
    dayOff,      // { name } when today is one of your days off or holidays, else null
    workLists: ['work', ...listsUnder('work', s.categories)],
    workEnd,
    switchAt,
    extended: !!ext && !ext.ended,
    homeEarly,
    showExtend: isWorkTime && !ext?.ended && t >= promptAt,
    showEndDay: isWorkTime && !ext?.ended && now.time >= s.workEnd,
  };
}

/** The extension to save when "Extend day" is pressed with `minutes`. */
export function extendWorkDay(settings, instant, minutes) {
  const st = scheduleState(instant, settings);
  const base = Math.max(toMin(st.workEnd), toMin(st.time));
  return { date: st.today, endTime: toHHMM(base + minutes), ended: false };
}

/** The extension to save when "Switch to Home tasks" is chosen: today's work day ends now. */
export function endWorkDayNow(settings, instant) {
  const st = scheduleState(instant, settings);
  return { date: st.today, endTime: st.time, ended: true };
}

/** True when an extension is the only reason Work is still on top (so reopening the app should ask). */
export function extensionKeepsWorkOnTop(instant, settings) {
  const s = normalizeSettings(settings);
  const withExt = scheduleState(instant, s);
  const without = scheduleState(instant, { ...s, workExtension: null });
  return withExt.extended && withExt.mode === 'work' && without.mode === 'home';
}

// Due dates are deadlines and are never changed automatically. Work hours only
// decide which list is shown first (see buildTodayView).

const NO_DUE = '9999-12-31'; // tasks without a due date sort after dated ones
const dueKey = (t) => t.dueDate || NO_DUE;

function daysBetween(fromYmd, toYmd) {
  return Math.round((Date.parse(toYmd + 'T00:00:00Z') - Date.parse(fromYmd + 'T00:00:00Z')) / 86400000);
}

/**
 * How close a task is to its due date.
 * level: 'none' (no due date) | 'later' | 'soon' (within dueSoonDays) | 'today' | 'overdue'
 * days:  days until due (negative when overdue)
 */
export function dueStatus(task, today, dueSoonDays) {
  if (!task.dueDate) return { level: 'none', days: null };
  const days = daysBetween(today, task.dueDate);
  if (days < 0) return { level: 'overdue', days };
  if (days === 0) return { level: 'today', days };
  if (days <= dueSoonDays) return { level: 'soon', days };
  return { level: 'later', days };
}

/**
 * Everything that needs a reminder today: open tasks and open subtasks (of open tasks)
 * that are overdue, due today, or inside the window. Most urgent first; high priority
 * ahead of normal on the same date.
 * Each item: { task, subtask|null, title, dueDate, priority }.
 */
export function dueSoonItems(tasks, today, dueSoonDays) {
  const hot = (x) => ['overdue', 'today', 'soon'].includes(dueStatus(x, today, dueSoonDays).level);
  const items = [];
  for (const t of tasks) {
    if (t.completedAt || isDaily(t)) continue;
    if (hot(t)) items.push({ task: t, subtask: null, title: t.title, dueDate: t.dueDate, priority: t.priority });
    for (const st of t.subtasks || []) {
      if (isOpenSubtask(st) && hot(st)) items.push({ task: t, subtask: st, title: st.title, dueDate: st.dueDate, priority: st.priority });
    }
  }
  const rank = (i) => (i.priority === 'high' ? 0 : 1);
  return items.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || rank(a) - rank(b) || a.task.sortKey - b.task.sortKey);
}

/**
 * Due-soon items split by list, in the same order as the lists on Tasks: Needs sorting, then
 * Work and Home (Work first during work hours, Home first otherwise), your own lists, then App.
 * A list inside Work or Home comes right after it.
 * Each group keeps dueSoonItems' order. Returns [{ key, items }] for lists that have items;
 * key is the context ('work', 'home', 'app', 'c-...') or null for Needs sorting.
 */
export function dueSoonGroups(items, mode, categories = []) {
  const customIds = categories.map((c) => c.id);
  const known = new Set(['work', 'home', 'app', ...customIds]);
  const order = [null, ...(mode === 'work' ? ['work', 'home'] : ['home', 'work']).flatMap((k) => [k, ...listsUnder(k, categories)]),
    ...customIds.filter((id) => !parentList(id, categories)), 'app'];
  const keyOf = (i) => (known.has(i.task.context) ? i.task.context : null);
  return order
    .map((key) => ({ key, items: items.filter((i) => keyOf(i) === key) }))
    .filter((g) => g.items.length);
}

/**
 * Carried over: an open task (or an open subtask of it) that wasn't finished in time.
 * Work tasks (and tasks in your lists inside Work) carry over once work hours end on the due
 * date; all others once the date has passed. Nothing is rewritten: it stops as soon as the item is checked off or its
 * due date is moved later.
 * Returns { carried: boolean, since: 'YYYY-MM-DD' | null } (since = the earliest late date).
 */
export function carryInfo(task, state) {
  if (task.completedAt || isDaily(task)) return { carried: false, since: null };
  const dates = [task.dueDate, ...(task.subtasks || []).filter(isOpenSubtask).map((s) => s.dueDate)].filter(Boolean);
  if (!dates.length) return { carried: false, since: null };
  const earliest = dates.sort()[0];
  const late = earliest < state.today || ((state.workLists || ['work']).includes(task.context) && earliest === state.today && state.workDayOver);
  return late ? { carried: true, since: earliest } : { carried: false, since: null };
}

/** List order: carried-over tasks on top (most overdue first, then your order), then everything else in your order. */
export function listOrder(tasks, state) {
  const info = new Map(tasks.map((t) => [t.id, carryInfo(t, state)]));
  return [...tasks].sort((a, b) => {
    const ia = info.get(a.id), ib = info.get(b.id);
    if (ia.carried !== ib.carried) return ia.carried ? -1 : 1;
    if (ia.carried && ia.since !== ib.since) return ia.since.localeCompare(ib.since);
    return bySortKey(a, b);
  });
}

/** Drag group: tasks can only be dragged among others in the same group, so carried-over ones stay on top. */
export function dragGroup(task, state) {
  const c = carryInfo(task, state);
  return c.carried ? `carried:${c.since}` : 'normal';
}

/** A task with a start date joins the Tasks list on that day; until then it's only on the Calendar. */
export const hasStarted = (task, today) => !task.startDate || task.startDate <= today;

/** Open tasks that need a reminder today, most urgent first. */
export function dueSoonTasks(tasks, today, dueSoonDays) {
  return tasks
    .filter((t) => !t.completedAt && ['overdue', 'today', 'soon'].includes(dueStatus(t, today, dueSoonDays).level))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.sortKey - b.sortKey);
}

export const bySortKey = (a, b) => a.sortKey - b.sortKey || String(a.id).localeCompare(String(b.id));

/** Open tasks in the same list (work / home / unsorted), in manual order. */
export function listSiblings(tasks, context, excludeId = null) {
  return tasks
    .filter((t) => !t.completedAt && !isDaily(t) && (t.context ?? null) === (context ?? null) && t.id !== excludeId)
    .sort(bySortKey);
}

/**
 * Initial placement: before the first task in the list that is due later,
 * or due the same day with lower priority. After that the user's drag order wins.
 */
export function initialSortKey(task, siblings) {
  if (siblings.length === 0) return 1000;
  const idx = siblings.findIndex((s) =>
    dueKey(s) > dueKey(task) ||
    (dueKey(s) === dueKey(task) && task.priority === 'high' && s.priority !== 'high'));
  if (idx === -1) return siblings[siblings.length - 1].sortKey + 1000;
  if (idx === 0) return siblings[0].sortKey - 1000;
  return (siblings[idx - 1].sortKey + siblings[idx].sortKey) / 2;
}

/** Key for a task dropped between two neighbours (either may be null). */
export function sortKeyBetween(aboveKey, belowKey) {
  if (aboveKey == null && belowKey == null) return { key: 1000, renormalize: false };
  if (aboveKey == null) return { key: belowKey - 1000, renormalize: false };
  if (belowKey == null) return { key: aboveKey + 1000, renormalize: false };
  const key = (aboveKey + belowKey) / 2;
  return { key, renormalize: Math.abs(belowKey - aboveKey) < 1e-6 };
}

/** Evenly re-spaced keys for a list already in the desired order. */
export function renormalizeKeys(orderedTasks) {
  return orderedTasks.map((t, i) => ({ id: t.id, sortKey: (i + 1) * 1000 }));
}

/**
 * Everything the task screen shows, already ordered. Every open task is listed
 * from the moment it is added until it is checked off, whatever its due date.
 * During work hours Work comes first; otherwise Home does. Within each list,
 * carried-over tasks are pinned to the top.
 */
export function buildTodayView(tasks, state, { includeNotStarted = false, categories = [] } = {}) {
  // The Calendar passes includeNotStarted: a day's list there includes tasks starting that day.
  const started = (t) => includeNotStarted || hasStarted(t, state.today);
  const customIds = categories.map((c) => c.id);
  // A task in a list that no longer exists (deleted on another device) waits in Needs sorting.
  const known = new Set(['work', 'home', 'app', ...customIds]);
  const ctxOf = (t) => (known.has(t.context) ? t.context : null);
  // The list it shows under: a list inside Work or Home shares that list's Daily section.
  const rootOf = (t) => rootList(ctxOf(t), categories);
  const open = tasks.filter((t) => !t.completedAt && !isDaily(t) && started(t));
  const later = tasks.filter((t) => !t.completedAt && !isDaily(t) && !started(t));
  // Daily tasks: their own section at the top of Work / Home, checked ones stay (crossed off) for the day.
  const daily = tasks.filter((t) => !t.completedAt && dailyShowsToday(t, state)).sort(bySortKey);
  // Skylight tasks in Home: their own block between Daily and the rest, in your order. Overdue ones
  // stay in it (not pinned with Home's carried-over tasks).
  // Tasks linked to a Trello card are always Work tasks: their own block in Work right after Daily,
  // the same way (and never in another list, even one saved elsewhere before this rule).
  const isTrello = (t) => !!t.trelloCard;
  const isSky = (t) => t.source === 'skylight' && t.context === 'home' && !isTrello(t);
  return {
    startsLater: later.sort((a, b) => a.startDate.localeCompare(b.startDate) || bySortKey(a, b)),
    // Your own lists come after Work and Home (in the order set in Settings); App always comes last.
    order: [...(state.mode === 'work' ? ['work', 'home'] : ['home', 'work']), ...customIds.filter((id) => !parentList(id, categories)), 'app'],
    // Your lists inside Work or Home: blocks after Daily and Trello / Skylight. Their tasks are under their own id.
    under: { work: listsUnder('work', categories), home: listsUnder('home', categories) },
    dailyWork: daily.filter((t) => rootOf(t) === 'work'),
    dailyHome: daily.filter((t) => (rootOf(t) || 'home') === 'home'),
    dailyFor: (key) => daily.filter((t) => (rootOf(t) || 'home') === key),
    dailyDone: (list) => list.filter((t) => dailyDoneToday(t, state.today)).length,
    work: listOrder(open.filter((t) => t.context === 'work' && !isTrello(t)), state),
    trelloWork: open.filter(isTrello).sort(bySortKey),
    home: listOrder(open.filter((t) => t.context === 'home' && !isSky(t) && !isTrello(t)), state),
    skylightHome: open.filter(isSky).sort(bySortKey),
    app: listOrder(open.filter((t) => t.context === 'app' && !isTrello(t)), state),
    ...Object.fromEntries(customIds.map((id) => [id, listOrder(open.filter((t) => t.context === id && !isTrello(t)), state)])),
    unsorted: listOrder(open.filter((t) => !ctxOf(t) && !isTrello(t)), state),
    done: tasks.filter((t) => t.completedAt && t.completedOn === state.today)
      .sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt))),
  };
}

/**
 * Open tasks the calendar shows on `day`.
 *  'due-only'  : only on the due date.
 *  'until-due' : every day from the day it was added through its due date. An overdue
 *                open task keeps showing through today, since it's still on your list.
 * A subtask's due date counts too. A task with no due date of its own is on today every
 * day until it's checked off (and in 'until-due' mode on each day since it was added).
 * A start date puts a task on that day and keeps it off every earlier day (in "every day"
 * mode the run begins on the start date instead of the day it was added).
 * After work hours (or on a day off) the next work day also shows every unfinished task
 * without a due date and every carried-over task, since that's tomorrow's list.
 */
export function tasksForDay(tasks, day, { mode, today, timeZone, workDate = today, workDayOver = false, workLists = ['work'] }) {
  // Once today's work hours are over (or on a day off), the next work day previews
  // what will be on the list then: everything without a due date, plus anything carried over.
  const nextWorkDay = workDate > today ? workDate : null;
  return tasks.filter((t) => {
    if (t.completedAt || isDaily(t)) return false; // daily tasks would be on every day: not on the calendar
    // A start date puts the task on that day, and nowhere earlier.
    if (t.startDate && day === t.startDate) return true;
    if (t.startDate && day < t.startDate) return false;
    if (day === nextWorkDay && (!t.dueDate || carryInfo(t, { today, workDayOver, workLists }).carried)) return true;
    // No due date of its own: it comes along to every new day until it's checked off,
    // so it's always on today (and, in "every day" mode, on each day since it was added).
    if (!t.dueDate && day === today) return true;
    // A task belongs on the calendar on its own due date and on each open subtask's due date.
    const dates = [t.dueDate, ...(t.subtasks || []).filter(isOpenSubtask).map((st) => st.dueDate)].filter(Boolean);
    const firstDay = t.startDate || (t.createdAt ? localParts(new Date(t.createdAt), timeZone).date : null);
    if (!dates.length) {
      if (mode !== 'until-due') return false;
      return day >= (firstDay || today) && day <= today;
    }
    if (mode !== 'until-due') return dates.includes(day);
    const sorted = [...dates].sort();
    const last = sorted[sorted.length - 1];
    const end = last < today ? today : last;
    return day >= (firstDay || sorted[0]) && day <= end;
  });
}

/**
 * Saving new work hours: a later end time replaces today's extension if it's past it,
 * including an earlier "switch to Home" (otherwise that choice would block the new hours).
 */
export function applyWorkHoursChange(prev, next, instant) {
  const n = normalizeSettings(next);
  const p = normalizeSettings(prev);
  const today = scheduleState(instant, n).today;
  const ext = n.workExtension;
  if (ext && ext.date === today && n.workEnd > p.workEnd && n.workEnd > ext.endTime) return { ...n, workExtension: null };
  return n;
}

/**
 * True when a change of settings (not the clock) would move Work back to the top right now:
 * the day had switched to Home and the pushed-out end puts us back in work hours.
 */
export function workComesBack(prev, next, instant) {
  // Only hours count here: changing when Home goes on top isn't a reason to ask.
  const a = scheduleState(instant, { ...prev, homeOnTopAt: normalizeSettings(next).homeOnTopAt });
  const b = scheduleState(instant, next);
  return a.mode === 'home' && b.mode === 'work' && a.isWorkday && !a.beforeWork;
}

/**
 * Repeating tasks the Calendar shows on `day`. Daily ones: every day they repeat (all days, or the
 * work days in settings), from the day they were added (or their start date) onward. The others:
 * each day they come up and, on `today`, also one that was missed and is still waiting.
 */
export function dailyForDay(tasks, day, { timeZone, workDays, settings = null, today = null }) {
  // With settings, days off count too (a "work days only" daily task skips your days off).
  const workDay = settings ? isWorkDate(day, settings) : workDays.includes(weekdayOf(day));
  return tasks.filter((t) => {
    if (t.completedAt || !isDaily(t)) return false;
    if (!isEveryDay(t.repeat)) return day === today ? dailyShowsToday(t, { today }) : repeatFallsOn(t.repeat, day);
    if (t.repeat.days === 'work' && !workDay) return false;
    const first = t.startDate || (t.createdAt ? localParts(new Date(t.createdAt), timeZone).date : null);
    return !first || day >= first;
  }).sort(bySortKey);
}

/** Minutes after midnight when the lists switch to Home on `day` (its work-day end), using that day's extension if any. */
export function switchMinutesFor(day, settings) {
  const s = normalizeSettings(settings);
  const ext = s.workExtension && s.workExtension.date === day ? s.workExtension : null;
  const workEnd = ext ? ext.endTime : s.workEnd;
  const switchMin = ext?.ended ? toMin(workEnd) : toMin(workEnd) + s.extendAfterMinutes;
  return Math.min(switchMin, 24 * 60);
}

/**
 * Which Today lists are collapsed once Work and Home swap places: the list now on top opens
 * and every other list (Work or Home, your own lists, App) folds away. `lists` is every list
 * key. No flip: left as they are, so lists you opened or folded by hand stay that way until
 * the next swap. No earlier mode known (first launch on this device): treated as a swap.
 */
export function collapsedAfterFlip(collapsed, prevMode, mode, lists = ['work', 'home', 'app']) {
  if (prevMode === mode) return new Set(collapsed);
  const next = new Set([...collapsed].filter((k) => !lists.includes(k))); // keeps e.g. the Skylight block's fold
  for (const k of lists) if (k !== mode) next.add(k);
  return next;
}

/** The App list: ideas and updates for this app. Same as other tasks, minus timers and Repeats. */
export const isAppTask = (t) => t?.context === 'app';
export const CONTEXTS = ['work', 'home', 'app'];
export const contextLabel = (c, categories = []) =>
  ({ work: 'Work', home: 'Home', app: 'App' }[c] || findCategory(c, categories)?.name || 'Needs sorting');

// ---------------------------------------------------------------- folded subtasks
/**
 * Which subtasks show under a task on the list. A task starts folded: only open subtasks that
 * are High priority, overdue, due today or inside the due-soon window show. Unfolded: all of
 * them (except archived ones, which are never listed).
 */
export function subtasksToShow(subtasks, { expanded = false, today, dueSoonDays }) {
  const live = (subtasks || []).filter((s) => !s.archived);
  if (expanded) return live;
  return live.filter((s) => isOpenSubtask(s)
    && (s.priority === 'high' || ['overdue', 'today', 'soon'].includes(dueStatus(s, today, dueSoonDays).level)));
}
