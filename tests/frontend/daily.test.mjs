import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyPlan } from '../../frontend/daily-plan.js';

test('daily progress only includes planned tasks and each task appears once', () => {
  const today = '2026-12-12';
  const now = new Date(today + 'T12:00:00');
  const tasks = [
    { planned_date: today, due_date: '2026-12-10', status: 'new' },
    { planned_date: today, status: 'done', completed_at: now.toISOString() },
    { planned_date: '2026-12-11', due_date: today },
    { planned_date: '2026-12-15', due_date: today },
    { planned_date: '2026-12-13' },
    { status: 'done', completed_at: now.toISOString() },
    { status: 'done' },
    { planned_date: '2027-01-08' },
    { status: 'done', completed_at: new Date('2026-12-11T23:59:59').toISOString() },
  ];
  const { groups, done, total } = dailyPlan(tasks, now);
  assert.equal(done, 1);
  assert.equal(total, 2);
  const rows = [...groups.values()].flat();
  assert.equal(rows.length, 6);
  assert.deepEqual(new Set(rows.map(row => row.task)), new Set(tasks.slice(0, 6)));
  assert.equal(rows[0].overdue, true);
});

test('new undated tasks are visible on their local creation day without changing plan totals', () => {
  const now = new Date('2026-12-12T12:00:00');
  const created_at = new Date('2026-12-12T00:01:00').toISOString();
  const task = { status: 'new', created_at };
  const { groups, total } = dailyPlan([
    task, { ...task, created_at: new Date('2026-12-11T23:59:00').toISOString() },
    { ...task, status: 'done' }, { ...task, due_date: '2026-12-25' },
  ], now);
  assert.equal(total, 0);
  assert.deepEqual([...groups.values()].flat().map(row => row.task), [task]);
});
