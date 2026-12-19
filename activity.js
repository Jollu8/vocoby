import { currentStreak } from './session.js';

const studyKey = 'vocoby-study-stats-v1';
const key = 'vocoby-activity-v1';
export const milestones = [
  ...[10, 100, 500, 1000, 5000].map(n => ['learned', n, `Изучено карточек · ${n}`]),
  ...[10, 50, 100].map(n => ['run', n, `Верно подряд · ${n}`]),
  ...[7, 30].map(n => ['best', n, `Дней с целью · ${n}`]),
];

export function localDay(time = Date.now(), offset = 0) {
  const d = new Date(time);
  if (offset) d.setDate(d.getDate() + offset);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

export function midnight(time) {
  return new Date(time).setHours(24, 0, 0, 0);
}

export function accuracy({ answers, correct }) {
  return answers ? Math.round(correct * 100 / answers) + '%' : '—';
}

export class Activity {
  constructor(storage, failed = () => {}) {
    this.storage = storage;
    this.failed = failed;
    this.unreadable = new Set();
    this.study = this.read(studyKey) || {};
    this.views = new Map();
    this.changedDays = new Set();
    this.dirty = new Set();
    this.missed = new WeakSet();
    this.state = this.read(key, state =>
      state.days && typeof state.days === 'object' && !Array.isArray(state.days) &&
      Object.values(state.days).every(day => day && Number.isFinite(day.answers) &&
        Number.isFinite(day.correct) && Number.isFinite(day.learned) && Number.isFinite(day.ms)) &&
      Array.isArray(state.awards) && Number.isSafeInteger(state.goal) && state.goal > 0) || { days: {}, goal: 50, run: 0, best: 0, streak: 0, awards: [] };
  }
  read(name, valid = () => true) {
    try {
      const raw = this.storage.getItem(name);
      if (raw == null) return null;
      const value = JSON.parse(raw);
      if (value && valid(value)) return value;
    } catch { /* Keep unreadable records intact. */ }
    this.unreadable.add(name);
    this.failed();
    return null;
  }
  flush() {
    try {
      if (this.studyChanged && !this.unreadable.has(studyKey)) {
        this.storage.setItem(studyKey, JSON.stringify(this.study));
        this.studyChanged = false;
      }
      if (this.changed && !this.unreadable.has(key)) {
        for (const day of this.changedDays) day.updatedAt = Date.now();
        this.storage.setItem(key, JSON.stringify(this.state));
        this.changedDays.clear();
      }
      for (const path of this.dirty) {
        if (this.unreadable.has(key + ':' + path)) continue;
        this.storage.setItem(key + ':' + path, JSON.stringify([...this.views.get(path)]));
      }
      this.changed = false;
      this.dirty.clear();
    } catch { this.failed(); }
  }
  day(time) {
    this.changed = true;
    const day = this.state.days[localDay(time)] ??= { answers: 0, correct: 0, learned: 0, ms: 0 };
    this.changedDays.add(day);
    return day;
  }
  // One last-seen date per source card suffices for every rolling period.
  seen(path) {
    if (!this.views.has(path)) this.views.set(path, new Map(this.read(key + ':' + path, rows =>
      Array.isArray(rows) && rows.every(row => Array.isArray(row) && row.length === 2))));
    return this.views.get(path);
  }
  view(word, time = Date.now()) {
    if (!word || word.support) return;
    const path = word.chunk.path, day = localDay(time);
    const seen = this.seen(path);
    if (seen.get(word.id) !== day) {
      seen.set(word.id, day);
      this.dirty.add(path);
    }
  }
  summary(paths, period, learned, time = Date.now()) {
    const start = period ? localDay(time, 1 - period) : '', end = localDay(time);
    const result = { answers: 0, correct: 0, learned: 0, ms: 0, listens: 0, listenCorrect: 0 };
    for (const [date, day] of Object.entries(this.state.days)) {
      if (date < start || date > end) continue;
      for (const k in result) result[k] += day[k] || 0;
    }
    if (!period) result.learned = learned;
    result.views = 0;
    for (const path of new Set(paths)) {
      for (const date of this.seen(path).values()) if (date >= start && date <= end) result.views++;
    }
    return result;
  }
  studyStreak(time) {
    return Number.isInteger(this.study.streak)
      ? currentStreak(this.study, localDay(time), localDay(time, -1)) : 0;
  }
  current(time = Date.now()) {
    const { last, streak } = this.state;
    return last === localDay(time) || last === localDay(time, -1) ? streak : 0;
  }
  setGoal(goal, time = Date.now()) {
    if (!Number.isSafeInteger(goal) || goal < 1) return false;
    this.changed = true;
    this.state.goal = goal;
    this.checkGoal(time);
    return true;
  }
  checkGoal(time) {
    const s = this.state, today = localDay(time);
    const day = s.days[today];
    if (!day || day.answers < s.goal || day.met) return;
    day.met = s.goal;
    this.changedDays.add(day);
    s.streak = this.current(time) + 1;
    s.best = Math.max(s.streak, s.best);
    s.last = today;
  }
  answer(word, result, primary, learned, time = Date.now(), listening = false) {
    if (word.support) return;
    // Keep the original streak of days with a completed exercise separate from goal days.
    if (result !== 'wrong' && result !== 'hint' && this.study.lastDay !== localDay(time)) {
      this.study = { lastDay: localDay(time), streak: this.studyStreak(time) + 1 };
      this.studyChanged = true;
    }
    this.view(word, time);
    // Session retries reuse the object. Only suppress corrections on this presentation.
    const missed = this.missed.has(word);
    if (result === 'wrong') this.missed.add(word);
    else this.missed.delete(word);
    if (!primary || missed || result === 'hint' || result === 'correction') return;
    const day = this.day(time);
    day.answers++;
    if (listening) {
      day.listens = (day.listens || 0) + 1;
      day.listenCorrect = (day.listenCorrect || 0) + Number(result === 'clean');
    }
    if (result === 'clean') {
      day.correct++;
      day.learned += learned;
      this.state.run++;
    } else this.state.run = 0;
    this.checkGoal(time);
  }
  unlock(learned) {
    const labels = [];
    for (const [kind, n, label] of milestones) {
      const id = kind + n;
      if ((kind === 'learned' ? learned : this.state[kind]) >= n && !this.state.awards.includes(id)) {
        this.state.awards.push(id);
        this.changed = true;
        labels.push(label);
      }
    }
    return labels;
  }
  interact(time = Date.now()) {
    this.pause(time);
    this.since = time;
  }
  pause(time = Date.now()) {
    let start = this.since;
    this.since = undefined;
    if (start == null) return;
    const end = Math.min(time, start + 60000);
    while (start < end) {
      const next = Math.min(end, midnight(start));
      this.day(start).ms += next - start;
      start = next;
    }
  }
}
