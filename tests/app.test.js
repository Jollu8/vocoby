import test from 'node:test';
import assert from 'node:assert/strict';

test('board keeps its ten buttons, shuffles translations, and stays playable during slow loading', async t => {
  t.mock.method(Math, 'random', () => 0);
  class Element {
    constructor() {
      this.style = { setProperty(name, value) { this[name] = value; } };
      this.dataset = {};
      this.listeners = {};
      this.children = [];
      this.value = 'all';
      this.textContent = '';
      this.attributes = {};
      this.classList = {
        classes: new Set(),
        add(...names) { names.forEach(name => this.classes.add(name)); },
        remove(...names) { names.forEach(name => this.classes.delete(name)); },
        contains(name) { return this.classes.has(name); },
      };
    }
    get options() { return this.children.flatMap(child => child.children ? child.options : [child]); }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name]; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    showModal() { this.open = true; }
    add(option) { this.children.push(option); }
    focus() { document.activeElement = this; }
    click(event) { if (!this.disabled) this.listeners.click?.(event); }
  }
  const elements = new Map();
  const element = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  let buttonsCreated = 0;
  const data = new Map();
  globalThis.window = { localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }, addEventListener() {} };
  globalThis.document = {
    getElementById: element, querySelector: element, addEventListener() {},
    createElement(tag) { if (tag === 'button') buttonsCreated++; return new Element(); },
  };
  globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  const chunks = [0, 1].map(i => ({ path: `chunks/${i}.json`, revision: 'r1', count: 6, level: 'A1', letter: 'a' }));
  const words = i => Array.from({ length: 6 }, (_, j) => ({ id: `${i}-${j}`, en: `en-${i}-${j}`, ru: `ru-${i}-${j}` }));
  let releaseNext;
  const requested = [];
  globalThis.fetch = async path => ({ ok: true, json: async () => {
    requested.push(path);
    if (/^data\/(?:c[12]-core|phrasal-verbs|travel|collocations)\/manifest\.json$/.test(path)) return { total: 0, chunks: [] };
    if (path === 'data/manifest.json') return { total: 30, levels: ['A1', 'A2', 'B1', 'B2'], chunks: [...chunks, { ...chunks[0], level: 'A2', path: 'chunks/legacy-a2.json' }, { ...chunks[0], level: 'B1', path: 'chunks/legacy-b1.json' }, { ...chunks[0], level: 'B2', path: 'chunks/legacy-b2.json' }] };
    if (path === 'data/most-1000/manifest.json') return { total: 6, chunks: [chunks[0]] };
    if (path === 'data/a1-vocabden/manifest.json') return { total: 12, levels: ['A1'], chunks };
    if (path === 'data/a2-user/manifest.json') return { total: 6, levels: ['A2'], chunks: [{ ...chunks[0], level: 'A2' }] };
    if (path === 'data/b1-user/manifest.json') return { total: 6, levels: ['B1'], chunks: [{ ...chunks[0], level: 'B1' }] };
    if (path === 'data/b2-user/manifest.json') return { total: 6, levels: ['B2'], chunks: [{ ...chunks[0], level: 'B2' }] };
    if (path.includes('/0.')) return words(0);
    return new Promise(resolve => { releaseNext = () => resolve(words(1)); });
  } });
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  await import('../app.js');
  await wait(10);
  assert.equal(buttonsCreated, 21);
  element('sound-toggle').click();
  assert.equal(data.get('vocoby-sound'), 'off');
  assert.equal(element('sound-toggle').getAttribute('aria-pressed'), 'false');
  element('sound-toggle').click();
  assert.equal(data.get('vocoby-sound'), 'on');
  const left = element('english').children.map(row => row.children[0]), right = element('russian').children;
  assert.equal(left.filter(button => !button.disabled).length, 5);
  assert.ok(requested.some(path => path.startsWith('data/a1-vocabden/chunks/')));
  assert.ok(!requested.some(path => path.startsWith('data/chunks/')), 'legacy A1 is not loaded');
  assert.equal(element('selection-summary').textContent, 'A1 · A–Z');
  assert.equal(element('progress-count').textContent, '0 / 12');
  assert.equal(element('goal-ring').textContent, '0%');
  assert.deepEqual(element('site-header').children, [element('open-diagnostic'), element('open-menu')]);
  element('open-menu').click();
  assert.equal(element('settings-menu').open, true);
  element('settings-menu').open = false;
  assert.equal(element('lesson-meter').max, 12);
  assert.equal(element('lesson-meter').value, 0);
  assert.equal(element('lesson-progress').textContent, 'Закреплено 0 из 12');
  assert.equal(element('exercise-direction').hidden, true);
  async function match(button) {
    const translation = button.textContent.replace('en-', 'ru-');
    button.click();
    right.find(button => button.textContent === translation).click();
    await wait(450);
  }
  const star = element('english').children[0].children[1];
  star.click();
  assert.equal(star.getAttribute('aria-pressed'), 'true');
  assert.equal(left[0].getAttribute('aria-pressed'), 'false');
  assert.equal(element('progress-count').textContent, '0 / 12');
  star.click();
  assert.equal(star.getAttribute('aria-pressed'), 'false');
  const previousLeft = left.map(button => button.textContent);
  const previousRight = right.map(button => button.textContent);
  Math.random.mock.mockImplementation(() => 0.5);
  await match(left[0]);
  assert.equal(element('progress-count').textContent, '1 / 12');
  assert.equal(element('goal-count').textContent, '1 / 50');
  assert.equal(element('lesson-meter').value, 1);
  assert.equal(element('lesson-meter').max, 12, 'the lesson target stays stable as words are learned');
  assert.equal(left[0].textContent, 'en-0-5');
  assert.deepEqual(left.slice(1).map(button => button.textContent), previousLeft.slice(1));
  assert.ok(right.some((button, slot) => previousRight.includes(button.textContent)
    && button.textContent !== previousRight[slot]), 'existing translations move after a match');
  assert.deepEqual(right.map(button => button.textContent).sort(),
    left.map(button => button.textContent.replace('en-', 'ru-')).sort());
  await match(left[0]);
  assert.equal(element('progress-count').textContent, '2 / 12');
  assert.equal(left.filter(button => !button.disabled).length, 4);
  // Network is still pending, but another existing pair can be answered.
  await match(left[1]);
  assert.equal(element('progress-count').textContent, '3 / 12');
  assert.match(element('celebration').textContent, /3 пары подряд/);
  assert.equal(element('celebration').hidden, false);
  releaseNext(); await wait(20);
  assert.equal(left.filter(button => !button.disabled).length, 5);
  assert.equal(buttonsCreated, 21);
  await match(left.find(button => !button.disabled));
  assert.equal(element('progress-count').textContent, '4 / 12');
  assert.equal(buttonsCreated, 21);
  assert.ok(element('level').options.some(option => option.value === 'most-1000' && option.text === '1000 сложных слов'));
  element('level').value = 'most-1000';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('progress-count').textContent, '0 / 6', 'collection has independent progress');
  assert.equal(element('celebration').hidden, true);
  assert.equal(element('selection-summary').textContent, '1000 сложных слов · A–Z');
  await match(left[0]);
  assert.equal(element('progress-count').textContent, '1 / 6');
  element('letter').value = 'z';
  element('letter').listeners.change();
  await wait(20);
  assert.equal(element('progress-count').textContent, '0 / 0');
  assert.equal(element('lesson-meter').max, 1, 'an empty collection keeps the native meter valid');
  assert.equal(element('lesson-meter').value, 0);
  assert.equal(element('lesson-progress').textContent, 'Закреплено 0 из 0');
  element('letter').value = 'all';
  element('level').value = 'all';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('progress-count').textContent, '4 / 30', 'all levels excludes the separate collection');
  element('level').value = 'most-1000';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('progress-count').textContent, '1 / 6', 'collection progress survives switching');
  window.confirm = () => true;
  element('restart').click();
  await wait(20);
  assert.equal(element('progress-count').textContent, '1 / 6', 'review preserves learned words');
  element('level').value = 'all';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('progress-count').textContent, '4 / 30', 'collection reset preserves main progress');
  element('level').value = 'A2';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('selection-summary').textContent, 'A2 · A–Z');
  assert.equal(element('progress-count').textContent, '0 / 6');
  assert.ok(requested.some(path => path.startsWith('data/a2-user/chunks/')));
  assert.ok(!requested.some(path => path.includes('legacy-a2')));
  await match(left[0]);
  assert.equal(element('progress-count').textContent, '1 / 6');
  element('level').value = 'A1';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('progress-count').textContent, '4 / 12');
  element('level').value = 'A2';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('progress-count').textContent, '1 / 6', 'A2 progress survives switching');
  element('level').value = 'B1';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('selection-summary').textContent, 'B1 · A–Z');
  assert.equal(element('progress-count').textContent, '0 / 6');
  assert.ok(requested.some(path => path.startsWith('data/b1-user/chunks/')));
  assert.ok(!requested.some(path => path.includes('legacy-b1')));
  await match(left[0]);
  assert.equal(element('progress-count').textContent, '1 / 6');
  element('level').value = 'A2';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('progress-count').textContent, '1 / 6');
  element('level').value = 'B1';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('progress-count').textContent, '1 / 6', 'B1 progress survives switching');
  element('level').value = 'B2';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('selection-summary').textContent, 'B2 · A–Z');
  assert.equal(element('progress-count').textContent, '0 / 6');
  assert.ok(requested.some(path => path.startsWith('data/b2-user/chunks/')));
  assert.ok(!requested.some(path => path.includes('legacy-b2')));
  await match(left[0]);
  assert.equal(element('progress-count').textContent, '1 / 6');
  element('level').value = 'A2';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('progress-count').textContent, '1 / 6');
  element('level').value = 'B2';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('progress-count').textContent, '1 / 6', 'B2 progress survives switching');
  element('level').value = 'A2';
  element('level').listeners.change();
  element('letter').value = 'a';
  element('letter').listeners.change();
  assert.deepEqual(JSON.parse(data.get('vocoby-selection-v1')), { level: 'A2', letter: 'a' },
    'selection is saved immediately when changed');
  await wait(20);
  const previous = JSON.parse(data.get('vocoby-chunk-v2:a2-user/chunks/0.json:r1'));
  const pending = match(left.find(button => !button.disabled && !previous.includes(button.textContent.slice(3))));
  assert.equal(JSON.parse(data.get('vocoby-chunk-v2:a2-user/chunks/0.json:r1')).length, 2);
  await pending;
  assert.equal(element('progress-count').textContent, '2 / 6');
  const learnedWords = JSON.parse(data.get('vocoby-chunk-v2:a2-user/chunks/0.json:r1'));
  elements.clear();
  await import('../app.js?restore-selection');
  await wait(20);
  assert.equal(element('level').value, 'A2');
  assert.equal(element('letter').value, 'a');
  assert.equal(element('progress-count').textContent, '2 / 6', 'reload resumes A2 progress');
  assert.ok(element('english').children.map(row => row.children[0]).filter(button => !button.disabled)
    .some(button => learnedWords.some(id => button.textContent === `en-${id}`)),
  'learned A2 words remain playable');
  assert.equal(element('mix-settings').hidden, true);
  element('level').value = 'mixed';
  element('level').listeners.change();
  await wait(20);
  assert.equal(element('mix-settings').hidden, false);
  assert.equal(element('progress-count').textContent, '6 / 18');
  assert.equal(element('mix-rows').children.length, 4);
  element('mix-preset').value = 'Advanced';
  element('mix-preset').listeners.change();
  assert.match(element('mix-current').textContent, /B2 100%/);
  const slider = element('mix-rows').children[2].children[2];
  slider.value = '35';
  slider.listeners.input();
  slider.listeners.change();
  element('mix-adaptive').checked = true;
  element('mix-adaptive').listeners.change();
  elements.clear();
  await import('../app.js?restore-mix');
  await wait(20);
  assert.equal(element('level').value, 'mixed');
  assert.equal(element('mix-adaptive').checked, true);
  assert.match(element('mix-current').textContent, /B1 35% · B2 65%/);
  element('mix-reset').listeners.click();
  await wait(20);
  assert.match(element('mix-current').textContent, /B2 100%/);
  element('stats-period').value = '0';
  element('open-stats').click();
  assert.equal(element('statistics').open, true);
  assert.equal(element('level-progress').children.length, 4);
  const dates = element('calendar').children.filter(child => child.listeners.click);
  assert.equal(dates.length, 84);
  assert.equal(dates.at(-1).getAttribute('aria-pressed'), 'true');
  dates[0].click();
  assert.match(element('day-details').textContent, /Ответов 0 · Точность —/);
  element('daily-goal').value = 'custom';
  element('daily-goal').listeners.change();
  element('custom-goal').valueAsNumber = 123;
  element('goal-form').listeners.submit({ preventDefault() {} });
  assert.equal(JSON.parse(data.get('vocoby-activity-v1')).goal, 123);
});

