import { dailyPlan, localDay } from './daily-plan.js';

const endpoint = '/api/plugins/todo/workspace/private';
const hints = { 409: 'Список изменился. Проверь задачу и повтори действие.' };

/** The card for Today: the plan of the day, what is late and what is coming. */
export function todayCard(kit) {
  const { button, heading, list, note } = kit;

  const change = ({ revision }, task, values) =>
    kit.request('PATCH', endpoint, { body: { revision, upsert: [{ ...task, ...values }] }, hints });

  const row = (snapshot, { task, labels, overdue }) => {
    const done = task.status === 'done';
    const today = localDay(new Date());
    return {
      id: task.id,
      title: task.title,
      notes: [labels.length > 0 && { text: labels.join(', '), tone: overdue ? 'danger' : undefined }],
      done,
      toggle: () => change(snapshot, task, { status: done ? 'new' : 'done' }),
      action: !done && task.planned_date !== today
        && button('На сегодня', () => change(snapshot, task, { planned_date: today }), { quiet: true }),
    };
  };

  return {
    load: async (signal) => {
      const snapshot = await kit.request('GET', endpoint, { signal });
      return { snapshot, plan: dailyPlan(snapshot.tasks, new Date()) };
    },
    refresh: () => 60_000,
    activity({ snapshot }) {
      const days = {};
      for (const { status, completed_at } of snapshot.tasks) {
        if (status !== 'done' || !completed_at) continue;
        const day = localDay(completed_at);
        days[day] = (days[day] ?? 0) + 1;
      }
      return { days };
    },
    progress: ({ plan: { done, total } }) => ({ done, total }),
    view: ({ snapshot, plan: { groups, total } }) => kit.widget('Задачи', {
      link: kit.link('Открыть план', '/plugins/todo'),
      content: [
        !total && note('На сегодня ничего не запланировано.'),
        ...[...groups].filter(([, rows]) => rows.length).flatMap(([title, rows]) => [
          heading(`${title}: ${rows.length}`),
          list(rows.map((item) => row(snapshot, item))),
        ]),
      ],
    }),
  };
}
