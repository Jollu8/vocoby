import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ChunkStream, ProgressStore } from '../dictionary.js';
import { answerLabel, normalizeAnswer, checkAnswer, makeChoices } from '../engine.js';

for (const [directory, expectedTotal] of Object.entries({
  data: null, 'data/most-1000': 1000, 'data/a1-vocabden': 898, 'data/a2-user': 877,
  'data/b1-user': 800, 'data/b2-user': 1200, 'data/c1-core': 863, 'data/c2-core': 608,
  'data/phrasal-verbs': 120, 'data/travel': 100, 'data/collocations': 100,
})) {
test(`${directory} is playable with bounded loading and unambiguous visible pairs`, async () => {
  const manifest = JSON.parse(await readFile(new URL(`../${directory}/manifest.json`, import.meta.url)));
  if (expectedTotal === null) assert.ok(manifest.total >= 30000);
  else assert.equal(manifest.total, expectedTotal);
  const progress = new ProgressStore({ getItem() { return null; }, setItem() {} });
  let requests = 0;
  const stream = new ChunkStream(manifest.chunks, progress, async path => {
    requests++;
    return JSON.parse(await readFile(new URL(`../${path.split('?')[0].replace(/^data/, directory)}`, import.meta.url)));
  });
  const active = [], matched = new Set();
  while (!stream.done || active.length) {
    while (active.length < 5) {
      await stream.prepare();
      const next = stream.take(active);
      if (!next) break;
      assert.ok(!active.some(word => word.en === next.en ||
        normalizeAnswer(answerLabel(word.ru)) === normalizeAnswer(answerLabel(next.ru))));
      active.push(next);
    }
    assert.ok(stream.queue.length <= 200);
    assert.ok(stream.requests.size <= 1);
    const word = active.shift();
    assert.ok(word, 'No stalled or silently dropped entries');
    assert.ok(!matched.has(word.id), `Duplicate ID: ${word.id}`);
    matched.add(word.id);
    progress.add(word.chunk, word.id);
  }
  assert.equal(matched.size, manifest.total);
  assert.equal(requests, manifest.chunks.length);
});
}

test('new level cards work in pairs, choice and typing, including translation alternatives', async () => {
  const { PairSession } = await import('../session.js');
  const seen = new Set();
  for (const dir of ['b1-user', 'b2-user', 'c1-core', 'c2-core']) {
    const load = async path => JSON.parse(await readFile(new URL(`../data/${dir}/${path}`, import.meta.url)));
    const chunks = (await load('manifest.json')).chunks.filter(c => dir === 'c2-core' || c.path.includes('-extra-'));
    const progress = new ProgressStore({ getItem: () => null });
    const pairs = new PairSession(() => new ChunkStream(chunks, progress,
      path => load(path.split('?')[0].slice(5)), undefined, true));
    const board = [];
    while (board.length < 5) {
      await pairs.prepare(board);
      const word = pairs.take(board, true);
      assert.ok(word);
      board.push(word);
    }
    pairs.close();
    for (const chunk of chunks) {
      for (const word of await load(chunk.path)) {
        assert.ok(!seen.has(word.en));
        seen.add(word.en);
        for (const ru of word.ru.split(', ')) {
          assert.ok(ru.trim() && checkAnswer(ru, word.ru).correct);
        }
        assert.ok(makeChoices(word, board, 'en-ru').includes(word.ru));
        assert.ok(makeChoices(word, board, 'ru-en').includes(word.en));
      }
    }
  }
  assert.equal(seen.size, 2483);
});