test('the newest English selection stays active during the short match feedback', async () => {
  const data = new Map();
  class Element {
    constructor() {
      this.style = { setProperty(name, value) { this[name] = value; } };
      this.listeners = {};
      this.children = [];
      this.value = 'all';
      this.textContent = '';
      this.attributes = {};
      this.classList = {
        classes: new Set(),
        add(...names) { names.forEach(name => this.classes.add(name)); },
        remove(...names) { names.forEach(name => this.classes.delete(name)); },
        contains(name) { return this.classes.has(name); },
      };
    }
    get options() { return this.children.flatMap(child => child.children ? child.options : [child]); }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name]; }
    append(child) { this.children.push(child); }
    add(option) { this.children.push(option); }
    focus() { document.activeElement = this; }
    click(event) { if (!this.disabled) this.listeners.click?.(event); }
  }
  const elements = new Map();
  const element = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  globalThis.window = { localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }, addEventListener() {} };
  globalThis.document = {
    getElementById: element, querySelector: element, addEventListener() {},
    createElement() { return new Element(); },
  };
  globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  const chunks = [{ path: 'chunks/quick.json', revision: 'r1', count: 3, level: 'A1', letter: 'a' }];
  const words = Array.from({ length: 3 }, (_, j) => ({ id: `w-${j}`, en: `en-${j}`, ru: `ru-${j}`, chunk: chunks[0] }));
  globalThis.fetch = async path => ({ ok: true, json: async () => {
    if (/^data\/(?:c[12]-core|phrasal-verbs|travel|collocations)\/manifest\.json$/.test(path)) return { total: 0, chunks: [] };
    if (path === 'data/manifest.json') return { total: 3, levels: ['A1', 'B1'], chunks: [{ ...chunks[0], level: 'A1', path: 'chunks/legacy-a1.json' }, { ...chunks[0], level: 'B1', path: 'chunks/legacy-b1.json' }] };
    if (path === 'data/most-1000/manifest.json') return { total: 0, chunks: [] };
    if (path === 'data/a1-vocabden/manifest.json') return { total: 3, levels: ['A1'], chunks };
    if (path === 'data/a2-user/manifest.json') return { total: 0, levels: ['A2'], chunks: [] };
    if (path === 'data/b1-user/manifest.json') return { total: 0, levels: ['B1'], chunks: [] };
    if (path === 'data/b2-user/manifest.json') return { total: 0, levels: ['B2'], chunks: [] };
    if (path.includes('/quick.')) return words;
    return words;
  } });
  await import('../app.js?quick-selection');
  await new Promise(resolve => setTimeout(resolve, 100));
  const left = element('english').children.map(row => row.children[0]);
  const right = element('russian').children;
  assert.ok(left.length >= 2, 'board has enough English buttons');
  assert.ok(right.length >= 2, 'board has enough Russian buttons');
  left[0].click({ detail: 1 });
  assert.equal(document.activeElement, undefined, 'a tap does not focus another card');
  left[0].click({ detail: 1 });
  left[0].click({ detail: 0 });
  assert.ok(right.includes(document.activeElement), 'keyboard selection focuses the translation column');
  right.find(button => button.textContent === 'ru-0').click();
  left[1].click();
  assert.equal(left[1].getAttribute('aria-pressed'), 'true');
  assert.equal(left[0].getAttribute('aria-pressed'), 'false');
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.equal(left[1].getAttribute('aria-pressed'), 'true');
  right.find(button => button.textContent === 'ru-1').click();
  left[2].click();
  right.find(button => button.textContent === 'ru-2').click();
  await new Promise(resolve => setTimeout(resolve, 900));
  assert.equal(element('progress-count').textContent, '3 / 3');

  const originalRandom = Math.random;
  Math.random = () => 0.999;
  window.confirm = () => true;
  element('restart').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  left[0].click();
  right.find(button => button.textContent === 'ru-0').click();
  left[1].click({ detail: 1 });
  const held = right.find(button => button.textContent === 'ru-1');
  held.listeners.pointerdown();
  // Reproduce a reshuffle between pointerdown and click deterministically.
  Math.random = () => 0;
  try {
    await new Promise(resolve => setTimeout(resolve, 450));
  } finally {
    Math.random = originalRandom;
  }
  assert.equal(held.textContent, 'ru-2');
  assert.equal(held.disabled, false);
  held.click({ detail: 1 });
  assert.equal(left[1].getAttribute('aria-pressed'), 'true', 'a moved card cannot consume the selection');
  const translation = right.find(button => button.textContent === 'ru-1');
  translation.listeners.pointerdown();
  translation.click({ detail: 1 });
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.equal(element('progress-count').textContent, '3 / 3', 'review does not erase prior progress');
  assert.equal(element('session-count').textContent, 2);
  const matchText = async text => {
    left.find(button => button.textContent === text).click();
    right.find(button => button.textContent === text.replace('en-', 'ru-')).click();
    await new Promise(resolve => setTimeout(resolve, 450));
  };
  left.find(button => button.textContent === 'en-2').click();
  right.find(button => button.textContent === 'ru-0').click();
  await new Promise(resolve => setTimeout(resolve, 380));
  await matchText('en-2');
  assert.equal(element('lesson-summary').hidden, true, 'last mistaken word still needs a retry');
  assert.equal(left.filter(button => !button.disabled).length, 3, 'retry appears with two support pairs');
  assert.equal(element('session-count').textContent, 3);
  await matchText('en-0');
  assert.equal(element('session-count').textContent, 4);
  assert.equal(left.filter(button => !button.disabled).length, 3);
  await matchText('en-2');
  assert.equal(element('lesson-summary').hidden, true);
  assert.equal(element('session-count').textContent, 5);
  assert.equal(element('pair-accuracy').textContent, '83%');
  assert.equal(element('pair-streak').textContent, 3);
  assert.equal(data.get('vocoby-pair-best'), '3');
  element('finish-pairs').click();
  assert.equal(element('lesson-summary').hidden, false);
  assert.match(element('lesson-result').textContent, /пар — 5.*83%.*3/);
});


