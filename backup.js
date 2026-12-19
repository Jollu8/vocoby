import { historyKey, combine, estimate } from './diagnostic.js';
import { localDay, milestones } from './activity.js';
import { COLLECTIONS } from './collections.js';
import { levels, presets } from './levels.js';
import { normalizeAnswer, answerLabel } from './engine.js';

const limit = 16 * 1024 * 1024;
const words = 'vocoby-words-v1', activity = 'vocoby-activity-v1', study = 'vocoby-study-stats-v1';
const legacy = 'vocoby-progress-v1', best = 'vocoby-pair-best', exported = 'vocoby-last-export';
const chunk = 'vocoby-chunk-v2:', review = 'vocoby-srs-v1:';
const fields = ['en', 'translation', 'variants', 'example', 'note'];
const choices = new Map([
  ['vocoby-view', ['columns', 'choice', 'typing', 'listening']], ['vocoby-direction', ['en-ru', 'ru-en']],
  ['vocoby-tolerance', ['strict', 'typo']], ['vocoby-sound', ['on', 'off']],
  ['vocoby-listen-type', ['choice', 'typing']], ['vocoby-listen-length', ['15', '30', 'endless']],
  ['vocoby-listen-auto', ['0', '1']], ['vocoby-speech', ['0', '1']], ['vocoby-smart', ['0', '1']],
]);
const collections = [...COLLECTIONS.map(c => c.id), 'ungraded'];
const directories = new Set(COLLECTIONS.map(c => c.directory));
const awards = milestones.map(([kind, n]) => kind + n);

function path(value) {
  if (value === 'custom') return true;
  if (typeof value !== 'string') return false;
  const match = /^(?:([a-z0-9-]+)\/)?chunks\/(?:[abc][12]|ungraded)-[a-z](?:-extra)?-\d{3,5}\.json$/.exec(value);
  return !!match && (!match[1] || directories.has(match[1]));
}

function kind(key) {
  if (choices.has(key) || key === best) return 'setting';
  if (['vocoby-voice-v1', historyKey, words, activity, study, 'vocoby-selection-v1', 'vocoby-levels-v1'].includes(key)) return key;
  if (key === legacy) return 'progress';
  const parts = key.split(':');
  if (key.startsWith(chunk) && parts.length === 3 && path(parts[1]) &&
      (parts[1] === 'custom' ? parts[2] === '1' : /^[a-f0-9]{16}$/.test(parts[2]))) return 'progress';
  if (parts[0] === activity && parts.length === 2 && path(parts[1])) return 'views';
  if (key.startsWith(review) && parts.length === 3 && (parts[1] === 'custom'
    ? parts[2] === '*' : collections.includes(parts[1]) && /^[a-z]$/.test(parts[2]))) return 'review';
}

