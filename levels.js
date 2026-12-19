import { normalizeAnswer, answerVariants } from './engine.js';

export function levelConflict(a, b) {
  if (a.id === b.id || normalizeAnswer(a.en) === normalizeAnswer(b.en)) return true;
  const translations = answerVariants(a.ru);
  return answerVariants(b.ru).some(value => translations.includes(value));
}

export const levels = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
export const presets = {
  Beginner: { A1: 70, A2: 30 },
  Elementary: { A1: 20, A2: 60, B1: 20 },
  Intermediate: { A2: 15, B1: 60, B2: 25 },
  'Intermediate+': { B1: 45, B2: 45, C1: 10 },
  'Upper-Intermediate': { B1: 15, B2: 60, C1: 25 },
  Advanced: { B2: 25, C1: 60, C2: 15 },
  Proficiency: { B2: 10, C1: 40, C2: 50 },
};

// Largest remainders keep integer percentages exact after filtering.
export function normalize(weights, available, total = 100) {
  let selected = available.filter(id => Number.isFinite(weights[id]) && weights[id] > 0);
  const sum = selected.reduce((n, id) => n + weights[id], 0);
  if (!sum) selected = available;
  const share = id => sum ? total * weights[id] / sum : total / selected.length;
  const result = Object.fromEntries(selected.map(id => [id, Math.floor(share(id))]));
  const left = total - Object.values(result).reduce((a, b) => a + b, 0);
  const remainder = id => share(id) - result[id];
  for (const id of [...selected].sort((a, b) => remainder(b) - remainder(a)).slice(0, left)) result[id]++;
  return Object.fromEntries(selected.filter(id => result[id]).map(id => [id, result[id]]));
}

export function changeWeight(weights, id, value) {
  const others = Object.keys(weights).filter(key => key !== id);
  if (!others.length) return { [id]: 100 };
  return { ...normalize(weights, others, 100 - value), ...(value ? { [id]: value } : {}) };
}

export function adjust(weights, accuracy) {
  if (accuracy >= .75 && accuracy <= .9) return weights;
  const order = accuracy > .9 ? levels : [...levels].reverse();
  const ids = order.filter(id => weights[id]);
  // Keep each selected level eligible, even at the edge of the range.
  const from = ids.slice(0, -1).sort((a, b) => weights[b] - weights[a])[0];
  if (!from || weights[from] <= 1) return weights;
  const to = ids[ids.indexOf(from) + 1];
  const delta = Math.min(5, weights[from] - 1);
  return { ...weights, [from]: weights[from] - delta, [to]: weights[to] + delta };
}

export function track(state, correct) {
  state.history = [...state.history, correct].slice(-50);
  state.since++;
  if (state.history.length < 30 || state.since < 25) return;
  const accuracy = state.history.filter(Boolean).length / state.history.length;
  const next = adjust(state.current, accuracy);
  if (next !== state.current) {
    state.current = next;
    state.since = 0;
  }
}

// A retry reuses the same card object, including after a hint.
export function independentAttempts(onAnswer) {
  const assisted = new WeakSet();
  return (word, result, primary = true) => {
    if (word.support || assisted.has(word)) return;
    if (result !== 'clean') assisted.add(word);
    if (primary && (result === 'wrong' || result === 'clean')) onAnswer(result === 'clean');
  };
}

// Each SRS category owns its own weighted round-robin counters.
export class LevelStream {
  constructor(chunks, create, weights) {
    this.weights = weights;
    this.queue = [];
    this.entries = [...new Set(chunks.map(chunk => chunk.level))].map(id => ({
      id, credit: 0, source: create(chunks.filter(chunk => chunk.level === id)),
    }));
  }
  get done() { return !this.queue.length && this.entries.every(entry => entry.source.done); }
  close() {
    this.closed = true;
    for (const entry of this.entries) entry.source.close();
  }
  pick(pool, weights) {
    let best = pool[0], sum = 0;
    for (const entry of pool) {
      const weight = weights[entry.id] || 1;
      sum += weight;
      entry.credit += weight;
      if (entry.credit > best.credit) best = entry;
    }
    best.credit -= sum;
    return best;
  }
  async prepare() {
    while (!this.closed && !this.queue.length && !this.done) {
      const pool = this.entries.filter(entry => !entry.source.done);
      const weights = this.weights();
      // Vary the starting point so short lessons can also reach 1% levels.
      if (!this.started && pool.length > 1) {
        const offset = Math.floor(Math.random() * 100);
        for (let i = 0; i < offset; i++) this.pick(pool, weights);
      }
      this.started = true;
      const best = this.pick(pool, weights);
      await best.source.prepare();
      if (this.closed) return;
      if (best.source.queue.length) this.queue.push(best.source.queue.shift());
      else if (!best.source.done) throw Error('Empty level stream');
    }
  }
}

