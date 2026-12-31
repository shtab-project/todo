import { legacyTasks } from './legacy.js';

export const statuses = [
  { id: 'new', title: 'Новые' },
  { id: 'in_progress', title: 'В работе' },
  { id: 'done', title: 'Готово' },
];

export const priorities = [
  { id: 'critical', title: 'Срочно' },
  { id: 'normal', title: 'Обычная' },
  { id: 'light', title: 'Не срочно' },
];

export const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const workdays = [0, 1, 2, 3, 4];

// The editor's choice for a stored rule: '', 'daily', 'weekdays' or 'weekly'.
export function recurrenceMode(rule) {
  if (!rule) return '';
  if (rule.frequency === 'daily' || rule.weekdays.length === 7) return 'daily';
  return rule.weekdays.join() === workdays.join() ? 'weekdays' : 'weekly';
}

export function recurrenceFromMode(mode, days = []) {
  if (!mode) return null;
  if (mode === 'daily') return { frequency: 'daily', weekdays: [] };
  return { frequency: 'weekly', weekdays: mode === 'weekdays' ? workdays : [...new Set(days)].sort() };
}

export function describeRecurrence(rule) {
  const mode = recurrenceMode(rule);
  if (mode === 'daily') return 'Каждый день';
  if (mode === 'weekdays') return 'По будням';
  return rule.weekdays.map((day) => weekdays[day]).join(', ');
}

export function validDueDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// '1730' becomes '17:30'; null means it is not a time.
export function parseTime(value) {
  const text = (value || '').trim();
  if (!text) return '';
  const parts = /^(\d{1,2})[:.]?([0-5]\d)$/.exec(text);
  if (!parts || Number(parts[1]) > 23) return null;
  return parts[1].padStart(2, '0') + ':' + parts[2];
}

