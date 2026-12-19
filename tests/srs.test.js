import test from 'node:test';
import assert from 'node:assert/strict';
import { recordAnswer, ReviewStore, MixedStream } from '../srs.js';
import { ChunkStream, ProgressStore } from '../dictionary.js';

test('calendar intervals cap at 60 days and early practice cannot skip a stage', () => {
  let card, now = new Date(2026, 0, 1, 12).getTime();
  for (const days of [1, 3, 7, 14, 30, 60, 60]) {
    const expected = new Date(now);
    expected.setDate(expected.getDate() + days);
    card = recordAnswer(card, 'clean', now);
    assert.equal(card.next, expected.getTime());
    card = recordAnswer(card, 'clean', now + 100);
    assert.equal(card.next, expected.getTime());
    now = card.next;
  }
  assert.equal(card.correct, 14);
  assert.equal(recordAnswer(card, 'hint', now).next, now);
  card = recordAnswer(card, 'wrong', now);
  card = recordAnswer(card, 'correction', now + 1);
  assert.equal(card.streak, 0);
  assert.equal(card.errors, 1);
  assert.equal(card.last, now + 1);
  assert.equal(card.next, now);
  assert.ok(card.unresolved);
  card = recordAnswer(card, 'clean', now + 2);
  assert.equal(card.stage, 1);
  assert.equal(card.unresolved, false);
});

test('personal lists survive reload and keep the same ID in separate collections independent', () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  const chunks = ['A1', 'travel'].map(level => ({ level, path: level, letter: 'a', count: 1 }));
  const store = new ReviewStore(storage, new ProgressStore(storage));
  store.load(chunks);
  store.record({ chunk: chunks[0], id: 'a' }, 'wrong', 100);
  store.record({ chunk: chunks[1], id: 'a' }, 'clean', 101);
  const restored = new ReviewStore(storage, new ProgressStore(storage));
  restored.load(chunks);
  assert.equal(restored.select(chunks, 'errors', 102).count, 1);
  assert.equal(restored.select(chunks, 'due', 102).count, 1);
  restored.record({ chunk: chunks[0], id: 'a' }, 'clean', 103);
  assert.equal(restored.select(chunks, 'errors', 104).count, 0);
  assert.equal(restored.select(chunks, 'due', 104).count, 0);
  assert.equal(restored.select(chunks, 'due', 200000000).count, 2);
});

test('mixed stream distributes 5/3/2 across chunks and uses remaining new cards', async () => {
  const progress = new ProgressStore({ getItem: () => null, setItem() {} });
  const store = new ReviewStore(progress.storage, progress);
  const chunks = [7, 3, 2].map((count, i) => ({ level: 'A1', letter: 'a', path: String(i), count }));
  store.load(chunks);
  const lists = chunks.map(chunk => Array.from({ length: chunk.count }, (_, i) => ({ id: chunk.path + i, en: 'e'+i, ru: 'r'+i })));
  for (const i of [1, 2]) for (const word of lists[i]) {
    store.record({ ...word, chunk: chunks[i] }, i === 1 ? 'clean' : 'wrong', 1);
    progress.add(chunks[i], word.id);
  }
  const { groups } = store.plan(chunks, 200000000);
  const stream = new MixedStream(groups.map((group, i) => new ChunkStream(group, progress,
    async path => lists[Number(path[5])], undefined, i !== 0)));
  const ids = [];
  while (!stream.done) {
    await stream.prepare();
    ids.push(stream.take([]).id);
  }
  assert.equal(ids.map(id => id[0]).join(''), '010201020100');
  assert.equal(new Set(ids).size, 12);
});

test('failed reads cannot overwrite existing progress and review records', () => {
  const storage = { getItem() { throw Error(); }, writes: 0, setItem() { this.writes++; } };
  const progress = new ProgressStore(storage);
  const reviews = new ReviewStore(storage, progress);
  const chunk = { level: 'A1', letter: 'a', path: 'a', count: 1, revision: '1' };
  reviews.load([chunk]);
  reviews.record({ chunk, id: 'a' }, 'clean');
  progress.add(chunk, 'a');
  progress.flush();
  assert.ok(progress.failed);
  assert.equal(storage.writes, 0);
});