function exerciseFixture() {
  const data = new Map();
  class Element {
    constructor() {
      this.style = { setProperty(name, value) { this[name] = value; } };
      this.listeners = {};
      this.children = [];
      this.value = 'all';
      this.textContent = '';
      this.attributes = {};
      this.classList = {
        classes: new Set(),
        add(...names) { names.forEach(name => this.classes.add(name)); },
        remove(...names) { names.forEach(name => this.classes.delete(name)); },
        contains(name) { return this.classes.has(name); },
      };
    }
    get options() { return this.children.flatMap(child => child.children ? child.options : [child]); }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name]; }
    append(child) { this.children.push(child); }
    add(option) { this.children.push(option); }
    focus() { document.activeElement = this; }
    click(event) { if (!this.disabled) this.listeners.click?.(event); }
  }
  const elements = new Map();
  const element = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  globalThis.window = { localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }, addEventListener() {} };
  globalThis.document = {
    getElementById: element, querySelector: element, addEventListener() {},
    createElement() { return new Element(); },
  };
  globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  const chunks = [{ path: 'chunks/quick.json', revision: 'r1', count: 3, level: 'A1', letter: 'a' }];
  const words = Array.from({ length: 3 }, (_, j) => ({ id: `w-${j}`, en: `en-${j}`, ru: `ru-${j}`, chunk: chunks[0] }));
  globalThis.fetch = async path => ({ ok: true, json: async () => {
    if (/^data\/(?:c[12]-core|phrasal-verbs|travel|collocations)\/manifest\.json$/.test(path)) return { total: 0, chunks: [] };
    if (path === 'data/manifest.json') return { total: 3, levels: ['A1', 'B1'], chunks: [{ ...chunks[0], level: 'A1', path: 'chunks/legacy-a1.json' }, { ...chunks[0], level: 'B1', path: 'chunks/legacy-b1.json' }] };
    if (path === 'data/most-1000/manifest.json') return { total: 0, chunks: [] };
    if (path === 'data/a1-vocabden/manifest.json') return { total: 3, levels: ['A1'], chunks };
    if (path === 'data/a2-user/manifest.json') return { total: 0, levels: ['A2'], chunks: [] };
    if (path === 'data/b1-user/manifest.json') return { total: 0, levels: ['B1'], chunks: [] };
    if (path === 'data/b2-user/manifest.json') return { total: 0, levels: ['B2'], chunks: [] };
    if (path.includes('/quick.')) return words;
    return words;
  } });

  return { data, element, elements };
}