function check(ok, message = 'Некорректная структура или значения в резервной копии.') {
  if (!ok) throw Error(message);
}
function object(value, required, optional = []) {
  check(value && typeof value === 'object' && !Array.isArray(value));
  if (required) {
    check(required.every(k => Object.hasOwn(value, k)));
    check(Object.keys(value).every(k => required.includes(k) || optional.includes(k)));
  }
}
function number(n, min = 0, max = Number.MAX_SAFE_INTEGER) {
  check(Number.isSafeInteger(n) && n >= min && n <= max);
}
function time(n) { number(n, 0, 8640000000000000); }
function date(s) {
  check(typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s))
    && new Date(s).toISOString().slice(0, 10) === s);
}
function id(s) {
  check(typeof s === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(s) && !Object.hasOwn(Object.prototype, s) && s !== 'prototype');
}
function unique(list, validate) {
  check(Array.isArray(list));
  const seen = new Set();
  for (const item of list) {
    const key = validate(item) ?? item;
    check(!seen.has(key));
    seen.add(key);
  }
}
function pairs(list, validate) {
  unique(list, entry => {
    check(Array.isArray(entry) && entry.length === 2);
    validate(...entry);
    return entry[0];
  });
}
function validate(key, v) {
  switch (kind(key)) {
    case 'setting':
      if (key === best) check(typeof v === 'string' && /^\d+$/.test(v) && Number.isSafeInteger(Number(v)));
      else check(choices.get(key).includes(v));
      break;
    case 'progress': unique(v, id); break;
    case 'views': pairs(v, (i, d) => { id(i); date(d); }); break;
    case 'review':
      pairs(v, (i, card) => {
        id(i);
        object(card, ['correct', 'errors', 'streak', 'stage', 'next', 'last', 'path'], ['unresolved']);
        check(path(card.path) && (key === review + 'custom:*') === (card.path === 'custom'));
        number(card.correct); number(card.errors); number(card.streak, 0, card.correct);
        number(card.stage, 0, 6); time(card.next); time(card.last);
        if ('unresolved' in card) check(typeof card.unresolved === 'boolean');
      });
      break;
    case words:
      object(v, ['words', 'stars']);
      unique(v.words, w => {
        object(w, [...fields, 'id', 'created']);
        id(w.id); time(w.created);
        check(fields.every(f => typeof w[f] === 'string'));
        check(normalizeAnswer(w.en) && normalizeAnswer(answerLabel(w.translation)));
        return w.id;
      });
      pairs(v.stars, (p, ids) => { check(path(p)); unique(ids, id); });
      break;
    case study:
      object(v, ['lastDay', 'streak']); date(v.lastDay); number(v.streak);
      break;
    case historyKey:
      check(Array.isArray(v) && v.length <= 20);
      unique(v, entry => {
        object(entry, ['date', 'size', 'rows', 'accuracy', 'result']);
        time(entry.date);
        check([5, 15].includes(entry.size) && Array.isArray(entry.rows) && entry.rows.length > 0);
        let total = 0, correct = 0, previous = -1;
        for (const row of entry.rows) {
          object(row, ['level', 'total', 'correct', 'wrong', 'unknown', 'percent']);
          check(levels.indexOf(row.level) > previous);
          previous = levels.indexOf(row.level);
          number(row.total, 1, entry.size);
          number(row.correct); number(row.wrong); number(row.unknown);
          check(row.total === row.correct + row.wrong + row.unknown);
          check(row.percent === Math.round(100 * row.correct / row.total));
          total += row.total;
          correct += row.correct;
        }
        check(entry.accuracy === Math.round(100 * correct / total) && entry.result === estimate(entry.rows));
        return entry.date;
      });
      break;
    case activity:
      object(v, ['days', 'goal', 'run', 'best', 'streak', 'awards'], ['last']);
      number(v.goal, 1); number(v.run); number(v.best); number(v.streak, 0, v.best);
      if ('last' in v) date(v.last);
      unique(v.awards, a => check(awards.includes(a)));
      object(v.days);
      for (const [d, day] of Object.entries(v.days)) {
        date(d);
        object(day, ['answers', 'correct', 'learned', 'ms'], ['met', 'updatedAt', 'listens', 'listenCorrect']);
        if ('listens' in day || 'listenCorrect' in day) {
          number(day.listens, 0, day.answers);
          number(day.listenCorrect, 0, Math.min(day.correct, day.listens));
          check(day.listens - day.listenCorrect <= day.answers - day.correct);
        }
        number(day.answers); number(day.correct, 0, day.answers); number(day.learned, 0, day.correct); number(day.ms);
        if ('met' in day) number(day.met, 1, day.answers);
        if ('updatedAt' in day) time(day.updatedAt);
      }
      break;
    case 'vocoby-selection-v1':
      object(v, ['level', 'letter']);
      check([...collections, 'all', 'mixed', 'favorites', 'custom', 'errors', 'due'].includes(v.level));
      check(typeof v.letter === 'string' && /^(all|[a-z])$/.test(v.letter));
      break;
    case 'vocoby-voice-v1':
      object(v, ['mode', 'later', 'save', 'volume', 'rate', 'system']);
      object(v.mode, [], [...levels, 'demo']);
      object(v.later, [], [...levels, 'demo']);
      for (const mode of Object.values(v.mode)) check(['full', 'learn', 'paused', 'local'].includes(mode));
      for (const until of Object.values(v.later)) time(until);
      check(typeof v.save === 'boolean' && typeof v.system === 'boolean');
      number(v.volume, 0, 100);
      check([0.7, 0.85, 1, 1.15].includes(v.rate));
      break;
    case 'vocoby-levels-v1':
      object(v, ['preset', 'custom', 'current', 'adaptive', 'manual', 'history', 'since']);
      check(typeof v.preset === 'string' && Object.hasOwn(presets, v.preset));
      check(typeof v.manual === 'boolean' && typeof v.adaptive === 'boolean');
      check(Array.isArray(v.history) && v.history.length <= 50 && v.history.every(x => typeof x === 'boolean'));
      number(v.since);
      for (const weights of [v.custom, v.current]) {
        object(weights, [], levels);
        for (const n of Object.values(weights)) number(n, 1, 100);
        check(Object.values(weights).reduce((a, b) => a + b, 0) === 100);
      }
      break;
    default: throw Error('Неизвестный ключ резервной копии.');
  }
}

