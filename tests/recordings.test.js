import { readFileSync } from 'node:fs';
import { Vocabulary } from '../vocabulary.js';
import { voiceCollections } from '../collections.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Recordings, checksum } from '../recordings.js';
import { setupVoice } from '../voice-settings.js';
import { Pronunciation } from '../sounds.js';

async function fixture(t) {
  const files = new Map(), disk = new Map(), requests = [];
  const base = 'data/audio/en-US/';
  const cache = {
    keys: async () => [...disk.keys()].map(path => new Request('https://test/' + path)),
    match: async path => disk.has(path) ? new Response(disk.get(path)) : undefined,
    put: async (path, response) => disk.set(path, await response.blob()),
    delete: async path => disk.delete(typeof path === 'string' ? path : new URL(path.url).pathname.slice(1)),
  };
  const packs = {};
  for (const id of ['one', 'two']) {
    const blob = new Blob(['prefix' + id]);
    files.set(base + id + '.bin', blob);
    packs[id] = { bytes: blob.size, sha256: await checksum(blob) };
  }
  const index = new Blob([JSON.stringify({ apple: ['one', 6, 3], world: ['two', 6, 3] })]);
  const name = 'a1-' + (await checksum(index)).slice(0, 16) + '.json';
  files.set(base + name, index);
  files.set(base + 'manifest.json', JSON.stringify({
    levels: { A1: { index: name, packs: Object.keys(packs) } }, packs,
  }));
  const old = globalThis.caches;
  globalThis.caches = { open: async () => cache };
  t.after(() => { globalThis.caches = old; });
  t.mock.method(globalThis, 'fetch', async path => {
    requests.push(path);
    assert.ok(files.has(path));
    return new Response(files.get(path));
  });
  const lib = new Recordings();
  await lib.load();
  assert.deepEqual(requests, [base + 'manifest.json']);
  return { lib, disk, requests, first: base + 'one.bin', files };
}

const word = { en: 'apple', chunk: { level: 'A1' } };
async function idle(lib) {
  while (lib.worker) await lib.worker;
}

test('pause, reload, resume, offline slice, repair and clear', async t => {
  const { lib, disk, requests, first } = await fixture(t);
  lib.change = () => {
    if (lib.ready.size === 1 && lib.queue.length) lib.mode('A1', 'paused');
  };
  lib.mode('A1', 'full');
  await idle(lib);
  assert.equal(lib.ready.size, 1);
  const next = new Recordings();
  await next.load();
  next.mode('A1', 'full');
  await idle(next);
  assert.equal(next.ready.size, 2);
  assert.equal(requests.filter(x => x === first).length, 1);
  const before = requests.length;
  assert.equal(await (await next.get(word)).text(), 'one');
  assert.equal(await next.get({ ...word, chunk: { path: 'custom' } }), undefined);
  assert.equal(requests.length, before);
  disk.set(first, new Blob(['bad']));
  assert.equal(await next.get(word), undefined);
  assert.ok(!disk.has(first));
  next.mode('A1', 'full');
  await idle(next);
  assert.equal(requests.length, before + 1);
  await next.clear();
  assert.equal(disk.size, 1);
  assert.equal(next.ready.size, 0);
});

test('data saver, system mode, demand throttling and cancellation', async t => {
  const { lib, requests } = await fixture(t);
  lib.mode('A1', 'learn');
  lib.prefs.save = true;
  await lib.get(word);
  lib.prefs.save = false;
  lib.prefs.system = true;
  await lib.get(word);
  assert.equal(requests.length, 1);
  lib.prefs.system = false;
  assert.equal(await lib.get(word), undefined);
  await idle(lib);
  await lib.get({ ...word, en: 'world' });
  assert.equal(lib.ready.size, 1);
  lib.mode('A1', 'full');
  lib.mode('A1', 'local');
  await idle(lib);
  assert.equal(lib.ready.size, 1);
});

test('quota failure and corrupt download leave no ready entry', async t => {
  const { lib, files, first } = await fixture(t);
  files.set(first, 'bad');
  lib.mode('A1', 'full');
  await idle(lib);
  assert.match(lib.errors.A1, /Повреждён/);
  const original = lib.cache.put;
  lib.cache.put = async () => { throw new DOMException('', 'QuotaExceededError'); };
  files.set(first, 'prefixone');
  lib.mode('A1', 'full');
  await idle(lib);
  assert.match(lib.errors.A1, /места/);
  lib.cache.put = original;
  assert.equal(lib.ready.size, 0);
});

