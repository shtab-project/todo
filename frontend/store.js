export function createId() {
  if (typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export const statuses = [
  { id: 'new', title: 'Новые' },
  { id: 'in_progress', title: 'В работе' },
  { id: 'done', title: 'Готово' },
];

export const priorities = [
  { id: 'critical', title: 'Критический' },
  { id: 'normal', title: 'Нормальный' },
  { id: 'light', title: 'Лёгкий' },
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

export function parseTime(value) {
  const text = (value || '').trim();
  if (!text) return '';
  const parts = /^(\d{1,2})[:.]?([0-5]\d)$/.exec(text);
  if (!parts || Number(parts[1]) > 23) throw new Error('Укажите корректное время срока, например 17:30.');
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

// В 0.1.0 примеры сохранялись как обычные задачи. Убираем только исходные карточки.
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

export class TaskStore {
  constructor(user, scope = 'private') {
    this.user = user;
    this.scope = scope;
    this.key = scope === 'private' ? `shtab.todo.preview.v1.${user.id}` : `shtab.todo.shared.${user.id}`;
    this.warning = '';
    this.tasks = [];
    this.doneMode = 'recent';
    this.view = matchMedia('(max-width: 640px)').matches ? 'list' : 'board';
    try {
      const saved = localStorage.getItem(this.key);
      if (saved) {
        const data = JSON.parse(saved);
        if (!Array.isArray(data.tasks) || !data.tasks.every(validTask)
          || new Set(data.tasks.map((task) => task.id)).size !== data.tasks.length) {
          throw new Error('Invalid saved tasks');
        }
        this.tasks = data.legacyExamplesRemoved === true
          ? data.tasks
          : data.tasks.filter((task) => !isUnchangedExample(task, user.id));
        if (doneModes.some(mode => mode.id === data.doneMode)) this.doneMode = data.doneMode;
        if (['list', 'board'].includes(data.view)) this.view = data.view;
        if (data.legacyExamplesRemoved !== true) this.persist();
      } else {
        this.persist();
      }
    } catch {
      this.tasks = [];
      this.warning = 'Не удалось прочитать сохранённые задачи. Изменения доступны только до закрытия страницы.';
      this.memoryOnly = true;
    }
  }

  async request(path, method = 'GET', payload) {
    const response = await fetch(`/api/plugins/todo${path}`, {
      method, credentials: 'same-origin',
      ...(payload && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
    });
    if (response.status === 409) throw new Error('Задачи изменились у другого пользователя. Откройте раздел заново и повторите действие.');
    if (response.status === 403) throw new Error('Недостаточно прав для изменения этой задачи.');
    if (!response.ok) throw new Error('Не удалось сохранить или загрузить задачи. Повторите действие.');
    return response.json();
  }

  imagePath(taskId, imageId) {
    const path = `/api/plugins/todo/workspace/${this.scope}/tasks/${taskId}/images`;
    return imageId ? `${path}/${imageId}` : path;
  }

  async imageRequest(taskId, { id, file, method = 'GET' } = {}) {
    const response = await fetch(this.imagePath(taskId, id), {
      method,
      credentials: 'same-origin',
      ...(file && { body: file, headers: { 'X-Todo-Image-Name': encodeURIComponent(file.name) } }),
    });
    if (response.status === 413) throw new Error('Фотография должна быть не больше 5 МБ.');
    if (response.status === 415) throw new Error('Нужен корректный файл PNG, JPEG, WebP или GIF.');
    if (response.status === 422) throw new Error('Проверьте размер изображения и количество фотографий.');
    if (response.status === 403) throw new Error('Недостаточно прав для изменения фотографий.');
    if (!response.ok) throw new Error('Не удалось загрузить фотографии. Повторите действие.');
    if (response.status !== 204) return response.json();
  }

  async load() {
    let snapshot = await this.request(`/workspace/${this.scope}`);
    let imported = false;
    try { imported = localStorage.getItem(`${this.key}.imported`) === '1'; } catch { /* Import is idempotent. */ }
    if (this.scope === 'private' && !imported && this.tasks.length) {
      snapshot = await this.request('/import', 'POST', { tasks: this.tasks });
    }
    if (this.scope === 'private') {
      try { localStorage.setItem(`${this.key}.imported`, '1'); } catch { /* Keep the local backup. */ }
    }
    this.tasks = snapshot.tasks;
    this.revision = snapshot.revision;
  }

  async commit(upsert = [], deleted = []) {
    const snapshot = await this.request(`/workspace/${this.scope}`, 'PATCH', {
      revision: this.revision, upsert, delete: deleted,
    });
    this.tasks = snapshot.tasks;
    this.revision = snapshot.revision;
    this.warning = '';
  }

  persist() {
    if (this.memoryOnly) return;
    try {
      localStorage.setItem(this.key, JSON.stringify({
        tasks: this.tasks, view: this.view, doneMode: this.doneMode, legacyExamplesRemoved: true,
      }));
    } catch {
      this.memoryOnly = true;
      this.warning = 'Хранилище браузера недоступно. Изменения сохранятся только до закрытия страницы.';
    }
  }

  async save(input, id) {
    const title = input.title.trim();
    if (!title || title.length > 200) throw new Error('Введите название длиной до 200 символов.');
    if (!statuses.some((status) => status.id === input.status)) throw new Error('Выберите статус задачи.');
    const previous = id ? this.tasks.find((task) => task.id === id) : null;
    if (id && !previous) throw new Error('Задача уже удалена.');
    const plannedDate = Object.hasOwn(input, 'planned_date') ? input.planned_date || null : previous?.planned_date ?? null;
    if (plannedDate && !validDueDate(plannedDate)) throw new Error('Укажите корректный день выполнения.');
    const time = parseTime(input.due_time);
    const dueDate = input.due_date || (time ? plannedDate : null);
    if (dueDate && !validDueDate(dueDate)) throw new Error('Укажите корректную дату срока выполнения.');
    const priority = input.priority ?? previous?.priority ?? 'normal';
    if (!priorities.some((item) => item.id === priority)) throw new Error('Выберите срочность задачи.');
    let dueAt = input.due_at ?? previous?.due_at ?? null;
    if (Object.hasOwn(input, 'due_time')) {
      if (time && !dueDate) throw new Error('Для времени срока укажите дату или день выполнения.');
      const instant = time ? new Date(`${dueDate}T${time}:00`) : null;
      if (instant && deadlineParts({ due_at: instant }).time !== time)
        throw new Error('Такого местного времени в этот день нет. Выберите другое время.');
      dueAt = instant?.toISOString() ?? null;
    } else if (dueDate !== previous?.due_date && !input.due_at) {
      dueAt = null;
    }
    const recurrence = Object.hasOwn(input, 'recurrence') ? input.recurrence : previous?.recurrence ?? null;
    if (recurrence?.frequency === 'weekly' && !recurrence.weekdays.length) throw new Error('Выберите дни повтора.');
    const now = new Date().toISOString();
    const task = {
      ...previous,
      id: previous?.id ?? createId(), title,
      description: input.description.trim(), status: input.status,
      priority,
      assignee_id: input.assignee_id || null,
      planned_date: plannedDate,
      due_date: dueDate,
      due_at: dueAt,
      recurrence,
      checklist: (input.checklist ?? previous?.checklist ?? [])
        .filter((item) => item.text.trim())
        .map((item) => ({ id: item.id, text: item.text.trim(), done: item.done })),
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