export function deadlineParts(task) {
  if (!task?.due_at) return { date: task?.due_date ?? '', time: '' };
  const date = new Date(task.due_at);
  const pad = (part) => String(part).padStart(2, '0');
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

export function isOverdue(task, now = new Date()) {
  if (task.status === 'done') return false;
  if (task.due_at) return Date.parse(task.due_at) <= now.getTime();
  if (!task.due_date) return false;
  const tomorrow = new Date(`${task.due_date}T00:00:00`);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return tomorrow.getTime() <= now.getTime();
}

export const doneModes = [
  { id: 'recent', title: 'Последние 3' },
  { id: 'all', title: 'Показать все' },
  { id: 'hidden', title: 'Скрыть карточки' },
];

export function doneCards(tasks, mode) {
  if (mode === 'hidden') return [];
  const completed = tasks.filter(task => task.status === 'done');
  const times = new Map(completed.map(task => [task, Date.parse(task.completed_at) || 0]));
  completed.sort((a, b) => times.get(b) - times.get(a));
  return mode === 'all' ? completed : completed.slice(0, 3);
}

const root = '/api/plugins/todo';
const hints = {
  403: 'Недостаточно прав для изменения этой задачи.',
  409: 'Задачи изменились в другом месте. Список обновлён, повтори действие.',
};
const imageHints = {
  403: 'Недостаточно прав для изменения фотографий.',
  413: 'Фотография должна быть не больше 5 МБ.',
  415: 'Нужен корректный файл PNG, JPEG, WebP или GIF.',
  422: 'Проверь размер изображения и количество фотографий.',
};

/** Tasks of one scope, and how the user likes to see them. */
export class TaskStore {
  constructor(kit, user, scope = 'private') {
    this.kit = kit;
    this.user = user;
    this.scope = scope;
    this.key = scope === 'private' ? `shtab.todo.preview.v1.${user.id}` : `shtab.todo.shared.${user.id}`;
    this.tasks = [];
    this.directions = [];
    /** The tasks here are newer than the last loading. */
    this.fresh = false;
    const { direction, doneMode, layout } = this.saved;
    // 'all', 'general' (tasks without a direction) or a direction's id.
    this.direction = typeof direction === 'string' ? direction : 'all';
    this.doneMode = doneModes.some((mode) => mode.id === doneMode) ? doneMode : 'recent';
    this.view = layout === 'list' ? 'list' : 'board';
  }

  get saved() {
    try { return JSON.parse(localStorage.getItem(this.key)) ?? {}; } catch { return {}; }
  }

  persist() {
    const { view: layout, direction, doneMode } = this;
    try {
      localStorage.setItem(this.key, JSON.stringify({ ...this.saved, layout, direction, doneMode }));
    } catch { /* The choice of the view is optional. */ }
  }

  async load(signal) {
    let [snapshot, directions] = await Promise.all([
      this.kit.request('GET', `${root}/workspace/${this.scope}`, { signal }),
      this.kit.request('GET', `${root}/directions/${this.scope}`, { signal }),
    ]);
    snapshot = await this.importLegacy() ?? snapshot;
    signal.throwIfAborted();
    this.tasks = snapshot.tasks;
    this.revision = snapshot.revision;
    this.directions = directions;
    if (this.direction !== 'general' && !this.currentDirection) this.direction = 'all';
  }

  /** The import may be repeated: the server skips the tasks it has. */
  async importLegacy() {
    if (this.scope !== 'private') return null;
    try {
      const flag = `${this.key}.imported`;
      if (localStorage.getItem(flag)) return null;
      const tasks = legacyTasks(this.saved, this.user.id);
      const snapshot = tasks.length ? await this.kit.request('POST', `${root}/import`, { body: { tasks } }) : null;
      localStorage.setItem(flag, '1');
      return snapshot;
    } catch {
      return null;
    }
  }

  imagePath(taskId, imageId = '') {
    return `${root}/workspace/${this.scope}/tasks/${taskId}/images${imageId && `/${imageId}`}`;
  }

  async photos(taskId) {
    const images = await this.kit.request('GET', this.imagePath(taskId), { hints: imageHints });
    return images.map(({ id, name }) => ({ id, name, src: this.imagePath(taskId, id) }));
  }

  /** Both requests may be repeated, so after a failure the same call goes on from there. */
  async savePhotos(taskId, before, after) {
    for (const { id } of before)
      if (!after.some((photo) => photo.id === id))
        await this.kit.request('DELETE', this.imagePath(taskId, id), { hints: imageHints });
    for (const { id, name, file } of after)
      if (file) await this.kit.request('PUT', this.imagePath(taskId, id), {
        body: file, headers: { 'X-Todo-Image-Name': encodeURIComponent(name) }, hints: imageHints,
      });
  }

  get currentDirection() {
    return this.directions.find(({ id }) => id === this.direction);
  }

  async addDirection(name) {
    const taken = ['общее', 'все', ...this.directions.map((item) => item.name.toLocaleLowerCase('ru'))];
    if (taken.includes(name.toLocaleLowerCase('ru'))) throw this.kit.refusal('Такое направление уже есть.');
    const direction = await this.kit.request('POST', `${root}/directions/${this.scope}`, {
      body: { name }, hints: { 403: hints[403], 409: 'Такое направление уже есть.', 422: 'Больше 20 направлений добавить нельзя.' },
    });
    this.directions.push(direction);
    this.fresh = true;
    return direction.id;
  }

  async commit(upsert = [], deleted = []) {
    const snapshot = await this.kit.request('PATCH', `${root}/workspace/${this.scope}`, {
      body: { revision: this.revision, upsert, delete: deleted }, hints,
    });
    this.tasks = snapshot.tasks;
    this.revision = snapshot.revision;
    this.fresh = true;
  }

  async save(input, id) {
    const title = input.title.trim();
    if (!title || title.length > 200) throw this.kit.refusal('Введи название длиной до 200 символов.');
    if (!statuses.some((status) => status.id === input.status)) throw this.kit.refusal('Выбери статус задачи.');
    const previous = id ? this.tasks.find((task) => task.id === id) : null;
    if (id && !previous) throw this.kit.refusal('Задача уже удалена.');
    const plannedDate = Object.hasOwn(input, 'planned_date') ? input.planned_date || null : previous?.planned_date ?? null;
    if (plannedDate && !validDueDate(plannedDate)) throw this.kit.refusal('Укажи корректный день выполнения.');
    const time = parseTime(input.due_time);
    if (time === null) throw this.kit.refusal('Укажи время срока, например 17:30.');
    const dueDate = input.due_date || (time ? plannedDate : null);
    if (dueDate && !validDueDate(dueDate)) throw this.kit.refusal('Укажи корректную дату срока выполнения.');
    const priority = input.priority ?? previous?.priority ?? 'normal';
    if (!priorities.some((item) => item.id === priority)) throw this.kit.refusal('Выбери срочность задачи.');
    let dueAt = input.due_at ?? previous?.due_at ?? null;
    if (Object.hasOwn(input, 'due_time')) {
      if (time && !dueDate) throw this.kit.refusal('Для времени срока укажи дату или день выполнения.');
      const instant = time ? new Date(`${dueDate}T${time}:00`) : null;
      if (instant && deadlineParts({ due_at: instant }).time !== time)
        throw this.kit.refusal('Такого местного времени в этот день нет. Выбери другое время.');
      dueAt = instant?.toISOString() ?? null;
    } else if (dueDate !== previous?.due_date && !input.due_at) {
      dueAt = null;
    }
    const recurrence = Object.hasOwn(input, 'recurrence') ? input.recurrence : previous?.recurrence ?? null;
    if (recurrence?.frequency === 'weekly' && !recurrence.weekdays.length) throw this.kit.refusal('Выбери дни повтора.');
    const now = new Date().toISOString();
    const task = {
      ...previous,
      id: previous?.id ?? crypto.randomUUID(), title,
      description: input.description.trim(), status: input.status,
      priority,
      direction_id: (Object.hasOwn(input, 'direction_id') ? input.direction_id : previous?.direction_id) || null,
      assignee_id: input.assignee_id || null,
      planned_date: plannedDate,
      due_date: dueDate,
      due_at: dueAt,
      recurrence,
      checklist: (input.checklist ?? previous?.checklist ?? [])
        .filter((item) => item.text.trim())
        .map(({ id: itemId, text, done }) => ({ id: itemId, text: text.trim(), done })),
      author_id: previous?.author_id ?? this.user.id,
      created_at: previous?.created_at ?? now, updated_at: now,
    };
    await this.commit([task]);
    return task;
  }

  async changeStatus(id, status) {
    const task = this.tasks.find((item) => item.id === id);
    if (task) await this.save({ ...task, status }, id);
  }

  async remove(id) {
    await this.commit([], [id]);
  }
}
