import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeItems, addItem, setItemDone, setItemsDone, renameItem, removeItem, restoreItem, reorderItems,
  openItems, doneItems, cleanName, nextSortKey, bySortKey, MAX_ITEMS, MAX_ITEM, MAX_NAME,
} from '../web/js/core/checklists.js';
import { enqueue, applyTableOutbox } from '../web/js/core/outbox.js';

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
  const gone = removeItem(list, 'b');
  assert.deepEqual(show(gone), ['a', 'c']);
  assert.deepEqual(show(restoreItem(gone, list[1], 1)), ['a', '*b', 'c']);
  assert.deepEqual(show(restoreItem([], list[1], 1)), ['*b']);
  assert.equal(restoreItem(list, list[1], 0), list);
  assert.deepEqual(show(reorderItems(list, ['c', 'a', 'b'])), ['c', 'a', '*b']);
  assert.deepEqual(show(reorderItems(items('a', 'new', 'b', 'new2'), ['b', 'a'])), ['b', 'a', 'new', 'new2']);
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