function snapshot(storage) {
  const values = new Map();
  try {
    check(Number.isInteger(storage.length));
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (kind(key)) values.set(key, storage.getItem(key));
    }
  } catch { throw Error('Нет доступа к хранилищу браузера.'); }
  return values;
}
function decode(values) {
  const data = Object.create(null);
  for (const [key, raw] of values) {
    try {
      data[key] = kind(key) === 'setting' ? raw : JSON.parse(raw);
      validate(key, data[key]);
    } catch { throw Error('Не удалось прочитать локальные данные (' + key + ').'); }
  }
  return data;
}
function size(bytes) { check(bytes <= limit, 'Размер копии превышает 16 МБ.'); }
export function createBackup(storage) {
  const result = JSON.stringify({ app: 'vocoby', version: 1, createdAt: new Date().toISOString(), data: decode(snapshot(storage)) });
  size(new Blob([result]).size);
  return result;
}
export function parseBackup(text) {
  size(new Blob([text]).size);
  let file;
  try { file = JSON.parse(text); } catch { throw Error('Файл повреждён или содержит неверный JSON.'); }
  object(file, ['app', 'version', 'createdAt', 'data']);
  check(file.app === 'vocoby', 'Выберите резервную копию Vocoby.');
  check(file.version === 1, 'Версия резервной копии не поддерживается.');
  check(typeof file.createdAt === 'string' && Number.isFinite(Date.parse(file.createdAt))
    && new Date(file.createdAt).toISOString() === file.createdAt);
  object(file.data);
  for (const [key, value] of Object.entries(file.data)) validate(key, value);
  return file;
}

