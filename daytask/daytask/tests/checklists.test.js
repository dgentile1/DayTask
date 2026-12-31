import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeItems, addItem, setItemDone, setItemsDone, renameItem, removeItem, restoreItems, arrangeItems,
  placeOf, copyItems, listSources, itemTree, canIndent, indentItem, outdentItem, openItems, doneItems, cleanName, nextSortKey, bySortKey, MAX_ITEMS, MAX_ITEM, MAX_NAME,
} from '../web/js/core/checklists.js';
import { enqueue, applyTableOutbox } from '../web/js/core/outbox.js';
import { normalizeSettings } from '../web/js/core/schedule.js';

const items = (...names) => names.map((n) => ({ id: n.replace('*', ''), title: n.replace('*', ''), done: n.startsWith('*') }));
const show = (list) => list.map((i) => (i.done ? '*' : '') + i.title);

test('checking an item keeps it, and unchecking puts it back where it was', () => {
  const list = setItemDone(items('milk', 'eggs', 'bread'), 'milk', true);
  assert.deepEqual(show(list), ['*milk', 'eggs', 'bread']);
  assert.deepEqual(show(openItems(list)), ['eggs', 'bread']);
  assert.deepEqual(show(doneItems(list)), ['*milk']);
  assert.deepEqual(show(openItems(setItemDone(list, 'milk', false))), ['milk', 'eggs', 'bread']);
});

test('adding: new ones go last, a checked one is unchecked instead of added twice', () => {
  const list = items('*Milk', 'eggs');
  let r = addItem(list, '  olive   oil ');
  assert.equal(r.result, 'added');
  assert.deepEqual(show(r.items), ['*Milk', 'eggs', 'olive oil']);
  r = addItem(list, 'milk');
  assert.equal(r.result, 'unchecked');
  assert.deepEqual(show(r.items), ['Milk', 'eggs']);
  r = addItem(list, 'EGGS');
  assert.equal(r.result, 'already');
  assert.equal(r.items, list);
  assert.equal(addItem(list, '   ').result, 'empty');
  assert.equal(addItem(items('*milk', 'Milk '.trim()), 'milk').result, 'already', 'one checked and one not: it is on the list');
});

test('a list stops at its limit, but what is on it can still be unchecked', () => {
  const full = Array.from({ length: MAX_ITEMS }, (_, i) => ({ id: `i${i}`, title: `Item ${i}`, done: true }));
  assert.equal(addItem(full, 'one more').result, 'full');
  assert.equal(addItem(full, 'item 3').result, 'unchecked');
});

test('Uncheck all, and Undo only re-checks the ones it unchecked', () => {
  const list = items('*socks', 'shirts', '*charger');
  const ids = doneItems(list).map((i) => i.id);
  const cleared = setItemsDone(list, ids, false);
  assert.deepEqual(show(cleared), ['socks', 'shirts', 'charger']);
  const later = addItem(cleared, 'hat').items; // added before pressing Undo
  assert.deepEqual(show(setItemsDone(later, ids, true)), ['*socks', 'shirts', '*charger', 'hat']);
});

test('rename, remove, undo a removal, reorder', () => {
  const list = items('a', '*b', 'c');
  assert.deepEqual(show(renameItem(list, 'b', ' bee ')), ['a', '*bee', 'c']);
  assert.equal(renameItem(list, 'b', '  '), list);
  const { items: gone, removed } = removeItem(list, 'b');
  assert.deepEqual(show(gone), ['a', 'c']);
  assert.deepEqual(show(restoreItems(gone, removed)), ['a', '*b', 'c']);
  assert.deepEqual(show(restoreItems([], removed)), ['*b']);
  assert.deepEqual(show(restoreItems(list, removed)), ['a', '*b', 'c'], 'already back: not added twice');
  const at = (...ids) => ids.map((id) => ({ id, parent: null }));
  assert.deepEqual(show(arrangeItems(list, at('c', 'a', 'b'))), ['c', 'a', '*b']);
  assert.deepEqual(show(arrangeItems(items('a', 'new', 'b', 'new2'), at('b', 'a'))), ['b', 'a', 'new', 'new2']);
});