test('a late local clip cannot start on the next card', async () => {
  const spoken = [];
  const voice = new Pronunciation({ speak: u => spoken.push(u.text), cancel() {} },
    class { constructor(text) { this.text = text; } });
  voice.library.levels.A1 = {};
  let finish;
  voice.library.get = () => new Promise(resolve => { finish = resolve; });
  voice.play(word);
  voice.play({ en: 'next', chunk: { level: 'B2' } });
  finish(new Blob(['late']));
  await Promise.resolve();
  voice.stop();
  assert.deepEqual(spoken, ['next']);
});

test('a revised index and pack keep the unchanged binary', async t => {
  const { lib, files, requests, first } = await fixture(t);
  lib.mode('A1', 'full');
  await idle(lib);
  const root = 'data/audio/en-US/';
  const meta = JSON.parse(files.get(root + 'manifest.json'));
  const index = new Blob([JSON.stringify({ apple: ['one', 6, 3], world: ['three', 6, 5] })]);
  const name = 'a1-' + (await checksum(index)).slice(0, 16) + '.json';
  files.set(root + name, index);
  const blob = new Blob(['prefixthree']);
  files.set(root + 'three.bin', blob);
  meta.levels.A1 = { index: name, packs: ['one', 'three'] };
  delete meta.packs.two;
  meta.packs.three = { bytes: blob.size, sha256: await checksum(blob) };
  files.set(root + 'manifest.json', JSON.stringify(meta));
  await lib.load(true);
  assert.ok(lib.updates.has('A1'));
  lib.mode('A1', 'full');
  await idle(lib);
  assert.equal(requests.filter(x => x === first).length, 1);
  assert.equal(lib.updates.size, 0);
  assert.equal(await (await lib.get({ ...word, en: 'world' })).text(), 'three');
});

test('shell activation preserves the independent audio cache', async t => {
  const removed = [];
  let activate;
  globalThis.self = {
    addEventListener(type, handler) { if (type === 'activate') activate = handler; },
    clients: { claim() {} },
  };
  globalThis.caches = {
    keys: async () => ['vocoby-shell-v1', 'vocoby-audio-v1', 'other'],
    delete: key => removed.push(key),
  };
  t.after(() => { delete globalThis.self; delete globalThis.caches; });
  await import('../sw.js');
  let done;
  activate({ waitUntil(task) { done = task; } });
  await done;
  assert.deepEqual(removed, ['vocoby-shell-v1']);
});

test('shared packs reduce remaining traffic before the level index is installed', async t => {
  const {lib} = await fixture(t);
  lib.levels.A2 = {packs:['one']};
  assert.equal(lib.remaining('A2'),9);
  lib.mode('A1','full');
  await idle(lib);
  assert.equal(lib.remaining('A2'),0);
  assert.equal(lib.installed.has('A2'),false);
});

test('stopping an automatic job allows immediate retry on a new level', async t => {
  const {lib,requests} = await fixture(t);
  lib.mode('A1','learn');
  await lib.get(word);
  lib.stopAuto();
  await idle(lib);
  assert.equal(requests.some(url => url.endsWith('.bin')),false);
  await lib.get(word);
  await idle(lib);
  assert.equal(lib.ready.size,1);
});

test('listening waits for the requested clip and replays it from cache', async t => {
  const { lib, requests } = await fixture(t);
  const signal = new AbortController().signal;
  assert.equal(await lib.get(word), undefined);
  assert.equal(requests.length, 1);
  for (const en of ['apple', 'apple', 'world']) {
    const clip = await lib.prompt({ ...word, en }, signal);
    assert.equal(await clip.text(), en === 'apple' ? 'one' : 'two');
  }
  assert.equal(requests.filter(path => path.endsWith('.bin')).length, 2);
  assert.deepEqual(lib.prefs.mode, {});
});

test('listening respects download preferences, cancellation and learn cooldown', async t => {
  const { lib, requests } = await fixture(t);
  const signal = new AbortController().signal;
  await lib.prompt(word, AbortSignal.abort());
  lib.prefs.save = true;
  await lib.prompt(word, signal);
  lib.prefs.save = false;
  lib.prefs.system = true;
  await lib.prompt(word, signal);
  lib.prefs.system = false;
  for (const mode of ['local', 'paused']) {
    lib.mode('A1', mode);
    await lib.prompt(word, signal);
  }
  assert.equal(requests.length, 1);
  lib.mode('A1', 'learn');
  assert.equal(await (await lib.prompt(word, signal)).text(), 'one');
  assert.equal(await lib.prompt({ ...word, en: 'world' }, signal), undefined);
  assert.equal(lib.ready.size, 1);
});

