import test from 'node:test';
import assert from 'node:assert/strict';
import { isOverdue, deadlineParts, TaskStore } from '../../frontend/store.js';

const kit = { refusal: (message) => new Error(message) };

// Run with TZ=Europe/Moscow to verify UTC persistence and local-time editing.
test('exact deadline, date-only deadline and completed task', () => {
  const task = { due_date: '2026-11-17', due_at: '2026-11-17T15:00:00Z', status: 'new' };
  assert.equal(isOverdue(task, new Date('2026-11-17T14:59:59Z')), false);
  assert.equal(isOverdue(task, new Date('2026-11-17T15:00:00Z')), true);
  assert.equal(isOverdue({ ...task, status: 'done' }, new Date('2026-11-18T15:00:00Z')), false);
  assert.equal(isOverdue({ ...task, due_at: null }, new Date('2026-11-17T20:59:59Z')), false);
  assert.equal(isOverdue({ ...task, due_at: null }, new Date('2026-11-17T21:00:00Z')), true);
  assert.deepEqual(deadlineParts(task), { date: '2026-11-17', time: '18:00' });
});

test('save converts local time to UTC, retains time on status changes and clears it explicitly', async () => {
  const store = Object.create(TaskStore.prototype);
  store.kit = kit;
  store.user = { id: 'user' };
  store.tasks = [];
  store.commit = async ([task]) => { store.tasks = [task]; };
  const input = { title: 'Task', description: '', status: 'new', due_date: '2026-11-17', due_time: '18:00' };
  const created = await store.save(input);
  assert.equal(created.due_at, '2026-11-17T15:00:00.000Z');
  await store.changeStatus(created.id, 'done');
  assert.equal(store.tasks[0].due_at, created.due_at);
  await store.save({ ...input, due_time: '' }, created.id);
  assert.equal(store.tasks[0].due_at, null);
  await assert.rejects(() => store.save({ ...input, due_date: '' }), /укажи дату/);
  await assert.rejects(() => store.save({ ...input, due_time: '25:00' }), /Укажи время срока/);
});

test('recurrence modes round-trip and weekly rules need days', async () => {
  const { recurrenceMode, recurrenceFromMode, describeRecurrence } = await import('../../frontend/store.js');
  assert.equal(recurrenceMode(null), '');
  assert.equal(recurrenceMode(recurrenceFromMode('weekdays')), 'weekdays');
  assert.equal(recurrenceMode(recurrenceFromMode('daily')), 'daily');
  const tueFri = recurrenceFromMode('weekly', [4, 1]);
  assert.deepEqual(tueFri, { frequency: 'weekly', weekdays: [1, 4] });
  assert.equal(describeRecurrence(tueFri), 'Вт, Пт');
  const store = Object.create(TaskStore.prototype);
  store.kit = kit;
  store.user = { id: 'user' };
  store.tasks = [];
  store.commit = async ([task]) => { store.tasks = [task]; };
  const input = { title: 'Video', description: '', status: 'new', recurrence: tueFri };
  const created = await store.save(input);
  await store.changeStatus(created.id, 'in_progress');
  assert.deepEqual(store.tasks[0].recurrence, tueFri);
  await assert.rejects(() => store.save({ ...input, recurrence: { frequency: 'weekly', weekdays: [] } }), /дни повтора/);
});

test('planned day can be moved and cleared without creating or changing a deadline', async () => {
  const store = Object.create(TaskStore.prototype);
  store.kit = kit;
  store.user = { id: 'user' };
  store.tasks = [];
  store.commit = async ([task]) => { store.tasks = [task]; };
  const input = { title: 'Draft', description: '', status: 'new', planned_date: '2026-11-15' };
  const task = await store.save(input);
  assert.equal(isOverdue(task, new Date('2026-11-16T12:00:00Z')), false);
  assert.equal(task.due_date, null);
  const moved = await store.save({ ...input, planned_date: '2026-11-16', due_date: '2026-11-19' }, task.id);
  await store.changeStatus(task.id, 'in_progress');
  assert.equal(store.tasks[0].planned_date, '2026-11-16');
  const cleared = await store.save({ ...moved, planned_date: '' }, task.id);
  assert.equal(cleared.planned_date, null);
  assert.equal(cleared.due_date, '2026-11-19');
  await assert.rejects(() => store.save({ ...input, planned_date: '2026-02-31' }), /корректный день выполнения/);
});

test('an explicit time can use the planned day and a separate deadline takes precedence', async () => {
  const store = Object.create(TaskStore.prototype);
  store.kit = kit;
  store.user = { id: 'user' };
  store.tasks = [];
  store.commit = async ([task]) => { store.tasks = [task]; };
  const input = { title: 'Review', description: '', status: 'new', planned_date: '2026-12-12', due_time: '915' };
  const first = await store.save(input);
  assert.deepEqual(deadlineParts(first), { date: input.planned_date, time: '09:15' });
  const changed = await store.save({ ...input, due_date: '2026-12-14', due_time: '17:40' }, first.id);
  assert.deepEqual(deadlineParts(changed), { date: '2026-12-14', time: '17:40' });
  assert.equal(changed.planned_date, input.planned_date);
  await assert.rejects(() => store.save({ ...input, due_time: '2360' }), /Укажи время срока/);
  const cleared = await store.save({ ...input, due_time: '' }, first.id);
  assert.equal(cleared.due_at, null);
  assert.equal(cleared.due_date, null);
});
