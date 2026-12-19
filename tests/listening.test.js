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

test('MP3 abort, delayed clip, rejected play, timeout and offline replay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const players = [], results = [];
  const voice = new Pronunciation();
  const original = { caches: globalThis.caches, Audio: globalThis.Audio };
  t.after(() => {
    voice.stop();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  globalThis.caches = {};
  globalThis.Audio = class {
    play() {
      players.push(this);
      return new Promise((resolve, reject) => Object.assign(this, { resolve, reject }));
    }
    pause() { this.paused = true; }
  };
  let release;
  const clip = new Blob(['clip']);
  voice.library.prompt = async word => {
    if (word.en === 'late') return new Promise(resolve => { release = resolve; });
    if (word.en !== 'missing') return clip;
  };
  const play = word => voice.play(word, 1, ok => results.push(ok), true, () => results.push('start'));
  const word = { en: 'now', chunk: { level: 'A1' } };
  play({ ...word, en: 'late' });
  play(word);
  release(clip);
  await flush();
  assert.equal(players.length, 1);
  assert.deepEqual(results, []);
  const stale = players[0].onended;
  players[0].reject(new DOMException('blocked', 'NotAllowedError'));
  await flush();
  assert.deepEqual(results, [false]);
  assert.ok(players[0].paused);
  voice.library.prompt = async () => { throw Error('offline'); };
  play(word);
  players[1].resolve();
  await flush();
  stale();
  assert.deepEqual(results, [false, 'start']);
  players[1].onended();
  play(word);
  t.mock.timers.tick(3000);
  players[2].resolve();
  await flush();
  play({ ...word, en: 'offline' });
  await flush();
  voice.library.prompt = async () => undefined;
  play({ ...word, en: 'missing' });
  await flush();
  assert.deepEqual(results, [false, 'start', true, false, false, false]);
  assert.equal(voice.audio, null);
});

test('gesture resumes Web Audio before lookup, prepared MP3 decodes once and stops on replay', async t => {
  const voice = new Pronunciation();
  const original = { caches: globalThis.caches, AudioContext: globalThis.AudioContext };
  t.after(() => {
    voice.stop();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  const nodes = [], events = [];
  globalThis.caches = {};
  globalThis.AudioContext = class {
    state = 'suspended';
    async resume() { events.push('resume'); this.state = 'running'; }
    async decodeAudioData() { events.push('decode'); return {}; }
    createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
    createBufferSource() {
      const node = {
        connect(gain) { return gain; }, disconnect() {},
        start() { events.push('start'); }, stop() { events.push('stop'); },
      };
      nodes.push(node);
      return node;
    }
  };
  const mp3 = new Blob(['mp3']);
  voice.library.cache = {};
  voice.library.prompt = async () => { events.push('lookup'); return mp3; };
  voice.library.get = async (word, signal, download) => {
    assert.equal(download, false);
    return mp3;
  };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const play = word => voice.play(word, 1, () => events.push('done'), true);
  play({ en: 'first', chunk: {} });
  await flush();
  assert.deepEqual(events, ['resume', 'lookup', 'decode', 'start']);
  const next = { en: 'second', chunk: {} };
  voice.prepare(next);
  await flush();
  assert.equal(nodes.length, 1);
  nodes[0].onended();
  play(next);
  await flush();
  const late = nodes[1].onended;
  play(next);
  await flush();
  late();
  nodes[2].onended();
  assert.deepEqual(events.slice(4), ['decode', 'stop', 'done', 'start', 'stop', 'start', 'stop', 'done']);
});
