import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeItems, addItem, setItemDone, setItemsDone, editItem, itemsUnder, cleanQty, visibleItems, hideItem, showItem, showAll, putBack, shareItem, pathOf, typedName, findItems, similarLists, removeItem, restoreItems, arrangeItems,
  placeOf, copyItems, itemTree, canIndent, indentItem, outdentItem, openItems, doneItems, cleanName, nextSortKey, bySortKey, parsePasted, MAX_ITEMS, MAX_ITEM, MAX_NAME,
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

test('edit, remove, undo a removal, reorder', () => {
  const list = items('a', '*b', 'c');
  assert.deepEqual(show(editItem(list, 'b', { title: ' bee ' })), ['a', '*bee', 'c']);
  assert.equal(editItem(list, 'b', { title: '  ' }), list);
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

test('moving items under others and back out', () => {
  const list = nested('Clothes', 'socks', 'Bag: charger', 'hat');
  assert.deepEqual(showTree(indentItem(list, 'socks')), ['Clothes: socks', 'Bag: charger', 'hat']);
  assert.deepEqual(showTree(indentItem(list, 'hat')), ['Clothes', 'socks', 'Bag: charger, hat']);
  assert.equal(canIndent(list, 'Clothes'), false, 'nothing above it');
  assert.equal(canIndent(list, 'charger'), false, 'nothing above it in Bag');
  assert.equal(indentItem(list, 'charger'), list);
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

test('items under one that is missing, or under themselves, are kept', () => {
  const list = normalizeItems([{ id: 'a', title: 'a', parent: 'gone' }, { id: 'b', title: 'b', parent: 'b' }, { id: 'c', title: 'c' },
    { id: 'd', title: 'd', parent: 'c' }, { id: 'x', title: 'x', parent: 'y' }, { id: 'y', title: 'y', parent: 'x' }]);
  assert.deepEqual(showTree(list), ['a', 'b', 'c: d', 'x', 'y']);
});

// Written with two spaces a level, as they'd look on the page.
const deep = (...rows) => {
  const path = [];
  return normalizeItems(rows.map((r) => {
    const at = r.search(/\S/) / 2;
    const [i] = items(r.trim());
    path[at] = i.id;
    return { ...i, ...(at ? { parent: path[at - 1] } : {}) };
  }));
};
const showDeep = (tree, at = 0) => tree.flatMap((t) => ['  '.repeat(at) + (t.done ? '*' : '') + t.title, ...showDeep(t.items, at + 1)]);
const shown = (list) => showDeep(itemTree(list));

test('three levels: checks go all the way down and up, and only the innermost items count', () => {
  const list = deep('Clothes', '  Cold', '    gloves', '    hat', '  socks', 'Passport');
  assert.deepEqual(itemsUnder(list, 'Clothes').map((i) => i.id), ['Cold', 'gloves', 'hat', 'socks']);
  assert.deepEqual(show(openItems(list)), ['gloves', 'hat', 'socks', 'Passport']);
  const all = setItemDone(list, 'Clothes', true);
  assert.deepEqual(shown(all), ['*Clothes', '  *Cold', '    *gloves', '    *hat', '  *socks', 'Passport']);
  assert.deepEqual(shown(setItemDone(all, 'hat', false)), ['Clothes', '  Cold', '    *gloves', '    hat', '  *socks', 'Passport']);
  assert.deepEqual(shown(addItem(all, 'scarf', 'Cold').items).slice(0, 5), ['Clothes', '  Cold', '    *gloves', '    *hat', '    scarf']);
  const { items: left, removed } = removeItem(list, 'Cold');
  assert.deepEqual(shown(left), ['Clothes', '  socks', 'Passport']);
  assert.deepEqual(restoreItems(left, removed), list);
  const copy = copyItems(list);
  assert.deepEqual(shown(copy), shown(list));
});

test('three levels: moving in and out, and never a fourth', () => {
  const list = deep('Clothes', '  Cold', '    gloves', '  hat', 'Bag', '  charger');
  assert.deepEqual(shown(indentItem(list, 'hat')), ['Clothes', '  Cold', '    gloves', '    hat', 'Bag', '  charger']);
  assert.deepEqual(shown(indentItem(list, 'Bag')), ['Clothes', '  Cold', '    gloves', '  hat', '  Bag', '    charger']);
  assert.equal(canIndent(deep('a', 'b', '  c', '    d'), 'b'), false, 'd would be a fourth level');
  assert.deepEqual(shown(outdentItem(list, 'gloves')), ['Clothes', '  Cold', '  gloves', '  hat', 'Bag', '  charger']);
  assert.deepEqual(shown(outdentItem(list, 'Cold')), ['Clothes', '  hat', 'Cold', '  gloves', 'Bag', '  charger']);
  assert.deepEqual(shown(deep('a', '  b', '    c', '      d', '        e')), ['a', '  b', '    c', '    d', '    e'], 'too deep: as far in as it can go');
});

test('quantities: typed with the name, changed, cleared, and kept in copies', () => {
  let r = addItem([], 'Socks x5');
  assert.deepEqual([r.item.title, r.item.qty], ['Socks', 5]);
  r = addItem(r.items, 'socks ×3');
  assert.deepEqual([r.result, r.item.qty, r.items.length], ['already', 3, 1]);
  assert.equal(addItem(r.items, 'socks').item.qty, 3, 'no number: the old one stays');
  const again = addItem(setItemDone(r.items, r.item.id, true), 'socks x2');
  assert.deepEqual([again.result, again.item.qty, again.item.done], ['unchecked', 2, false]);
  for (const name of ['Board 2 x 4', 'x5', '7 x3', 'Socks x0', 'Chex5']) assert.deepEqual([addItem([], name).item.title, addItem([], name).item.qty], [name, undefined]);
  assert.equal(copyItems(r.items)[0].qty, 3);
  assert.equal(normalizeItems([{ title: 'a', qty: 4 }])[0].qty, 4);
  const id = r.item.id;
  assert.equal('qty' in editItem(r.items, id, { qty: '' })[0], false);
  assert.equal(editItem(r.items, id, { title: 'Socks', qty: '3' }), r.items, 'nothing changed: nothing to save');
  assert.deepEqual([0, 1, 'x', -2, null, 2.4, '12', 5000].map(cleanQty), [null, 1, null, null, null, 2, 12, 999]);
  assert.deepEqual([addItem([], 'Socks', null, '4').item.qty, addItem([], 'Socks x5', null, '4').item.qty, addItem([], 'Socks x5', null, '').item.qty], [4, 4, 5], 'the quantity box wins');
  assert.equal(addItem(r.items, 'socks', null, '1').item.qty, 1);
});

const seen = (list) => showDeep(itemTree(visibleItems(list)));

test('hiding: out of sight and out of the count, and back where it was', () => {
  const list = deep('Clothes', '  Cold', '    *gloves', '    hat', '  *socks', 'Passport');
  const one = hideItem(list, 'hat');
  assert.deepEqual(seen(one), ['*Clothes', '  *Cold', '    *gloves', '  *socks', 'Passport'], 'the rest under it are checked');
  assert.deepEqual(show(openItems(one)), ['Passport']);
  assert.deepEqual(show(doneItems(one)), ['*gloves', '*socks']);
  assert.deepEqual(showItem(one, 'hat'), list);
  const group = hideItem(list, 'Cold');
  assert.deepEqual(seen(group), ['*Clothes', '  *socks', 'Passport']);
  assert.ok(!group.find((i) => i.id === 'gloves').done, 'hidden things come back unchecked');
  assert.deepEqual(putBack(group, list), list, 'but Undo puts the check back');
  assert.deepEqual(seen(setItemDone(one, 'Clothes', false)), ['Clothes', '  Cold', '    gloves', '  socks', 'Passport']);
  assert.ok(!setItemDone(one, 'Clothes', true).find((i) => i.id === 'hat').done);
  assert.deepEqual(seen(showAll(hideItem(group, 'Passport'))), ['Clothes', '  Cold', '    gloves', '    hat', '  *socks', 'Passport']);
});

test('one that holds only hidden items works like one that holds none', () => {
  let list = hideItem(deep('Socks', '  wool'), 'wool');
  assert.deepEqual(show(openItems(list)), ['Socks']);
  list = setItemDone(list, 'Socks', true);
  assert.deepEqual(show(doneItems(list)), ['*Socks']);
  assert.deepEqual(seen(showItem(list, 'wool')), ['Socks', '  wool']);
});

test('showing something under a hidden item brings that back with only this under it', () => {
  const list = hideItem(deep('Clothes', '  Cold', '    gloves', '    hat', '  socks', 'Passport'), 'Clothes');
  assert.deepEqual(seen(list), ['Passport']);
  const some = showItem(list, 'gloves');
  assert.deepEqual(seen(some), ['Clothes', '  Cold', '    gloves', 'Passport']);
  assert.deepEqual(seen(showItem(some, 'socks')), ['Clothes', '  Cold', '    gloves', '  socks', 'Passport']);
  assert.deepEqual(seen(showItem(list, 'Cold')), ['Clothes', '  Cold', '    gloves', '    hat', 'Passport']);
  assert.deepEqual(seen(showItem(list, 'Clothes')), ['Clothes', '  Cold', '    gloves', '    hat', '  socks', 'Passport']);
});

test('adding something hidden shows it again', () => {
  const r = addItem(hideItem(deep('Clothes', '  socks', '  hat'), 'Clothes'), 'Socks x3');
  assert.deepEqual([r.result, r.item.qty, r.items.length], ['shown', 3, 3]);
  assert.deepEqual(seen(r.items), ['Clothes', '  socks']);
});

test('something new on one copy goes to the others hidden, in the same place', () => {
  const list = deep('Clothes', '  Cold', '    gloves', 'Passport');
  const r = addItem(list, 'scarf', 'Cold');
  const path = pathOf(r.items, r.item.id);
  assert.deepEqual(path, ['Clothes', 'Cold']);
  const other = shareItem(copyItems(list), path, 'scarf', true);
  assert.deepEqual(seen(other), shown(list), 'nothing new in sight');
  assert.deepEqual(shown(other), ['Clothes', '  Cold', '    gloves', '    scarf', 'Passport']);
  assert.equal(shareItem(other, path, 'Scarf', true), other, 'there already');
  assert.equal(shareItem(list, [], 'GLOVES', true), list, 'there already, under something');
  const bare = shareItem(items('Passport'), path, 'scarf', true); // that copy never had Clothes
  assert.deepEqual(seen(bare), ['Passport']);
  assert.deepEqual(seen(showItem(bare, bare[1].id)), ['Passport', 'Clothes', '  Cold', '    scarf']);
  // In All checklists it shows, unless it's there already or under something hidden there.
  assert.deepEqual(seen(shareItem(copyItems(list), path, 'scarf', false)), ['Clothes', '  Cold', '    gloves', '    scarf', 'Passport']);
  assert.deepEqual(seen(shareItem(items('Passport'), path, 'scarf', false)), ['Passport', 'Clothes', '  Cold', '    scarf']);
  assert.equal(shareItem(other, path, 'scarf', false), other, 'hidden there: stays hidden');
  const away = hideItem(list, 'Cold');
  assert.deepEqual(seen(shareItem(away, path, 'scarf', false)), seen(away));
  const full = Array.from({ length: MAX_ITEMS }, (_, i) => ({ id: `i${i}`, title: `Item ${i}`, done: false }));
  assert.equal(shareItem(full, [], 'one more', true), full);
});

test('hidden items are kept when stored, and a copy starts with everything showing', () => {
  const list = hideItem(deep('Clothes', '  socks'), 'socks');
  assert.deepEqual(normalizeItems(JSON.parse(JSON.stringify(list))), list);
  assert.deepEqual(seen(copyItems(list)), ['Clothes', '  socks']);
});

test('finding what is there while typing', () => {
  const list = items('Wool socks', 'Sock liners', 'Toothbrush', 'Sunglasses', 'Bus pass');
  const find = (t) => show(findItems(list, t));
  assert.deepEqual(find('so'), ['Wool socks', 'Sock liners']);
  assert.deepEqual(find('SOCKS'), ['Wool socks', 'Sock liners']);
  assert.deepEqual(find('toothbrushes'), ['Toothbrush']);
  assert.deepEqual(find('sock x'), ['Wool socks', 'Sock liners']);
  assert.deepEqual(find('sock x5'), ['Wool socks', 'Sock liners']);
  assert.deepEqual(find('  '), []);
  assert.equal(typedName('Board 2 x 4'), 'Board 2 x 4');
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

test('a list is under its label, or in All checklists when that label is gone', () => {
  const { checklistLabels: labels } = normalizeSettings({ checklistLabels: [{ id: 'cabin', name: ' Cabin  Trip ' }, { id: 'x', name: 'cabin trip' }, { id: 'y', name: '' }] });
  assert.deepEqual(labels, [{ id: 'cabin', name: 'Cabin Trip' }]);
  assert.equal(placeOf({ labelId: 'cabin' }, labels), 'cabin');
  assert.equal(placeOf({ labelId: 'deleted' }, labels), null);
  assert.equal(placeOf({}, labels), null, 'saved before there were labels');
});

test('lists that always show the quantity box: ids only, each once, none by default', () => {
  assert.deepEqual(normalizeSettings({}).checklistQtyAlways, []);
  assert.deepEqual(normalizeSettings({ checklistQtyAlways: 'a' }).checklistQtyAlways, []);
  assert.deepEqual(normalizeSettings({ checklistQtyAlways: ['a', 'b', 'a', '', null, 7] }).checklistQtyAlways, ['a', 'b']);
});

const KEEP = "Technology\n\n[ ] Cables\n\t[ ] MagSafe Charger: 2\n\t[ ] Lightning (10ft): -\n\t[ ] Shot Scope GPS-\n\t[ ] Micro USB: 1 \n\t[ ] USB-C to USB-C (3ft): -\n[ ] Electric Hand Warmers: \n[x] EZ-Pass\n[ ] Wireless Headphones\n\t[ ] Soundcore-\n\t[ ] Soundcore: Earbuds\n[ ] iPhone 5-\n[ ] Portable Fan \n";
const withQty = (r) => itemTree(r.items).map(function t(i) { return i.title + (i.qty ? ` x${i.qty}` : '') + (i.items.length ? `(${i.items.map(t).join(', ')})` : ''); });
test('a list pasted from Google Keep: its name, items under items, quantities, nothing checked', () => {
  const r = parsePasted(KEEP);
  assert.equal(r.name, 'Technology');
  assert.deepEqual(withQty(r), ['Cables(MagSafe Charger x2, Lightning (10ft), Shot Scope GPS, Micro USB x1, USB-C to USB-C (3ft))', 'Electric Hand Warmers', 'EZ-Pass',
    'Wireless Headphones(Soundcore, Soundcore: Earbuds)', 'iPhone 5', 'Portable Fan']);
  assert.equal(doneItems(r.items).length, 0);
  assert.deepEqual(withQty(parsePasted(KEEP.replace(/\n/g, '\r\n'))), withQty(r), 'copied on Windows');
});

test('pasting other kinds of lists', () => {
  const of = (text) => { const r = parsePasted(text); return [r.name, ...withQty(r)]; };
  assert.deepEqual(of('Milk\nEggs x12\n\nBread'), ['', 'Milk', 'Eggs x12', 'Bread'], 'no name on it');
  assert.deepEqual(of('\nFood\n\nMilk'), ['Food', 'Milk']);
  assert.deepEqual(of('- Milk\n- [ ] Eggs\n• Bread\n☑ Jam'), ['', 'Milk', 'Eggs', 'Bread', 'Jam']);
  assert.deepEqual(of('[ ] Alarm 7:30\n[ ] iPhone 5: 2\n[ ] Hats: 0\n[ ] Gloves: x3\n[ ] -'), ['', 'Alarm 7:30', 'iPhone 5 x2', 'Hats', 'Gloves x3']);
  assert.deepEqual(of('[ ] a\n  [ ] b\n    [ ] c\n      [ ] d\n  [ ] e\n[ ] f'), ['', 'a(b(c, d), e)', 'f'], 'three levels at most');
  assert.deepEqual(of('[ ] a\n\t[ ] Tape\n[ ] tape\n[ ] A\n\t[ ] tape: 2\n\t[ ] pen'), ['', 'a(Tape x2, pen)', 'tape'], 'the same one twice in the same place is added once');
  for (const nothing of ['', ' \n\n', null]) assert.deepEqual(parsePasted(nothing), { name: '', items: [], left: 0 });
  const many = parsePasted(Array.from({ length: MAX_ITEMS + 3 }, (_, i) => `[ ] item ${i}a`).join('\n'));
  assert.deepEqual([many.items.length, many.left], [MAX_ITEMS, 3]);
});

test('naming a new checklist finds the ones like it, the same name first', () => {
  const lists = ['Beach Clothes', 'Technology', 'Clothes', 'Car', 'Camera Gear', 'Food'].map((name) => ({ name }));
  const find = (t) => similarLists(lists, t).map((l) => l.name);
  assert.deepEqual(find('clothes'), ['Clothes', 'Beach Clothes']);
  assert.deepEqual(find('te'), ['Technology'], 'from the first letters');
  assert.deepEqual(find('Technologies'), ['Technology']);
  assert.deepEqual(find('Winter clothing'), ['Beach Clothes', 'Clothes']);
  assert.deepEqual(find('foods'), ['Food']);
  assert.deepEqual(find('Camp'), []);
  assert.deepEqual([find('  '), find('Games')], [[], []]);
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