const union = (a, b) => [...new Set([...a, ...b])];
function mergeWords(a, b, renamed) {
  const records = new Map(a.words.map(w => [w.id, w]));
  const reserved = new Set(b.words.map(w => w.id));
  for (const word of b.words) {
    let key = word.id, n = 0;
    while (records.has(key) || (n && reserved.has(key))) {
      const other = records.get(key);
      if ((!n || !reserved.has(key)) && other && [...fields, 'created'].every(f => other[f] === word[f])) break;
      key = word.id.slice(0, 230) + '-copy-' + ++n;
    }
    if (key !== word.id) renamed.set(word.id, key);
    records.set(key, { ...word, id: key });
  }
  const stars = new Map(a.stars);
  for (const [p, ids] of b.stars) {
    stars.set(p, union(stars.get(p) || [], p === 'custom' ? ids.map(i => renamed.get(i) ?? i) : ids));
  }
  return { words: [...records.values()], stars: [...stars] };
}
function newerDay(a, b) {
  return (b.updatedAt || 0) - (a.updatedAt || 0) || b.answers - a.answers || b.ms - a.ms || (b.met || 0) - (a.met || 0);
}
function mergeActivity(a, b) {
  const days = { ...a.days };
  const last = Object.keys({ ...days, ...b.days }).sort().at(-1);
  const recent = last && b.days[last] && (!days[last] || newerDay(days[last], b.days[last]) > 0) ? b : a;
  for (const [date, day] of Object.entries(b.days)) {
    if (!days[date] || newerDay(days[date], day) > 0) days[date] = day;
  }
  const merged = { ...a, days, run: recent.run, awards: union(a.awards, b.awards), best: Math.max(a.best, b.best) };
  // Joining adjacent completed dates can extend a streak across devices.
  let previous, streak = 0;
  for (const d of Object.keys(days).sort()) {
    if (!days[d].met) continue;
    const t = Date.parse(d);
    streak = t - previous === 86400000 ? streak + 1 : 1;
    previous = t;
    merged.last = d;
    merged.streak = streak;
    merged.best = Math.max(merged.best, streak);
  }
  return merged;
}
function merge(current, incoming) {
  const renamed = new Map();
  if (incoming[words]) current[words] = mergeWords(current[words] || { words: [], stars: [] }, incoming[words], renamed);
  for (const [key, b] of Object.entries(incoming)) {
    const a = current[key];
    const remap = i => key.split(':')[1] === 'custom' ? renamed.get(i) ?? i : i;
    const type = kind(key);
    if (type === 'progress') current[key] = union(a || [], b.map(remap));
    else if (type === 'review' || type === 'views') {
      const map = new Map(a);
      for (const [i, record] of b) {
        const id = remap(i), old = map.get(id);
        if (!old || (type === 'review' ? record.last > old.last : record > old)) map.set(id, record);
      }
      current[key] = [...map];
    } else if (a === undefined) current[key] = b;
    else if (key === historyKey) current[key] = combine(a, b);
    else if (key === activity) current[key] = mergeActivity(a, b);
    else if (key === best) current[key] = String(Math.max(Number(a), Number(b)));
    else if (key === study && (b.lastDay > a.lastDay || (b.lastDay === a.lastDay && b.streak > a.streak))) current[key] = b;
  }
  return current;
}

// Free space first. Reverse order frees any growth before restoring the original bytes.
function commit(storage, before, data) {
  const after = new Map(Object.entries(data).map(([k, v]) => [k, kind(k) === 'setting' ? v : JSON.stringify(v)]));
  const keys = union(before.keys(), after.keys()).filter(k => before.get(k) !== after.get(k));
  const delta = k => (after.get(k)?.length ?? -k.length) - (before.get(k)?.length ?? -k.length);
  keys.sort((a, b) => delta(a) - delta(b));
  const write = (map, k) => map.has(k) ? storage.setItem(k, map.get(k)) : storage.removeItem(k);
  const done = [];
  try {
    for (const k of keys) {
      write(after, k);
      done.push(k);
    }
  } catch {
    let failed = false;
    for (const k of done.reverse()) {
      try { write(before, k); } catch { failed = true; }
    }
    check(!failed, 'Не удалось завершить откат. Проверьте доступ к хранилищу и восстановите копию.');
    throw Error('Запись не удалась. Исходные данные сохранены. Проверьте свободное место в браузере.');
  }
}
export function restore(storage, text, mode) {
  check(['merge', 'replace'].includes(mode));
  const { data } = parseBackup(text);
  const before = snapshot(storage);
  commit(storage, before, mode === 'merge' ? merge(decode(before), data) : data);
}

