import { localDay } from './daily-plan.js';
import { deadlineParts } from './store.js';

export const tabs = [
  { id: 'today', title: 'Сегодня', add: 'Добавить задачу на сегодня', empty: 'На сегодня задач нет' },
  { id: 'upcoming', title: 'Ближайшие', add: 'Добавить задачу на завтра', empty: 'Впереди ничего не запланировано' },
  { id: 'someday', title: 'Без даты', add: 'Добавить задачу без даты', empty: 'Задач без даты нет' },
  { id: 'all', title: 'Все', add: 'Добавить задачу', empty: 'Пока ни одной задачи' },
];

const priorityOrder = { critical: 0, normal: 1, light: 2 };

export function shiftDay(day, offset) {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + offset);
  return localDay(date);
}

// "сегодня", "завтра", "вчера" or a date; the year only when it differs from the current one.
export function dayLabel(day, today) {
  const near = { [today]: 'сегодня', [shiftDay(today, 1)]: 'завтра', [shiftDay(today, -1)]: 'вчера' };
  return near[day] ?? new Date(`${day}T12:00:00`).toLocaleDateString('ru', {
    day: 'numeric', month: 'long', ...(day.slice(0, 4) !== today.slice(0, 4) && { year: 'numeric' }),
  });
}

// The day a task needs attention: its planned day or its deadline, whichever comes first.
export function taskDay(task) {
  return [task.planned_date, deadlineParts(task).date].filter(Boolean).sort()[0] ?? '';
}

function bucket(task, today) {
  const day = taskDay(task);
  if (!day) return 'someday';
  return day <= today ? 'today' : 'upcoming';
}

export function inTab(task, tab, today) {
  if (tab === 'all') return true;
  if (task.status !== 'done' || tab !== 'today') return bucket(task, today) === tab;
  return taskDay(task) === today || Boolean(task.completed_at && localDay(task.completed_at) === today);
}

// The planned day of a task added from a tab.
export function tabDay(tab, today) {
  return { today, upcoming: shiftDay(today, 1) }[tab] ?? '';
}

// Late tasks first, then urgent ones, then by day; equal tasks keep their order.
export function sortTasks(tasks, today) {
  const key = (task) => {
    const day = taskDay(task);
    return [day && day < today ? 0 : 1, task.priority === 'critical' ? 0 : 1, day || '9999-99-99',
      priorityOrder[task.priority ?? 'normal']];
  };
  return tasks.map((task) => ({ task, key: key(task) })).sort((a, b) => {
    const index = a.key.findIndex((value, position) => value !== b.key[position]);
    return index < 0 ? 0 : a.key[index] < b.key[index] ? -1 : 1;
  }).map(({ task }) => task);
}

export const tableColumns = [
  { id: 'title', title: 'Задача' },
  { id: 'direction', title: 'Направление' },
  { id: 'day', title: 'Срок' },
  { id: 'status', title: 'Статус' },
];

// The day the table shows: the deadline or, without one, the planned day.
export function shownDay(task) {
  return deadlineParts(task).date || task.planned_date || '';
}

// Rows of the table. Tasks with an empty value stay at the bottom in either direction.
export function sortRows(tasks, { column, down }, directionName, today) {
  const value = {
    title: (task) => task.title,
    direction: directionName,
    day: shownDay,
    status: (task) => task.status === 'new' ? '1' : '2',
  }[column];
  return sortTasks(tasks, today).sort((a, b) => {
    const [first, second] = [value(a), value(b)];
    if (!first || !second) return Number(!first) - Number(!second);
    return first.localeCompare(second, 'ru') * (down ? -1 : 1);
  });
}
