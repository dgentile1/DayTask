import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchTerms, textMatches, matchTask, searchTasks, highlightParts } from '../web/js/core/search.js';

test('terms: folded words, nothing under two characters', () => {
  assert.deepEqual(searchTerms(''), []);
  assert.deepEqual(searchTerms(' a '), []);
  assert.deepEqual(searchTerms('In'), ['in']);
  assert.deepEqual(searchTerms('  Invoice, CLIENT invoice '), ['invoice', 'client']);
  assert.deepEqual(searchTerms('Café'), ['cafe']);
  assert.deepEqual(searchTerms("don't"), ['dont']);
});

test('every word typed starts a word in the text', () => {
  const t = 'Send invoice to client';
  assert.ok(textMatches(t, searchTerms('inv')));
  assert.ok(textMatches(t, searchTerms('inv cli')));
  assert.ok(textMatches(t, searchTerms('CLIENT send')));        // any order, any case
  assert.ok(!textMatches(t, searchTerms('voice')));              // not the middle of a word
  assert.ok(!textMatches(t, searchTerms('inv parts')));          // every word has to be there
  assert.ok(textMatches("Don't forget the café", searchTerms('dont cafe')));
  assert.ok(!textMatches(t, []));
});

test('a task matches on its name or status, or through a subtask', () => {
  const task = {
    id: 't1', title: 'Truck service', status: 'Waiting on parts',
    subtasks: [
      { id: 's1', title: 'Order brake pads', archived: false },
      { id: 's2', title: 'Book the bay', status: 'Blocked', archived: false },
      { id: 's3', title: 'Order wipers', archived: true },
    ],
  };
  assert.deepEqual(matchTask(task, searchTerms('truck')), { title: true, subs: [] });
  assert.deepEqual(matchTask(task, searchTerms('waiting')), { title: true, subs: [] });
  assert.deepEqual(matchTask(task, searchTerms('brake')), { title: false, subs: ['s1'] });
  assert.deepEqual(matchTask(task, searchTerms('order')), { title: false, subs: ['s1'] }); // archived s3 isn't searched
  assert.deepEqual(matchTask(task, searchTerms('blocked bay')), { title: false, subs: ['s2'] });
  assert.equal(matchTask(task, searchTerms('truck brake')), null); // not across the task and a subtask
  assert.equal(matchTask(task, searchTerms('xyz')), null);
  assert.equal(matchTask(task, []), null);
});

test('searchTasks keeps only the matches', () => {
  const tasks = [{ id: 'a', title: 'Call plumber' }, { id: 'b', title: 'Plan trip' }, { id: 'c', title: 'Email Pat' }];
  assert.deepEqual([...searchTasks(tasks, searchTerms('pl'))].map(([id]) => id), ['a', 'b']);
  assert.equal(searchTasks(tasks, []).size, 0);
});

test('highlighting marks the start of each matched word and keeps the text whole', () => {
  const join = (p) => p.map((x) => x.text).join('');
  const hits = (p) => p.filter((x) => x.hit).map((x) => x.text);
  const p = highlightParts('Send invoice to client', searchTerms('inv cl'));
  assert.equal(join(p), 'Send invoice to client');
  assert.deepEqual(hits(p), ['inv', 'cl']);
  assert.deepEqual(hits(highlightParts('Invoice the invoices', searchTerms('in invoice'))), ['Invoice', 'invoice']); // longest term wins
  const accents = highlightParts('Café run', searchTerms('cafe'));
  assert.deepEqual(hits(accents), ['Café']);
  assert.equal(join(accents), 'Café run');
  assert.deepEqual(hits(highlightParts("Don't wait", searchTerms('dont'))), ["Don't"]);
  assert.deepEqual(highlightParts('Plain', []), [{ text: 'Plain', hit: false }]);
  assert.deepEqual(highlightParts('', searchTerms('ab')), [{ text: '', hit: false }]);
});