export function dictionaryCSV(list) {
  const quote = value => {
    if (/^[\s\p{Cf}]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(value)) value = "'" + value;
    return '"' + value.replaceAll('"', '""') + '"';
  };
  return '\uFEFF' + [fields, ...list.map(w => fields.map(f => w[f]))]
    .map(row => row.map(quote).join(',')).join('\r\n') + '\r\n';
}

function download(name, text, type) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  document.body.append(link);
  try { link.click(); }
  finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
}
export function preview({ createdAt, data }, chunks = []) {
  // Match ProgressStore.count for installed revisions without loading dictionary files.
  const current = new Map(chunks.map(c => [chunk + c.path + ':' + c.revision,
    c.path === 'custom' ? data[words]?.words.length || 0 : c.count]));
  let learned = 0, hasChunks = false;
  for (const [k, ids] of Object.entries(data)) {
    if (!k.startsWith(chunk)) continue;
    hasChunks = true;
    learned += current.size ? Math.min(ids.length, current.get(k) || 0) : ids.length;
  }
  if (!hasChunks) learned = data[legacy]?.length || 0;
  const book = data[words];
  const count = book?.stars.reduce((sum, [, ids]) => sum + ids.length, 0) || 0;
  return [new Date(createdAt).toLocaleString('ru-RU'), 'Изучено карточек — ' + learned,
    'Личных слов — ' + (book?.words.length || 0), 'В избранном — ' + count].join('\n');
}
export function setupBackup($, storage, flush, getChunks) {
  const dialog = $('restore-dialog'), input = $('backup-file');
  let pending;
  function message(text) {
    $(dialog.open ? 'restore-status' : 'backup-status').textContent = text;
  }
  function showDate(value) {
    $('backup-date').textContent = value ? 'Последний экспорт — ' + new Date(value).toLocaleString('ru-RU') : 'Копии ещё не создавались';
  }
  try { showDate(storage.getItem(exported)); } catch {}
  function save() {
    try {
      flush();
      const now = new Date();
      download('vocoby-backup-' + localDay(now) + '.json', createBackup(storage), 'application/json');
      showDate(now);
      try { storage.setItem(exported, now.toISOString()); }
      catch { message('Скачивание началось, но дату сохранить не удалось.'); return; }
      message('Скачивание началось. Проверьте файл в загрузках.');
    } catch (e) { message(e.message); }
  }
  $('backup-save').addEventListener('click', save);
  $('backup-before').addEventListener('click', save);
  $('backup-csv').addEventListener('click', () => {
    try {
      const list = decode(new Map([[words, storage.getItem(words) || '{"words":[],"stars":[]}']]))[words].words;
      check(list.length, 'Личный словарь пока пуст.');
      download('vocoby-words-' + localDay() + '.csv', dictionaryCSV(list), 'text/csv;charset=utf-8');
      message('Началось скачивание CSV.');
    } catch (e) { message(e.message); }
  });
  $('backup-open').addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    input.value = '';
    $('backup-open').disabled = true;
    try {
      size(file.size);
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
      catch { throw Error('Не удалось прочитать файл. Выберите JSON в кодировке UTF-8.'); }
      $('backup-preview').textContent = preview(parseBackup(text), getChunks());
      pending = text;
      message('');
      $('restore-status').textContent = '';
      dialog.showModal();
    } catch (e) { message(e.message); }
    finally { $('backup-open').disabled = false; }
  });
  dialog.addEventListener('close', () => { pending = undefined; });
  $('backup-cancel').addEventListener('click', () => dialog.close());
  for (const mode of ['merge', 'replace']) {
    $('backup-' + mode).addEventListener('click', () => {
      if (mode === 'replace' && !window.confirm('Заменить все данные Vocoby на этом устройстве? Данные вне копии будут удалены.')) return;
      try {
        flush();
        restore(storage, pending, mode);
      } catch (e) { message(e.message); return; }
      window.location.reload();
    });
  }
}
