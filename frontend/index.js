import { localDay } from './daily-plan.js';
import { taskForm } from './editor.js';
import {
  TaskStore, deadlineParts, describeRecurrence, doneCards, doneModes, isOverdue, priorities, statuses,
} from './store.js';
import { todayCard } from './today.js';
import { dayLabel, inTab, sortRows, sortTasks, tabDay, tableColumns, tabs } from './views.js';

const pairs = (items) => items.map(({ id, title }) => [id, title]);
const capital = (text) => text[0].toUpperCase() + text.slice(1);
const isOpen = ({ status }) => status !== 'done';
const noFilters = { q: '', status: '', mine: false };

export default function todo(kit) {
  const { button, choice, go, line, notice } = kit;
  let user;
  let people = [];
  let stores = {};
  let shown = null;

  // ---- Which tasks are seen. A search looks through all of them, not only the open tab ----

  const tabOf = ({ q, tab }) => (q.trim() ? 'all' : tab);
  const directionOf = (store, { q }) => (q.trim() ? 'all' : store.direction);
  const tasksOf = (store, direction) =>
    direction === 'all' ? store.tasks : store.tasks.filter((task) => (task.direction_id ?? 'general') === direction);

  function visibleTasks(store, query, today) {
    const words = query.q.trim().toLocaleLowerCase('ru');
    return tasksOf(store, directionOf(store, query)).filter((task) => inTab(task, tabOf(query), today)
      && (!query.status || task.status === query.status)
      && (!query.mine || task.assignee_id === user.id)
      && (!words || `${task.title} ${task.description}`.toLocaleLowerCase('ru').includes(words)));
  }

  /** «Все» when the direction has open tasks, but none of them in the tab. */
  function fitTab(store, tab) {
    const open = tasksOf(store, store.direction).filter(isOpen);
    const today = localDay(new Date());
    return store.direction !== 'all' && open.length && !open.some((task) => inTab(task, tab, today)) ? 'all' : tab;
  }

  // ---- Rights, the same as on the server ----

  const trusted = () => user.is_admin || user.is_trusted;
  const canEdit = (task) => trusted() || task.author_id === user.id;
  const canMove = (task) => canEdit(task) || task.assignee_id === user.id;

  // ---- Actions ----

  const createTask = (store, query, status = 'new') => taskForm(kit, {
    store, people, status, day: tabDay(query.tab, localDay(new Date())), rights: { edit: true, status: true },
  });

  async function openTask(store, { id }) {
    // The photos are loaded first; without them the rest of the task can still be edited
    const [photos, photoProblem] = await store.photos(id).then(
      (found) => [found],
      () => [[], 'Прежние фото не загрузились, они останутся на месте.'],
    );
    store.fresh = true;
    const task = store.tasks.find((item) => item.id === id);
    if (!task) throw kit.refusal('Задача уже удалена.');
    return taskForm(kit, { store, people, task, photos, photoProblem, rights: { edit: canEdit(task), status: canMove(task) } });
  }

  const removeTask = (store, { id, title }) => kit.form('Удалить задачу?', {
    hint: `«${title}». Вернуть её не получится.`,
    submit: 'Удалить задачу',
    danger: true,
    fields: [],
    async save() {
      await store.remove(id);
      return notice('Задача удалена');
    },
  });

  async function moveTask(store, id, status, text) {
    await store.changeStatus(id, status);
    // The server adds the next task of a series by itself
    const task = store.tasks.find((item) => item.id === id);
    const next = task?.recurrence && !isOpen(task)
      && store.tasks.find((item) => item.series_id === task.series_id && isOpen(item));
    if (!next?.due_date) return notice(text);
    const day = new Date(`${next.due_date}T12:00:00`)
      .toLocaleDateString('ru', { weekday: 'short', day: 'numeric', month: 'short' });
    return notice(`${text}. Следующая: ${day}`);
  }

  /** The open tab gives the new task its day. */
  async function addTask(store, query, title, status = 'new') {
    await store.save({
      title, status, description: '', planned_date: tabDay(query.tab, localDay(new Date())),
      direction_id: store.currentDirection?.id,
    });
    return notice('Задача добавлена', go({ ...query, ...noFilters }));
  }

  function openDirection(store, query, id) {
    store.direction = id;
    store.persist();
    return go({ ...query, q: '', tab: fitTab(store, query.tab) });
  }

  const directionForm = (store, query) => kit.form('Новое направление', {
    submit: 'Добавить',
    fields: [kit.text('name', 'Название', { required: true, max: 40 })],
    async save({ name }) {
      if (!name.trim()) throw kit.refusal('Напиши название.');
      const id = await store.addDirection(name.trim());
      return notice('Направление добавлено', openDirection(store, query, id));
    },
  });

  // ---- Labels: only what makes a task stand out ----

  const priorityLabel = ({ priority = 'normal' }) => priority !== 'normal' && {
    text: priorities.find(({ id }) => id === priority).title,
    tone: priority === 'critical' ? 'danger' : undefined,
  };

  /** `known` is the day that the open tab already names. */
  function planLabel(task, today, known) {
    const { planned_date: day } = task;
    if (!isOpen(task) || !day || day === known || day === deadlineParts(task).date || isOverdue(task)) return null;
    return day < today ? `План был ${dayLabel(day, today)}` : capital(dayLabel(day, today));
  }

  function deadlineLabel(task, today, short) {
    const { date, time } = deadlineParts(task);
    if (!isOpen(task) || !date) return null;
    const late = isOverdue(task);
    const day = dayLabel(date, today) + (time ? `, ${time}` : '');
    return { text: short ? day : `Срок ${late ? 'был ' : ''}${day}`, tone: late ? 'danger' : undefined };
  }

  function commonLabels(store, task) {
    const { recurrence, checklist = [], assignee_id: id } = task;
    const person = people.find((item) => item.id === id);
    return [
      recurrence && { text: describeRecurrence(recurrence), icon: 'repeat' },
      checklist.length > 0 && { text: `${checklist.filter(({ done }) => done).length}/${checklist.length}`, icon: 'check' },
      id && (store.scope === 'shared' || id !== user.id) && (person ? person.name || person.username : 'Пользователь недоступен'),
    ];
  }

  function directionLabel(store, { direction_id: id }) {
    const direction = store.directions.find((item) => item.id === id);
    return direction && { text: direction.name, color: direction.color };
  }

  // ---- Two ways to see the tasks ----

  const taskMenu = (store, query, task) => [
    button('Открыть задачу', () => openTask(store, task)),
    button('Создать задачу', () => createTask(store, query, task.status)),
    canEdit(task) && button('Удалить задачу', () => removeTask(store, task), { danger: true }),
  ];

  function board(store, query, tasks, today) {
    const setMode = (mode) => {
      store.doneMode = mode;
      store.persist();
      return go({ ...query });
    };
    const completed = tasks.filter((task) => !isOpen(task));
    const showAll = Boolean(query.q.trim() || query.status === 'done');
    const done = doneCards(completed, showAll ? 'all' : store.doneMode);
    const rest = completed.length - done.length;
    const card = (task) => ({
      id: task.id,
      title: task.title,
      labels: [
        directionOf(store, query) === 'all' && directionLabel(store, task),
        priorityLabel(task),
        planLabel(task, today, tabOf(query) === 'today' && today),
        deadlineLabel(task, today),
        ...commonLabels(store, task),
      ],
      done: !isOpen(task),
      tone: isOverdue(task) ? 'danger' : undefined,
      fixed: !canMove(task),
      open: () => openTask(store, task),
      menu: taskMenu(store, query, task),
    });
    return kit.board('Доска задач', {
      move: (id, status) => moveTask(store, id, status, 'Задача перемещена'),
      columns: statuses.map(({ id, title }) => {
        const own = tasks.filter(({ status }) => status === id);
        const finished = id === 'done';
        return {
          id,
          title,
          count: own.length,
          cards: (finished ? done : sortTasks(own, today)).map(card),
          add: !finished && { label: `Добавить задачу: ${title}`, run: (text) => addTask(store, query, text, id) },
          more: finished && (rest > 0
            ? button(`Показать ещё ${rest}`, () => setMode('all'), { quiet: true })
            : !showAll && own.length > 3 && button('Свернуть', () => setMode('recent'), { quiet: true })),
          menu: [button('Создать задачу', () => createTask(store, query, id))],
        };
      }),
    });
  }

  function table(store, query, tasks, today) {
    const { column, down } = query.sort;
    const tab = tabs.find(({ id }) => id === tabOf(query));
    const nameOf = (task) => directionLabel(store, task)?.text ?? 'Общее';
    const row = (task) => {
      const { date } = deadlineParts(task);
      return {
        id: task.id,
        title: task.title,
        labels: [priorityLabel(task), date && planLabel(task, today), ...commonLabels(store, task)],
        done: !isOpen(task),
        open: () => openTask(store, task),
        menu: taskMenu(store, query, task),
        cells: [
          directionLabel(store, task) ?? 'Общее',
          deadlineLabel(task, today, true) ?? (isOpen(task) && task.planned_date && dayLabel(task.planned_date, today)),
          canMove(task)
            ? choice(`Статус: ${task.title}`, pairs(statuses), task.status,
                (status) => moveTask(store, task.id, status, 'Статус изменён'), { compact: true })
            : statuses.find(({ id }) => id === task.status).title,
        ],
      };
    };
    const open = sortRows(tasks.filter(isOpen), query.sort, nameOf, today);
    const done = doneCards(tasks, 'all');
    const { add, empty } = tabs.find(({ id }) => id === query.tab);
    return [
      kit.add(add, (title) => addTask(store, query, title)),
      open.length > 0 && kit.grid({
        columns: tableColumns,
        rows: open.map(row),
        sort: { column, down, change: (next) => go({ ...query, sort: { column: next, down: next === column && !down } }) },
      }),
      !open.length && query.status !== 'done' && kit.message(done.length ? 'Всё сделано' : empty, [], { done: done.length > 0 }),
      done.length > 0 && {
        ...kit.fold(`${tab.id === 'today' ? 'Сделано сегодня' : 'Готово'}: ${done.length}`,
          kit.grid({ columns: tableColumns, rows: done.map(row) })),
        open: Boolean(query.q.trim() || query.status === 'done'),
      },
    ];
  }

  // ---- The screen ----

  async function open(signal) {
    const [me, found] = await Promise.all([
      kit.request('GET', '/api/me', { signal }),
      kit.request('GET', '/api/plugins/todo/assignees', { signal }),
    ]);
    user = me.user;
    people = found;
    stores = { private: new TaskStore(kit, user), shared: new TaskStore(kit, user, 'shared') };
  }

  const page = {
    start() {
      shown = null;
      return { ...noFilters, scope: 'private', tab: 'today', filters: false, sort: { column: 'day', down: false } };
    },
    async load(signal, query) {
      if (!shown) await open(signal);
      const store = stores[query.scope];
      const first = shown?.scope !== query.scope;
      if (first || (shown === query && !store.fresh)) await store.load(signal);
      store.fresh = false;
      shown = query;
      const tab = first ? fitTab(store, query.tab) : query.tab;
      if (tab === query.tab) return store;
      shown = { ...query, tab };
      store.fresh = true;
      return go(shown);
    },
    /** A deadline may pass, and the day may end, while the page is open. */
    watch(redraw) {
      const late = () => {
        const tasks = shown ? stores[shown.scope].tasks : [];
        return [localDay(new Date()), ...tasks.filter((task) => isOverdue(task)).map(({ id }) => id)].join();
      };
      let seen = late();
      const timer = setInterval(() => {
        const now = late();
        if (now !== seen) redraw();
        seen = now;
      }, 1000);
      return () => clearInterval(timer);
    },
    view(store, query) {
      const today = localDay(new Date());
      const set = (values) => go({ ...query, ...values });
      const isBoard = store.view === 'board';
      const direction = directionOf(store, query);
      const tasks = visibleTasks(store, query, today);
      const filtered = Boolean(query.q.trim() || query.status || query.mine);
      const reset = (label, options) => button(label, () => set(noFilters), options);
      const count = (list) => list.filter(isOpen).length;
      return kit.page('Задачи', {
        scope: choice('Чьи задачи', [['private', 'Личные'], ['shared', 'Компания']], store.scope, (scope) => {
          stores[scope].view = store.view;
          return set({ ...noFilters, scope, tab: scope === 'shared' ? 'all' : 'today' });
        }),
        action: button('Новая задача', () => createTask(store, query), { primary: true }),
        tabs: choice('Когда', tabs.map(({ id, title }) => {
          const number = count(tasksOf(store, direction).filter((task) => inTab(task, id, today)));
          return [id, number ? `${title} ${number}` : title];
        }), tabOf(query), (tab) => set({ tab, q: '' })),
        tools: [
          button('Фильтры', () => set({ filters: !query.filters }), {
            icon: 'filter', pressed: Boolean(query.filters || query.status || query.mine),
          }),
          choice('Вид', [['board', 'Доска'], ['list', 'Список']], store.view, (view) => {
            store.view = view;
            store.persist();
            return go({ ...query });
          }),
          kit.search('Найти задачу', query.q, (q) => set({ q }), { clear: () => set({ q: '' }) }),
        ],
        content: [
          query.filters && line(
            choice('Статус', [['', 'Любой'], ...pairs(statuses)], query.status, (status) => set({ status }), { compact: true }),
            isBoard && choice('Готовые на доске', pairs(doneModes), store.doneMode, (mode) => {
              store.doneMode = mode;
              store.persist();
              return go({ ...query });
            }, { compact: true }),
            store.scope === 'shared' && choice('Исполнитель', [[false, 'Все'], [true, 'Только мои']], query.mine,
              (mine) => set({ mine }), { compact: true }),
            reset('Сбросить', { quiet: true }),
          ),
          line(
            kit.chips('Направление', [{ id: 'all', name: 'Все' }, { id: 'general', name: 'Общее' }, ...store.directions]
              .map(({ id, name, color }) => ({
                id, label: name, color, on: id === direction, count: count(tasksOf(store, id)),
                run: () => openDirection(store, query, id),
              }))),
            (store.scope === 'private' || trusted())
              && button('Добавить направление', () => directionForm(store, query), { icon: 'add' }),
          ),
          ...(!tasks.length && filtered
            ? [kit.message('Ничего не нашлось', [kit.note('Попробуй другой запрос или убери фильтры.'), reset('Сбросить')])]
            : isBoard ? [board(store, query, tasks, today)] : table(store, query, tasks, today)),
        ],
      });
    },
  };

  return { 'shtab-todo': page, 'shtab-todo-today': todayCard(kit) };
}
