// Checklists: lists you keep and reuse (groceries, packing). Checking an item off never removes it.
// A checklist is { id, name, items: [{ id, title, done, parent? }], labelId, sortKey, createdAt }.
// It's in one place: under a label (Cabin Trip Packing), or in My lists (labelId null). Adding a list to a
// label copies it, so each copy can be changed without touching the others.
// An item can hold others, one level deep: `parent` is the id of the item they're under (Clothes: socks,
// shirts). An item that holds others is checked exactly when all of them are.
// `items` stays in your own order whether or not they're checked; the page shows the checked ones in a
// group below, so unchecking puts an item back where it was. Every helper returns a new array.

export const MAX_NAME = 80;
export const MAX_ITEM = 200;
export const MAX_ITEMS = 500;

const newId = () =>
  (globalThis.crypto?.randomUUID?.() ?? `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
const tidy = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
const sameTitle = (a, b) => a.toLowerCase() === b.toLowerCase();

export const cleanName = (v) => tidy(v, MAX_NAME);

/** The items as a tree: top-level ones in order, each with `items` (the ones under it, in order). */
export function itemTree(items) {
  const top = items.filter((i) => !i.parent).map((i) => ({ ...i, items: [] }));
  const byId = new Map(top.map((i) => [i.id, i]));
  for (const i of items) if (i.parent) byId.get(i.parent)?.items.push(i);
  return top;
}
const flatten = (tree) => tree.flatMap(({ items, ...i }) => [i, ...items]);

/** Keep the rules above true: nothing under a missing or nested item, and a holder's check follows its items. */
function settle(items) {
  const top = new Set(items.filter((i) => !i.parent).map((i) => i.id));
  const list = items.map((i) => {
    if (!i.parent || top.has(i.parent)) return i;
    const { parent, ...rest } = i;
    return rest;
  });
  return flatten(itemTree(list).map((t) => (t.items.length ? { ...t, done: t.items.every((i) => i.done) } : t)));
}

export function normalizeItems(list) {
  if (!Array.isArray(list)) return [];
  return settle(list
    .map((i) => ({ id: String(i?.id || newId()), title: tidy(i?.title, MAX_ITEM), done: !!i?.done, ...(i?.parent ? { parent: String(i.parent) } : {}) }))
    .filter((i) => i.title)
    .slice(0, MAX_ITEMS));
}

export const bySortKey = (a, b) => a.sortKey - b.sortKey || String(a.createdAt).localeCompare(String(b.createdAt));

/** The label a list is under. One whose label is gone counts as being in My lists, so it's never lost. */
export const placeOf = (list, labels) => (labels.some((l) => l.id === list.labelId) ? list.labelId : null);

/** A list's items for a copy of it: new ids (the copy is its own list) and nothing checked. */
export function copyItems(items) {
  const ids = new Map(items.map((i) => [i.id, newId()]));
  return items.map(({ id, title, parent }) => ({ id: ids.get(id), title, done: false, ...(parent ? { parent: ids.get(parent) } : {}) }));
}

/**
 * What can be added to a label: every list with something on it, and every item that holds others
 * (Clothes, on an older Packing list), which comes along as a list of its own.
 * @returns {{ key, name, items, listId, within }[]}  within: the name of the list it's an item on, or null
 */
export function listSources(lists) {
  return lists.filter((l) => l.items.length).flatMap((l) => [
    { key: l.id, name: l.name, items: l.items, listId: l.id, within: null },
    ...itemTree(l.items).filter((t) => t.items.length).map((t) => ({
      key: `${l.id}/${t.id}`, name: tidy(t.title, MAX_NAME), items: t.items.map(({ parent, ...i }) => i), listId: l.id, within: l.name,
    })),
  ]);
}

/** Where a new checklist goes: after the others. */
export const nextSortKey = (lists) => lists.reduce((max, l) => Math.max(max, l.sortKey), 0) + 1000;

/**
 * Add an item at the end of the list, or of the ones under `parent`. One that's already there isn't
 * added twice: if it was checked, it's unchecked, which is how last week's milk goes back on the
 * grocery list. Adding to the list looks under every item too; adding under one looks only there.
 * @returns {{ items, result: 'added' | 'unchecked' | 'already' | 'full' | 'empty', item? }}
 */
export function addItem(items, title, parent = null) {
  const t = tidy(title, MAX_ITEM);
  if (!t) return { items, result: 'empty' };
  const same = items.filter((i) => sameTitle(i.title, t) && (!parent || i.parent === parent));
  const open = same.find((i) => !i.done);
  if (open) return { items, result: 'already', item: open };
  if (same.length) return { items: setItemDone(items, same[0].id, false), result: 'unchecked', item: same[0] };
  if (items.length >= MAX_ITEMS) return { items, result: 'full' };
  const item = { id: newId(), title: t, done: false, ...(parent ? { parent } : {}) };
  return { items: settle([...items, item]), result: 'added', item };
}

/** The ids that checking or unchecking `id` changes: itself and, if it holds others, those. */
export const idsWith = (items, id) => items.filter((i) => i.id === id || i.parent === id).map((i) => i.id);
export const setItemDone = (items, id, done) => setItemsDone(items, idsWith(items, id), done);

/** Check or uncheck several at once: Uncheck all, and its Undo. */
export function setItemsDone(items, ids, done) {
  const set = new Set(ids);
  return settle(items.map((i) => (set.has(i.id) ? { ...i, done: !!done } : i)));
}

/** A blank name leaves the item as it was. */
export function renameItem(items, id, title) {
  const t = tidy(title, MAX_ITEM);
  return t ? items.map((i) => (i.id === id ? { ...i, title: t } : i)) : items;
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

/** Put a top-level item under the one above it. Not the first one, nor one that holds others (one level only). */
export function canIndent(items, id) {
  const tree = itemTree(items);
  const at = tree.findIndex((t) => t.id === id);
  return at > 0 && !tree[at].items.length;
}
export function indentItem(items, id) {
  if (!canIndent(items, id)) return items;
  const tree = itemTree(items);
  const at = tree.findIndex((t) => t.id === id);
  const [{ items: _none, ...item }] = tree.splice(at, 1);
  tree[at - 1].items.push({ ...item, parent: tree[at - 1].id });
  return settle(flatten(tree));
}
/** Take an item out from under another: it goes right after it. */
export function outdentItem(items, id) {
  const tree = itemTree(items);
  const at = tree.findIndex((t) => t.items.some((i) => i.id === id));
  if (at < 0) return items;
  const { parent, ...item } = tree[at].items.find((i) => i.id === id);
  tree[at].items = tree[at].items.filter((i) => i.id !== id);
  tree.splice(at + 1, 0, { ...item, items: [] });
  return settle(flatten(tree));
}

/** The items that count, checked or not: one that holds others is a heading for them, not one more thing to do. */
export function countedItems(items) {
  const holders = new Set(items.map((i) => i.parent).filter(Boolean));
  return items.filter((i) => !holders.has(i.id));
}
export const openItems = (items) => countedItems(items).filter((i) => !i.done);
export const doneItems = (items) => countedItems(items).filter((i) => i.done);
