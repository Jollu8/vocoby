import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ChunkStream, ProgressStore } from '../dictionary.js';
import { PairSession, StudySession, ListeningSession } from '../session.js';
import { ReviewStore, MixedStream } from '../srs.js';
import { LevelStream, levelConflict } from '../levels.js';
import { shuffle } from '../engine.js';

const read = path => JSON.parse(readFileSync(new URL('../data/b2-user/' + path, import.meta.url)));
const { chunks, total } = read('manifest.json');
const fetchWords = async (_, signal, chunk) => read(chunk.path);
function storage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

test('published B2 pairs exhaust every chunk before cycling, including after reload', async () => {
  const words = chunks.flatMap(chunk => read(chunk.path));
  assert.deepEqual([chunks.length, total, new Set(words.map(w => w.id)).size,
    new Set(words.map(w => w.en)).size], [48, 1200, 1200, 1200]);
  for (const reload of [false, true]) {
    const saved = storage(), seen = new Set(), board = [];
    let progress, session, last;
    for (let turn = 0; turn <= total; turn++) {
      if (!turn || reload && turn === 100) {
        session?.close();
        board.length = 0;
        progress = new ProgressStore(saved);
        session = new PairSession(cycle => new ChunkStream(cycle ? shuffle(chunks, () => .5) : chunks,
          progress, fetchWords, undefined, cycle), total);
      }
      while (board.length < 5) {
        await session.prepare(board);
        const card = session.take(board, true);
        if (!card) break;
        assert.ok(!seen.has(card.id) || turn === total);
        board.push(card);
      }
      const word = board.shift();
      assert.ok(word);
      if (turn === total) {
        assert.notEqual(word.id, last);
        assert.equal(chunks.reduce((n, c) => n + progress.count(c), 0), total);
        break;
      }
      assert.equal(session.answer(word), true);
      progress.add(word.chunk, word.id);
      progress.flush();
      last = word.id;
      seen.add(last);
      if ([100, 500, total].includes(turn + 1)) assert.equal(seen.size, turn + 1);
    }
    session.close();
  }
});

test('B2 choice lessons and endless listening keep distinct prompts and stable previews', async () => {
  const progress = new ProgressStore(storage());
  const source = () => new ChunkStream(chunks, progress, fetchWords);
  const listening = new ListeningSession(source, Infinity);
  const seen = new Set();
  for (let i = 0; i <= total; i++) {
    await listening.prepare();
    const preview = listening.peek();
    const word = listening.take([]);
    assert.equal(word, preview);
    assert.equal(seen.has(word.id), i === total);
    seen.add(word.id);
    listening.answer(word);
  }
  listening.close();
  seen.clear();
  for (let i = 0; i < total / 15; i++) {
    const lesson = new StudySession(source());
    while (!lesson.done) {
      await lesson.prepare();
      const word = lesson.take([]);
      assert.ok(word && !seen.has(word.id));
      seen.add(word.id);
      lesson.answer(word);
      progress.add(word.chunk, word.id);
    }
    lesson.close();
  }
  assert.equal(seen.size, total);
});

test('overlapping loads and mixed levels admit clones once and preserve separate meanings', async () => {
  const progress = new ProgressStore(storage()), admitted = new Set();
  const batch = ['A1', 'B2'].map(level => ({ level, path: level, count: 2 }));
  const load = async (_, signal, chunk) => [
    { id: 'a', en: 'a', ru: chunk.level === 'A1' ? 'один, два' : 'два; один' },
    { id: 'b', en: 'b', ru: chunk.level },
  ];
  const concurrent = new ChunkStream(batch, progress, load);
  await Promise.all([concurrent.prepare(), concurrent.prepare()]);
  assert.equal(concurrent.cursor, 1);
  assert.equal(concurrent.queue.length, 2);
  const mixed = new MixedStream([new LevelStream(batch, group =>
    new ChunkStream(group, progress, load, undefined, false, admitted), () => ({ A1: 50, B2: 50 }))], levelConflict);
  await mixed.prepare();
  assert.equal(mixed.queue.length, 3);
  assert.equal(mixed.queue.filter(w => w.id === 'b').length, 2);
});

test('a clean retry leaves the hard and due lanes even for favorites', () => {
  const progress = new ProgressStore(storage()), store = new ReviewStore(progress.storage, progress);
  const chunk = chunks[0], word = { chunk, id: read(chunk.path)[0].id };
  store.load([chunk]);
  const favorite = { ...chunk, selectedIds: new Set([word.id]), accepts: id => id === word.id };
  for (const result of ['wrong', 'wrong', 'correction']) store.record(word, result, 10);
  assert.equal(store.plan([favorite], 11).count, 1);
  const { card } = store.record(word, 'clean', 12);
  assert.equal(store.plan([favorite], 13).count, 0);
  assert.equal(store.plan([chunk], 13).groups[2].length, 0);
  assert.equal(store.plan([favorite], card.next).count, 1);
});

test('B2 smart plan mixes fresh, overdue and failed cards but skips future reviews', async () => {
  const progress = new ProgressStore(storage()), store = new ReviewStore(progress.storage, progress);
  store.load(chunks);
  const chunk = chunks[0];
  const [future, due, hard] = read(chunk.path).slice(0, 3).map(word => ({ ...word, chunk }));
  const now = 200000000;
  store.record(future, 'clean', now);
  store.record(due, 'clean', 1);
  store.record(hard, 'wrong', now);
  const { groups } = store.plan(chunks, now);
  const admitted = new Set();
  const stream = new MixedStream(groups.map((group, i) =>
    new ChunkStream(group, progress, fetchWords, undefined, i !== 0, admitted)));
  const seen = new Set();
  while (!stream.done) {
    await stream.prepare();
    const word = stream.take([]);
    assert.ok(!seen.has(word.id));
    seen.add(word.id);
    store.record(word, 'clean', now);
  }
  assert.equal(seen.size, total - 1);
  assert.ok(!seen.has(future.id) && seen.has(due.id) && seen.has(hard.id));
  assert.equal(store.plan(chunks, now).count, 0);
});

test('blocked translations leave a board slot open instead of recycling a clean card', async () => {
  const progress = new ProgressStore(storage());
  const words = Array.from({ length: 10 }, (_, id) => ({ id, en: String(id), ru: id ? 'shared' : 'first' }));
  const pairs = new PairSession(() => new ChunkStream([{ path: 'a', count: 10 }], progress, async () => words));
  await pairs.prepare();
  const first = pairs.take([]);
  const active = [pairs.take([first])];
  pairs.answer(first);
  await pairs.prepare(active);
  assert.equal(pairs.take(active, true), null);
  pairs.answer(active.pop());
  assert.equal(pairs.take(active).id, 2);
});
