// Checklists: lists you keep and reuse (groceries, packing). Checking an item off never removes it.
// A checklist is { id, name, items: [{ id, title, done, qty?, parent? }], labelId, sortKey, createdAt }.
// It's in one place: under a label (Cabin Trip Packing), or in My lists (labelId null). Adding a list to a
// label copies it, so each copy can be changed without touching the others.
// An item can hold others, and those can too, MAX_DEPTH levels in all (Clothes > Cold weather > gloves):
// `parent` is the id of the item it's under. An item that holds others is checked exactly when all of them are.
// `qty` is how many (socks ×5); an item without one has none set.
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
  const check = (t) => {
    const under = t.items.map(check);
    return under.length ? { ...t, items: under, done: under.every((i) => i.done) } : t;
  };
  return flatten(itemTree(list).map(check));
}

export function normalizeItems(list) {
  if (!Array.isArray(list)) return [];
  return settle(list
    .map((i) => ({ id: String(i?.id || newId()), title: tidy(i?.title, MAX_ITEM), done: !!i?.done, ...(cleanQty(i?.qty) ? { qty: cleanQty(i.qty) } : {}), ...(i?.parent ? { parent: String(i.parent) } : {}) }))
    .filter((i) => i.title)
    .slice(0, MAX_ITEMS));
}

export const bySortKey = (a, b) => a.sortKey - b.sortKey || String(a.createdAt).localeCompare(String(b.createdAt));

/** The label a list is under. One whose label is gone counts as being in My lists, so it's never lost. */
export const placeOf = (list, labels) => (labels.some((l) => l.id === list.labelId) ? list.labelId : null);

/** A list's items for a copy of it: new ids (the copy is its own list) and nothing checked. */
export function copyItems(items) {
  const ids = new Map(items.map((i) => [i.id, newId()]));
  return items.map((i) => ({ ...i, id: ids.get(i.id), done: false, ...(i.parent ? { parent: ids.get(i.parent) } : {}) }));
}

/**
 * What can be added to a label: every list with something on it, and every item that holds others
 * (Clothes, on an older Packing list), which comes along as a list of its own.
 * @returns {{ key, name, items, listId, within }[]}  within: the name of the list it's an item on, or null
 */
export function listSources(lists) {
  return lists.filter((l) => l.items.length).flatMap((l) => [
    { key: l.id, name: l.name, items: l.items, listId: l.id, within: null },
    ...l.items.map((t) => ({ t, under: itemsUnder(l.items, t.id) })).filter((x) => x.under.length).map(({ t, under }) => ({
      key: `${l.id}/${t.id}`, name: tidy(t.title, MAX_NAME), items: settle(under), listId: l.id, within: l.name,
    })),
  ]);
}

/** Where a new checklist goes: after the others. */
export const nextSortKey = (lists) => lists.reduce((max, l) => Math.max(max, l.sortKey), 0) + 1000;

/**
 * Add an item at the end of the list, or of the ones under `parent`. One that's already there isn't
 * added twice: if it was checked, it's unchecked, which is how last week's milk goes back on the
 * grocery list. Adding to the list looks under every item too; adding under one looks only there.
 * With a quantity, or typed as "Socks x5", it's added with that, or the one already there is changed to it.
 * @returns {{ items, result: 'added' | 'unchecked' | 'already' | 'full' | 'empty', item? }}
 */
export function addItem(items, title, parent = null, count = null) {
  const typed = splitQty(tidy(title, MAX_ITEM));
  const t = typed.title;
  const qty = cleanQty(count) ?? typed.qty;
  if (!t) return { items, result: 'empty' };
  const same = items.filter((i) => sameTitle(i.title, t) && (!parent || i.parent === parent));
  const old = same.find((i) => !i.done) || same[0];
  if (old) {
    const list = qty ? editItem(items, old.id, { qty }) : items;
    const next = old.done ? setItemDone(list, old.id, false) : list;
    return { items: next, result: old.done ? 'unchecked' : 'already', item: next.find((i) => i.id === old.id) };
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
/** The ids that checking or unchecking `id` changes: itself and everything under it. */
export const idsWith = (items, id) => [id, ...itemsUnder(items, id).map((i) => i.id)];
export const setItemDone = (items, id, done) => setItemsDone(items, idsWith(items, id), done);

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

/** The items that count, checked or not: one that holds others is a heading for them, not one more thing to do. */
export function countedItems(items) {
  const holders = new Set(items.map((i) => i.parent).filter(Boolean));
  return items.filter((i) => !holders.has(i.id));
}
export const openItems = (items) => countedItems(items).filter((i) => !i.done);
export const doneItems = (items) => countedItems(items).filter((i) => i.done);
