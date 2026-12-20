import { cardKey } from './dictionary.js';
import { matchingCardLabels, normalizeAnswer, answerLabel, answerVariants } from './engine.js';

function conflict(a, b) {
  return a.id === b.id || normalizeAnswer(a.en) === normalizeAnswer(b.en) ||
    answerVariants(a.ru).includes(normalizeAnswer(answerLabel(b.ru))) ||
    answerVariants(b.ru).includes(normalizeAnswer(answerLabel(a.ru)));
}

export class PairSession {
  constructor(createSource, size) {
    this.size = size;
    this.issued = 0;
    this.createSource = createSource;
    this.source = createSource(false);
    this.turn = 0;
    this.failed = new Set();
    this.retries = [];
    this.recent = [];
  }
  close() { this.source.close(); }
  async prepare(active = []) {
    await this.source.prepare();
    if (this.source.done && this.turn) {
      // Finish the board before replanning SRS. Tiny pools need continuous replacements.
      if ((this.size ?? this.issued) > 5 && (active.some(Boolean) || this.retries.length)) return;
      this.issued = 0;
      this.close();
      this.source = this.createSource(true);
      await this.source.prepare();
    }
    const queue = this.source.queue;
    if (queue.length && queue.length <= 5 && queue.every(word =>
      this.recent.includes(cardKey(word)) || active.some(other => other && (this.source.conflicts || conflict)(word, other)))) {
      await this.source.prepare(queue.length + 1);
    }
  }
  mistake(word) { this.failed.add(cardKey(word)); }
  answer(word) {
    this.turn++;
    const key = cardKey(word);
    this.recent = [...this.recent.filter(item => item !== key), key].slice(-10);
    if (!this.failed.delete(key)) return true;
    this.retries.push({ word, due: this.turn + 3 });
    return false;
  }
  take(active, prepared = false) {
    const fits = word => !active.some(other => other && (this.source.conflicts || conflict)(word, other));
    // A small board may carry active cards and pending retries across cycles.
    if (!this.issued && this.turn) {
      this.carried = new Set([...active.filter(Boolean), ...this.retries.map(item => item.word)].map(cardKey));
    }
    if (this.carried?.size) {
      this.source.queue = this.source.queue.filter(word => !this.carried.delete(cardKey(word)));
    }
    const retry = this.retries.findIndex(item => item.due <= this.turn && fits(item.word));
    if (retry >= 0) return this.retries.splice(retry, 1)[0].word;
    const candidates = this.source.queue;
    const rank = word => this.recent.indexOf(cardKey(word));
    let best = -1;
    for (let i = 0; i < candidates.length; i++) {
      if (!fits(candidates[i])) continue;
      if (best < 0 || rank(candidates[i]) < rank(candidates[best])) best = i;
      if (rank(candidates[best]) < 0) break;
    }
    if (best >= 0) {
      if (!prepared && cardKey(candidates[best]) === this.recent.at(-1)) return null;
      this.issued++;
      return candidates.splice(best, 1)[0];
    }
    if (!prepared || (active.some(Boolean) && this.size > 5)) return null;
    // Small sets cannot always accommodate three intervening answers.
    const early = this.retries.findIndex(item => fits(item.word));
    if (early >= 0) return this.retries.splice(early, 1)[0].word;
    return null;
  }
}

// A lesson admits at most 15 new words; retries do not consume that budget.
export class StudySession {
  constructor(stream, limit = 15) {
    this.source = stream;
    this.limit = limit;
    this.words = new Map();
    this.mistakes = new Set();
    this.failedAttempt = new Set();
    this.finished = new Set();
    this.retries = [];
    this.turn = 0;
  }
  key(word) { return `${word.chunk.path}:${word.id}`; }
  close() { this.source.close(); }
  async prepare() {
    if (this.words.size < this.limit) await this.source.prepare();
  }
  take(active) {
    const exhausted = this.words.size >= this.limit || this.source.done;
    const retry = this.retries.findIndex(item =>
      (item.due <= this.turn || (exhausted && !active.some(word => word && !word.support))) &&
      !active.some(word => word && (this.source.conflicts || matchingCardLabels)(word, item.word)));
    if (retry !== -1) return this.retries.splice(retry, 1)[0].word;
    if (this.words.size >= this.limit) return null;
    const word = this.source.take(active);
    if (word) this.words.set(this.key(word), this.limit === Infinity ? true : word);
    return word;
  }
  mistake(word) {
    if (word.support) return;
    const key = this.key(word);
    this.mistakes.add(key);
    this.failedAttempt.add(key);
  }
  answer(word) {
    if (word.support) return false;
    this.turn++;
    const key = this.key(word);
    if (this.failedAttempt.delete(key)) {
      this.retries.push({ word, due: this.turn + 3 });
      return false;
    }
    this.finished.add(key);
    return true;
  }
  // Finished words act as neutral distractors, never as new lesson tasks.
  fillPairSupport(active) {
    if (this.done && !active.some(word => word && !word.support)) {
      return active.map(() => null);
    }
    const result = [...active];
    for (const word of this.words.values()) {
      if (result.filter(Boolean).length >= 3) break;
      if (!this.finished.has(this.key(word))) continue;
      if (result.some(other => other && (other.id === word.id || matchingCardLabels(other, word)))) continue;
      const slot = result.indexOf(null);
      if (slot === -1) break;
      result[slot] = { ...word, support: true };
    }
    return result;
  }
  get firstTry() { return [...this.finished].filter(key => !this.mistakes.has(key)).length; }
  get done() { return (this.words.size >= this.limit || this.source.done) && !this.retries.length; }
}

export function currentStreak(stats, today, previousDay) {
  return stats.lastDay === today || stats.lastDay === previousDay ? stats.streak : 0;
}

// One active prompt. Refill small collections after their pending retries.
export class ListeningSession extends StudySession {
  constructor(create, length) {
    super(create(false), Infinity);
    this.create = create;
    this.length = length;
    this.cleanCount = 0;
  }
  take(active) {
    // Each presentation gets its own identity for activity and adaptation.
    const word = super.take(active);
    const preview = this.preview;
    this.preview = null;
    if (word && preview?.original === word) return preview.card;
    return word ? { ...word } : null;
  }
  // With one empty slot, take() selects the first eligible retry or queue head.
  peek(turn = this.turn) {
    if (turn >= this.length) return;
    const original = this.retries.find(item => item.due <= turn || this.source.done)?.word
      ?? this.source.queue?.[0];
    if (!original) return;
    if (this.preview?.original !== original) this.preview = { original, card: { ...original } };
    return this.preview.card;
  }
  prepare() {
    return this.pending ??= this.fill().finally(() => { this.pending = null; });
  }
  async fill() {
    await super.prepare();
    if (super.done && this.words.size && !this.closed) {
      this.source.close();
      this.words.clear();
      this.finished.clear();
      this.mistakes.clear();
      this.source = this.create(true);
      await super.prepare();
      const queue = this.source.queue;
      if (queue?.length && cardKey(queue[0]) === this.last) {
        await this.source.prepare(2);
        if (queue.length > 1) queue.push(queue.shift());
      }
    }
  }
  close() {
    this.closed = true;
    super.close();
  }
  answer(word) {
    this.last = cardKey(word);
    const clean = super.answer(word);
    if (clean) this.cleanCount++;
    return clean;
  }
  get done() { return this.turn >= this.length; }
}
