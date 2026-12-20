import { voiceIds, voiceCollections } from './collections.js';

const topics = new Set(voiceCollections.filter(item => item.group === 'topics').map(item => item.id));
const base = 'data/audio/en-US/';
const cacheName = 'vocoby-audio-v1';
const normalized = text => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const filename = id => base + id + '.bin';
const key = 'vocoby-voice-v1';

export async function checksum(blob) {
  const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
}

export class Recordings {
  prefs = { mode: {}, later: {}, save: false, volume: 100, rate: 1, system: false };
  levels = {};
  packs = {};
  indexes = new Map();
  ready = new Set();
  installed = new Set();
  updates = new Set();
  errors = {};
  queue = [];
  change = () => {};
  epoch = 0;

  init(storage) {
    this.storage = storage;
    try {
      const saved = JSON.parse(storage.getItem(key));
      if (!saved) return;
      for (const field of ['save', 'system']) {
        if (typeof saved[field] === 'boolean') this.prefs[field] = saved[field];
      }
      if (Number.isInteger(saved.volume) && saved.volume >= 0 && saved.volume <= 100) this.prefs.volume = saved.volume;
      if ([0.7, 0.85, 1, 1.15].includes(saved.rate)) this.prefs.rate = saved.rate;
      for (const level of voiceIds) {
        const mode = saved.mode?.[level];
        if (['full', 'learn', 'paused', 'local'].includes(mode)) this.prefs.mode[level] = mode;
        if (Number.isFinite(saved.later?.[level])) this.prefs.later[level] = saved.later[level];
      }
    } catch {}
  }

  persist() {
    try { this.storage.setItem(key, JSON.stringify(this.prefs)); } catch {}
  }

  save() {
    this.persist();
    this.change();
  }

  async load(refresh = false) {
    if (this.loading) return this.loading;
    if (this.cache && !refresh) return;
    this.loading = this.open(refresh).finally(() => { this.loading = null; });
    return this.loading;
  }