test('stored items are tidied', () => {
  assert.deepEqual(normalizeItems(null), []);
  const list = normalizeItems([{ id: 1, title: ' a  b ', done: 1, extra: true }, { title: '' }, null, { title: 'x'.repeat(MAX_ITEM + 50) }]);
  assert.deepEqual(list[0], { id: '1', title: 'a b', done: true });
  assert.equal(list.length, 2);
  assert.equal(list[1].title.length, MAX_ITEM);
  assert.ok(list[1].id);
  assert.equal(cleanName(`  Packing\n list ${'x'.repeat(200)}`).length, MAX_NAME);
});

// 'Clothes: socks, *shirts' is an item with two under it.
const nested = (...rows) => normalizeItems(rows.flatMap((r) => {
  const [holder, under] = r.split(': ');
  const [top] = items(holder);
  return [top, ...(under ? items(...under.split(', ')).map((i) => ({ ...i, parent: top.id })) : [])];
}));
const showTree = (list) => itemTree(list).map((t) => show([t])[0] + (t.items.length ? `: ${show(t.items).join(', ')}` : ''));

test('items under an item: it is checked when all of them are, and checking it checks them', () => {
  let list = nested('Clothes: socks, *shirts', 'Passport');
  assert.deepEqual(showTree(list), ['Clothes: socks, *shirts', 'Passport']);
  list = setItemDone(list, 'socks', true);
  assert.deepEqual(showTree(list), ['*Clothes: *socks, *shirts', 'Passport']);
  assert.deepEqual(showTree(setItemDone(list, 'shirts', false)), ['Clothes: *socks, shirts', 'Passport']);
  assert.deepEqual(showTree(setItemDone(list, 'Clothes', false)), ['Clothes: socks, shirts', 'Passport']);
  assert.deepEqual(showTree(setItemDone(nested('Clothes: socks, *shirts'), 'Clothes', true)), ['*Clothes: *socks, *shirts']);
});

test('an item that holds others is not counted itself', () => {
  const list = nested('Clothes: socks, *shirts', '*Passport');
  assert.deepEqual(show(openItems(list)), ['socks']);
  assert.deepEqual(show(doneItems(list)), ['*shirts', '*Passport']);
});

test('adding under an item', () => {
  let r = addItem(nested('*Clothes', 'Passport'), 'socks', 'Clothes');
  assert.equal(r.result, 'added');
  assert.deepEqual(showTree(r.items), ['Clothes: socks', 'Passport'], 'something new under it: no longer checked');
  const list = nested('Clothes: *socks', 'Bag: charger');
  assert.equal(addItem(list, 'Socks', 'Clothes').result, 'unchecked');
  assert.equal(addItem(list, 'charger', 'Clothes').result, 'added', 'the same thing can be under two items');
  r = addItem(list, 'socks');
  assert.equal(r.result, 'unchecked', 'adding to the list finds it under an item');
  assert.deepEqual(showTree(r.items), ['Clothes: socks', 'Bag: charger']);
});

test('moving items under others and back out, one level deep', () => {
  const list = nested('Clothes', 'socks', 'Bag: charger', 'hat');
  assert.deepEqual(showTree(indentItem(list, 'socks')), ['Clothes: socks', 'Bag: charger', 'hat']);
  assert.deepEqual(showTree(indentItem(list, 'hat')), ['Clothes', 'socks', 'Bag: charger, hat']);
  assert.equal(canIndent(list, 'Clothes'), false, 'nothing above it');
  assert.equal(canIndent(list, 'Bag'), false, 'it holds others');
  assert.equal(canIndent(list, 'charger'), false, 'already under one');
  assert.equal(indentItem(list, 'Bag'), list);
  assert.deepEqual(showTree(outdentItem(nested('Clothes: socks, shirts', 'hat'), 'socks')), ['Clothes: shirts', 'socks', 'hat']);
  assert.deepEqual(showTree(arrangeItems(list, [{ id: 'Bag' }, { id: 'hat', parent: 'Bag' }, { id: 'charger' }, { id: 'Clothes' }])),
    ['Bag: hat', 'charger', 'Clothes', 'socks']);
});