test('a cached demo is refreshed before the first listening prompt', async t => {
  const { disk, first } = await fixture(t);
  const url = first.replace('one.bin', 'manifest.json');
  disk.set(url, new Blob([JSON.stringify({ demo: true, levels: {}, packs: {} })]));
  const lib = new Recordings();
  const clip = await lib.prompt(word, new AbortController().signal);
  assert.equal(await clip.text(), 'one');
});

test('invalid voice settings retain safe defaults and valid preferences', () => {
  const lib = new Recordings();
  lib.init({ getItem: () => '{"mode":null,"later":42,"rate":-1,"volume":200,"save":true}' });
  assert.deepEqual(lib.prefs, { mode: {}, later: {}, rate: 1, volume: 100, save: true, system: false });
});

test('listening offers all levels once, waits for consent and shares downloads', async t => {
  const { lib, requests, first } = await fixture(t);
  lib.levels.A2 = { ...lib.levels.A1, packs: ['one'], bytes: 9 };
  lib.levels.A1.bytes = 18;
  const previous = globalThis.document;
  globalThis.document = { createElement: () => ({ append() {} }) };
  t.after(() => { globalThis.document = previous; });
  const nodes = {};
  const $ = id => nodes[id] ??= { append() {} };
  let listening = false;
  const refresh = setupVoice({ library: lib }, { getItem: () => null, setItem() {} }, $, () => listening);
  const notice = $('listen-download'), action = $('listen-download-all');
  assert.ok(notice.hidden);
  listening = true;
  refresh();
  assert.equal(notice.hidden, false);
  assert.match(action.textContent, /Скачать всё/);
  $('listen-download-later').onclick();
  refresh();
  assert.ok(notice.hidden);
  assert.equal(requests.length, 1);
  setupVoice({ library: lib }, { getItem: () => null, setItem() {} }, $, () => true);
  action.onclick();
  assert.equal(action.textContent, 'Пауза');
  action.onclick();
  await idle(lib);
  assert.equal(lib.queue.length, 0);
  action.onclick();
  await idle(lib);
  assert.equal(lib.ready.size, 2);
  assert.equal(requests.filter(url => url === first).length, 1);
  assert.equal(action.hidden, true);
  assert.match($('listen-download-title').textContent, /скачано/);
});

test('topic offers download only the selected packs and favorites replay offline', async t => {
  const { files, requests, disk } = await fixture(t);
  const read = path => readFileSync(new URL('../' + path, import.meta.url));
  const base = 'data/audio/en-US/';
  const meta = JSON.parse(read(base + 'manifest.json'));
  files.set(base + 'manifest.json', JSON.stringify(meta));
  const previous = globalThis.document;
  globalThis.document = { createElement: () => ({ append() {} }) };
  t.after(() => { globalThis.document = previous; });
  const storage = { getItem: () => null, setItem() {} };
  const signal = new AbortController().signal;
  for (const { id, label, directory } of voiceCollections.filter(item => item.group === 'topics')) {
    const item = meta.levels[id];
    const paths = [item.index, ...item.packs.map(key => key + '.bin')].map(name => base + name);
    for (const path of paths) files.set(path, read(path));
    disk.clear();
    const lib = new Recordings();
    await lib.load();
    const nodes = { level: { value: id } };
    const $ = key => nodes[key] ??= { append() {} };
    setupVoice({ library: lib }, storage, $, () => true);
    assert.ok($('listen-download-title').textContent.includes(label));
    const chunk = JSON.parse(read('data/' + directory + '/manifest.json')).chunks[0];
    chunk.level = id;
    chunk.path = directory + '/' + chunk.path;
    const card = { ...JSON.parse(read('data/' + chunk.path))[0], chunk };
    const start = requests.length;
    assert.equal(await lib.prompt(card, signal), undefined);
    assert.equal(requests.length, start);
    $('listen-download-all').onclick();
    await idle(lib);
    assert.deepEqual(requests.slice(start), paths);
    const vocab = new Vocabulary(storage);
    vocab.toggle(card);
    const { selected } = vocab.select([chunk], 'favorites', 'all');
    assert.ok(selected.get(chunk).has(card.id));
    const offline = new Recordings();
    const clip = await offline.prompt({ ...card, chunk: [...selected.keys()][0] }, signal);
    assert.equal(clip.type, 'audio/mpeg');
    assert.ok(clip.size > 1000);
    offline.mode(id, 'full');
    await idle(offline);
    assert.deepEqual(requests.slice(start), paths);
  }
});
