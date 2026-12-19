import { normalizeAnswer, answerLabel } from './engine.js';

const key = 'vocoby-words-v1';
const fields = ['en', 'translation', 'variants', 'example', 'note'];
export class Vocabulary {
  constructor(storage) {
    this.storage = storage;
    this.words = new Map();
    this.stars = new Map();
    this.unavailable = new Map();
    this.chunk = { level: 'custom', letter: '*', path: 'custom', revision: '1', count: 0, migrateLegacy: false };
    try {
      const data = JSON.parse(storage.getItem(key) || '{"words":[],"stars":[]}');
      for (const word of data.words) {
        if (typeof word.id !== 'string' || fields.some(field => typeof word[field] !== 'string')) throw Error();
        this.words.set(word.id, word);
      }
      for (const [path, ids] of data.stars) this.stars.set(path, new Set(ids));
      this.chunk.count = this.words.size;
    } catch { this.unreadable = true; }
  }
  commit(words, stars) {
    if (this.unreadable) throw Error('Не удалось прочитать личные данные. Запись отключена.');
    try {
      this.storage.setItem(key, JSON.stringify({
        words: [...words.values()], stars: [...stars].map(([path, ids]) => [path, [...ids]]),
      }));
    } catch { throw Error('Не удалось сохранить. Проверьте доступ и свободное место в браузере.'); }
    this.words = words;
    this.stars = stars;
    this.chunk.count = words.size;
  }
  has({ chunk, id }) { return !!this.stars.get(chunk.path)?.has(id); }
  toggle({ chunk, id }) {
    const stars = new Map(this.stars);
    const ids = new Set(stars.get(chunk.path));
    if (!ids.delete(id)) ids.add(id);
    if (ids.size) stars.set(chunk.path, ids);
    else stars.delete(chunk.path);
    this.commit(this.words, stars);
  }
  save(values, id, allowDuplicate = false) {
    const word = Object.fromEntries(fields.map(field => [field, (values[field] || '').trim()]));
    if (!normalizeAnswer(word.en) || !normalizeAnswer(answerLabel(word.translation))) {
      throw Error('Введите слово и основной перевод.');
    }
    if (!allowDuplicate && [...this.words.values()].some(other =>
      other.id !== id && normalizeAnswer(other.en) === normalizeAnswer(word.en))) return false;
    word.id = id || 'local-' + crypto.getRandomValues(new Uint32Array(4)).join('-');
    word.created = this.words.get(id)?.created ?? Date.now();
    this.commit(new Map(this.words).set(word.id, word), this.stars);
    return true;
  }
  remove(id) {
    const words = new Map(this.words);
    words.delete(id);
    const stars = new Map(this.stars);
    const ids = new Set(stars.get(this.chunk.path));
    ids.delete(id);
    if (ids.size) stars.set(this.chunk.path, ids);
    else stars.delete(this.chunk.path);
    this.commit(words, stars);
  }
  list(query, order) {
    const needle = normalizeAnswer(query);
    return [...this.words.values()].filter(word => fields.some(field => normalizeAnswer(word[field]).includes(needle)))
      .sort((a, b) => order === 'date' ? b.created - a.created : a.en.localeCompare(b.en, 'en'));
  }
  cards() {
    return [...this.words.values()].map(({ id, en, translation, variants }) =>
      ({ id, en, ru: [translation, variants].filter(Boolean).join('; ') }));
  }
  matches(chunk, id, letter) {
    if (chunk.path !== this.chunk.path) return letter === 'all' || letter === chunk.letter;
    const word = this.words.get(id);
    return word && (letter === 'all' || word.en.toLowerCase().startsWith(letter));
  }
  select(chunks, kind, letter) {
    const selected = new Map();
    let count = 0;
    for (const chunk of chunks) {
      const candidates = kind === 'custom'
        ? chunk === this.chunk && this.words.keys() : this.stars.get(chunk.path);
      if (!candidates) continue;
      const missing = this.unavailable.get(chunk.path);
      const ids = new Set([...candidates].filter(id => !missing?.has(id) && this.matches(chunk, id, letter)));
      if (ids.size) selected.set(chunk, ids);
      count += ids.size;
    }
    return { selected, count };
  }
}

export function setupEditor(book, changed) {
  const $ = id => document.getElementById(id);
  const dialog = $('dictionary'), form = $('word-form'), search = $('word-search');
  let editing;
  function showForm(word) {
    editing = word?.id;
    for (const field of fields) $('word-' + field).value = word?.[field] || '';
    $('word-error').textContent = '';
    $('word-browser').hidden = true;
    form.hidden = false;
    $('word-en').focus();
  }
  function browse() {
    form.hidden = true;
    $('word-browser').hidden = false;
    $('word-error').textContent = '';
    const list = $('word-list');
    list.replaceChildren();
    const words = book.list(search.value, $('word-order').value);
    if (!words.length) list.textContent = book.words.size ? 'Ничего не найдено.' : 'Словарь пуст. Добавьте первое слово или выражение.';
    for (const word of words) {
      const row = document.createElement('div');
      const edit = document.createElement('button');
      edit.className = 'word-edit';
      edit.title = 'Редактировать';
      const title = document.createElement('strong');
      title.textContent = word.en;
      edit.append(title, [word.translation, word.variants].filter(Boolean).join(' · '));
      const details = document.createElement('small');
      details.textContent = [word.example, word.note].filter(Boolean).join(' · ');
      if (details.textContent) edit.append(details);
      edit.addEventListener('click', () => showForm(word));
      const remove = document.createElement('button');
      remove.className = 'text-button';
      remove.textContent = 'Удалить';
      remove.addEventListener('click', () => {
        if (!confirm('Удалить «' + word.en + '» и его прогресс?')) return;
        try { book.remove(word.id); changed(word.id); browse(); }
        catch (error) { $('word-error').textContent = error.message; }
      });
      row.append(edit, remove);
      list.append(row);
    }
  }
  $('open-dictionary').addEventListener('click', () => {
    search.value = '';
    browse();
    dialog.showModal();
  });
  $('close-dictionary').addEventListener('click', () => dialog.close());
  $('word-new').addEventListener('click', () => showForm());
  $('word-cancel').addEventListener('click', browse);
  search.addEventListener('input', browse);
  $('word-order').addEventListener('change', browse);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const values = Object.fromEntries(fields.map(field => [field, $('word-' + field).value]));
    try {
      if (!book.save(values, editing)) {
        if (!confirm('Такое английское слово уже есть. Сохранить ещё одну карточку?')) return;
        book.save(values, editing, true);
      }
      changed();
      search.value = '';
      browse();
    } catch (error) { $('word-error').textContent = error.message; }
  });
}
