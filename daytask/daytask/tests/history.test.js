import test from 'node:test';
import assert from 'node:assert/strict';
import { doneByDay } from '../web/js/core/history.js';

const done = (id, on, at = `${on}T12:00:00Z`) => ({ id, completedOn: on, completedAt: at });

test('groups by day, newest day and newest tick first', () => {
  const out = doneByDay([done('a', '2026-11-01'), done('b', '2026-11-02', '2026-11-02T09:00:00Z'), done('c', '2026-11-02')], []);
  assert.deepEqual(out.map((g) => [g.day, g.tasks.map((t) => t.id)]), [['2026-11-02', ['c', 'b']], ['2026-11-01', ['a']]]);
});

test('the live list wins: reopened tasks drop out, new ticks appear once', () => {
  const older = [done('a', '2026-11-01'), done('b', '2026-11-02')];
  const live = [{ id: 'a', completedAt: null, completedOn: null }, done('b', '2026-11-02'), done('c', '2026-11-02')];
  const out = doneByDay(older, live);
  assert.deepEqual(out.map((g) => g.day), ['2026-11-02']);
  assert.equal(out[0].tasks.length, 2);
});
