import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskStore } from '../../frontend/store.js';

test('kanban opens by default and the chosen view is remembered', () => {
  const saved = new Map();
  globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  const user = { id: 'user' };
  const store = new TaskStore({}, user);
  assert.equal(store.view, 'board');
  store.view = 'list';
  store.persist();
  assert.equal(new TaskStore({}, user).view, 'list');
});