test('choice and typing share progress, persist settings and cancel stale pair feedback', async () => {
  const { data, element, elements } = exerciseFixture();
  data.set('vocoby-view', 'sphere'); // Removed view falls back to pairs.
  await import('../app.js?exercise-modes');
  const wait = () => new Promise(resolve => setTimeout(resolve, 30));
  await wait();
  assert.equal(element('board-viewport').hidden, false);
  element('view-choice').click();
  await wait();
  assert.equal(element('board-viewport').hidden, true);
  assert.equal(element('choices').hidden, false);
  assert.equal(element('exercise-direction').hidden, false);
  assert.equal(element('exercise-direction').textContent, 'Английский → Русский');
  assert.equal(element('lesson-meter').max, 3);
  assert.equal(element('choices').children.filter(button => !button.hidden).length, 3);
  const prompt = element('prompt-word').textContent;
  const choices = element('choices').children;
  choices.find(button => button.textContent !== prompt.replace('en-', 'ru-')).click();
  assert.equal(element('answer-feedback').getAttribute('data-state'), 'error');
  assert.equal(element('progress-count').textContent, '0 / 3');
  assert.ok(choices.filter(button => !button.hidden).every(button => !button.disabled), 'wrong answer allows another attempt');
  assert.equal(element('next-question').hidden, true);
  await new Promise(resolve => setTimeout(resolve, 1450));
  assert.equal(element('prompt-word').textContent, prompt, 'wrong answer never advances automatically');
  assert.equal(element('progress-count').textContent, '0 / 3');
  const wrongChoice = choices.find(button => button.textContent !== prompt.replace('en-', 'ru-'));
  wrongChoice.click();
  assert.equal(wrongChoice.className, 'word choice-wrong');
  assert.equal(element('prompt-word').textContent, prompt, 'repeated errors keep the same question');
  const nextPrompt = element('prompt-word').textContent;
  choices.find(button => button.textContent === nextPrompt.replace('en-', 'ru-')).click();
  assert.equal(element('answer-feedback').getAttribute('data-state'), 'success');
  assert.equal(element('progress-count').textContent, '0 / 3', 'answer after error waits for a clean retry');
  assert.equal(element('goal-count').textContent, '1 / 50');
  const personalLabel = kind => element('level').options.find(option => option.value === kind).text;
  assert.equal(personalLabel('errors'), 'Мои ошибки · 1');
  assert.equal(personalLabel('due'), 'Пора повторить · 1');
  assert.ok(choices.every(button => button.disabled));
  await new Promise(resolve => setTimeout(resolve, 550));
  assert.notEqual(element('prompt-word').textContent, nextPrompt);
  assert.equal(element('answer-feedback').getAttribute('data-state'), '');
  element('view-typing').click();
  await wait();
  element('direction').value = 'ru-en';
  element('direction').listeners.change();
  await wait();
  assert.equal(element('prompt-word').getAttribute('lang'), 'ru');
  assert.equal(element('exercise-direction').textContent, 'Русский → Английский');
  const answer = element('prompt-word').textContent.replace('ru-', 'en-');
  const submit = value => {
    element('answer-input').value = value;
    element('answer-form').listeners.submit({ preventDefault() {} });
  };
  submit(answer.replace('en', 'em'));
  assert.equal(element('progress-count').textContent, '0 / 3');
  element('tolerance').value = 'typo';
  element('tolerance').listeners.change();
  await wait();
  submit(answer.replace('en', 'em'));
  assert.equal(element('progress-count').textContent, '0 / 3', 'typo schedules a clean retry');
  assert.match(element('answer-feedback').textContent, /опечаткой/);
  assert.equal(element('answer-feedback').getAttribute('data-state'), 'success');
  submit(answer);
  assert.equal(element('session-count').textContent, 0, 'repeat submit cannot count twice');
  assert.equal(element('next-question').hidden, true);
  await new Promise(resolve => setTimeout(resolve, 1450));
  assert.notEqual(element('prompt-word').textContent.replace('ru-', 'en-'), answer);
  assert.equal(element('answer-input').value, '');
  assert.equal(document.activeElement, element('answer-input'));
  const revealed = element('prompt-word').textContent;
  element('show-answer').click();
  assert.equal(element('answer-feedback').getAttribute('data-state'), 'hint');
  assert.equal(element('progress-count').textContent, '0 / 3');
  element('next-question').click();
  await wait();
  assert.notEqual(element('prompt-word').textContent, revealed);
  // Finish the remaining word, then both retries from this short collection.
  for (let i = 1; i <= 3; i++) {
    submit(element('prompt-word').textContent.replace('ru-', 'en-'));
    assert.equal(element('progress-count').textContent, `${i} / 3`);
    await new Promise(resolve => setTimeout(resolve, 550));
  }
  assert.equal(element('lesson-summary').hidden, false);
  assert.match(element('lesson-result').textContent, /Слов: 3. 1.*2/);
  assert.equal(personalLabel('errors'), 'Мои ошибки · 0');
  assert.equal(personalLabel('due'), 'Пора повторить · 0');
  assert.equal(element('summary-words').textContent, 3);
  assert.equal(element('summary-first-try').textContent, 1);
  assert.equal(element('summary-review').textContent, 2);
  assert.equal(element('lesson-meter').value, 3);
  assert.equal(element('lesson-meter').max, 3);
  assert.equal(document.activeElement, element('continue-lesson'));
  assert.equal(element('check-answer').disabled, true);
  assert.equal(data.get('vocoby-view'), 'typing');
  assert.equal(data.get('vocoby-direction'), 'ru-en');
  assert.equal(data.get('vocoby-tolerance'), 'typo');
  element('continue-lesson').click();
  await wait();
  assert.equal(element('progress-count').textContent, '3 / 3');
  assert.equal(element('lesson-summary').hidden, true);
  assert.equal(element('lesson-meter').value, 0);
  assert.equal(element('lesson-meter').max, 3, 'review includes the learned collection');
  assert.equal(element('lesson-progress').textContent, 'Повторение · Закреплено 0 из 3');
  assert.equal(element('answer-feedback').getAttribute('data-state'), '');
  assert.equal(element('check-answer').disabled, false, 'learned words can be reviewed');
  submit(element('prompt-word').textContent.replace('ru-', 'en-'));
  assert.equal(element('progress-count').textContent, '3 / 3', 'review never inflates progress');
  element('view-columns').click();
  await new Promise(resolve => setTimeout(resolve, 550));
  element('restart').click();
  await wait();
  const left = element('english').children.map(row => row.children[0]).find(button => !button.disabled);
  left.click();
  element('russian').children.find(button => button.textContent === left.textContent.replace('en-', 'ru-')).click();
  element('view-choice').click();
  await new Promise(resolve => setTimeout(resolve, 460));
  assert.equal(element('session-count').textContent, 0, 'stale pair feedback cannot affect the next lesson');
  assert.equal(element('progress-count').textContent, '3 / 3');
  elements.clear();
  await import('../app.js?exercise-restore');
  await wait();
  assert.equal(element('view-choice').getAttribute('aria-pressed'), 'true');
  assert.equal(element('direction').value, 'ru-en');
  assert.equal(element('tolerance').value, 'typo');
  assert.equal(element('progress-count').textContent, '3 / 3', 'review preserves progress after reload');
  element('smart').checked = true;
  element('smart').listeners.change();
  await wait();
  assert.equal(data.get('vocoby-smart'), '1');
  element('view-typing').click();
  await wait();
  const missed = element('prompt-word').textContent;
  submit('wrong answer');
  element('level').value = 'errors';
  element('level').listeners.change();
  await wait();
  assert.equal(element('collection-count').textContent, 'Доступно слов: 1');
  assert.equal(element('prompt-word').textContent, missed);
  submit(missed.replace('ru-', 'en-'));
  assert.equal(element('collection-count').textContent, 'Доступно слов: 0');
  element('level').value = 'due';
  element('level').listeners.change();
  await wait();
  assert.equal(element('prompt-word').textContent, 'Нет слов');
  assert.match(element('status').textContent, /пока нет слов/);

  element('level').value = 'A1';
  element('level').listeners.change();
  await wait();
  const favorite = element('prompt-star').children[0];
  const original = element('prompt-word').textContent;
  favorite.click();
  assert.equal(element('prompt-word').textContent, original);
  assert.equal(personalLabel('favorites'), 'Избранное · 1');
  element('level').value = 'favorites';
  element('level').listeners.change();
  await wait();
  assert.equal(element('progress-count').textContent, '1 / 1');
  submit(original.replace('ru-', 'en-'));
  assert.equal(element('learned-total').textContent, 3);
  assert.equal(element('progress-count').textContent, '1 / 1');
  element('restart').click(); // Dispose the pending transition before replacing the DOM.
  await wait();
  elements.clear();
  await import('../app.js?favorites-restore');
  await wait();
  assert.equal(element('level').value, 'favorites');
  assert.equal(element('prompt-star').children[0].getAttribute('aria-pressed'), 'true');
  element('view-choice').click();
  await wait();
  assert.equal(element('prompt-word').textContent, original);
  element('view-columns').click();
  await wait();
  const [match, toggle] = element('english').children[0].children;
  assert.equal(match.textContent, original.replace('ru-', 'en-'));
  toggle.click();
  assert.equal(personalLabel('favorites'), 'Избранное · 0');
  assert.equal(match.disabled, false);
  element('restart').click();
  await wait();
  assert.equal(element('progress-count').textContent, '0 / 0');

  const { Vocabulary } = await import('../vocabulary.js');
  const book = new Vocabulary(window.localStorage);
  for (let i = 0; i < 16; i++) book.save({ en: 'local' + i, translation: 'слово' + i, variants: 'ответ' + i });
  const ids = [...book.words.keys()];
  data.set('vocoby-chunk-v2:custom:1', JSON.stringify(ids.slice(0, 15)));
  data.set('vocoby-smart', '0');
  elements.clear();
  await import('../app.js?personal-words');
  await wait();
  element('level').value = 'custom';
  element('level').listeners.change();
  await wait();
  assert.equal(element('progress-count').textContent, '15 / 16');
  assert.equal(element('english').children[0].children[0].textContent, 'local0');
  element('view-choice').click();
  await wait();
  assert.equal(element('prompt-word').textContent, 'слово15');
  element('view-typing').click();
  element('direction').value = 'en-ru';
  element('direction').listeners.change();
  await wait();
  assert.equal(element('prompt-word').textContent, 'local15');
  submit('ответ15');
  assert.equal(element('progress-count').textContent, '16 / 16');
  element('prompt-star').children[0].click();
  element('smart').checked = true;
  element('smart').listeners.change();
  element('level').value = 'favorites';
  element('level').listeners.change();
  await wait();
  assert.equal(element('prompt-word').textContent, 'local15');
  assert.equal(element('progress-count').textContent, '1 / 1');
  submit('слово15');
  assert.equal(element('learned-total').textContent, 19);
  assert.equal(JSON.parse(data.get('vocoby-srs-v1:custom:*')).length, 1);
  // Cancel the pending answer transition before the next fixture replaces document.
  element('view-columns').click();
  await wait();
});

