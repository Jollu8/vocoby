import { accuracy, localDay, milestones } from './activity.js';
import { levels } from './levels.js';

function duration(ms) {
  const seconds = Math.floor(ms / 1000), minutes = Math.floor(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`
    : `${minutes} мин ${seconds % 60} с`;
}

function metrics(parent, entries) {
  parent.replaceChildren();
  for (const [title, value] of entries) {
    const cell = document.createElement('div'), count = document.createElement('strong');
    count.textContent = value;
    cell.append(count, title);
    parent.append(cell);
  }
}

function calendar($, days, now) {
  const grid = $('calendar');
  grid.replaceChildren();
  // The first of 84 dates is one weekday ahead of today, with Monday at row zero.
  const first = new Date(now).getDay();
  for (const label of ['Пн', '', 'Ср', '', 'Пт', '', 'Вс']) {
    const row = document.createElement('span');
    row.textContent = label;
    grid.append(row);
  }
  for (let i = 0; i < first; i++) grid.append(document.createElement('span'));
  let selected;
  for (let i = -83; i <= 0; i++) {
    const date = localDay(now, i), day = days[date] || { answers: 0, ms: 0 };
    const label = new Date(date + 'T12:00:00').toLocaleDateString('ru-RU');
    const button = document.createElement('button');
    button.title = `${label} · Ответов ${day.answers}`;
    button.setAttribute('aria-label', button.title);
    button.dataset.shade = [1, 10, 25, 50, 100].filter(n => day.answers >= n).length;
    function select() {
      selected?.setAttribute('aria-pressed', 'false');
      selected = button;
      button.setAttribute('aria-pressed', 'true');
      $('day-details').textContent = `${label} · Ответов ${day.answers} · Точность ${accuracy(day)} · ${duration(day.ms)}`;
    }
    button.addEventListener('click', select);
    grid.append(button);
    if (!i) select();
  }
}

export function setupStatistics($, activity, chunks, progress, reviews, pause, update) {
  const dialog = $('statistics'), goal = $('daily-goal'), custom = $('custom-goal');
  const state = activity.state;
  let toastTimer;
  function notify(labels) {
    if (!labels.length) return;
    const toast = $('award-toast');
    if (dialog.open) dialog.append(toast);
    if (!toast.hidden) labels.unshift(toast.textContent);
    toast.textContent = labels.join(' • ');
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 3500);
    toastTimer.unref?.();
  }
  function results() {
    const data = activity.summary(chunks().map(c => c.path), Number($('stats-period').value), Number($('learned-total').textContent));
    metrics($('stats-results'), [
      ['Изучено', data.learned], ['Просмотрено', data.views], ['Ответов', data.answers],
      ['Верных', data.correct], ['Точность', accuracy(data)], ['Ошибок', data.answers - data.correct],
      ['Активное время', duration(data.ms)],
      ['Точность аудирования', accuracy({ answers: data.listens, correct: data.listenCorrect })],
    ]);
  }
  function refresh() {
    if (!dialog.open) return;
    const now = Date.now();
    results();
    let due = 0;
    for (const { path } of chunks()) {
      for (const card of reviews.byPath.get(path)?.values() || []) if (card.next <= now) due++;
    }
    metrics($('stats-current'), [['Дней с целью', activity.current(now)], ['Рекорд, дней', state.best], ['К повторению', due]]);
    $('study-streak').textContent = `Дней занятий подряд без учёта цели · ${activity.studyStreak(now)}`;
    const today = state.days[localDay(now)];
    $('goal-note').textContent = today?.met
      ? `✓ Цель выполнена · ${today.answers} / ${today.met}. Изменения действуют с завтра.`
      : `Сегодня ${today?.answers || 0} / ${state.goal}. Выполните цель, чтобы продолжить серию.`;
    calendar($, state.days, now);
    $('level-progress').replaceChildren();
    for (const level of levels) {
      const group = chunks().filter(c => c.level === level);
      if (!group.length) continue;
      const row = document.createElement('div'), bar = document.createElement('progress');
      bar.max = group.reduce((sum, c) => sum + c.count, 0);
      bar.value = group.reduce((sum, c) => sum + progress.count(c), 0);
      bar.setAttribute('aria-label', level);
      row.append(level, bar, `${bar.value} / ${bar.max}`);
      $('level-progress').append(row);
    }
    $('awards').replaceChildren();
    for (const [kind, n, label] of milestones) {
      const badge = document.createElement('span');
      const earned = state.awards.includes(kind + n);
      badge.textContent = (earned ? '✓ ' : '○ ') + label;
      if (earned) badge.className = 'earned';
      $('awards').append(badge);
    }
  }
  function saveGoal(value) {
    if (!activity.setGoal(value)) return;
    update();
    activity.flush();
    refresh();
  }
  goal.addEventListener('change', () => {
    $('custom-goal-row').hidden = goal.value !== 'custom';
    if (goal.value === 'custom') custom.focus();
    else saveGoal(Number(goal.value));
  });
  $('goal-form').addEventListener('submit', event => {
    event.preventDefault();
    saveGoal(custom.valueAsNumber);
  });
  $('stats-period').addEventListener('change', results);
  $('open-stats').addEventListener('click', () => {
    pause();
    goal.value = [10, 25, 50, 100, 200].includes(state.goal) ? String(state.goal) : 'custom';
    custom.value = state.goal;
    $('custom-goal-row').hidden = goal.value !== 'custom';
    dialog.showModal();
    refresh();
  });
  dialog.addEventListener('close', () => document.body.append($('award-toast')));
  $('close-stats').addEventListener('click', () => dialog.close());
  return { notify, refresh };
}
