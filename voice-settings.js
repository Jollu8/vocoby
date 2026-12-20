import { voiceCollections, COLLECTION_GROUPS } from './collections.js';

const levels = voiceCollections.filter(item => item.group === 'levels').map(item => item.id);
const topics = new Map(voiceCollections.filter(item => item.group === 'topics').map(item => [item.id, item.label]));

const size = n => n >= 1e6 ? (n / 1e6).toFixed(2) + ' МБ' : Math.ceil(n / 1000) + ' КБ';
function add(parent, tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}

export function setupVoice(voice, storage, $, listening) {
  const lib = voice.library;
  lib.init(storage);
  const prefs = lib.prefs;
  const panel = $('voice-settings'), offer = $('voice-offer'), list = $('voice-list');
  const status = $('voice-status');
  const shown = new Set();
  const notice = $('listen-download'), download = $('listen-download-all'), later = $('listen-download-later');
  const dismissed = new Set(), started = new Set();
  const scope = () => topics.has($('level').value) ? $('level').value : 'levels';
  const members = group => (group === 'levels' ? levels : [group]).filter(id => lib.levels[id]);
  const pendingLevels = group => members(group).filter(id => lib.remaining(id) || !lib.installed.has(id));

  function remainingBytes(group) {
    const ids = new Set(members(group).flatMap(id => lib.levels[id].packs));
    return [...ids].reduce((sum, id) => sum + (lib.ready.has(id) ? 0 : lib.packs[id].bytes), 0);
  }

  function downloadAll(group) {
    if (prefs.system || lib.clearing) return;
    started.add(group);
    dismissed.delete(group);
    for (const level of pendingLevels(group)) {
      if (!lib.queue.includes(level)) lib.mode(level, 'full');
    }
  }

  later.onclick = () => {
    dismissed.add(scope());
    notice.hidden = true;
  };

  function renderDownload() {
    notice.hidden = true;
    const group = scope();
    if (!listening() || dismissed.has(group) || prefs.system || lib.demo || lib.clearing) return;
    const name = topics.has(group) ? '«' + topics.get(group) + '»' : 'A1–C2';
    const remaining = remainingBytes(group);
    const pending = pendingLevels(group);
    const busy = members(group).some(id => lib.queue.includes(id));
    if (!pending.length && !started.has(group)) return;
    const error = pending.map(level => lib.errors[level]).find(Boolean);
    const title = $('listen-download-title'), info = $('listen-download-info');
    notice.hidden = false;
    later.hidden = busy;
    download.hidden = !pending.length && !busy;
    later.textContent = pending.length ? 'Позже' : 'Понятно';
    if (busy) {
      title.textContent = 'Скачиваем аудио ' + name;
      info.textContent = 'Осталось ' + size(remaining) + '. Можно продолжать занятие.';
      download.textContent = 'Пауза';
      download.onclick = () => {
        for (const level of members(group)) if (lib.queue.includes(level)) lib.mode(level, 'paused');
      };
    } else if (pending.length) {
      title.textContent = error || 'Скачать аудио ' + name + '?';
      info.textContent = 'Скачайте записи с американским произношением для занятий без интернета. Можно начать и без них.';
      download.textContent = remaining ? (error ? 'Повторить' : 'Скачать всё') + ' · ' + size(remaining) : 'Подключить записи';
      download.onclick = () => downloadAll(group);
    } else {
      title.textContent = 'Аудио ' + name + ' скачано';
      info.textContent = 'Записи доступны без интернета.';
    }
  }
  const enabled = () => $('speech').checked || listening();
  const fail = () => { status.textContent = 'Хранилище или каталог недоступны. Остаётся системный голос.'; };

  function button(parent, text, action, disabled = false) {
    const node = add(parent, 'button', text);
    node.disabled = disabled;
    node.onclick = () => Promise.resolve().then(action).catch(fail);
  }

  function render() {
    voice.volume = prefs.volume / 100;
    voice.rate = prefs.rate;
    voice.source = prefs.system ? 'system' : 'auto';
    offer.hidden = true;
    offer.textContent = '';
    list.textContent = '';
    notice.hidden = true;
    if (!lib.cache) return;
    status.textContent = '';
    add(list, 'strong', '🇺🇸 Американский английский · ' + lib.voice);
    if (lib.demo) add(list, 'div', 'Демоверсия · озвучена часть слов');
    if (lib.saving) add(list, 'div', 'Автозагрузка отключена для экономии трафика.');
    const total = ids => ids.reduce((n, id) => n + lib.packs[id].bytes, 0);
    let heading;
    for (const { id: level, label: title, group } of [...voiceCollections, { id: 'demo', label: 'Доп. примеры' }]) {
      const item = lib.levels[level];
      if (!item) continue;
      if (group && heading !== group) {
        heading = group;
        add(list, 'h4', COLLECTION_GROUPS.find(entry => entry.id === group).label);
      }
      const mode = prefs.mode[level];
      const have = item.bytes - lib.remaining(level);
      const done = have === item.bytes && lib.installed.has(level);
      const busy = lib.queue.includes(level) || lib.active === level;
      const state = lib.errors[level] || (busy ? 'Загрузка' : done ? 'Скачано' :
        mode === 'learn' ? 'По мере обучения' : mode === 'paused' || mode === 'full' ? 'На паузе' :
        have ? 'Частично' : 'Не скачано');
      const label = title + ' · Записей ' + item.count;
      const row = add(list, 'article');
      add(row, 'strong', label);
      add(row, 'div', state + ' · ' + Math.floor(100 * have / item.bytes) + '%');
      add(row, 'div', size(have) + ' из ' + size(item.bytes));
      if (lib.updates.has(level)) add(row, 'div', 'Есть обновление');
      const choose = choice => () => lib.mode(level, choice);
      if (busy) {
        button(row, 'Пауза', choose('paused'));
        button(row, 'Отменить', choose('local'));
      } else {
        if (!done || lib.updates.has(level))
          button(row, lib.updates.has(level) ? 'Обновить' : have || mode === 'paused' ? 'Продолжить' : 'Скачать',
            choose('full'), prefs.system);
        if (mode === 'learn') button(row, 'Отключить автозагрузку', choose('local'));
        else if (!done && level !== 'demo') button(row, 'По мере обучения', choose('learn'), prefs.system || lib.saving);
        if (lib.installed.has(level) || lib.updates.has(level)) button(row, 'Удалить', async () => {
          lib.mode(level, 'local');
          await lib.cleanup(level, true);
        });
      }
      if ((!listening() || lib.demo) && level === $('level').value && enabled() && !prefs.system && !mode && !done &&
          (shown.has(level) || !(prefs.later[level] > Date.now()))) {
        if (!shown.has(level)) {
          shown.add(level);
          prefs.later[level] = Date.now() + 86400000;
          lib.persist();
        }
        offer.hidden = false;
        add(offer, 'strong', 'Улучшенное произношение' + (lib.demo ? ' · демо' : ''));
        add(offer, 'div', 'Американский английский');
        add(offer, 'div', label + (have === item.bytes ? ' · файлы уже на устройстве' :
          ' · осталось скачать ' + size(item.bytes - have)));
        add(offer, 'small', listening() && !lib.saving
          ? 'При прослушивании загружается пакет с текущим словом. Для офлайн-занятий скачайте уровень.'
          : 'Можно продолжать тренировку. Пока запись не скачана, звучит системный голос.');
        button(offer, have === item.bytes ? 'Подключить' : have ? 'Докачать' : 'Скачать', choose('full'));
        if (!lib.saving && have < item.bytes) {
          button(offer, 'Загружать по мере обучения', choose('learn'));
          add(offer, 'small', 'По одному пакету, не чаще раза в 30 секунд. Самый большой в подборке — ' +
            size(Math.max(...item.packs.map(id => lib.packs[id].bytes))) + '.');
        }
        button(offer, 'Позже', () => {
          shown.delete(level);
          prefs.later[level] = Date.now() + 7 * 86400000;
          lib.save();
        });
      }
    }
    const used = total([...lib.ready]);
    const remaining = remainingBytes('levels');
    renderDownload();
    add(list, 'div', 'Использовано ' + size(used));
    button(list, 'Скачать все уровни · ' + size(remaining), () => {
      if (confirm('Скачать все уровни? Осталось ' + size(remaining)))
        downloadAll('levels');
    }, prefs.system || !!lib.worker || !pendingLevels('levels').length);
    button(list, 'Удалить скачанное аудио', async () => {
      if (confirm('Удалить все скачанные записи? Прогресс сохранится.')) await lib.clear();
    });
  }

  lib.change = render;
  function refresh() {
    if (!listening() && !lib.queue.length) started.clear();
    lib.stopAuto();
    render();
    if (panel.open || (enabled() && !prefs.system)) lib.load().catch(fail);
  }
  for (const name of ['rate', 'volume', 'save', 'system']) {
    const input = $('voice-' + name);
    const attr = input.type === 'checkbox' ? 'checked' : 'value';
    input[attr] = prefs[name];
    input.oninput = () => {
      prefs[name] = attr === 'checked' ? input.checked : Number(input.value);
      if (name === 'system' && prefs.system) {
        lib.queue = [];
        lib.controller?.abort();
      }
      lib.save();
      if (attr === 'checked') refresh();
    };
  }
  panel.ontoggle = () => {
    if (panel.open) lib.load(true).catch(fail);
  };
  navigator.connection?.addEventListener('change', refresh);
  render();
  return refresh;
}
