import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackup, parseBackup, restore, dictionaryCSV, preview } from '../backup.js';
import { recordAnswer } from '../srs.js';

const book = 'vocoby-words-v1', learned = 'vocoby-chunk-v2:custom:1', srs = 'vocoby-srs-v1:custom:*';
const stats = 'vocoby-activity-v1', views = stats + ':custom';
const word = { id: 'local-1', en: 'home', translation: 'дом', variants: '', example: '', note: '', created: 1 };
const day = { answers: 7, correct: 4, learned: 2, ms: 10, updatedAt: 4 };
const card = { ...recordAnswer(null, 'clean', 10), path: 'custom' };
const data = {
  'vocoby-voice-v1': { mode: { A1: 'learn', travel: 'paused' }, later: { B2: 100, 'phrasal-verbs': 200 }, system: false, save: true, volume: 74, rate: 0.85 },
  [book]: { words: [word], stars: [['custom', [word.id]]] },
  [learned]: [word.id], [srs]: [[word.id, card]], [views]: [[word.id, '2026-03-01']],
  [stats]: { days: { '2026-03-01': day }, awards: ['run10'], best: 0, streak: 0, run: 2, goal: 50 },
  'vocoby-study-stats-v1': { lastDay: '2026-03-01', streak: 3 },
  'vocoby-selection-v1': { level: 'custom', letter: 'all' },
  'vocoby-levels-v1': { preset: 'Beginner', manual: true, custom: { A1: 100 }, current: { A1: 100 }, adaptive: true, history: [true], since: 1 },
  'vocoby-chunk-v2:a1-vocabden/chunks/a1-a-001.json:0123456789abcdef': ['a'],
  'vocoby-speech': '1', 'vocoby-view': 'typing', 'vocoby-pair-best': '42',
};
function disk(values) {
  const map = new Map(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    map, get length() { return map.size; }, key: i => [...map.keys()][i],
    getItem(k) { assert.ok(k.startsWith('vocoby-') && k !== 'vocoby-temp'); return map.get(k) ?? null; },
    setItem(k, v) { map.set(k, v); }, removeItem(k) { map.delete(k); },
  };
}
const file = createBackup(disk(data));
test('round trip only includes existing Vocoby records and replacement preserves unrelated storage', () => {
  const foreign = { other: 'private', 'vocoby-temp': 'skip' };
  const text = createBackup(disk({ ...data, ...foreign }));
  assert.deepEqual(parseBackup(text).data, data);
  const target = disk({ ...foreign, 'vocoby-smart': '0' });
  restore(target, text, 'replace');
  assert.deepEqual(target.map, disk({ ...foreign, ...data }).map);
});
test('invalid input fails before any write', () => {
  const target = disk(data);
  target.setItem = target.removeItem = () => assert.fail('write');
  const invalid = [
    '{', file.replace('"version":1', '"version":2'), file.replace('"app"', '"__proto__"'),
    file.replace('"translation"', '"constructor"'), file.replace('"stage":1', '"stage":7'),
    file.replace('2026-03-01', '2026-02-31'), file.replace('"vocoby-view"', '"vocoby-unknown"'),
    file.replace('"A1":100', '"A1":101'), file.replace('"typing"', 'true'),
    ' '.repeat(16 * 1024 * 1024 + 1),
  ];
  for (const text of invalid) assert.throws(() => restore(target, text, 'replace'), /JSON|верси|Верси|структур|ключ|16 МБ/);
});
test('merge chooses whole days, latest SRS and unique IDs, repeated import is stable', () => {
  const target = disk({ ...data, [learned]: ['another'], [srs]: [[word.id, { ...card, last: 1 }]],
    [stats]: { ...data[stats], days: { '2026-02-28': day, '2026-03-01': { ...day, answers: 12, ms: 40, updatedAt: 2 } } },
    'vocoby-view': 'columns', 'vocoby-pair-best': '55' });
  restore(target, file, 'merge');
  const result = parseBackup(createBackup(target)).data;
  assert.deepEqual(result[stats].days, { '2026-02-28': day, '2026-03-01': day });
  assert.deepEqual(result[srs], data[srs]);
  assert.deepEqual(result[learned], ['another', word.id]);
  assert.deepEqual(result[book], data[book]);
  assert.equal(result['vocoby-view'], 'columns');
  assert.equal(result['vocoby-pair-best'], '55');
  const once = new Map(target.map);
  restore(target, file, 'merge');
  assert.deepEqual(target.map, once);
});
test('conflicting personal cards keep separate references across repeated imports', () => {
  const target = disk({ [book]: { words: [{ ...word, note: 'different' }], stars: [] } });
  restore(target, file, 'merge');
  const result = parseBackup(createBackup(target)).data;
  const copy = result[book].words[1].id;
  assert.notEqual(copy, word.id);
  assert.deepEqual(result[book].stars, [['custom', [copy]]]);
  assert.deepEqual(result[learned], [copy]);
  assert.equal(result[views][0][0], copy);
  assert.equal(result[srs][0][0], copy);
  const once = new Map(target.map);
  restore(target, file, 'merge');
  assert.deepEqual(target.map, once);
});
test('quota failure rolls back deletions, updates and inserts byte for byte', () => {
  const target = disk({ 'vocoby-smart': '1', 'vocoby-view': 'choice', [learned]: '[  "a"  ]', unrelated: 'x' });
  const before = new Map(target.map);
  const write = target.setItem;
  target.setItem = (k, v) => {
    if (k === stats) throw new DOMException('Full', 'QuotaExceededError');
    write(k, v);
  };
  assert.throws(() => restore(target, file, 'replace'), /свободное место/);
  assert.deepEqual(target.map, before);
});
test('UTF-8 CSV quotes multiline fields and protects formulas', () => {
  const text = dictionaryCSV([{ ...word, en: '  =1', variants: '+1', example: 'a,"b"\nc', note: '\t@x' }]);
  assert.ok(text.startsWith('\uFEFF'));
  assert.ok(text.endsWith(`"'  =1","дом","'+1","a,""b""\nc","'\t@x"\r\n`));
});

