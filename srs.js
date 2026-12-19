import { takeNext } from './engine.js';

const intervals = [1, 3, 7, 14, 30, 60];

export function recordAnswer(previous, result, now = Date.now()) {
  const card = { correct: 0, errors: 0, streak: 0, stage: 0, next: null, ...previous, last: now };
  if (result === 'wrong') {
    card.errors++;
    card.stage = card.streak = 0;
    card.unresolved = true;
    card.next = now;
  } else if (result === 'hint') {
    card.next ??= now;
  } else {
    card.correct++;
    if (result === 'clean') card.streak++;
    if (result === 'clean' && now >= (card.next ?? 0)) {
      card.unresolved = false;
      card.stage = Math.min(card.stage + 1, intervals.length);
      const date = new Date(now);
      date.setDate(date.getDate() + intervals[card.stage - 1]);
      card.next = date.getTime();
    }
  }
  return card;
}

// The collection and word ID identify the card. The path locates its lazy-loaded batch.
export class ReviewStore {
  constructor(storage, progress) {
    this.storage = storage;
    this.progress = progress;
    this.buckets = new Map();
    this.unreadable = new Set();
    this.byPath = new Map();
  }
  load(chunks) {
    for (const chunk of chunks) {
      const key = this.key(chunk);
      if (this.buckets.has(key)) continue;
      let records = new Map();
      try { records = new Map(JSON.parse(this.storage.getItem(key) || '[]')); }
      catch {
        this.unreadable.add(key);
        this.progress.failed = true;
      }
      this.buckets.set(key, records);
      for (const [id, card] of records) {
        if (card?.path && Number.isFinite(card.next)) this.cards(card.path).set(id, card);
      }
    }
  }
  key(chunk) { return `vocoby-srs-v1:${chunk.level}:${chunk.letter}`; }
  cards(path) {
    if (!this.byPath.has(path)) this.byPath.set(path, new Map());
    return this.byPath.get(path);
  }
  record({ chunk, id }, result, now) {
    const key = this.key(chunk);
    const records = this.buckets.get(key);
    const previous = records.get(id);
    const card = recordAnswer(previous, result, now);
    if (previous) this.cards(previous.path).delete(id);
    card.path = chunk.path;
    records.set(id, card);
    this.cards(chunk.path).set(id, card);
    this.save(key, records);
    return { previous, card };
  }
  save(key, records) {
    if (this.unreadable.has(key)) return;
    try { this.storage.setItem(key, JSON.stringify([...records])); }
    catch { this.progress.failed = true; }
  }
  remove(chunk, id) {
    const key = this.key(chunk);
    const records = this.buckets.get(key);
    if (!records.delete(id)) return;
    this.cards(chunk.path).delete(id);
    this.save(key, records);
  }
  select(chunks, kind, now = Date.now(), accepts = () => true) {
    const selected = new Map();
    let count = 0;
    for (const chunk of chunks) {
      for (const [id, card] of this.byPath.get(chunk.path) || []) {
        if (!accepts(chunk, id)) continue;
        if (kind === 'errors' ? !card.unresolved : card.next > now) continue;
        if (!selected.has(chunk)) selected.set(chunk, new Set());
        selected.get(chunk).add(id);
        count++;
      }
    }
    return { selected, count };
  }
  // Partition IDs once per pass so a newly answered card cannot enter another lane.
  plan(chunks, now = Date.now()) {
    const groups = [[], [], []];
    let count = 0;
    for (const chunk of chunks) {
      // A fixed selection may also contain cards with no review history.
      const unseen = new Set(chunk.selectedIds);
      const seen = chunk.accepts ? null : new Set(this.progress.get(chunk));
      const due = new Set(), hard = new Set();
      for (const [id, card] of this.byPath.get(chunk.path) || []) {
        if (chunk.accepts && !chunk.accepts(id)) continue;
        seen?.add(id);
        unseen.delete(id);
        if (card.unresolved || card.errors >= 2 && card.streak < 3) hard.add(id);
        else if (chunk.accepts || card.next <= now) due.add(id);
      }
      if (unseen.size) {
        count += unseen.size;
        groups[0].push({ ...chunk, accepts: id => unseen.has(id) });
      }
      const fresh = seen ? Math.max(0, chunk.count - seen.size) : 0;
      count += fresh + due.size + hard.size;
      if (fresh) groups[0].push({ ...chunk, accepts: id => !seen.has(id) });
      if (due.size) groups[1].push({ ...chunk, accepts: id => due.has(id) });
      if (hard.size) groups[2].push({ ...chunk, accepts: id => hard.has(id) });
    }
    return { groups, count };
  }
}

const pattern = [0, 1, 0, 2, 0, 1, 0, 2, 0, 1];
export class MixedStream {
  constructor(sources, conflicts) {
    this.conflicts = conflicts;
    this.pattern = sources.length === 1 ? [0] : pattern;
    this.sources = sources;
    this.queue = [];
    this.position = 0;
  }
  close() { this.closed = true; for (const source of this.sources) source.close(); }
  get done() { return !this.queue.length && this.sources.every(source => source.done); }
  take(active) { return takeNext(this.queue, active, this.conflicts); }
  async prepare(minimum = 1) {
    while (this.queue.length < Math.max(5, minimum) && !this.sources.every(source => source.done)) {
      const source = this.sources[this.pattern[this.position++ % this.pattern.length]];
      if (source.done) continue;
      await source.prepare();
      if (this.closed) return;
      if (source.queue.length) this.queue.push(source.queue.shift());
    }
  }
}
