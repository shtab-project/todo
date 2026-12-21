import { dailyPlan, localDay } from './daily-plan.js';
import { isOverdue } from './store.js';

const endpoint = '/api/plugins/todo/workspace/private';

function node(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

export class TodayTasks extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `<link rel="stylesheet" href="${new URL('./today.css', import.meta.url)}">
      <header><h2>Задачи</h2><a href="/plugins/todo?day=today">Открыть план</a></header>
      <div role="status">Загружаем личные задачи…</div><main></main>`;
    this.body = this.shadowRoot.querySelector('main');
    this.message = this.shadowRoot.querySelector('[role=status]');
    this.refresh = () => this.update();
  }

  connectedCallback() {
    window.addEventListener('focus', this.refresh);
    this.refresh();
  }

  disconnectedCallback() {
    window.removeEventListener('focus', this.refresh);
    clearTimeout(this.timer);
  }

  async update(task, move = false) {
    if (this.saving || (this.request && !task)) return;
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    this.saving = Boolean(task);
    clearTimeout(this.timer);
    if (task) this.body.inert = true;
    const focus = this.shadowRoot.activeElement?.dataset.key;
    try {
      const options = { cache: 'no-store', signal: request.signal };
      if (task) {
        const change = move
          ? { planned_date: localDay(new Date()) }
          : { status: task.status === 'done' ? 'new' : 'done' };
        options.method = 'PATCH';
        options.headers = { 'Content-Type': 'application/json' };
        options.body = JSON.stringify({ revision: this.snapshot.revision, upsert: [{ ...task, ...change }] });
      }
      let response = await fetch(endpoint, options);
      const conflict = response.status === 409;
      if (conflict) response = await fetch(endpoint, { cache: 'no-store' });
      if (!response.ok) throw new Error();
      const snapshot = await response.json();
      if (request.signal.aborted) return;
      const now = new Date();
      const plan = dailyPlan(snapshot.tasks, now);
      const key = [
        snapshot.revision,
        localDay(now),
        ...snapshot.tasks.filter((t) => isOverdue(t, now)).map((t) => t.id),
      ].join('/');
      if (key !== this.key) {
        this.snapshot = snapshot;
        this.render(plan);
        this.key = key;
      }
      this.message.classList.toggle('late', conflict);
      this.message.textContent = conflict ? 'Список изменился. Проверьте задачу и повторите действие.' : '';
      const days = new Map();
      for (const item of snapshot.tasks) {
        if (item.status !== 'done' || !item.completed_at) continue;
        const day = localDay(item.completed_at);
        days.set(day, (days.get(day) || 0) + 1);
      }
      this.dispatchEvent(new CustomEvent('shtab:activity', { detail: { days: Object.fromEntries(days) } }));
      this.dispatchEvent(
        new CustomEvent('shtab:routine-progress', { detail: { done: plan.done, total: plan.total } }),
      );
    } catch {
      if (request.signal.aborted) return;
      this.key = null;
      this.body.replaceChildren();
      this.message.classList.add('late');
      this.message.textContent = 'Не удалось обновить задачи. ';
      const retry = node('button', 'Обновить');
      retry.onclick = this.refresh;
      this.message.append(retry);
      this.dispatchEvent(new CustomEvent('shtab:activity'));
      this.dispatchEvent(new CustomEvent('shtab:routine-progress'));
    } finally {
      if (this.request === request) {
        this.request = null;
        this.saving = false;
        this.body.inert = false;
        if (focus)
          this.body.querySelector('[data-key="' + CSS.escape(focus) + '"]')?.focus({ preventScroll: true });
        if (this.isConnected) this.timer = setTimeout(this.refresh, 60000);
      }
    }
  }

  render({ groups, total }) {
    this.body.replaceChildren();
    if (!total) this.body.append(node('p', 'На сегодня ничего не запланировано.'));
    for (const [heading, rows] of groups) {
      if (!rows.length) continue;
      const section = node('section', '');
      section.append(node('h3', heading + ' · ' + rows.length));
      for (const { task, labels, overdue } of rows) {
        const row = node('div', '');
        const label = node('label', '');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = task.status === 'done';
        box.dataset.key = task.id;
        box.onchange = () => this.update(task);
        const title = node('span', task.title);
        if (labels.length) {
          const info = node('small', labels.join(' · '));
          if (overdue) info.className = 'late';
          title.append(info);
        }
        label.append(box, title);
        row.append(label);
        if (!box.checked && task.planned_date !== localDay(new Date())) {
          const move = node('button', 'На сегодня');
          move.setAttribute('aria-label', 'Перенести на сегодня · ' + task.title);
          move.onclick = () => this.update(task, true);
          row.append(move);
        }
        section.append(row);
      }
      this.body.append(section);
    }
  }
}