export function setupLevels($, storage, available, restart, onFailure) {
  const key = 'vocoby-levels-v1';
  let saved;
  try { saved = JSON.parse(storage.getItem(key)); } catch {}
  const preset = Object.hasOwn(presets, saved?.preset) ? saved.preset : 'Beginner';
  const custom = normalize(saved?.custom || presets[preset], available);
  const base = () => normalize(state.manual ? state.custom : presets[state.preset], available);
  const state = { preset, custom, manual: !!saved?.manual, adaptive: !!saved?.adaptive,
    history: Array.isArray(saved?.history) ? saved.history.filter(x => typeof x === 'boolean').slice(-50) : [],
    since: Number.isInteger(saved?.since) ? saved.since : 0 };
  state.current = normalize(saved?.current || base(), Object.keys(base()));
  if (Object.keys(base()).some(id => !state.current[id])) state.current = base();
  const select = $('mix-preset');
  for (const name of Object.keys(presets)) select.add(new Option(name, name));
  select.add(new Option('Своя настройка', 'manual'));
  const controls = new Map();
  let filtered = available;
  const weights = () => {
    const current = state.adaptive ? state.current : base();
    return normalize(current, filtered.filter(id => current[id]));
  };
  function display(values = base()) {
    select.value = state.manual ? 'manual' : state.preset;
    $('mix-adaptive').checked = state.adaptive;
    const committed = base();
    for (const [id, { check, slider, label }] of controls) {
      check.checked = !!values[id];
      check.disabled = check.checked && Object.keys(values).length === 1;
      slider.value = values[id] || 0;
      slider.disabled = !!committed[id] && Object.keys(committed).length === 1;
      label.textContent = slider.value + '%';
    }
    const distribution = Object.entries(weights()).map(([id, n]) => id + ' ' + n + '%').join(' · ');
    $('mix-current').textContent = distribution ? 'Сейчас · ' + distribution : 'Для этой буквы нет выбранных уровней';
    $('mix-reset').textContent = 'Восстановить ' + state.preset;
  }
  function save() {
    try { storage.setItem(key, JSON.stringify(state)); } catch { onFailure(); }
  }
  function reset() {
    state.current = base();
    state.history = [];
    state.since = 0;
    save();
    restart();
  }
  function edit(values) {
    state.manual = true;
    state.custom = values;
    reset();
  }
  for (const id of available) {
    const row = document.createElement('div');
    row.className = 'mix-row';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.setAttribute('aria-label', 'Уровень ' + id);
    const name = document.createElement('span');
    name.textContent = id;
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = 0;
    slider.max = 100;
    slider.setAttribute('aria-label', 'Доля ' + id + ' в процентах');
    const label = document.createElement('span');
    controls.set(id, { check, slider, label });
    for (const item of [check, name, slider, label]) row.append(item);
    $('mix-rows').append(row);
    check.addEventListener('change', () => edit(changeWeight(base(), id,
      check.checked ? Math.round(100 / (Object.keys(base()).length + 1)) : 0)));
    slider.addEventListener('input', () => display(changeWeight(base(), id, Number(slider.value))));
    slider.addEventListener('change', () => edit(changeWeight(base(), id, Number(slider.value))));
  }
  select.addEventListener('change', () => {
    state.manual = select.value === 'manual';
    if (!state.manual) state.preset = select.value;
    reset();
  });
  $('mix-reset').addEventListener('click', () => {
    state.manual = false;
    reset();
  });
  $('mix-adaptive').addEventListener('change', () => {
    state.adaptive = $('mix-adaptive').checked;
    save();
    display();
  });
  return {
    weights,
    filter(chunks) {
      filtered = available.filter(id => chunks.some(chunk => chunk.level === id && chunk.count));
      display();
      const selected = weights();
      return chunks.filter(chunk => selected[chunk.level]);
    },
    answer(correct) {
      if (!state.adaptive) return;
      const previous = state.current;
      track(state, correct);
      if (previous !== state.current) display();
      save();
    },
  };
}