  async open(refresh) {
    const cache = await caches.open(cacheName);
    const url = base + 'manifest.json';
    const old = await cache.match(url);
    let meta = await old?.json().catch(() => null);
    if (!meta || meta.demo || refresh || ![...topics].some(id => meta.levels[id])) {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw Error();
        const latest = await res.clone().json();
        if (!this.worker) {
          await cache.put(url, res);
          meta = latest;
        }
      } catch {
        if (!meta) throw Error('Нет доступа к каталогу');
      }
    }
    const files = new Set((await cache.keys()).map(req => new URL(req.url).pathname.split('/').pop()));
    if (this.worker && this.cache) return;
    this.cache = cache;
    this.levels = meta.levels;
    this.verified = null;
    this.packs = meta.packs;
    this.voice = meta.voice;
    this.demo = meta.demo;
    this.indexes.clear();
    this.ready = new Set(Object.keys(this.packs).filter(id => files.has(id + '.bin')));
    this.installed.clear();
    this.updates.clear();
    for (const [level, item] of Object.entries(this.levels)) {
      if (files.has(item.index)) this.installed.add(level);
      if ([...files].some(f => f.startsWith(level.toLowerCase() + '-') && f.endsWith('.json') && f !== item.index))
        this.updates.add(level);
    }
    this.change();
  }

  async index(level, remote = false, signal) {
    const name = this.levels[level].index;
    if (!remote && this.indexes.has(name)) return this.indexes.get(name);
    const url = base + name;
    let res = await this.cache.match(url);
    const cached = !!res;
    if (!res && remote) {
      if (signal?.aborted) return;
      res = await fetch(url, { signal, cache: 'no-store' });
      if (!res.ok) throw Error();
    }
    if (!res) {
      if (this.installed.delete(level)) this.change();
      return;
    }
    const blob = await res.blob();
    if (!name.endsWith((await checksum(blob)).slice(0, 16) + '.json')) {
      this.installed.delete(level);
      await this.cache.delete(url);
      this.change();
      throw Error('Повреждён индекс');
    }
    const index = JSON.parse(await blob.text());
    if (signal?.aborted) return;
    if (!cached) await this.cache.put(url, new Response(blob));
    this.installed.add(level);
    this.indexes.set(name, index);
    return index;
  }

  get saving() { return this.prefs.save || globalThis.navigator?.connection?.saveData; }

  remaining(level) {
    return this.levels[level].packs.reduce((bytes, id) =>
      bytes + (this.ready.has(id) ? 0 : this.packs[id].bytes), 0);
  }

  async prompt(word, signal) {
    await this.load();
    if (signal.aborted) return;
    const clip = await this.get(word, signal);
    if (clip || signal.aborted || !this.worker) return clip;
    if (topics.has(word.chunk?.level) && !this.prefs.mode[word.chunk.level]) return;
    // A requested pack may be queued behind a manual download.
    while (this.worker && !signal.aborted) {
      await this.worker;
      if (signal.aborted) return;
      const ready = await this.get(word, signal, false);
      if (ready) return ready;
    }
  }

  async get(word, signal, allowDownload = true) {
    const level = this.levels[word.chunk?.level] ? word.chunk.level : 'demo';
    if (this.prefs.system || word.chunk?.path === 'custom' || !this.levels[level]) return;
    const epoch = this.epoch;
    const key = normalized(word.en);
    const index = await this.index(level);
    const row = index?.[key + '|' + normalized(word.ru || '')] ?? index?.[key];
    if (epoch !== this.epoch || this.prefs.system) return;
    if (row && this.ready.has(row[0])) {
      const [id, start, size] = row;
      const blob = await this.local(id, !!signal || !allowDownload);
      if (epoch !== this.epoch || signal?.aborted || this.prefs.system) return;
      if (blob) return blob.slice(start, start + size, 'audio/mpeg');
    }
    if (epoch !== this.epoch || this.prefs.system || signal?.aborted || !allowDownload) return;
    const mode = this.prefs.mode[level];
    const demand = signal && !mode && !topics.has(level);
    if (this.auto?.demand?.aborted) this.auto = null;
    if (!this.clearing && (!index || row) && !this.saving && !this.auto &&
        (demand || (mode === 'learn' && !(this.cooldown > Date.now())))) {
      this.auto = { level, key, ru: normalized(word.ru || ''), demand };
      this.run();
    }
  }

  async local(id, reuse = false) {
    // Only reuse immutable bytes already checked against this catalogue.
    const info = this.packs[id];
    if (reuse && this.verified?.info === info) return this.verified.blob;
    const res = await this.cache.match(filename(id));
    const blob = await res?.blob();
    if (blob && await checksum(blob) === info.sha256) {
      if (this.packs[id] !== info) return;
      this.verified = { info, blob };
      return blob;
    }
    if (this.packs[id] !== info) return;
    this.verified = null;
    this.ready.delete(id);
    await this.cache.delete(filename(id));
    this.change();
  }

  async download(id, signal) {
    const info = this.packs[id];
    if (this.ready.has(id) && await this.local(id)) return;
    const estimate = await globalThis.navigator?.storage?.estimate?.().catch(() => null);
    if (estimate && estimate.quota - estimate.usage < info.bytes)
      throw new DOMException('Недостаточно места', 'QuotaExceededError');
    if (signal.aborted || (this.automatic && this.saving)) return;
    const url = filename(id);
    const res = await fetch(url, { signal, cache: 'no-store' });
    if (!res.ok) throw Error();
    const blob = await res.blob();
    if (blob.size !== info.bytes || await checksum(blob) !== info.sha256)
      throw Error('Повреждён пакет');
    if (signal.aborted) return;
    await this.cache.put(url, new Response(blob));
    this.verified = { info, blob };
    this.ready.add(id);
    this.change();
  }

  mode(level, mode) {
    this.epoch++;
    this.queue = this.queue.filter(x => x !== level);
    if (this.auto?.level === level) this.auto = null;
    if (this.active === level) this.controller.abort();
    this.prefs.mode[level] = mode;
    delete this.errors[level];
    if (mode === 'full') this.queue.push(level);
    if (mode === 'learn') this.cooldown = 0;
    this.save();
    this.run();
  }

  stopAuto() {
    this.epoch++;
    this.auto = null;
    if (this.automatic) {
      this.controller.abort();
      this.cooldown = 0;
    }
  }

  run() {
    if (this.worker || this.prefs.system || this.clearing) return;
    const job = this.auto;
    this.auto = null;
    const level = job?.level || this.queue[0];
    if (!level) return;
    this.active = level;
    this.automatic = !!job;
    const controller = this.controller = new AbortController();
    const signal = controller.signal;
    if (job && !job.demand) this.cooldown = Date.now() + 30000;
    this.worker = this.step(level, job, signal).catch(error => {
      if (signal.aborted) return;
      this.errors[level] = error.name === 'QuotaExceededError' ? 'Недостаточно места' :
        error.message.startsWith('Повреждён') ? error.message : 'Ошибка загрузки';
      this.queue = this.queue.filter(x => x !== level);
    }).finally(() => {
      this.worker = this.active = this.automatic = null;
      this.change();
      this.run();
    });
    this.change();
  }

  async step(level, job, signal) {
    const item = this.levels[level];
    const index = await this.index(level, true, signal);
    if (signal.aborted || !index) return;
    if (job) {
      if (job.demand?.aborted || (job.demand && this.prefs.mode[level])) return;
      const row = index[job.key + '|' + job.ru] ?? index[job.key];
      if (row && !this.saving) await this.download(row[0], signal);
      return;
    }
    for (const id of item.packs) {
      if (signal.aborted || this.auto) return;
      await this.download(id, signal);
    }
    if (signal.aborted) return;
    this.queue.shift();
    await this.cleanup(level);
  }

  async cleanup(level, remove = false) {
    const item = this.levels[level];
    const keep = new Set(Object.entries(this.levels).flatMap(([k, v]) =>
      (remove && k === level) || !this.installed.has(k) ? [] : v.packs));
    for (const req of await this.cache.keys()) {
      const name = new URL(req.url).pathname.split('/').pop();
      if (name.endsWith('.bin') && !keep.has(name.slice(0, -4))) {
        await this.cache.delete(req);
        this.ready.delete(name.slice(0, -4));
      }
      if (name.startsWith(level.toLowerCase() + '-') && name.endsWith('.json') &&
          (remove || name !== item.index)) await this.cache.delete(req);
    }
    this.epoch++;
    this.verified = null;
    this.updates.delete(level);
    if (remove) {
      this.indexes.delete(item.index);
      this.installed.delete(level);
    }
    this.change();
  }

  async clear() {
    this.clearing = true;
    this.stopAuto();
    this.queue = [];
    this.controller?.abort();
    this.prefs.mode = {};
    try {
      await this.worker;
      for (const req of await this.cache.keys()) {
        if (!req.url.endsWith('/manifest.json')) await this.cache.delete(req);
      }
    } finally {
      this.clearing = false;
    }
    this.verified = null;
    this.ready.clear();
    this.indexes.clear();
    this.installed.clear();
    this.updates.clear();
    this.errors = {};
    this.save();
  }
}
