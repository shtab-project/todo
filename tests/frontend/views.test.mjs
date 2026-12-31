import test from 'node:test';
import assert from 'node:assert/strict';
import { dayLabel, inTab, sortRows, sortTasks, tabDay, taskDay } from '../../frontend/views.js';

const today = '2026-12-22';
const titles = (tasks) => tasks.map((task) => task.title);

test('the earliest of the planned day and the deadline places a task in one open tab', () => {
  const cases = [
    [{ planned_date: '2026-12-20' }, 'today'],
    [{ planned_date: today, due_date: '2026-12-30' }, 'today'],
    [{ planned_date: '2026-12-25', due_date: today }, 'today'],
    [{ due_date: '2026-12-23' }, 'upcoming'],
    [{}, 'someday'],
  ];
  for (const [task, expected] of cases) {
    const open = { ...task, status: 'new' };
    assert.deepEqual(['today', 'upcoming', 'someday'].filter((tab) => inTab(open, tab, today)), [expected]);
    assert.equal(inTab(open, 'all', today), true);
  }
  assert.equal(taskDay({ planned_date: '2026-12-25', due_date: today }), today);
});

test('today keeps what was finished today, not older finished tasks', () => {
  const done = { status: 'done', planned_date: '2026-12-20' };
  assert.equal(inTab({ ...done, completed_at: new Date(`${today}T10:00:00`).toISOString() }, 'today', today), true);
  assert.equal(inTab({ ...done, completed_at: new Date('2026-12-20T10:00:00').toISOString() }, 'today', today), false);
  assert.equal(inTab(done, 'today', today), false);
  assert.equal(inTab({ ...done, planned_date: today }, 'today', today), true);
});

test('late tasks go first, then urgent ones, then by day', () => {
  const tasks = [
    { title: 'none' }, { title: 'light', planned_date: today, priority: 'light' }, { title: 'later', planned_date: '2026-12-29' },
    { title: 'today', planned_date: today }, { title: 'urgent', priority: 'critical' }, { title: 'late', planned_date: '2026-12-19' },
  ];
  assert.deepEqual(titles(sortTasks(tasks, today)), ['late', 'urgent', 'today', 'light', 'later', 'none']);
  assert.equal(tasks[0].title, 'none');
});

test('table rows follow the chosen column and empty values stay at the bottom', () => {
  const tasks = [
    { title: 'в', status: 'new' }, { title: 'а', status: 'new', planned_date: '2026-12-24' },
    { title: 'б', status: 'new', due_date: '2026-12-23' },
  ];
  const rows = (column, down) => titles(sortRows(tasks, { column, down }, () => '', today));
  assert.deepEqual(rows('title', false), ['а', 'б', 'в']);
  assert.deepEqual(rows('title', true), ['в', 'б', 'а']);
  assert.deepEqual(rows('day', false), ['б', 'а', 'в']);
  assert.deepEqual(rows('day', true), ['а', 'б', 'в']);
});

test('labels and the day of a quickly added task', () => {
  assert.deepEqual(['2026-12-21', today, '2026-12-23', '2027-01-06'].map((day) => dayLabel(day, today)),
    ['вчера', 'сегодня', 'завтра', '6 января 2027 г.']);
  assert.deepEqual(['today', 'upcoming', 'someday', 'all'].map((tab) => tabDay(tab, today)), [today, '2026-12-23', '', '']);
  assert.equal(tabDay('upcoming', '2026-12-31'), '2027-01-01');
});
