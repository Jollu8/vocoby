import { shuffle, normalizeAnswer } from './engine.js';
import { levels } from './levels.js';

export const historyKey = 'vocoby-diagnostic-v1';
const draftKey = 'vocoby-diagnostic-draft-v1';

function part(word) {
  return word.pos || word.partOfSpeech || (/(ать|ять|еть|ить|ыть|уть|оть|ти)(ся)?$/i.test(word.ru) ? 'verb'
    : /(ый|ий|ой)$/i.test(word.ru) ? 'adj' : 'other');
}

export async function questions(chunks, size, load, signal) {
  const meanings = new Map();
  const groups = await Promise.all(levels.map(async level => {
    const pool = new Map();
    let candidates = 0;
    let used = 0;
    for (const chunk of shuffle(chunks.filter(c => c.level === level && c.count !== 0))) {
      signal?.throwIfAborted();
      let words;
      try { words = await load(`data/${chunk.path}?v=${chunk.revision}`, signal); }
      catch { continue; }
      used++;
      for (const word of shuffle(words)) {
        const en = normalizeAnswer(word.en), ru = normalizeAnswer(word.ru);
        const ambiguous = /[,;|/()\[\]]|\sили\s/i.test(word.ru) || /[,;/]/.test(word.en);
        if (!meanings.has(en)) meanings.set(en, ru);
        if (ambiguous || meanings.get(en) !== ru) meanings.set(en, null);
        if (!en || !ru || !meanings.get(en) || pool.has(en)) continue;
        // Reservoir sampling keeps later chunks eligible even after a large first chunk.
        candidates++;
        if (pool.size >= size * 6) {
          const slot = Math.floor(Math.random() * candidates);
          if (slot >= pool.size) continue;
          pool.delete([...pool.keys()][slot]);
        }
        pool.set(en, { en: word.en, ru: word.ru, id: word.id, chunk: { level, path: chunk.path }, pos: part(word) });
      }
      if (used >= 3 && pool.size >= size * 3) break;
    }
    return [...pool.values()];
  }));
  const pools = groups.map(group => shuffle(group.filter(w => meanings.get(normalizeAnswer(w.en)))));
  const all = pools.flat(), seen = new Set(), result = [];
  // Give small samples first choice when two levels share a word.
  for (const pool of pools.sort((a, b) => a.length - b.length)) {
    const parts = new Map();
    for (const word of pool) {
      if (!parts.has(word.pos)) parts.set(word.pos, []);
      parts.get(word.pos).push(word);
    }
    let count = 0;
    while (count < size && parts.size) {
      for (const [pos, list] of parts) {
        const word = list.pop(), key = normalizeAnswer(word.en);
        if (!list.length) parts.delete(pos);
        if (seen.has(key)) continue;
        const options = new Map([[normalizeAnswer(word.ru), word.ru]]);
        const rank = w => Number(w.pos !== pos) * 2 + Number(w.chunk.level !== word.chunk.level);
        for (const other of shuffle(all).sort((a, b) => rank(a) - rank(b))) {
          if (normalizeAnswer(other.en) === key) continue;
          if (!options.has(normalizeAnswer(other.ru))) options.set(normalizeAnswer(other.ru), other.ru);
          if (options.size === 4) break;
        }
        if (options.size < 4) continue;
        seen.add(key);
        result.push({ ...word, options: shuffle(options.values()) });
        if (++count === size) break;
      }
    }
  }
  return shuffle(result);
}

export function estimate(rows) {
  let index = 0;
  const strong = row => row.total >= 5 && row.percent >= 80;
  while (index < rows.length && rows[index].level === levels[index] && strong(rows[index])) index++;
  const base = levels[index - 1] || 'ниже A1';
  const next = rows[index];
  if (!next) return base;
  const higher = rows.slice(index).filter(strong).at(-1);
  if (higher) return `${index ? base : 'A1 или ниже'} – ${higher.level}`;
  if (next.level !== levels[index] || next.total < 5) return index ? base + ' или выше' : 'Мало данных';
  return index && next.percent >= 60 ? base + '+' : base;
}

export function score({ items, answers, size }, date = Date.now()) {
  const rows = levels.map(level => {
    let correct = 0, wrong = 0, unknown = 0;
    items.forEach((word, i) => {
      if (word.chunk.level !== level) return;
      if (answers[i] === null) unknown++;
      else if (word.ru === answers[i]) correct++;
      else wrong++;
    });
    const total = correct + wrong + unknown;
    return { level, total, correct, wrong, unknown, percent: Math.round(100 * correct / total) };
  }).filter(row => row.total);
  const accuracy = Math.round(100 * rows.reduce((sum, r) => sum + r.correct, 0) / items.length);
  return { date, size, rows, accuracy, result: estimate(rows) };
}

