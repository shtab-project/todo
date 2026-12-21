import test from 'node:test';
import assert from 'node:assert/strict';
import { doneCards } from '../../frontend/store.js';

test('done cards are ordered by completion, without changing the source or losing legacy tasks', () => {
  const legacy = { status: 'done', updated_at: '2026-12-29' };
  const closed = [2, 4, 1, 3].map(day => ({ status: 'done', completed_at: '2026-12-0' + day }));
  const tasks = [legacy, ...closed, { status: 'new' }];
  const ordered = [closed[1], closed[3], closed[0], closed[2], legacy];
  assert.deepEqual(doneCards(tasks, 'recent'), ordered.slice(0, 3));
  assert.deepEqual(doneCards(tasks, 'hidden'), []);
  assert.deepEqual(doneCards(tasks, 'all'), ordered);
  assert.equal(tasks[0], legacy);
  assert.equal(tasks.length, 6);
});
