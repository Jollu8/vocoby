import test from 'node:test';
import assert from 'node:assert/strict';
import { Vocabulary } from '../vocabulary.js';
import { ProgressStore } from '../dictionary.js';
import { ReviewStore } from '../srs.js';
import { checkAnswer } from '../engine.js';

function local() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

test('personal cards keep progress, reviews and favorite references across edits and reload', () => {
  const storage = local();
  const book = new Vocabulary(storage);
  const progress = new ProgressStore(storage);
  const reviews = new ReviewStore(storage, progress);
  const { chunk } = book;
  reviews.load([chunk]);
  book.save({ en: 'look up', translation: 'искать', variants: 'проверять; находить', note: '<b>словарь</b>' });
  const [word] = book.cards();
  const { id } = word;
  assert.ok(checkAnswer('находить', word.ru).correct);
  book.toggle({ chunk, id });
  progress.add(chunk, id);
  progress.flush();
  reviews.record({ chunk, id }, 'clean', 1234);
  book.save({ ...book.words.get(id), en: 'check' }, id);
  const restored = new Vocabulary(storage);
  const saved = new ProgressStore(storage);
  const history = new ReviewStore(storage, saved);
  history.load([restored.chunk]);
  assert.equal(restored.cards()[0].id, id);
  assert.equal(restored.words.get(id).note, '<b>словарь</b>');
  assert.equal(restored.select([restored.chunk], 'favorites', 'c').count, 1);
  assert.equal(restored.select([restored.chunk], 'custom', 'l').count, 0);
  assert.equal(saved.add(restored.chunk, id), 0);
  assert.equal(history.cards(chunk.path).get(id).stage, 1);
  restored.remove(id);
  saved.remove(restored.chunk, id);
  history.remove(restored.chunk, id);
  assert.equal(new Vocabulary(storage).stars.size, 0);
  assert.equal(new ProgressStore(storage).count(chunk), 0);
  assert.equal(history.cards(chunk.path).size, 0);
});

test('dictionary validates, warns, filters bilingual text and sorts', () => {
  const book = new Vocabulary(local());
  assert.throws(() => book.save({ en: '   ', translation: 'вода' }));
  assert.throws(() => book.save({ en: 'water', translation: ' ' }));
  book.save({ en: 'water', translation: 'вода' });
  assert.equal(book.save({ en: ' WATER ', translation: 'поливать' }), false);
  book.save({ en: 'ice', translation: 'лёд' });
  book.words.values().next().value.created = 1;
  assert.equal(book.list('', 'date')[0].en, 'ice');
  assert.equal(book.list('', 'abc')[1].en, 'water');
  assert.equal(book.list('ЛЕД', 'abc')[0].en, 'ice');
  assert.equal(book.list('Wat', 'abc')[0].translation, 'вода');
});

test('favorites use source path and ID, skip unavailable references and handle quota errors', () => {
  const storage = local();
  const book = new Vocabulary(storage);
  const chunk = { path: 'a', letter: 'a' }, other = { path: 'b', letter: 'a' };
  const id = 'same';
  book.toggle({ chunk, id });
  assert.equal(book.has({ chunk: other, id }), false);
  assert.equal(book.select([other], 'favorites', 'all').count, 0);
  book.unavailable.set('a', new Set([id]));
  assert.equal(book.select([chunk], 'favorites', 'all').count, 0);
  storage.setItem = () => { throw Error(); };
  assert.throws(() => book.toggle({ chunk, id }));
  assert.equal(book.has({ chunk, id }), true);
});
