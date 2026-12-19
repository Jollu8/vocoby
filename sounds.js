import { Recordings } from './recordings.js';

// Quiet wooden taps and soft confirmation tones, created only after an interaction.
export class Sounds {
  constructor(storage) {
    this.storage = storage;
    this.enabled = true;
    try { this.enabled = storage.getItem('vocoby-sound') !== 'off'; } catch {}
  }
  toggle() {
    this.enabled = !this.enabled;
    try { this.storage.setItem('vocoby-sound', this.enabled ? 'on' : 'off'); } catch {}
    if (this.master) this.master.gain.setTargetAtTime(this.enabled ? 1 : 0, this.context.currentTime, 0.01);
  }
  play(kind) {
    if (!this.enabled) return;
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      if (!this.context) {
        this.context = new AudioContext();
        this.master = this.context.createGain();
        this.master.connect(this.context.destination);
      }
      if (this.context.state === 'suspended') void this.context.resume().catch(() => {});
      // A fast-decaying body and a faint inharmonic overtone make a wooden tap.
      // A brief, low consonant tone confirms matches without a repeating melody.
      const notes = kind === 'select' ? [
        { frequency: 310, end: 220, volume: 0.065, attack: 0.003, duration: 0.075 },
        { frequency: 790, end: 640, volume: 0.012, attack: 0.002, duration: 0.028 },
      ] : kind === 'match' ? [
        { frequency: 330, volume: 0.022, attack: 0.018, duration: 0.16 },
        { frequency: 495, volume: 0.007, attack: 0.02, duration: 0.12 },
      ] : [
        { frequency: 196, volume: 0.025, duration: 0.18 },
        { frequency: 174.61, volume: 0.025, delay: 0.09, duration: 0.18 },
      ];
      notes.forEach(({ frequency, end, volume, attack = 0.012, delay = 0, duration }) => {
        const oscillator = this.context.createOscillator();
        const gain = this.context.createGain();
        const start = this.context.currentTime + delay;
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(frequency, start);
        if (end) oscillator.frequency.exponentialRampToValueAtTime(end, start + duration);
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(volume, start + attack);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
        oscillator.connect(gain);
        gain.connect(this.master);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
        oscillator.start(start);
        oscillator.stop(start + duration + 0.02);
      });
    } catch { /* Audio availability must never interrupt practice. */ }
  }
}

export class Pronunciation {
  constructor(synth, Utterance) {
    this.synth = synth;
    this.Utterance = Utterance;
  }
  library = new Recordings();
  source = 'auto';
  accent = 'en-US';
  volume = 1;
  rate = 1;
  get available() { return this.system || (!this.library.prefs.system && !!this.library.ready.size); }
  get system() { return !!(this.synth?.speak && this.synth.cancel && this.Utterance); }
  clips = new WeakMap();
  prepare(word) {
    if (this.source === 'system' || !this.library.cache || this.clips.has(word)) return;
    this.library.get(word, undefined, false).then(blob => {
      if (blob && !this.clips.has(word)) this.remember(word, blob);
    }).catch(() => {});
  }
  remember(word, blob) {
    const clip = { blob, packs: this.library.packs, epoch: this.library.epoch };
    this.clips.set(word, clip);
    if (this.context) this.decode(clip);
    return clip;
  }
  decode(clip) {
    return clip.decoded ??= clip.blob.arrayBuffer()
      .then(bytes => this.context.decodeAudioData(bytes)).catch(() => null);
  }
  stop() {
    clearTimeout(this.timer);
    this.request?.abort();
    this.request = null;
    if (this.node) {
      this.node.onended = null;
      try { this.node.stop(); } catch {}
      this.node.disconnect();
      this.gain.disconnect();
      this.node = this.gain = null;
    }
    if (this.audio) {
      this.audio.onended = this.audio.onerror = null;
      this.audio.pause();
      URL.revokeObjectURL(this.audio.src);
      this.audio = null;
    }
    if (!this.current) return;
    this.current = null;
    try { this.synth.cancel(); } catch {}
  }
  play(word, rate = this.rate, complete = () => {}, listening = false, started = () => {}, interrupted = () => {}) {
    this.stop();
    if (typeof word === 'string') word = { en: word };
    if (this.source === 'system' || (listening && !globalThis.caches) || !word.chunk || word.chunk.path === 'custom' ||
        (!listening && !this.library.levels[word.chunk.level] && !this.library.levels.demo)) {
      return this.speak(word.en, rate, complete, started);
    }
    const request = this.request = new AbortController();
    const fallback = error => {
      if (request !== this.request) return;
      this.stop();
      if (listening && error?.name === 'NotAllowedError') return complete(false);
      interrupted();
      this.speak(word.en, rate, complete, started);
    };
    this.timer = setTimeout(fallback, listening ? 8000 : 200);
    // Resume inside the user gesture, before Cache Storage or network awaits.
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    let resume;
    if (listening && Context) {
      try {
        this.context ??= new Context();
        if (this.context.state !== 'running') resume = this.context.resume().catch(() => {});
      } catch {}
    }
    const ended = () => {
      if (request !== this.request) return;
      this.stop();
      complete(true, this.library.voice);
    };
    const playing = () => {
      if (request !== this.request) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(fallback, 30000);
      started();
    };
    const launch = async clip => {
      if (request !== this.request) return;
      // Preserve pitch at non-default speeds via HTMLAudioElement.
      const buffer = listening && rate === 1 && this.context && await this.decode(clip);
      if (request !== this.request) return;
      if (buffer && resume && this.context.state !== 'running') {
        // A blocked resume can stay pending until the next gesture.
        await Promise.race([resume, new Promise(resolve => setTimeout(resolve, 100))]);
        if (request !== this.request) return;
      }
      if (buffer && this.context.state === 'running') {
        const node = this.node = this.context.createBufferSource();
        this.gain = this.context.createGain();
        this.gain.gain.value = this.volume;
        node.buffer = buffer;
        node.connect(this.gain).connect(this.context.destination);
        node.onended = ended;
        node.start();
        playing();
        return;
      }
      const { blob } = clip;
      const audio = this.audio = new Audio();
      audio.src = URL.createObjectURL(blob);
      audio.volume = this.volume;
      audio.playbackRate = rate;
      audio.preservesPitch = true;
      audio.onended = ended;
      audio.onerror = fallback;
      clearTimeout(this.timer);
      this.timer = setTimeout(fallback, 3000);
      await audio.play();
      playing();
    };
    const cached = listening && this.clips.get(word);
    if (cached && cached.packs === this.library.packs && cached.epoch === this.library.epoch) {
      return launch(cached).catch(fallback);
    }
    const pending = listening ? this.library.prompt(word, request.signal) : this.library.get(word);
    pending.then(blob => {
      if (request !== this.request) return;
      if (!blob) return fallback();
      return launch(listening ? this.remember(word, blob) : { blob });
    }).catch(fallback);
  }
  speak(text, rate, complete, started) {
    this.stop();
    if (!this.system) return complete(false);
    try {
      const utterance = this.current = new this.Utterance(text);
      utterance.lang = this.accent;
      utterance.volume = this.volume;
      utterance.rate = rate;
      const finish = success => {
        if (this.current !== utterance) return;
        this.stop();
        complete(success);
      };
      utterance.onend = () => finish(true);
      utterance.onerror = () => finish(false);
      this.timer = setTimeout(() => finish(false), 8000);
      utterance.onstart = () => {
        if (this.current !== utterance) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => finish(false), 30000);
        started();
      };
      this.synth.speak(utterance);
    } catch {
      this.stop();
      complete(false);
    }
  }
}
