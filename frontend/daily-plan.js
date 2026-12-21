import { deadlineParts, isOverdue } from './store.js';

export const localDay = (instant) => deadlineParts({ due_at: instant }).date;
const shortDate = (day) =>
  new Date(day + 'T12:00:00').toLocaleDateString('ru', { day: 'numeric', month: 'short' });
export function dailyPlan(tasks, now) {
  const day = localDay(now);
  const horizon = new Date(now);
  horizon.setDate(now.getDate() + 7);
  const end = localDay(horizon);
  const groups = new Map(
    ['План на сегодня', 'Добавлено сегодня без даты', 'Осталось с прошлых дней', 'Сроки', 'Сделано вне плана'].map((key) => [key, []]),
  );
  const future = new Map();
  let total = 0,
    done = 0;
  for (const task of tasks) {
    const plan = task.planned_date;
    const complete = task.status === 'done';
    const due = deadlineParts(task).date;
    const overdue = isOverdue(task, now);
    const labels = [];
    if (!complete && plan && (plan < day || plan > end || (due && due < plan && plan !== day)))
      labels.push('План · ' + shortDate(plan));
    if (!complete && due) {
      const time = deadlineParts(task).time;
      labels.push((overdue ? 'Просрочено · ' : 'До ') + shortDate(due) + (time ? ' ' + time : ''));
    }
    if (complete && task.completed_at) {
      labels.push(
        'Готово · ' +
          new Date(task.completed_at).toLocaleString('ru', {
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
          }),
      );
    }
    const row = { task, labels, overdue };
    if (plan === day) {
      groups.get('План на сегодня').push(row);
      total++;
      if (complete) done++;
    } else if (complete) {
      if (task.completed_at && localDay(task.completed_at) === day) groups.get('Сделано вне плана').push(row);
    } else if (!plan && !due && task.created_at && localDay(task.created_at) === day) {
      groups.get('Добавлено сегодня без даты').push(row);
    } else if (plan && plan < day) {
      groups.get('Осталось с прошлых дней').push(row);
    } else if (due && due <= end && (!plan || due < plan || plan > end)) {
      groups.get('Сроки').push(row);
    } else if (plan && plan <= end) {
      if (!future.has(plan)) future.set(plan, []);
      future.get(plan).push(row);
    }
  }
  groups.get('Сроки').sort((a, b) => deadlineParts(a.task).date.localeCompare(deadlineParts(b.task).date));
  for (const date of [...future.keys()].sort()) groups.set('План на ' + shortDate(date), future.get(date));
  return { groups, done, total };
}
