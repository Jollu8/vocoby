import test from 'node:test';
import assert from 'node:assert/strict';
import { questions, score, diagnosticStore, combine, historyKey } from '../diagnostic.js';
import { levels } from '../levels.js';

function sample(counts, miss = 'ошибка', ids = levels) {
  const items = [], answers = [];
  counts.forEach((correct, i) => {
    for (let j = 0; j < 5; j++) {
      items.push({ chunk: { level: ids[i] }, en: 'yes', ru: 'да', options: ['да', 'нет'] });
      answers.push(j < correct ? 'да' : miss);
    }
  });
  return { items, answers, size: 5 };
}

test('all correct, all incorrect and all unknown', () => {
  const perfect = score(sample(levels.map(() => 5)));
  assert.equal(perfect.result, 'C2');
  assert.equal(perfect.accuracy, 100);
  for (const miss of ['ошибка', null]) {
    const report = score(sample(levels.map(() => 0), miss));
    assert.equal(report.result, 'ниже A1');
    assert.equal(report.accuracy, 0);
    assert.ok(report.rows.every(row => row.unknown === (miss ? 0 : 5) && row.wrong === (miss ? 5 : 0)));
  }
});

test('contiguous mastery, conflicting results and missing levels', () => {
  assert.equal(score(sample([5, 5, 4, 3, 1, 0])).result, 'B1+');
  assert.equal(score(sample([5, 1, 4, 0])).result, 'A1 – B1');
  assert.equal(score(sample([5, 5], null, ['A1', 'B1'])).result, 'A1 – B1');
  assert.equal(score(sample([5, 1, 2])).result, 'A1');
  const short = sample([5]);
  short.items.length = short.answers.length = 2;
  assert.equal(score(short).result, 'Мало данных');
});

test('offline sampling skips unavailable chunks, ungraded cards and ambiguous translations', async () => {
  const chunks = ['A1', 'A2', 'custom', 'ungraded', 'B1'].map(level => ({ level, path: level, revision: 1 }));
  const words = ['мир', 'кот', 'дом', 'нос', 'нос, нюх'].map((ru, id) => ({ id, en: 'word' + id, ru }));
  const load = async path => {
    if (path.includes('B1')) throw Error('offline');
    return words;
  };
  const items = await questions(chunks, 15, load);
  assert.equal(items.length, 4);
  assert.equal(new Set(items.map(w => w.en)).size, 4);
  for (const w of items) {
    assert.ok(['A1', 'A2'].includes(w.chunk.level));
    assert.equal(new Set(w.options).size, 4);
    assert.ok(w.options.includes(w.ru) && !w.options.includes('нос, нюх'));
  }
  assert.deepEqual(await questions(chunks, 5, async () => words.slice(0, 3)), []);
});

test('resuming a test and completing it only writes diagnostic keys', () => {
  const disk = new Map([['vocoby-srs-v1:A1:a', 'original'], ['vocoby-chunk-v2:a:1', 'original']]);
  const storage = { getItem: k => disk.get(k), setItem: (k, v) => disk.set(k, v), removeItem: k => disk.delete(k) };
  const draft = sample([5]);
  draft.answers.pop();
  diagnosticStore(storage).save(draft);
  const store = diagnosticStore(storage);
  const resumed = store.resume();
  assert.deepEqual(resumed, draft);
  resumed.answers.push(null);
  store.save(resumed);
  assert.equal(store.resume(), null);
  assert.equal(store.history()[0].accuracy, 80);
  disk.delete(historyKey);
  assert.deepEqual([...disk.values()], ['original', 'original']);
  const list = Array.from({ length: 25 }, (_, i) => score(resumed, i));
  assert.deepEqual(combine(list, list), list.reverse().slice(0, 20));
});

test('both formats use several chunks per level, distinct prompts and four translations', async () => {
  const chunks = levels.flatMap(level => Array.from({ length: 6 }, (_, i) => ({ level, path: level + i })));
  for (const size of [5, 15]) {
    const paths = new Set();
    const items = await questions(chunks, size, async path => {
      paths.add(path);
      const prefix = path.slice(5, 8);
      return Array.from({ length: 30 }, (_, i) => ({
        id: prefix + i, en: prefix + i, ru: 'перевод ' + prefix + i, pos: i % 2 ? 'verb' : 'noun',
      }));
    });
    assert.equal(paths.size, 18);
    assert.equal(new Set(items.map(w => w.en)).size, size * 6);
    for (const level of levels) {
      const group = items.filter(w => w.chunk.level === level);
      assert.equal(group.length, size);
      assert.ok(group.every(w => w.options.length === 4 && w.options.includes(w.ru)));
    }
  }
});

test('malformed local records do not prevent opening diagnostics', () => {
  const store = diagnosticStore({ getItem: () => '{}' });
  assert.equal(store.resume(), null);
  assert.deepEqual(store.history(), []);
});
