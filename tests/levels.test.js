import test from 'node:test';
import assert from 'node:assert/strict';
import { levels, presets, normalize, changeWeight, adjust, track, LevelStream, levelConflict, independentAttempts } from '../levels.js';
import { MixedStream } from '../srs.js';
import { ChunkStream } from '../dictionary.js';
import { PairSession } from '../session.js';

test('presets, unavailable levels, zero weights and slider rounding', () => {
  for (const weights of Object.values(presets)) assert.deepEqual(normalize(weights, levels), weights);
  assert.deepEqual(normalize(presets.Advanced, ['B2', 'C1']), { B2: 29, C1: 71 });
  assert.deepEqual(normalize(presets.Proficiency, ['A1', 'A2']), { A1: 50, A2: 50 });
  assert.deepEqual(normalize({ A1: 0, A2: 0 }, ['A1', 'A2']), { A1: 50, A2: 50 });
  assert.deepEqual(changeWeight({ A1: 100 }, 'A1', 0), { A1: 100 });
  for (let n = 0; n <= 100; n++) {
    const next = changeWeight(presets.Elementary, 'B1', n);
    assert.equal(next.B1 || 0, n);
    assert.equal(Object.values(next).reduce((a, b) => a + b), 100);
  }
});

test('adaptive window, cooldown, boundaries and immutable preset', () => {
  const state = { current: presets.Beginner, history: [], since: 0 };
  const submit = (count, correct) => { for (let i = 0; i < count; i++) track(state, correct); };
  submit(29, true);
  assert.equal(state.current.A1, 70);
  submit(1, true);
  assert.equal(state.current.A1, 65);
  submit(24, true);
  assert.equal(state.current.A1, 65);
  submit(1, true);
  assert.equal(state.current.A1, 60);
  submit(25, false);
  assert.equal(state.history.length, 50);
  assert.equal(state.current.A1, 65);
  assert.equal(presets.Beginner.A1, 70);
  for (const accuracy of [.75, .9]) assert.deepEqual(adjust(presets.Elementary, accuracy), presets.Elementary);
  assert.deepEqual(adjust(presets.Elementary, .91), { A1: 20, A2: 55, B1: 25 });
  assert.deepEqual(adjust({ C1: 100 }, .3), { C1: 100 });
});

function stream(counts, weights) {
  const chunks = Object.entries(counts).map(([level, count]) => ({ level, count, path: level }));
  return new LevelStream(chunks, group => new ChunkStream(group,
    { get: () => new Set(), count: () => 0, migrate() {} },
    async (path, signal, chunk) => Array.from({ length: chunk.count }, (_, i) => {
      const id = chunk.level + i;
      return { id, en: id, ru: 'слово' + id };
    })), () => weights);
}

test('1000 weighted draws across lazy sources', async () => {
  const source = new MixedStream([stream({ A2: 800, B1: 800, B2: 800 }, presets.Intermediate)]);
  const counts = { A2: 0, B1: 0, B2: 0 };
  for (let i = 0; i < 1000; i++) {
    await source.prepare();
    assert.ok(source.queue.length <= 5);
    counts[source.take([]).chunk.level]++;
  }
  assert.deepEqual(counts, { A2: 150, B1: 600, B2: 250 });
  source.close();
});

test('SRS selects category before level and falls back after exhaustion', async () => {
  const weights = { A1: 99, A2: 1 };
  const source = new MixedStream([stream({ A1: 2 }, weights), stream({ A2: 5 }, weights), stream({}, weights)]);
  await source.prepare();
  assert.deepEqual(source.queue.map(word => word.chunk.level), ['A1', 'A2', 'A1', 'A2', 'A2']);
  while (!source.done) {
    await source.prepare();
    assert.ok(source.take([]));
  }
});

test('conflicts and endless pairs with a tiny mixed pool', async () => {
  const first = { id: 'a', en: 'Light', ru: 'свет, лёгкий' };
  assert.ok(levelConflict(first, { id: 'b', en: ' light ', ru: 'лампа' }));
  assert.ok(levelConflict(first, { id: 'c', en: 'easy', ru: 'простой, легкий' }));
  const pairs = new PairSession(() => new MixedStream([stream({ A1: 1, A2: 1 }, presets.Beginner)], levelConflict));
  for (let i = 0; i < 50; i++) {
    await pairs.prepare([]);
    const word = pairs.take([], true);
    assert.ok(word);
    pairs.answer(word);
  }
  assert.equal(pairs.turn, 50);
});

test('only independent attempts count, including one error per failed pair', () => {
  const results = [];
  const attempt = independentAttempts(correct => results.push(correct));
  const first = {}, second = {}, hinted = {};
  attempt(first, 'wrong');
  attempt(second, 'wrong', false);
  attempt(first, 'wrong');
  attempt(first, 'correction');
  attempt(first, 'clean');
  attempt(second, 'clean');
  attempt(hinted, 'hint');
  attempt(hinted, 'clean');
  attempt({ support: true }, 'clean');
  attempt({}, 'clean');
  assert.deepEqual(results, [false, true]);
});