test('listening gates answers on playback and counts only independent attempts', async () => {
  const { data, element } = exerciseFixture();
  let utterance;
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  window.speechSynthesis = { speak(value) { utterance = value; }, cancel() {} };
  data.set('vocoby-view', 'listening');
  await import('../app.js?listening');
  const wait = () => new Promise(resolve => setTimeout(resolve, 30));
  await wait();
  const play = element('listen-play');
  const choices = element('choices').children.filter(button => !button.hidden);
  assert.equal(choices.length, 3);
  assert.equal(element('prompt-word').textContent, '');
  assert.equal(utterance, undefined);
  play.click();
  utterance.onerror();
  assert.match(element('listen-message').textContent, /настройки произношения/);
  assert.ok(choices.every(button => button.disabled));
  play.click();
  const stale = utterance;
  element('listen-slow').click();
  stale.onend();
  assert.ok(choices.every(button => button.disabled));
  assert.equal(utterance.rate, 0.65);
  utterance.onend();
  const translation = utterance.text.replace('en-', 'ru-');
  const wrong = choices.find(button => button.value !== translation);
  wrong.click();
  wrong.click();
  assert.match(wrong.className, /wrong/);
  choices.find(button => button.value === translation).click();
  assert.equal(element('prompt-word').textContent, utterance.text);
  assert.equal(element('answer-feedback').textContent, translation);
  element('listen-type').value = 'typing';
  element('listen-type').listeners.change();
  await wait();
  play.click();
  utterance.onend();
  element('listen-hint').click();
  assert.equal(element('prompt-word').textContent, utterance.text);
  const submit = () => {
    element('answer-input').value = '  ' + utterance.text.toUpperCase();
    element('answer-form').listeners.submit({ preventDefault() {} });
  };
  submit();
  assert.equal(element('progress-count').textContent, '0 / 3');
  element('listen-length').value = 'endless';
  element('listen-length').listeners.change();
  await wait();
  play.click();
  utterance.onend();
  submit();
  assert.equal(element('progress-count').textContent, '1 / 3');
  element('listen-finish').click();
  assert.equal(element('lesson-summary').hidden, false);
  const [day] = Object.values(JSON.parse(data.get('vocoby-activity-v1')).days);
  assert.equal(day.answers, 2);
  assert.equal(day.listens, 2);
  assert.equal(day.listenCorrect, 1);
});