test('deleting an item takes the ones under it, and Undo brings them all back', () => {
  const list = nested('hat', 'Clothes: socks, *shirts', 'Passport');
  const { items: left, removed } = removeItem(list, 'Clothes');
  assert.deepEqual(showTree(left), ['hat', 'Passport']);
  assert.deepEqual(restoreItems(left, removed), list);
  const one = removeItem(list, 'socks');
  assert.deepEqual(showTree(one.items), ['hat', '*Clothes: *shirts', 'Passport']);
  assert.deepEqual(restoreItems(one.items, one.removed), list);
});

test('items under one that is missing, or under one that is itself under another, are kept', () => {
  const list = normalizeItems([{ id: 'a', title: 'a', parent: 'gone' }, { id: 'b', title: 'b', parent: 'b' }, { id: 'c', title: 'c' },
    { id: 'd', title: 'd', parent: 'c' }, { id: 'e', title: 'e', parent: 'd' }]);
  assert.deepEqual(showTree(list), ['a', 'b', 'c: d', 'e']);
});

test('a copy is its own list: same items and nesting, new ids, nothing checked, the original untouched', () => {
  const list = nested('Clothes: socks, *shirts', '*Passport');
  const before = structuredClone(list);
  const copy = copyItems(list);
  assert.deepEqual(showTree(copy), ['Clothes: socks, shirts', 'Passport']);
  assert.ok(copy.every((i) => !list.some((x) => x.id === i.id)));
  const changed = addItem(removeItem(copy, copy[1].id).items, 'swimsuit', copy[0].id).items;
  assert.deepEqual(showTree(changed), ['Clothes: shirts, swimsuit', 'Passport']);
  assert.deepEqual(list, before);
});

test('what can be added to a label: lists, and items that hold others', () => {
  const lists = [{ id: 'p', name: 'Packing', items: nested('Clothes: socks, *shirts', 'Passport') }, { id: 'e', name: 'Empty', items: [] }, { id: 'g', name: 'Gear', items: items('lantern') }];
  const found = listSources(lists);
  assert.deepEqual(found.map((s) => [s.name, s.within, s.listId]), [['Packing', null, 'p'], ['Clothes', 'Packing', 'p'], ['Gear', null, 'g']]);
  assert.deepEqual(showTree(copyItems(found[1].items)), ['socks', 'shirts'], 'on their own, not under Clothes any more');
  assert.equal(new Set(found.map((s) => s.key)).size, 3);
});

test('a list is under its label, or in My lists when that label is gone', () => {
  const { checklistLabels: labels } = normalizeSettings({ checklistLabels: [{ id: 'cabin', name: ' Cabin  Trip ' }, { id: 'x', name: 'cabin trip' }, { id: 'y', name: '' }] });
  assert.deepEqual(labels, [{ id: 'cabin', name: 'Cabin Trip' }]);
  assert.equal(placeOf({ labelId: 'cabin' }, labels), 'cabin');
  assert.equal(placeOf({ labelId: 'deleted' }, labels), null);
  assert.equal(placeOf({}, labels), null, 'saved before there were labels');
});

test('a new checklist goes after the others', () => {
  assert.equal(nextSortKey([]), 1000);
  const lists = [{ id: 'b', sortKey: 2500, createdAt: '2' }, { id: 'c', sortKey: 1000, createdAt: '3' }, { id: 'a', sortKey: 1000, createdAt: '1' }];
  assert.equal(nextSortKey(lists), 3500);
  assert.deepEqual([...lists].sort(bySortKey).map((l) => l.id), ['a', 'c', 'b']);
});

test('offline changes to checklists fold together and never touch tasks', () => {
  const table = 'checklists';
  const row = { id: 'l1', name: 'Packing', items: [] };
  let q = enqueue([], { kind: 'insert', table, taskId: 'l1', row });
  q = enqueue(q, { kind: 'update', taskId: 'l1', patch: { title: 'a task with the same id' } });
  q = enqueue(q, { kind: 'update', table, taskId: 'l1', patch: { items: items('socks') } });
  assert.equal(q.length, 2);
  assert.deepEqual(applyTableOutbox([], q, table), [{ ...row, items: items('socks') }]);
  q = enqueue(q, { kind: 'delete', table, taskId: 'l1' });
  assert.deepEqual(q.map((o) => o.table || 'tasks'), ['tasks'], 'never sent: nothing to delete on the server');
});
