/** Tasks that the first versions kept in the browser. */
import { statuses, validDueDate } from './store.js';

// Version 0.1.0 saved its examples as ordinary tasks. Only the untouched ones are left out.
const legacyExamples = [
  ['Записать идеи для заметок', 'Собрать мысли в одном месте, чтобы ничего не потерялось.', 'new', false],
  ['Наметить три главных дела на неделю', 'Оставить достаточно времени на непредвиденное.', 'new', true],
  ['Разобрать входящие', '', 'new', false],
  ['Попробовать доску задач', 'Перетащите карточку в соседнюю колонку или измените статус в редакторе.', 'in_progress', true],
  ['Проверить интерфейс на телефоне', 'Переключиться на список и создать небольшую задачу.', 'in_progress', false],
  ['Собрать всё в одном месте', 'Первый шаг уже сделан.', 'done', true],
];

function isUnchangedExample(task, userId) {
  return !task.due_date && task.created_at === task.updated_at && task.author_id === userId
    && legacyExamples.some(([title, description, status, assignedToSelf]) => (
      task.title === title && task.description === description && task.status === status
      && task.assignee_id === (assignedToSelf ? userId : null)
    ));
}

function validTask(task) {
  return task && typeof task.id === 'string' && typeof task.title === 'string'
    && task.title.trim().length > 0 && task.title.length <= 200
    && typeof task.description === 'string' && typeof task.author_id === 'string'
    && (task.assignee_id === null || typeof task.assignee_id === 'string')
    && statuses.some((status) => status.id === task.status)
    && (task.planned_date == null || validDueDate(task.planned_date))
    && (task.due_date == null || validDueDate(task.due_date))
    && (task.due_at == null || Number.isFinite(Date.parse(task.due_at)))
    && Number.isFinite(Date.parse(task.created_at)) && Number.isFinite(Date.parse(task.updated_at));
}

export const legacyTasks = ({ tasks, legacyExamplesRemoved }, userId) =>
  Array.isArray(tasks) && tasks.every(validTask)
    ? tasks.filter((task) => legacyExamplesRemoved || !isUnchangedExample(task, userId))
    : [];
