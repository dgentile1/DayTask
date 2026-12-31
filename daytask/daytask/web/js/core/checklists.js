// Checklists: lists you keep and reuse (groceries, packing). Checking an item off never removes it.
// A checklist is { id, name, items: [{ id, title, done }], sortKey, createdAt }.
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

export function normalizeItems(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((i) => ({ id: String(i?.id || newId()), title: tidy(i?.title, MAX_ITEM), done: !!i?.done }))
    .filter((i) => i.title)
    .slice(0, MAX_ITEMS);
}

export const bySortKey = (a, b) => a.sortKey - b.sortKey || String(a.createdAt).localeCompare(String(b.createdAt));

/** Where a new checklist goes: after the others. */
export const nextSortKey = (lists) => lists.reduce((max, l) => Math.max(max, l.sortKey), 0) + 1000;

/**
 * Add an item at the end. One that's already there isn't added twice: if it was checked, it's
 * unchecked, which is how last week's milk goes back on the grocery list.
 * @returns {{ items, result: 'added' | 'unchecked' | 'already' | 'full' | 'empty', item? }}
 */
export function addItem(items, title) {
  const t = tidy(title, MAX_ITEM);
  if (!t) return { items, result: 'empty' };
  const same = items.filter((i) => sameTitle(i.title, t));
  const open = same.find((i) => !i.done);
  if (open) return { items, result: 'already', item: open };
  if (same.length) return { items: setItemDone(items, same[0].id, false), result: 'unchecked', item: same[0] };
  if (items.length >= MAX_ITEMS) return { items, result: 'full' };
  const item = { id: newId(), title: t, done: false };
  return { items: [...items, item], result: 'added', item };
}

export const setItemDone = (items, id, done) => items.map((i) => (i.id === id ? { ...i, done: !!done } : i));

/** Check or uncheck several at once: Uncheck all, and its Undo. */
export function setItemsDone(items, ids, done) {
  const set = new Set(ids);
  return items.map((i) => (set.has(i.id) ? { ...i, done: !!done } : i));
}

/** A blank name leaves the item as it was. */
export function renameItem(items, id, title) {
  const t = tidy(title, MAX_ITEM);
  return t ? items.map((i) => (i.id === id ? { ...i, title: t } : i)) : items;
}

export const removeItem = (items, id) => items.filter((i) => i.id !== id);

/** Undo a removal: back in its old place, unless it's there already. */
export function restoreItem(items, item, at) {
  if (items.some((i) => i.id === item.id)) return items;
  const next = [...items];
  next.splice(Math.min(Math.max(at, 0), next.length), 0, item);
  return next;
}

/** Put items in the order of `ids`. Any not named (added on another device meanwhile) go last. */
export function reorderItems(items, ids) {
  const rank = new Map(ids.map((id, i) => [id, i]));
  return [...items].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || 0);
}

export const openItems = (items) => items.filter((i) => !i.done);
export const doneItems = (items) => items.filter((i) => i.done);
