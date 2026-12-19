import test from 'node:test';
import assert from 'node:assert/strict';
import { listeningChoices, needsMeaning, checkAnswer } from '../engine.js';
import { Pronunciation } from '../sounds.js';
import { ListeningSession } from '../session.js';

test('listening choices exclude homophones, synonyms and repeated translations', () => {
  const word = { en: 'right', ru: 'правый, верный' };
  const pool = [word, { en: 'write', ru: 'писать' }, { en: 'right', ru: 'право' },
    { en: 'correct', ru: 'верный' }, { en: 'go', ru: 'идти' }, { en: 'walk', ru: 'идти' }];
  assert.deepEqual(new Set(listeningChoices(word, pool)), new Set([word.ru, 'идти']));
  assert.equal(listeningChoices(word, Array.from({ length: 10 }, (_, n) =>
    ({ en: 'a' + n, ru: 'б' + n }))).length, 5);
});

test('dictation supports phrases, meaning cues and optional typos', () => {
  assert.ok(needsMeaning('WRITE!'));
  assert.ok(needsMeaning('here'));
  assert.ok(!needsMeaning('come here'));
  assert.ok(checkAnswer('  How   ARE you?', 'how are you').correct);
  assert.ok(!checkAnswer('come hom', 'come home').correct);
  assert.ok(checkAnswer('come hom', 'come home', true).typo);
});

test('missing or throwing speech synthesis fails without unlocking an answer', () => {
  for (const synth of [undefined, { speak() { throw Error(); }, cancel() {} }]) {
    const results = [];
    new Pronunciation(synth, class {}).play('test', 1, ok => results.push(ok));
    assert.deepEqual(results, [false]);
  }
});

test('listening cycles a single card, retries hints and counts presentations', async () => {
  for (const length of [15, 30, Infinity]) {
    const session = new ListeningSession(() => {
      let word = { id: 1, chunk: { path: 'custom' } };
      return { prepare() {}, take() { const next = word; word = null; return next; },
        get done() { return !word; }, close() {} };
    }, length);
    let previous;
    for (let i = 0; i < Math.min(40, length); i++) {
      assert.equal(session.done, false);
      await session.prepare();
      const card = session.take([]);
      assert.ok(card);
      assert.notEqual(card, previous);
      if (!i) session.mistake(card);
      assert.equal(session.answer(card), i !== 0);
      previous = card;
    }
    assert.equal(session.done, Number.isFinite(length));
    assert.equal(session.cleanCount, session.turn - 1);
    session.close();
  }
});