test('listening without speech leaves answers locked and other modes usable', async () => {
  const { element } = exerciseFixture();
  await import('../app.js?no-speech');
  const wait = () => new Promise(resolve => setTimeout(resolve, 30));
  await wait();
  element('view-listening').click();
  await wait();
  element('listen-play').click();
  assert.match(element('listen-message').textContent, /настройки произношения/);
  assert.equal(element('choices').hidden, true);
  assert.equal(element('listen-skip').disabled, true);
  assert.equal(element('goal-count').textContent, '0 / 50');
  element('view-choice').click();
  await wait();
  assert.equal(element('choices').hidden, false);
  assert.ok(element('choices').children.some(button => !button.disabled));
});

test('listening serializes transition taps, repeats and 100 independent answers', async t => {
  const { data, element } = exerciseFixture();
  data.set('vocoby-view', 'listening');
  data.set('vocoby-listen-length', 'endless');
  const played = [];
  let live;
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  window.speechSynthesis = {
    speak(u) { assert.ok(!live); played.push(u); live = u; u.onstart(); },
    cancel() { live = null; },
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await import('../app.js?listening-timers');
  await flush();
  const play = element('listen-play');
  const state = () => play.getAttribute('data-state');
  const answer = () => {
    const current = live;
    current.onend();
    const button = element('choices').children.find(b => b.value === current.text.replace('en-', 'ru-'));
    button.click();
    button.click();
    assert.match(button.className, /correct/);
    assert.equal(state(), 'transitioning');
    return current;
  };
  assert.equal(played.length, 0);
  for (let i = 0; i < 10; i++) play.click();
  assert.equal(played.length, 10);
  played[0].onend();
  assert.equal(state(), 'playing');
  for (let i = 0; i < 100; i++) {
    const previous = answer();
    await flush();
    const delay = [50, 150, 300][i];
    if (delay) {
      t.mock.timers.tick(delay);
      play.click();
    }
    t.mock.timers.tick(300 - (delay || 0));
    await flush();
    previous.onerror();
    assert.equal(played.length, 11 + i);
    assert.equal(state(), 'playing');
    if (i < 2) assert.notEqual(live.text, previous.text);
    assert.equal(element('session-count').textContent, i + 1);
  }
  const auto = element('listen-auto');
  auto.checked = false;
  auto.listeners.change();
  assert.equal(data.get('vocoby-listen-auto'), '0');
  answer();
  await flush();
  t.mock.timers.tick(300);
  await flush();
  assert.equal(state(), 'idle');
  assert.equal(live, null);
  play.click();
  answer();
  play.click();
  element('level').value = 'B1';
  element('level').listeners.change();
  await flush();
  t.mock.timers.tick(400);
  assert.equal(live, null);
  element('level').value = 'A1';
  element('level').listeners.change();
  element('restart').click();
  await flush();
  play.click();
  assert.ok(live);
  element('view-choice').click();
  assert.equal(live, null);
});