export function combine(a, b) {
  return [...new Map([...a, ...b].map(entry => [entry.date, entry])).values()]
    .sort((x, y) => y.date - x.date).slice(0, 20);
}

export function diagnosticStore(storage) {
  function read(key, fallback) {
    try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
  }
  function history() {
    const raw = storage.getItem(historyKey);
    const entries = raw == null ? [] : JSON.parse(raw);
    if (!Array.isArray(entries) || !entries.every(entry => Array.isArray(entry?.rows) &&
      entry.rows.every(row => row?.level))) throw Error();
    return entries;
  }
  return {
    resume() {
      const draft = read(draftKey, null);
      return Array.isArray(draft?.answers) && Array.isArray(draft.items) &&
        draft.answers.length < draft.items.length && draft.items.every(item =>
          levels.includes(item?.chunk?.level) && typeof item.en === 'string' && typeof item.ru === 'string' &&
          Array.isArray(item.options) && item.options.includes(item.ru))
        ? draft : null;
    },
    history() {
      try { return history(); } catch { return []; }
    },
    save(test) {
      if (test.answers.length < test.items.length) storage.setItem(draftKey, JSON.stringify(test));
      else {
        storage.setItem(historyKey, JSON.stringify(combine([score(test)], history())));
        storage.removeItem(draftKey);
      }
    },
  };
}

const title = size => size === 5 ? 'Быстрый · предварительный' : 'Подробный';
const disclaimer = 'Оценка словарного запаса по базе Vocoby приблизительна. Это не официальный тест CEFR.';
const comparable = test => [test.size, ...test.rows.map(r => r.level + r.total)].join('/');
const presetsByLevel = ['Beginner', 'Elementary', 'Intermediate', 'Upper-Intermediate', 'Advanced', 'Proficiency'];

