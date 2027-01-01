// Checklists: lists you keep and reuse (groceries, packing). Checking an item off never removes it.
// A checklist is { id, name, items: [{ id, title, done, qty?, hidden?, parent? }], labelId, sortKey, createdAt }.
// It's in one place: under a label (Cabin Trip Packing), or in All checklists (labelId null). Adding a list to a
// label copies it, so each copy can be changed without touching the others. Lists with the same name are
// copies of each other: an item added to one is added to the rest too (shareItem): showing in All checklists, hidden on labels.
// An item can hold others, and those can too, MAX_DEPTH levels in all (Clothes > Cold weather > gloves):
// `parent` is the id of the item it's under. An item that holds others is checked exactly when all of them are.
// `qty` is how many (socks ×5); an item without one has none set.
// A `hidden` item stays on the list but out of sight, with everything under it. It's never checked and doesn't
// count, and one that holds only hidden items works like one that holds none.
// `items` stays in your own order whether or not they're checked; the page shows the checked ones in a
// group below, so unchecking puts an item back where it was. Every helper returns a new array.

export const MAX_NAME = 80;
export const MAX_ITEM = 200;
export const MAX_ITEMS = 500;
export const MAX_QTY = 999;
export const MAX_DEPTH = 3;

const newId = () =>
  (globalThis.crypto?.randomUUID?.() ?? `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
const tidy = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
const sameTitle = (a, b) => a.toLowerCase() === b.toLowerCase();

export const cleanName = (v) => tidy(v, MAX_NAME);

/** A quantity as it's kept: a whole number from 1 up, or null for none (blank, 0, not a number). */
export function cleanQty(v) {
  const n = Math.min(MAX_QTY, Math.round(Number(v)));
  return n > 0 ? n : null;
}
/** "Socks x5" typed in an add box: the name, and how many. Needs the x right on the number, so "2 x 4" stays a name. */
export function splitQty(text) {
  const m = /^(.*\p{L}.*?)\s+[x×]([1-9]\d{0,2})$/iu.exec(text);
  return m ? { title: m[1], qty: cleanQty(m[2]) } : { title: text, qty: null };
}

const BULLET = /^(?:[-*•◦]\s+)?(?:\[[ xX✓]?\]|[☐☑☒✓✔])\s*|^[-*•◦]\s+/u;
const BOX = /^(?:[-*•◦]\s+)?(?:\[[ xX✓]?\]|[☐☑☒✓✔])/u;
/** A pasted line's name and how many: "Chargers: 2" or "Chargers x2". A - or : left at the end ("Cable: -") means none. */
function pastedItem(text) {
  let { title, qty } = splitQty(text);
  const m = !qty && !/\d:\d+$/.test(text) && /^(.*\p{L}.*?)\s*:\s*(\d{1,3})$/u.exec(text); // not "Alarm 7:30"
  if (m) { title = m[1]; qty = cleanQty(m[2]); }
  return { title: title.replace(/[\s:–—-]+$/u, ''), qty };
}
/**
 * A list copied from somewhere else, like Google Keep: one item per line, set in under the one it belongs to,
 * with or without "[ ]" in front. Everything comes in unchecked. The first line is the list's name when the
 * rest have boxes and it doesn't, or when there's an empty line after it.
 * The same name twice under the same item is added once.
 * @returns {{ name, items, left }}  left: how many didn't fit (MAX_ITEMS)
 */
export function parsePasted(text) {
  const lines = String(text ?? '').split(/\r\n|\r|\n/).map((raw) => ({ in: raw.match(/^\s*/)[0].replace(/\t/g, '    ').length, text: raw.trim() }));
  while (lines.length && !lines[0].text) lines.shift();
  const titled = lines.length > 1 && !BULLET.test(lines[0].text) && (!lines[1].text || lines.some((l) => BOX.test(l.text)));
  const name = titled ? cleanName(lines.shift().text) : '';
  const items = [];
  const above = []; // the items the next line could be under, outermost first
  for (const line of lines) {
    const { title, qty } = pastedItem(tidy(line.text.replace(BULLET, ''), Infinity));
    if (!title) continue;
    while (above.length && above.at(-1).in >= line.in) above.pop();
    const parent = above.slice(0, MAX_DEPTH - 1).at(-1)?.item.id;
    let item = items.find((i) => i.parent === parent && sameTitle(i.title, tidy(title, MAX_ITEM)));
    if (!item) items.push(item = { id: newId(), title: tidy(title, MAX_ITEM), done: false, ...(parent ? { parent } : {}) });
    if (qty && !item.qty) item.qty = qty;
    above.push({ in: line.in, item });
  }
  return { name, items: normalizeItems(items), left: Math.max(0, items.length - MAX_ITEMS) };
}

/** The items as a tree: top-level ones in order, each with `items` (the ones under it, in order), and so on down. */
export function itemTree(items) {
  const nodes = items.map((i) => ({ ...i, items: [] }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const top = [];
  for (const n of nodes) (n.parent ? byId.get(n.parent)?.items : top)?.push(n);
  return top;
}
/** Back to a flat list, each followed by the ones under it. Where it sits in the tree decides its parent. */
const flatten = (tree, under = null) => tree.flatMap(({ items, parent, ...i }) => [under ? { ...i, parent: under } : i, ...flatten(items, i.id)]);

/** Keep the rules above true: nothing under a missing item, itself or too deep, and a holder's check follows its items. */
function settle(items) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const above = (i) => { // the ids it's under, outermost first. Null if they go round in a circle.
    const ids = [];
    for (let p = byId.get(i.parent); p; p = byId.get(p.parent)) {
      if (p.id === i.id || ids.includes(p.id)) return null;
      ids.unshift(p.id);
    }
    return ids;
  };
  const list = items.map((i) => {
    if (!i.parent) return i;
    const { parent, ...rest } = i;
    const ids = above(i);
    return ids?.length ? { ...rest, parent: ids[Math.min(ids.length, MAX_DEPTH - 1) - 1] } : rest;
  });
  const check = (t, away = false) => {
    const gone = away || !!t.hidden;
    const under = t.items.map((i) => check(i, gone));
    const showing = under.filter((i) => !i.hidden);
    return { ...t, items: under, done: !gone && (showing.length ? showing.every((i) => i.done) : t.done) };
  };
  return flatten(itemTree(list).map((t) => check(t)));
}

export function normalizeItems(list) {
  if (!Array.isArray(list)) return [];
  return settle(list
    .map((i) => ({ id: String(i?.id || newId()), title: tidy(i?.title, MAX_ITEM), done: !!i?.done, ...(cleanQty(i?.qty) ? { qty: cleanQty(i.qty) } : {}), ...(i?.hidden ? { hidden: true } : {}), ...(i?.parent ? { parent: String(i.parent) } : {}) }))
    .filter((i) => i.title)
    .slice(0, MAX_ITEMS));
}

export const bySortKey = (a, b) => a.sortKey - b.sortKey || String(a.createdAt).localeCompare(String(b.createdAt));

/** The label a list is under. One whose label is gone counts as being in All checklists, so it's never lost. */
export const placeOf = (list, labels) => (labels.some((l) => l.id === list.labelId) ? list.labelId : null);

/** A list's items for a copy of it: new ids (the copy is its own list), nothing checked and nothing hidden. */
export function copyItems(items) {
  const ids = new Map(items.map((i) => [i.id, newId()]));
  return items.map(({ hidden, ...i }) => ({ ...i, id: ids.get(i.id), done: false, ...(i.parent ? { parent: ids.get(i.parent) } : {}) }));
}

/** Where a new checklist goes: after the others. */
export const nextSortKey = (lists) => lists.reduce((max, l) => Math.max(max, l.sortKey), 0) + 1000;

/**
 * Add an item at the end of the list, or of the ones under `parent`. One that's already there isn't
 * added twice: if it was checked, it's unchecked, which is how last week's milk goes back on the
 * grocery list, and if it was hidden, it's shown again. Adding to the list looks under every item too; adding under one looks only there.
 * With a quantity, or typed as "Socks x5", it's added with that, or the one already there is changed to it.
 * @returns {{ items, result: 'added' | 'unchecked' | 'shown' | 'already' | 'full' | 'empty', item? }}
 */
export function addItem(items, title, parent = null, count = null) {
  const typed = splitQty(tidy(title, MAX_ITEM));
  const t = typed.title;
  const qty = cleanQty(count) ?? typed.qty;
  if (!t) return { items, result: 'empty' };
  const same = items.filter((i) => sameTitle(i.title, t) && (!parent || i.parent === parent));
  const showing = new Set(visibleItems(items).map((i) => i.id));
  const old = same.find((i) => showing.has(i.id) && !i.done) || same.find((i) => showing.has(i.id)) || same[0];
  if (old) {
    const list = qty ? editItem(items, old.id, { qty }) : items;
    const result = !showing.has(old.id) ? 'shown' : old.done ? 'unchecked' : 'already';
    const next = result === 'shown' ? showItem(list, old.id) : result === 'unchecked' ? setItemDone(list, old.id, false) : list;
    return { items: next, result, item: next.find((i) => i.id === old.id) };
  }
  if (items.length >= MAX_ITEMS) return { items, result: 'full' };
  const item = { id: newId(), title: t, done: false, ...(qty ? { qty } : {}), ...(parent ? { parent } : {}) };
  return { items: settle([...items, item]), result: 'added', item };
}

/** Everything under an item, at any level. */
export function itemsUnder(items, id) {
  const ids = new Set([id]); // an item always comes after the one it's under
  for (const i of items) if (ids.has(i.parent)) ids.add(i.id);
  return items.filter((i) => i.id !== id && ids.has(i.id));
}
/** The names of the items an item is under, outermost first. */
export function pathOf(items, id) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const names = [];
  for (let p = byId.get(byId.get(id)?.parent); p; p = byId.get(p.parent)) names.unshift(p.title);
  return names;
}
/**
 * Something new on one copy of a list, for another copy: added, hidden or showing, under the items named in `path`
 * (made too, the same way, if they aren't there). One that's there already stays as it is, hidden or not.
 */
export function shareItem(items, path, title, hidden) {
  if (!path.length && items.some((i) => sameTitle(i.title, title))) return items;
  const next = [...items];
  let parent = null;
  let made = false;
  for (const name of path) {
    let at = next.find((i) => sameTitle(i.title, name) && (i.parent ?? null) === parent) || next.find((i) => sameTitle(i.title, name));
    if (!at) {
      at = { id: newId(), title: name, done: false, ...(hidden && !made ? { hidden: true } : {}), ...(parent ? { parent } : {}) };
      next.push(at);
      made = true; // what goes under it is out of sight with it, and comes back with it
    }
    parent = at.id;
  }
  if (next.some((i) => sameTitle(i.title, title) && (i.parent ?? null) === parent)) return items;
  next.push({ id: newId(), title, done: false, ...(hidden && !made ? { hidden: true } : {}), ...(parent ? { parent } : {}) });
  return next.length > MAX_ITEMS ? items : settle(next);
}

/** The items that show: not hidden, nor under one that is. */
export function visibleItems(items) {
  const gone = new Set();
  return items.filter((i) => {
    if (i.hidden || gone.has(i.parent)) gone.add(i.id);
    return !gone.has(i.id);
  });
}
/** Hide an item and what's under it. */
export const hideItem = (items, id) => settle(items.map((i) => (i.id === id ? { ...i, hidden: true } : i)));
/** Show a hidden item. If what it's under is hidden too, that comes back with only this under it. */
export function showItem(items, id) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const show = new Set([id]);
  const back = new Set(); // hidden ones it's under
  for (let p = byId.get(byId.get(id)?.parent); p; p = byId.get(p.parent)) { show.add(p.id); if (p.hidden) back.add(p.id); }
  // Under a hidden one, everything is out of sight whether or not it's marked: mark what should stay so.
  let under = false;
  for (const p of [...show].reverse()) { if (back.has(p)) under = true; if (under && p !== id) back.add(p); }
  return settle(items.map(({ hidden, ...i }) => {
    const hide = !show.has(i.id) && (hidden || back.has(i.parent));
    return hide ? { ...i, hidden: true } : i;
  }));
}
export const showAll = (items) => settle(items.map(({ hidden, ...i }) => i));
/** Undo hiding or showing: `was` are the items as they were, for whether they're hidden and checked. */
export function putBack(items, was) {
  const old = new Map(was.map((i) => [i.id, i]));
  return settle(items.map((i) => {
    const o = old.get(i.id);
    if (!o) return i;
    const { hidden, ...rest } = i;
    return { ...rest, done: o.done, ...(o.hidden ? { hidden: true } : {}) };
  }));
}

/** What's typed in an add box as a name to look for: without a quantity, even a half-typed one. */
export const typedName = (text) => tidy(text, MAX_ITEM).replace(/(\p{L}.*?)\s+[x×]\d*$/iu, '$1');
/** The items like what's typed, so you can see one is there before adding it again. "Socks" finds "Sock" too. */
export function findItems(items, text) {
  const q = typedName(text).toLowerCase();
  const stem = q.length > 3 ? q.replace(/(?<=[sxzh])es$|s$/, '') : q;
  return q ? items.filter((i) => i.title.toLowerCase().includes(stem)) : [];
}

/**
 * The lists with a name like what's typed, the same name first, so you can see one is there before making it
 * again. Words match by how they start, so "Technologies" finds Technology and "Clothing" finds Clothes.
 */
export function similarLists(lists, text) {
  const q = cleanName(text).toLowerCase();
  if (!q) return [];
  const words = (v) => v.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
  const alike = (a, b) => {
    const short = Math.min(a.length, b.length), need = short > 5 ? short - 2 : short;
    return a.slice(0, need) === b.slice(0, need);
  };
  const same = (l) => l.name.toLowerCase() === q;
  const found = lists.filter((l) => l.name.toLowerCase().includes(q) || words(q).some((a) => words(l.name).some((b) => alike(a, b))));
  return [...found.filter(same), ...found.filter((l) => !same(l))];
}

/** The ids of an item and everything under it. */
export const idsWith = (items, id) => [id, ...itemsUnder(items, id).map((i) => i.id)];
/** Check or uncheck an item, with everything under it that shows. */
export const setItemDone = (items, id, done) => setItemsDone(items, idsWith(visibleItems(items), id), done);

/** Check or uncheck several at once: Uncheck all, and its Undo. */
export function setItemsDone(items, ids, done) {
  const set = new Set(ids);
  return settle(items.map((i) => (set.has(i.id) ? { ...i, done: !!done } : i)));
}

/** Change an item's name, its quantity, or both. A blank name leaves the name as it was; a blank quantity clears it. */
export function editItem(items, id, patch) {
  const old = items.find((i) => i.id === id);
  if (!old) return items;
  const title = tidy(patch.title, MAX_ITEM) || old.title;
  const qty = 'qty' in patch ? cleanQty(patch.qty) : old.qty ?? null;
  if (title === old.title && qty === (old.qty ?? null)) return items;
  return items.map((i) => {
    if (i.id !== id) return i;
    const { qty: _old, ...rest } = i;
    return { ...rest, title, ...(qty ? { qty } : {}) };
  });
}

/** Remove an item and the ones under it. `removed` puts them back with restoreItems. */
export function removeItem(items, id) {
  const gone = new Set(idsWith(items, id));
  return {
    items: settle(items.filter((i) => !gone.has(i.id))),
    removed: items.map((item, at) => ({ item, at })).filter((r) => gone.has(r.item.id)),
  };
}
/** Undo a removal: back in their old places, except any that are there already. */
export function restoreItems(items, removed) {
  const next = [...items];
  for (const { item, at } of removed) if (!next.some((i) => i.id === item.id)) next.splice(Math.min(at, next.length), 0, item);
  return settle(next);
}

/**
 * Put items in the order and places of `layout`: [{ id, parent }], as read off the page after a drag.
 * Any not named (added on another device meanwhile) go last, under the item they were under.
 */
export function arrangeItems(items, layout) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const placed = layout.filter((l) => byId.has(l.id)).map(({ id, parent }) => {
    const { parent: _old, ...i } = byId.get(id);
    return parent ? { ...i, parent } : i;
  });
  const named = new Set(layout.map((l) => l.id));
  return settle([...placed, ...items.filter((i) => !named.has(i.id))]);
}

/** Where an item is in the tree: the group it's in, its place there, what holds the group, and how deep it is (1 = top). */
function locate(tree, id, holder = null, group = tree, depth = 1) {
  const at = group.findIndex((t) => t.id === id);
  if (at >= 0) return { group, at, holder, depth };
  for (const t of group) {
    const found = locate(tree, id, t, t.items, depth + 1);
    if (found) return found;
  }
  return null;
}
const levels = (t) => 1 + Math.max(0, ...t.items.map(levels));

/** Put an item, and what's under it, under the one above it. Not the first of its group, nor if that's too deep. */
function canMoveIn(spot) { return !!spot && spot.at > 0 && spot.depth + levels(spot.group[spot.at]) <= MAX_DEPTH; }
export const canIndent = (items, id) => canMoveIn(locate(itemTree(items), id));
export function indentItem(items, id) {
  const tree = itemTree(items);
  const spot = locate(tree, id);
  if (!canMoveIn(spot)) return items;
  const [item] = spot.group.splice(spot.at, 1);
  spot.group[spot.at - 1].items.push(item);
  return settle(flatten(tree));
}
/** Take an item out from under another: it goes right after it. */
export function outdentItem(items, id) {
  const tree = itemTree(items);
  const spot = locate(tree, id);
  if (!spot?.holder) return items;
  const [item] = spot.group.splice(spot.at, 1);
  const out = locate(tree, spot.holder.id);
  out.group.splice(out.at + 1, 0, item);
  return settle(flatten(tree));
}

/** The items that count, checked or not: the ones that show, but not one that holds others, which is only a heading for them. */
export function countedItems(items) {
  const showing = visibleItems(items);
  const holders = new Set(showing.map((i) => i.parent).filter(Boolean));
  return showing.filter((i) => !holders.has(i.id));
}
export const openItems = (items) => countedItems(items).filter((i) => !i.done);
export const doneItems = (items) => countedItems(items).filter((i) => i.done);
