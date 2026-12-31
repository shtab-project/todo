/** The form of a task. */
import { localDay } from './daily-plan.js';
import {
  deadlineParts, parseTime, priorities, recurrenceFromMode, recurrenceMode, statuses, weekdays,
} from './store.js';
import { shiftDay } from './views.js';

const pairs = (items) => items.map(({ id, title }) => [id, title]);
const dayOf = (day) => new Date(`${day}T12:00:00`).toLocaleDateString('ru');

function deadlineHint({ due_time: time, due_date: due, planned_date: planned }) {
  if (!time?.trim()) return 'Время можно ввести как 17:30 или 1730.';
  if (due) return `Крайний срок: ${dayOf(due)}.`;
  if (planned) return `Время задаст крайний срок на день выполнения: ${dayOf(planned)}.`;
  return 'Для времени выбери день выполнения или дату крайнего срока.';
}

function assigneeOptions(people, user, task) {
  const sorted = people.toSorted((a, b) => Number(b.id === user.id) - Number(a.id === user.id));
  const known = !task?.assignee_id || people.some(({ id }) => id === task.assignee_id);
  return [
    ['', 'Не назначен'],
    ...sorted.map(({ id, name, username }) => [id, `${id === user.id ? 'Я, ' : ''}${name || username} (@${username})`]),
    ...(known ? [] : [[task.assignee_id, 'Пользователь недоступен']]),
  ];
}

function historyOf(task, people) {
  const entries = (task?.history ?? []).toReversed().map(({ action, at, actor_id, planned_date, previous_date }) => {
    const what = {
      completed: 'Выполнена',
      reopened: 'Открыта повторно',
      planned: (planned_date ? `План на ${dayOf(planned_date)}` : 'День выполнения снят')
        + (previous_date ? ` (ранее ${dayOf(previous_date)})` : ''),
    }[action];
    return [what, new Date(at).toLocaleString('ru'), people.find(({ id }) => id === actor_id)?.name].filter(Boolean).join(', ');
  });
  if (task?.status === 'done' && !task.completed_at) entries.push('Дата выполнения неизвестна');
  return entries;
}

/** `rights` tell whether the user may edit the task or only change its status. */
export function taskForm(kit, { store, people, task, status = 'new', day = '', photos = [], photoProblem, rights }) {
  const { date, group, select, text } = kit;
  const { user } = store;
  const disabled = !rights.edit;
  const today = localDay(new Date());
  const due = deadlineParts(task);
  const history = historyOf(task, people);
  const more = Boolean(task && (task.due_date || task.due_at || task.recurrence || task.checklist?.length
    || photos.length || photoProblem || (task.assignee_id && task.assignee_id !== user.id)));
  /** Changes when a new task is saved but its photos are not. */
  let saved = task;

  const lock = (fields) => fields.map((field) => {
    if (!field) return field;
    if (Array.isArray(field)) return lock(field);
    if (field.type === 'group') return { ...field, fields: lock(field.fields) };
    return { ...field, disabled: field.disabled ?? disabled };
  });

  const fields = (values) => lock([
    text('title', 'Название', { required: true, max: 200, placeholder: 'Что нужно сделать?' }),
    text('description', 'Описание', { lines: 4, max: 100000, placeholder: 'Детали, ссылки, мысли' }),
    select('direction_id', 'Направление', [['', 'Общее'], ...store.directions.map(({ id, name }) => [id, name])]),
    date('planned_date', 'День выполнения', { quick: [[today, 'Сегодня'], [shiftDay(today, 1), 'Завтра']] }),
    [
      select('priority', 'Срочность', pairs(priorities)),
      (task || status !== 'new') && select('status', 'Статус', pairs(statuses), { disabled: !rights.status }),
    ].filter(Boolean),
    group('Ещё: срок, повтор, чек-лист, фото, исполнитель', more,
      date('due_date', 'Крайний срок'),
      text('due_time', 'Время срока', { placeholder: 'ЧЧ:ММ', hint: deadlineHint(values) }),
      select('repeat', 'Повтор', [
        ['', 'Не повторять'], ['daily', 'Каждый день'], ['weekdays', 'По будням'], ['weekly', 'По дням недели'],
      ], { hint: values.repeat ? 'Когда задача будет выполнена, следующая появится сама, на ближайший день повтора.' : undefined }),
      values.repeat === 'weekly' && kit.many('days', 'Дни повтора', weekdays.map((name, index) => [index, name]), {
        preset: [(new Date(`${values.due_date || today}T12:00:00`).getDay() + 6) % 7],
      }),
      kit.checklist('checklist', 'Чек-лист'),
      kit.photos('photos', 'Фотографии', { limit: 8, megabytes: 5, hint: photoProblem }),
      select('assignee_id', 'Исполнитель', assigneeOptions(people, user, task))),
  ]);

  async function save({ days, photos: chosen, repeat, ...values }) {
    if (disabled) {
      await store.changeStatus(task.id, values.status);
      return kit.notice('Статус изменён');
    }
    const time = parseTime(values.due_time);
    if (time === null) throw kit.refusal('Укажи время срока, например 17:30.');
    if (time && !values.due_date && !values.planned_date)
      throw kit.refusal('Для времени выбери день выполнения или дату крайнего срока.');
    const current = saved && store.tasks.find(({ id }) => id === saved.id);
    if (current && current.updated_at !== saved.updated_at)
      throw kit.refusal('Задачу уже изменили в другом месте. Скопируй свои правки и открой её заново.');

    const { id } = await store.save({
      status, ...values, recurrence: recurrenceFromMode(repeat, days),
    }, saved?.id);
    saved = store.tasks.find((item) => item.id === id);
    try {
      await store.savePhotos(id, photos, chosen);
    } catch (error) {
      throw kit.refusal(`Задача сохранена, а фото нет. ${error.hint ?? 'Попробуй ещё раз.'}`);
    }
    return kit.notice(task ? 'Изменения сохранены' : 'Задача создана');
  }

  return kit.form(task ? 'Задача' : 'Новая задача', {
    fields,
    values: {
      title: task?.title,
      description: task?.description,
      direction_id: (task ? task.direction_id : store.currentDirection?.id) ?? '',
      planned_date: task ? task.planned_date : day,
      priority: task?.priority ?? 'normal',
      status: task?.status ?? status,
      due_date: due.date,
      due_time: due.time,
      repeat: recurrenceMode(task?.recurrence),
      days: task?.recurrence?.weekdays?.length ? task.recurrence.weekdays : undefined,
      checklist: task?.checklist ?? [],
      photos,
      assignee_id: task?.assignee_id ?? '',
    },
    after: history.length ? [kit.fold('История задачи', ...history.map((entry) => kit.note(entry)))] : undefined,
    submit: disabled ? 'Сохранить статус' : task ? undefined : 'Создать задачу',
    save: rights.status ? save : undefined,
    remove: task && rights.edit && {
      question: 'Удалить задачу? Вернуть её не получится.',
      run: async () => {
        await store.remove(task.id);
        return kit.notice('Задача удалена');
      },
    },
  });
}