export function setupDiagnostic($, storage, chunks, load, createStar, pause, apply) {
  const dialog = $('diagnostic'), body = $('diagnostic-body'), store = diagnosticStore(storage);
  let current = store.resume(), controller, last;
  function add(tag, text, parent = body) {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  }
  function page(label) {
    body.replaceChildren();
    $('diagnostic-title').textContent = label;
    dialog.scrollTop = 0;
    $('diagnostic-title').focus();
  }
  function action(label, click, style = 'secondary') {
    const button = add('button', label);
    button.className = style;
    button.onclick = click;
  }
  function bar(label, value, max) {
    const meter = add('progress', '');
    meter.max = max;
    meter.value = value;
    meter.setAttribute('aria-label', label);
  }
  function save() {
    try { store.save(current); $('diagnostic-warning').textContent = ''; }
    catch { $('diagnostic-warning').textContent = 'Не удалось сохранить тест в браузере.'; }
  }
  function home() {
    page('Проверить уровень');
    add('p', disclaimer);
    if (current) {
      action(`Продолжить · ${current.answers.length} из ${current.items.length}`, ask, 'primary');
      add('p', 'Новый тест заменит незавершённый.');
    }
    for (const size of [5, 15]) action(`${title(size)} · по ${size} вопросов, до ${size * 6}`, () => begin(size));
    if (last) action('Разбор последнего теста', () => report(last));
    const history = store.history();
    if (history.length) add('h3', 'История');
    history.forEach((entry, i) => {
      const prior = history.slice(i + 1).find(t => comparable(t) === comparable(entry));
      const delta = prior ? entry.accuracy - prior.accuracy : 0;
      const details = add('details', '');
      add('summary', `${new Date(entry.date).toLocaleDateString('ru')} · ${title(entry.size)} · ${entry.result} · ${entry.accuracy}%${prior ? ' (' + (delta > 0 ? '+' : '') + delta + ' п. п.)' : ''}`, details);
      for (const row of entry.rows) add('p', describe(row), details);
    });
    if (history.length > 1) add('p', 'Изменение точности относительно предыдущего теста того же типа с тем же числом вопросов по уровням.');
  }
  async function begin(size) {
    page('Подбираем слова…');
    const { signal } = controller = new AbortController();
    try {
      const items = await questions(chunks, size, load, signal);
      if (signal.aborted) return;
      if (!items.length) {
        add('p', 'Недостаточно слов для четырёх разных вариантов. Подключитесь к сети и попробуйте снова.');
        action('Назад', home);
        return;
      }
      current = { items, answers: [], size };
      save();
      if (items.length === size * 6) return ask();
      page('Сокращённый тест');
      add('p', `Доступно вопросов — ${items.length}. Для полной выборки не хватает подходящих слов или загруженных словарей. Без сети доступны только сохранённые карточки.`);
      action('Начать', ask, 'primary');
    } catch {
      if (!signal.aborted) {
        page('Не удалось подготовить тест');
        action('Назад', home);
      }
    }
  }
  function prompt(word, label, index, total, choose) {
    page(`${label} ${index + 1} из ${total}`);
    bar('Прогресс', index + 1, total);
    add('h3', word.en).className = 'prompt-word';
    for (const option of word.options) action(option, () => choose(option));
    action('Не знаю', () => choose(null), 'text-button');
  }
  function ask() {
    const { items, answers } = current;
    prompt(items[answers.length], 'Вопрос', answers.length, items.length, answer => {
      answers.push(answer);
      save();
      if (answers.length < items.length) return ask();
      last = current;
      current = null;
      report(last);
    });
  }
  function describe(r) {
    return `${r.level} · ${r.percent}% · верно ${r.correct} из ${r.total}, ошибок ${r.wrong}, не знаю ${r.unknown}`;
  }
  function report(test) {
    const { rows, accuracy, result } = score(test);
    page('Уровень лексики · ' + result);
    add('p', title(test.size) + '. ' + disclaimer);
    if (result.includes(' – ')) add('p', 'Результаты по уровням противоречивы или есть пропуски. Нужна дополнительная проверка.');
    if (test.items.length < test.size * 6) add('p', 'Выборка неполная. Для подтверждения уровня нужно хотя бы 5 вопросов.');
    add('h3', `Точность ${accuracy}% · Не знаю — ${rows.reduce((n, r) => n + r.unknown, 0)}`);
    for (const level of levels) {
      const row = rows.find(r => r.level === level);
      add('p', row ? describe(row) : level + ' · нет данных');
      if (row) bar(level, row.percent, 100);
    }
    add('p', '80–100% — уверенное знание выборки, 60–79% — частичное освоение, 40–59% — заметные пробелы, менее 40% — слабое знание. «+» означает частичное освоение следующего уровня.');
    const low = Math.min(...rows.map(r => r.percent));
    if (low >= 80) add('p', 'Заметных пробелов в выборке нет.');
    else add('p', 'Наибольшие пробелы — ' + rows.filter(r => r.percent === low).map(r => r.level).join(', '));
    const target = (rows.find(r => r.percent < 80 || r.total < 5) || rows.at(-1)).level;
    const preset = presetsByLevel[levels.indexOf(target)];
    add('p', 'Рекомендуем закрепить ' + target + ' в подборке «Смешанные уровни» (все буквы).');
    action('Применить ' + preset, () => { dialog.close(); apply(preset); }, 'primary');
    const missed = test.items.filter((w, i) => w.ru !== test.answers[i]);
    if (missed.length) action('Тренировка по ошибкам и неизвестным словам', () => practice(test, shuffle(missed)));
    for (const unknown of [false, true]) {
      const details = add('details', '');
      add('summary', unknown ? 'Неизвестные слова' : 'Неправильные ответы', details);
      test.items.forEach((w, i) => {
        const answer = test.answers[i];
        if (w.ru === answer || (answer === null) !== unknown) return;
        const line = add('div', '', details);
        line.className = 'dictionary-row';
        add('p', w.en + ' — ' + w.ru + (answer ? ' · ваш ответ — ' + answer : ''), line);
        createStar(line, () => w);
      });
      if (details.childElementCount === 1) details.remove();
    }
    action('К истории тестов', home);
  }
  function practice(test, queue, done = 0) {
    const word = queue.shift();
    if (!word) {
      page('Все слова повторены');
      action('К результатам', () => report(test));
      return;
    }
    prompt({ ...word, options: shuffle(word.options) }, 'Тренировка · слово', done, done + queue.length + 1, answer => {
      const correct = word.ru === answer;
      if (!correct) queue.push(word);
      page(correct ? 'Верно' : 'Повторим ещё раз');
      add('h3', word.en + ' — ' + word.ru);
      action('Далее', () => practice(test, queue, done + Number(correct)), 'primary');
    });
  }
  $('open-diagnostic').disabled = false;
  $('open-diagnostic').onclick = () => { dialog.showModal(); pause(); home(); };
  $('close-diagnostic').onclick = () => dialog.close();
  dialog.addEventListener('close', () => controller?.abort());
}