test('preview counts installed revisions and uses personal word count from the file', () => {
  const chunks = [
    { path: 'custom', revision: '1', count: 0 },
    { path: 'a1-vocabden/chunks/a1-a-001.json', revision: 'abcdef0123456789', count: 100 },
  ];
  const summary = preview(parseBackup(file), chunks);
  assert.match(summary, /Изучено карточек — 1\nЛичных слов — 1\nВ избранном — 1/);
});

test('older daily summaries stay intact and goal streaks span both devices', () => {
  const first = { answers: 10, correct: 7, ms: 500, learned: 1, met: 10 };
  const second = { answers: 11, correct: 6, ms: 100, learned: 2, met: 10 };
  const state = { ...data[stats], streak: 1, best: 1 };
  const target = disk({ [stats]: { ...state, last: '2026-03-01', days: { '2026-03-01': first } } });
  const source = disk({ [stats]: { ...state, last: '2026-03-02', days: { '2026-03-01': second, '2026-03-02': second } } });
  restore(target, createBackup(source), 'merge');
  const result = JSON.parse(target.map.get(stats));
  assert.deepEqual(result.days['2026-03-01'], second);
  assert.equal(result.streak, 2);
  assert.equal(result.best, 2);
});

test('listening preferences and daily accuracy round trip and reject invalid counts', () => {
  const settings = { 'vocoby-view': 'listening', 'vocoby-listen-type': 'typing', 'vocoby-listen-length': 'endless', 'vocoby-listen-auto': '0',
    [stats]: { ...data[stats], days: { '2026-03-01': { ...day, listens: 3, listenCorrect: 2 } } } };
  const text = createBackup(disk(settings));
  assert.deepEqual(parseBackup(text).data, settings);
  assert.throws(() => parseBackup(text.replace('"listenCorrect":2', '"listenCorrect":4')));
  assert.throws(() => parseBackup(text.replace('endless', 'other')));
});

test('diagnostic history merges by date, rejects inconsistent totals and excludes drafts', () => {
  const key = 'vocoby-diagnostic-v1';
  const entry = { date: 1, size: 5, accuracy: 80, result: 'A1',
    rows: [{ level: 'A1', total: 5, correct: 4, wrong: 0, unknown: 1, percent: 80 }] };
  const target = disk({ [key]: [entry] });
  const text = createBackup(disk({ [key]: [{ ...entry, date: 2 }], 'vocoby-diagnostic-draft-v1': 'private' }));
  assert.ok(!text.includes('private'));
  restore(target, text, 'merge');
  assert.deepEqual(parseBackup(createBackup(target)).data[key].map(r => r.date), [2, 1]);
  assert.throws(() => createBackup(disk({ [key]: [{ ...entry, accuracy: 99 }] })));
});

test('voice preferences reject binary payloads, bad modes and unsafe values', () => {
  for (const change of [{ audio: 'mp3' }, { mode: { A1: 'anything' } }, { rate: 3 }, { volume: 101 }]) {
    const copy = JSON.parse(file);
    Object.assign(copy.data['vocoby-voice-v1'], change);
    assert.throws(() => parseBackup(JSON.stringify(copy)));
  }
});
