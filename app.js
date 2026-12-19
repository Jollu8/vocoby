import { setupVoice } from './voice-settings.js';
import { setupBackup } from './backup.js';
import { shuffle, checkAnswer, makeChoices, listeningChoices, needsMeaning, answerLabel } from './engine.js';
import { ChunkStream, ProgressStore } from './dictionary.js';
import { ReviewStore, MixedStream } from './srs.js';
import { setupDiagnostic } from './diagnostic.js';
import { levels, setupLevels, LevelStream, levelConflict, independentAttempts } from './levels.js';
import { Vocabulary, setupEditor } from './vocabulary.js';
import { Sounds, Pronunciation } from './sounds.js';
import { PairSession, StudySession, ListeningSession } from './session.js';
import { Activity, localDay, midnight } from './activity.js';
import { setupStatistics } from './statistics.js';
import { COLLECTIONS, COLLECTION_GROUPS, buildCollections } from './collections.js';
const $ = id => document.getElementById(id);
function levelLabel(level) {
  if (level === 'mixed') return 'Смешанные уровни';
  if (level === 'ungraded') return 'Без уровня';
  if (personal.has(level)) return personal.get(level).label;
  const collection = collections.get(level);
  return collection?.group === 'levels' ? `${level} · ${collection.total} слов` : collection?.label || level;
}
let storage;
try { storage = window.localStorage; } catch { storage = { getItem() { throw Error(); }, setItem() { throw Error(); } }; }
const progress = new ProgressStore(storage);
const reviews = new ReviewStore(storage, progress);
const book = new Vocabulary(storage);
const myWords = new Map([
  ['favorites', { label: 'Избранное', description: 'Нажимайте на звезду рядом со словом. Изменения состава вступят в силу со следующей тренировки.' }],
  ['custom', { label: 'Личный словарь', description: 'Добавляйте и редактируйте слова в окне управления словарём.' }],
]);
const personal = new Map([
  ...myWords,
  ['errors', { label: 'Мои ошибки', description: 'Слова, на которые ещё нужно ответить без ошибки.' }],
  ['due', { label: 'Пора повторить', description: 'Слова, для которых наступил срок повторения.' }],
]);
try { $('smart').checked = storage.getItem('vocoby-smart') === '1'; } catch {}
let nextDeadline = Infinity;
function displayCounts() {
  for (const item of personal.values()) item.option.text = `${item.label} · ${item.count}`;
}
function refreshCounts(now = Date.now()) {
  const letter = $('letter').value;
  nextDeadline = Infinity;
  for (const item of personal.values()) item.count = 0;
  for (const chunk of allChunks) {
    for (const [id, card] of reviews.byPath.get(chunk.path) || []) {
      if (!book.matches(chunk, id, letter)) continue;
      if (card.unresolved) personal.get('errors').count++;
      if (card.next <= now) personal.get('due').count++;
      else nextDeadline = Math.min(nextDeadline, card.next);
    }
  }
  for (const [kind, item] of myWords) item.count = book.select(allChunks, kind, letter).count;
  displayCounts();
}
let mix;
const trackAttempt = independentAttempts(correct => mix.answer(correct));
function record(word, result, primary = true, typo = false) {
  const learned = result === 'clean' && !progress.get(word.chunk).has(word.id);
  const now = Date.now();
  activity.answer(word, typo ? 'typo' : result, primary, Number(learned), now, listening());
  saveLater();
  if ($('level').value === 'mixed') trackAttempt(word, result, primary);
  if (now >= nextDeadline) refreshCounts(now);
  const { previous, card } = reviews.record(word, result, now);
  personal.get('errors').count += Number(!!card.unresolved) - Number(!!previous?.unresolved);
  personal.get('due').count += Number(card.next <= now) - Number(previous?.next <= now);
  if (card.next > now) nextDeadline = Math.min(nextDeadline, card.next);
  displayCounts();
}
$('level').addEventListener('focus', () => { if (manifest) refreshCounts(); });
const sounds = new Sounds(storage);
function updateSoundButton() {
  $('sound-toggle').setAttribute('aria-pressed', String(sounds.enabled));
  $('sound-toggle').setAttribute('aria-label', sounds.enabled ? 'Выключить звуки' : 'Включить звуки');
  $('sound-toggle').setAttribute('title', sounds.enabled ? 'Выключить звуки' : 'Включить звуки');
}
updateSoundButton();
$('sound-toggle').addEventListener('click', () => { sounds.toggle(); updateSoundButton(); });
let pairStreak = 0, pairAttempts = 0, pairBest = 0, celebrationTimer;
const bestKey = 'vocoby-pair-best';
try { pairBest = Number(storage.getItem(bestKey)) || 0; } catch {}
function accuracy() {
  return pairAttempts ? Math.round(stream.turn * 100 / pairAttempts) + '%' : '—';
}
function clearCelebration() {
  clearTimeout(celebrationTimer);
  $('celebration').hidden = true;
  $('celebration').textContent = '';
}
function celebrate() {
  if (![3, 5].includes(pairStreak) && (pairStreak < 10 || pairStreak % 5 !== 0)) return;
  clearCelebration();
  $('celebration').textContent = pairStreak === 3 ? '✦ 3 пары подряд! Отличный старт!' :
    pairStreak === 5 ? '✦ 5 пар подряд! Так держать!' : `✦ ${pairStreak} пар подряд! Блестяще!`;
  $('celebration').hidden = false;
  celebrationTimer = setTimeout(clearCelebration, 2800);
}
let boardView = 'columns';
try { const saved = storage.getItem('vocoby-view'); if (['choice', 'typing', 'listening'].includes(saved)) boardView = saved; } catch {}
let advanceTimer, autoAdvancing = false;
let direction = 'en-ru', tolerance = 'strict', question = null, options = [], answerPool = [], answered = false;
try { direction = storage.getItem('vocoby-direction') === 'ru-en' ? 'ru-en' : 'en-ru'; tolerance = storage.getItem('vocoby-tolerance') === 'typo' ? 'typo' : 'strict'; } catch {}
let manifest, collections = new Map(), allChunks = [], chunks = [], stream, active = Array(5).fill(null), right = Array(5).fill(null);
let queuedMatch = null;
let reviewing = false, lessonEnded = false;
let selected = null, busy = false, generation = 0, completed = 0, total = 0;
let pumping = null, saveScheduled = false, feedback = [];
const activity = new Activity(storage, () => { progress.failed = true; });
const statistics = setupStatistics($, activity, () => allChunks, progress, reviews, pauseActivity, updateStats);
let idleTimer, dateTimer;
const selectionKey = 'vocoby-selection-v1';
function saveSelection() {
  try {
    storage.setItem(selectionKey, JSON.stringify({ level: $('level').value, letter: $('letter').value }));
  } catch { progress.failed = true; }
}
function restoreSelection() {
  try {
    const selection = JSON.parse(storage.getItem(selectionKey));
    for (const id of ['level', 'letter']) {
      if (selection && [...$(id).options].some(option => option.value === selection[id])) {
        $(id).value = selection[id];
      }
    }
  } catch {}
}
$('year').textContent = new Date().getFullYear();
const mobileLayout = matchMedia('(max-width: 768px), (max-width: 980px) and (max-height: 520px) and (orientation: landscape)');
const menu = $('settings-menu');
function syncSettingsLayout() {
  // Move the existing controls so their state and event handlers survive rotation.
  const modes = document.querySelector('.view-switch');
  const tracker = document.querySelector('.lesson-tracker');
  const actions = document.querySelector('.game-actions');
  const footer = document.querySelector('footer');
  if (mobileLayout.matches) {
    document.querySelector('main').append(modes);
    tracker.append($('listen-finish'));
    document.querySelector('.menu-heading').append(actions, $('close-menu'));
    $('site-header').append($('open-diagnostic'), $('open-menu'));
    $('selection-info').append($('collection-progress'));
    $('mobile-summary').append($('open-stats'));
    $('audio-options').append($('listen-options'));
    menu.append($('panel'), document.querySelector('.save-status'), document.querySelector('.dictionary-note'), footer);
  } else if ($('panel').parentElement === menu) {
    menu.close();
    tracker.after(modes);
    $('exercise').after($('listen-finish'));
    document.querySelector('.game-header').append(actions);
    document.querySelector('main').after(footer);
    $('open-menu').before(document.querySelector('.save-status'));
    document.querySelector('main').append(document.querySelector('.dictionary-note'));
    document.querySelector('.collection-card').append($('collection-progress'));
    $('game').before($('panel'));
    document.querySelector('.sidebar-note').before($('open-diagnostic'), $('open-stats'));
    $('listen-play').before($('listen-options'));
  }
}
function openMenu() {
  menu.showModal();
  menu.scrollTop = 0;
}
$('open-menu').addEventListener('click', openMenu);
$('selection-summary').addEventListener('click', openMenu);
function closeMenu() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return menu.close();
  const exit = menu.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(100%)' }],
    { duration: 180, easing: 'ease-in' });
  exit.onfinish = () => menu.close();
}
$('close-menu').addEventListener('click', closeMenu);
menu.addEventListener('cancel', event => {
  event.preventDefault();
  closeMenu();
});
menu.addEventListener('click', event => {
  if (event.target === menu && event.clientX < menu.getBoundingClientRect().left) closeMenu();
});
syncSettingsLayout();
mobileLayout.addEventListener('change', syncSettingsLayout);

// Safari can pan the visual viewport without resizing the layout viewport.
const viewport = window.visualViewport;
function syncKeyboard() {
  const page = document.body;
  const open = mobileLayout.matches && viewport.scale === 1 &&
    viewport.height < window.innerHeight - 100 &&
    (document.activeElement === $('answer-input') || page.classList.contains('keyboard-open'));
  page.classList.toggle('keyboard-open', open);
  if (open) {
    page.style.setProperty('--visible-height', viewport.height + 'px');
    page.style.setProperty('--visible-top', viewport.offsetTop + 'px');
  }
}
if (viewport) {
  viewport.addEventListener('resize', syncKeyboard);
  viewport.addEventListener('scroll', syncKeyboard);
  $('answer-input').addEventListener('focus', syncKeyboard);
  mobileLayout.addEventListener('change', syncKeyboard);
}
function flushProgress() {
  activity.flush();
  progress.flush();
  $('local-note').textContent = progress.failed ? 'Прогресс только до закрытия страницы' : 'Прогресс сохранён';
}
function saveLater() {
  if (saveScheduled) return;
  $('local-note').textContent = 'Сохраняем прогресс…';
  saveScheduled = true;
  const save = () => { saveScheduled = false; flushProgress(); };
  if ('requestIdleCallback' in window) window.requestIdleCallback(save, { timeout: 1000 });
  else setTimeout(save, 0);
}
function syncMeter(id) {
  const meter = $(id);
  const track = $(id + '-track');
  track.hidden = meter.hidden;
  track.style.setProperty('--fraction', Math.min(1, meter.value / meter.max));
}
function updateStats() {
  const learned = allChunks.reduce((sum, chunk) => sum + progress.count(chunk), 0);
  $('learned-total').textContent = learned;
  $('streak-count').textContent = activity.current();
  const day = activity.state.days[localDay()];
  const goal = day?.met || activity.state.goal;
  $('goal-meter').max = goal;
  $('goal-meter').value = day?.answers || 0;
  syncMeter('goal-meter');
  $('goal-count').textContent = `${day?.met ? '✓ ' : ''}${day?.answers || 0} / ${goal}`;
  const percent = Math.min(100, Math.floor(100 * (day?.answers || 0) / goal));
  $('goal-ring').style.setProperty('--goal', percent + '%');
  $('goal-ring').textContent = percent === 100 ? '✓' : percent + '%';
  $('open-stats').setAttribute('aria-label', 'Статистика. Цель на сегодня: ' + $('goal-count').textContent);
  statistics.notify(activity.unlock(learned));
  if (activity.changed || activity.studyChanged || activity.dirty.size) saveLater();
}
function pauseActivity() {
  clearTimeout(idleTimer);
  activity.pause();
  flushProgress();
}
function interact() {
  if (document.hidden || lessonEnded || !active.some(Boolean)) return;
  activity.interact();
  clearTimeout(idleTimer);
  idleTimer = setTimeout(pauseActivity, 60000);
}
for (const event of ['pointerdown', 'keydown', 'input']) {
  $('game').addEventListener(event, interact, true);
}
// Some touch browsers defer :active while deciding whether this is a scroll.
let touched;
function releaseTouch(event) {
  if (!touched || (event && touched.id !== event.pointerId)) return;
  touched.button.removeAttribute('data-touch');
  touched = null;
}
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  document.addEventListener(name, releaseTouch, true);
}
document.addEventListener('pointerdown', event => {
  if (event.pointerType === 'touch' && event.isPrimary) {
    releaseTouch();
    const button = event.target.closest('button:enabled');
    if (button) {
      touched = { button, id: event.pointerId };
      button.setAttribute('data-touch', '');
    }
  }
  if (activity.since != null && !$('game').contains(event.target)) pauseActivity();
}, true);
setupBackup($, storage, () => {
  pauseActivity();
  if (activity.changed || activity.studyChanged || activity.dirty.size || progress.dirty.size) {
    throw Error('Не удалось сохранить последние изменения. Проверьте свободное место.');
  }
}, () => allChunks);
$('open-dictionary').addEventListener('click', pauseActivity);
function refreshDate() {
  clearTimeout(dateTimer);
  trackVisibleCards();
  updateStats();
  statistics.refresh();
  const now = Date.now();
  dateTimer = setTimeout(refreshDate, midnight(now) - now + 50);
  dateTimer.unref?.();
}
function focusFirstAvailable(side) {
  const button = cards[side].find(candidate => !candidate.disabled);
  if (button && typeof button.focus === 'function') button.focus();
}
function suspend() {
  releaseTouch();
  pauseActivity();
  queuedRate = undefined;
  voice.stop();
  if (listening() && !lessonEnded) playerState('idle', 'Нажмите динамик, чтобы продолжить');
}
window.addEventListener('pagehide', suspend);
document.addEventListener('visibilitychange', () => { if (document.hidden) suspend(); else refreshDate(); });
async function getJSON(path, signal) {
  const response = await fetch(path, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}
function updateProgress() {
  const pairs = boardView === 'columns';
  const finished = pairs ? stream?.turn || 0 : stream?.finished.size || 0;
  if (pairs) {
    $('pair-accuracy').textContent = accuracy();
    $('pair-streak').textContent = pairStreak;
    $('pair-best').textContent = pairBest;
    $('finish-pairs').disabled = !total;
  }
  const lessonSize = Math.max(finished, Math.min(stream?.limit || 15,
    stream?.planned ?? (reviewing ? total : total - completed + finished)));
  $('progress-count').textContent = `${completed} / ${total}`;
  $('progress').max = total || 1;
  $('progress').value = completed;
  syncMeter('progress');
  const dynamic = personal.get($('level').value);
  $('collection-count').textContent = dynamic ? `Доступно слов: ${dynamic.count}` : `Слов в подборке: ${total}`;
  $('collection-description').textContent = ($('level').value === 'mixed' && 'Доли уровней учитываются отдельно для новых слов, повторений и трудных слов.') || dynamic?.description || collections.get($('level').value)?.description || 'Слова из большой базы WikDict без подтверждённого уровня.';
  $('session-count').textContent = finished;
  $('lesson-meter').max = Math.max(1, lessonSize);
  $('lesson-meter').value = finished;
  $('lesson-progress').textContent = `${reviewing ? 'Повторение · ' : ''}Закреплено ${finished} из ${lessonSize}`;
  $('lesson-meter').hidden = listening() && stream.length === Infinity;
  if (listening()) {
    const endless = stream.length === Infinity;
    $('lesson-meter').max = endless ? 1 : stream.length;
    $('lesson-meter').value = stream.turn;
    $('lesson-progress').textContent = `Выполнено ${stream.turn}` + (endless ? '' : ` из ${stream.length}`);
    $('session-count').textContent = stream.cleanCount;
  }
  syncMeter('lesson-meter');
  const selected = $('level').value;
  const level = selected === 'all' ? 'Все уровни' : collections.get(selected)?.group === 'levels' ? selected : levelLabel(selected);
  const letter = $('letter').value === 'all' ? 'A–Z' : $('letter').value.toUpperCase();
  $('selection-summary').textContent = `${level} · ${letter}${listening() ? ' · EN на слух' : boardView === 'columns' ? '' : direction === 'en-ru' ? ' · EN → RU' : ' · RU → EN'}`;
  updateStats();
}
function createStar(parent, current) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'star';
  button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m12 2 3.1 6.4 7 1-5.1 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5.1-5 7-1Z"/></svg>';
  function sync() {
    const word = current();
    button.hidden = !word;
    const saved = word && book.has(word);
    button.setAttribute('aria-pressed', String(!!saved));
    button.title = saved ? 'Удалить из избранного' : 'В избранное';
    button.setAttribute('aria-label', button.title);
  }
  let pressed;
  button.addEventListener('pointerdown', () => { pressed = current(); });
  button.addEventListener('click', event => {
    const word = current();
    const previous = pressed;
    pressed = null;
    if (!word || (event?.detail && previous && word !== previous)) return;
    try { book.toggle(word); }
    catch (error) { $('status').textContent = error.message; return; }
    sync();
    refreshCounts();
    updateProgress();
  });
  parent.append(button);
  sync();
  return sync;
}
const syncPromptStar = createStar($('prompt-star'), () => question);
const pairStars = [];
const voice = new Pronunciation(window.speechSynthesis, window.SpeechSynthesisUtterance);
const listening = () => boardView === 'listening';
const typing = () => listening() ? $('listen-type').value === 'typing' : boardView === 'typing';
let heard, autoplay, revealed, attempted;
const speechError = 'Нажмите динамик ещё раз или проверьте настройки произношения.';
for (const [id, values] of [['listen-type', ['choice', 'typing']], ['listen-length', ['15', '30', 'endless']]]) {
  const field = $(id);
  field.value = values[0];
  try {
    const saved = storage.getItem('vocoby-' + id);
    if (values.includes(saved)) field.value = saved;
  } catch {}
  field.addEventListener('change', () => {
    try { storage.setItem('vocoby-' + id, field.value); } catch {}
    if (manifest) start(reviewing);
  });
}
const listenAuto = $('listen-auto');
listenAuto.checked = true;
try { listenAuto.checked = storage.getItem('vocoby-listen-auto') !== '0'; } catch {}
listenAuto.addEventListener('change', () => {
  try { storage.setItem('vocoby-listen-auto', listenAuto.checked ? '1' : '0'); } catch {}
});
let queuedRate, prepared, automaticAt = -Infinity;
function playerState(state, message) {
  $('listen-play').setAttribute('data-state', state);
  $('listen-play').setAttribute('aria-busy', String(state === 'loading' || state === 'playing'));
  $('listen-message').textContent = message;
}
function previewPrompt(turn) {
  const card = stream.peek(turn);
  if (!card || prepared?.card === card) return;
  prepared = { card, options: typing() ? [] : listeningChoices(card, answerPool) };
  voice.prepare(card);
}
function playPrompt(rate = voice.rate, automatic = false) {
  if (document.hidden || lessonEnded || !listening()) return;
  if (autoAdvancing || (!question && autoplay)) {
    queuedRate = rate;
    return;
  }
  if (!question) return;
  // A tap landing in the same frame as autoplay is the same request.
  if (!automatic && rate === voice.rate && performance.now() - automaticAt < 50) return;
  automaticAt = automatic ? performance.now() : -Infinity;
  const card = question;
  playerState('loading', 'Подготовка звука…');
  voice.play(card, rate, (success, speaker) => {
    if (question !== card || lessonEnded || autoAdvancing) return;
    automaticAt = -Infinity;
    if (success && !heard) {
      heard = autoplay = true;
      trackVisibleCards();
      saveLater();
      previewPrompt(stream.turn + 1);
    }
    playerState(success ? 'idle' : 'error', success
      ? (speaker || 'Системный голос') + ' · Нажмите динамик, чтобы повторить' : speechError);
    renderExercise();
  }, true, () => {
    if (question === card && !lessonEnded && !autoAdvancing) playerState('playing', 'Слушайте…');
  }, () => {
    if (question === card && !lessonEnded && !autoAdvancing) playerState('loading', 'Подготовка звука…');
  });
}
$('listen-play').addEventListener('click', () => playPrompt());
$('listen-slow').addEventListener('click', () => playPrompt(0.65));
$('listen-finish').addEventListener('click', finishLesson);
function missPrompt(result) {
  if (attempted) return;
  prepared = null;
  record(question, result);
  stream.mistake(question);
  attempted = true;
}
function revealPrompt(skip) {
  if (!heard || answered || !question || !listening() || lessonEnded) return;
  missPrompt(skip ? 'wrong' : 'hint');
  revealed = true;
  if (skip) {
    stream.answer(question);
    answered = true;
    $('answer-feedback').textContent = question.ru;
    $('answer-feedback').setAttribute('data-state', 'hint');
  }
  render();
  if (skip) $('next-question').focus();
}
$('listen-hint').addEventListener('click', () => revealPrompt(false));
$('listen-skip').addEventListener('click', () => revealPrompt(true));

const refreshVoice = setupVoice(voice, storage, $, listening);
try { $('speech').checked = storage.getItem('vocoby-speech') === '1'; } catch {}
$('speech').addEventListener('change', () => {
  if (!listening() && !$('speech').checked) voice.stop();
  refreshVoice();
  try { storage.setItem('vocoby-speech', $('speech').checked ? '1' : '0'); } catch {}
});
function pronounce(word) {
  if (!$('diagnostic').open && $('speech').checked) voice.play(word);
}
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
// Repeated actions on the same DOM node can interrupt an unfinished effect.
const effects = new WeakMap();
function replay(element, frames, duration) {
  effects.get(element)?.cancel();
  if (!reducedMotion.matches && element.animate) {
    const animation = element.animate(frames, { duration, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    effects.set(element, animation);
    animation.onfinish = animation.oncancel = () => {
      if (effects.get(element) === animation) effects.delete(element);
    };
  }
}
// Keep the match and favorite buttons as separate touch targets.
const cards = {};
for (const side of ['english', 'russian']) {
  cards[side] = Array.from({ length: 5 }, (_, slot) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('lang', side === 'english' ? 'en' : 'ru');
    let pressed = null;
    button.addEventListener('pointerdown', () => {
      const word = (side === 'english' ? active : right)[slot];
      pressed = { id: word?.id, generation };
    });
    button.addEventListener('pointercancel', () => { pressed = null; });
    button.addEventListener('click', event => {
      const word = (side === 'english' ? active : right)[slot];
      const start = pressed;
      pressed = null;
      const keyboard = event?.detail === 0;
      // A completed pair can replace or move this card while a finger is down.
      if (!keyboard && start && (start.generation !== generation || start.id !== word?.id)) return;
      if (word) void choose(side, word.id, keyboard);
    });
    if (side === 'english') {
      const row = document.createElement('div');
      row.className = 'pair-row';
      row.append(button);
      pairStars.push(createStar(row, () => active[slot]));
      $(side).append(row);
    } else $(side).append(button);
    return button;
  });
}
function setBoardView(view) {
  boardView = view;
  const audio = listening();
  $('listening').hidden = $('listen-finish').hidden = !audio;
  $('audio-options').hidden = !audio;
  $('direction-field').hidden = audio;
  $('answer-label').textContent = audio ? 'Что вы услышали?' : 'Ваш перевод';
  $('answer-input').placeholder = audio ? 'Введите по-английски…' : 'Введите перевод…';
  $('pair-stats').hidden = view !== 'columns';
  $('score-caption').textContent = view === 'columns' ? 'пар' : audio ? 'сразу верно' : 'закреплено';
  $('session-score').setAttribute('aria-label', view === 'columns' ? 'Найдено пар' : audio ? 'Верно с первой попытки' : 'Закреплено слов');
  $('game').setAttribute('data-view', view);
  $('game-instructions').textContent = { listening: 'Нажмите динамик и ответьте на слух.', columns: 'Выберите слово и найдите его перевод.', choice: 'Выберите правильный перевод из предложенных.', typing: 'Введите перевод и нажмите Enter или «Проверить».' }[view];
  $('column-labels').hidden = view !== 'columns';
  $('board-viewport').hidden = view !== 'columns';
  $('exercise').hidden = view === 'columns';
  $('exercise-settings').hidden = view === 'columns' || (audio && !typing());
  $('exercise-direction').hidden = audio || view === 'columns';
  $('exercise-direction').textContent = direction === 'en-ru' ? 'Английский → Русский' : 'Русский → Английский';
  $('tolerance-field').hidden = !typing();
  $('choices').hidden = view === 'columns' || typing();
  $('answer-form').hidden = !typing();
  $('game-title').textContent = { listening: 'Аудирование', columns: 'Найдите пару', choice: 'Выберите перевод', typing: 'Напишите перевод' }[view];
  for (const name of ['columns', 'choice', 'typing', 'listening']) $(`view-${name}`).setAttribute('aria-pressed', String(name === view));
  try { storage.setItem('vocoby-view', view); } catch {}
}
for (const view of ['columns', 'choice', 'typing', 'listening']) {
  $(`view-${view}`).addEventListener('click', () => {
    if (boardView === view) return;
    setBoardView(view);
    if (manifest) start(reviewing);
    replay($(view === 'columns' ? 'board-viewport' : 'exercise'),
      [{ opacity: 0, transform: 'translateY(7px)' }, { opacity: 1, transform: 'none' }], 160);
  });
}
$('direction').value = direction;
$('tolerance').value = tolerance;
for (const name of ['direction', 'tolerance']) $(name).addEventListener('change', () => {
  direction = $('direction').value;
  tolerance = $('tolerance').value;
  try { storage.setItem(`vocoby-${name}`, $(name).value); } catch {}
  if (manifest) start(reviewing);
});
const choiceButtons = Array.from({ length: 5 }, () => {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'word';
  let pressed = null;
  button.addEventListener('pointerdown', () => { pressed = { question, generation }; });
  button.addEventListener('pointercancel', () => { pressed = null; });
  button.addEventListener('click', event => {
    const start = pressed; pressed = null;
    if (event?.detail !== 0 && start && (start.question !== question || start.generation !== generation)) return;
    submitAnswer(button.value);
  });
  $('choices').append(button);
  return button;
});
$('answer-form').addEventListener('submit', event => {
  event.preventDefault();
  submitAnswer($('answer-input').value);
});
$('show-answer').addEventListener('click', () => {
  if (listening() || !question || answered) return;
  record(question, 'hint');
  stream.mistake(question);
  stream.answer(question);
  answered = true;
  if (direction === 'ru-en') pronounce(question);
  $('answer-feedback').setAttribute('data-state', 'hint');
  $('answer-feedback').textContent = `Перевод: ${question[direction === 'en-ru' ? 'ru' : 'en']}. Слово вернётся через несколько вопросов или в конце тренировки.`;
  render(); $('next-question').focus();
});
$('next-question').addEventListener('click', nextQuestion);
function nextQuestion() {
  if (!question || !answered || lessonEnded) return;
  clearTimeout(advanceTimer);
  if (listening()) {
    voice.stop();
    if (stream.done) return finishLesson();
    heard = revealed = attempted = false;
    $('answer-input').value = '';
    $('answer-feedback').textContent = '';
  }
  const slot = active.findIndex(word => word?.id === question.id);
  active[slot] = null;
  active[slot] = stream.take(active);
  question = null; answered = false; autoAdvancing = false;
  syncRight(); render(); readyMessage();
  void replenish();
  if (lessonEnded) return;
  if (listening()) $('listen-play').focus();
  else if (typing()) $('answer-input').focus();
  else choiceButtons.find(button => !button.disabled)?.focus();
}
function renderExercise() {
  if (boardView === 'columns') return;
  const word = active.find(Boolean);
  if (word && !question) {
    question = word;
    $('exercise').setAttribute('data-phase', typing() ? '' : 'enter');
    if (listening()) {
      heard = revealed = attempted = false;
      playerState('idle', 'Нажмите динамик, чтобы начать');
    } else if (direction === 'en-ru') pronounce(word);
    if (typing()) options = [];
    else if (listening()) options = prepared?.card === word ? prepared.options : listeningChoices(word, answerPool);
    else options = makeChoices(word, [...active.filter(Boolean), ...answerPool], direction);
    $('answer-input').value = '';
    $('answer-input').setAttribute('aria-invalid', 'false');
    $('answer-feedback').setAttribute('data-state', '');
    $('answer-feedback').textContent = '';
    if (listening()) {
      prepared = null;
      const rate = queuedRate;
      queuedRate = undefined;
      if ((rate || (autoplay && listenAuto.checked)) && !document.hidden) playPrompt(rate, true);
      else voice.prepare(word);
    }
  }
  const locked = !question || answered || (listening() && !heard);
  const from = listening() || direction === 'en-ru' ? 'en' : 'ru';
  const to = listening() && typing() ? 'en' : from === 'en' ? 'ru' : 'en';
  if (listening()) {
    $('listen-play').disabled = $('listen-slow').disabled = !question;
    $('listen-hint').disabled = locked || revealed;
    $('listen-skip').disabled = locked;
    if (!question) playerState('idle', '');
    $('choices').hidden = !heard || typing();
    $('answer-form').hidden = !heard || !typing();
  }
  const masked = listening() && !answered && !revealed;
  $('prompt-star').hidden = masked;
  if (masked) {
    $('prompt-word').textContent = question && heard && typing() && needsMeaning(question.en) ? question.ru : '';
  } else $('prompt-word').textContent = question ? from === 'ru' ? answerLabel(question.ru) : question.en : 'Нет слов';
  syncPromptStar();
  $('prompt-word').setAttribute('lang', masked ? 'ru' : from);
  $('answer-input').setAttribute('lang', to);
  $('show-answer').hidden = boardView !== 'typing' || !question || answered;
  $('answer-input').disabled = locked;
  $('check-answer').disabled = locked;
  $('next-question').hidden = boardView === 'choice' || !answered || autoAdvancing;
  choiceButtons.forEach((button, i) => {
    if (!answered && !(listening() && attempted)) button.className = 'word';
    button.value = options[i] || '';
    button.textContent = to === 'ru' ? answerLabel(button.value) : button.value;
    button.hidden = !question || !options[i];
    button.disabled = locked;
    button.setAttribute('lang', to);
  });
}
function submitAnswer(value) {
  if (lessonEnded || boardView === 'columns' || !question || answered || !value.trim() || (listening() && !heard)) return;
  const translateToRussian = listening() ? !typing() : direction === 'en-ru';
  const expected = translateToRussian ? question.ru : question.en;
  const result = checkAnswer(value, expected, typing() && tolerance === 'typo');
  sounds.play(result.correct ? 'match' : 'wrong');
  if (!result.correct) {
    if (listening()) missPrompt('wrong');
    else {
      record(question, 'wrong');
      stream.mistake(question);
    }
    updateProgress();
    $('answer-feedback').setAttribute('data-state', 'error');
    $('answer-feedback').textContent = 'Пока неверно. Попробуйте ещё раз.';
    if (listening() && typing()) {
      revealed = true;
      $('answer-feedback').textContent = question.ru + ' · Введите слово ещё раз.';
      renderExercise();
    }
    if (typing()) $('answer-input').setAttribute('aria-invalid', 'true');
    else choiceButtons.forEach(button => {
      button.className = button.value === value ? 'word choice-wrong' : 'word';
      if (button.value === value) {
        replay(button, ['none', 'translateX(-3px)', 'translateX(3px)', 'none'].map(transform => ({ transform })), 180);
      } else effects.get(button)?.cancel();
    });
    return;
  }
  answered = true;
  if (!listening() && direction === 'ru-en') pronounce(question);
  autoAdvancing = true;
  if (listening()) {
    clearTimeout(advanceTimer);
    voice.stop();
    playerState('transitioning', 'Следующее задание…');
  }
  $('answer-input').setAttribute('aria-invalid', 'false');
  if (result.typo && !(listening() && attempted)) {
    record(question, 'wrong', true, true);
    stream.mistake(question);
  }
  const clean = stream.answer(question);
  if (!result.typo) record(question, clean ? 'clean' : 'correction');
  if (clean) completed += progress.add(question.chunk, question.id);
  saveLater();
  $('answer-feedback').setAttribute('data-state', 'success');
  $('answer-feedback').textContent = result.typo ? `Зачтено с опечаткой. Правильно: ${expected}` : `Верно! ${expected}`;
  if (listening()) $('answer-feedback').textContent = (result.typo ? 'Зачтено с опечаткой · ' : '') + question.ru;
  else if (!clean) $('answer-feedback').textContent += ' · Повторим это слово в тренировке.';
  render();
  if (!typing()) {
    choiceButtons.forEach(button => {
      if (button.value === expected) button.className = 'word choice-correct';
      else button.className = 'word';
    });
  }
  if (listening() && !stream.done) {
    if (stream.peek()) previewPrompt(stream.turn);
    else {
      const session = stream, card = question;
      session.prepare().then(() => {
        if (stream === session && question === card && autoAdvancing && !lessonEnded) previewPrompt(session.turn);
      }).catch(() => {}); // replenish retries on demand
    }
  }
  const delay = listening() ? (clean ? 300 : 1600) : result.typo ? 1400 : 500;
  if (!typing()) {
    $('exercise').style.setProperty('--advance', delay + 'ms');
    $('exercise').setAttribute('data-phase', 'leave');
    for (const button of choiceButtons) effects.get(button)?.cancel();
  }
  const token = generation, current = question, mode = boardView;
  advanceTimer = setTimeout(() => {
    if (generation === token && question === current && boardView === mode) nextQuestion();
  }, delay);
}
setBoardView(boardView);
function render() {
  for (const [side, values] of [['english', active], ['russian', right]]) {
    values.forEach((word, slot) => {
      const button = cards[side][slot];
      if (side === 'english') pairStars[slot]();
      const text = word && !listening() ? side === 'english' ? word.en : answerLabel(word.ru) : '';
      if (button.textContent !== text) button.textContent = text;
      const state = feedback.find(item => item.side === side && item.id === word?.id);
      const disabled = !word || !!queuedMatch || !!state;
      if (button.disabled !== disabled) button.disabled = disabled;
      const isSelected = !!word && selected?.side === side && selected.id === word.id;
      if (button.getAttribute('aria-pressed') !== String(isSelected)) button.setAttribute('aria-pressed', String(isSelected));
      if (isSelected || disabled) effects.get(button)?.cancel();
      const status = state ? (state.correct ? ' correct' : ' wrong') : isSelected ? ' selected' : '';
      const classes = `word${word ? '' : ' empty'}${text.length > 20 ? ' long' : ''}${status}`;
      if (button.className !== classes) button.className = classes;
    });
  }
  renderExercise();
  trackVisibleCards();
  updateProgress();
}
function trackVisibleCards() {
  if (listening() && !heard) return;
  if (!document.hidden && !lessonEnded && !$('statistics').open && !$('dictionary').open) {
    for (const word of boardView === 'columns' ? active : [question]) activity.view(word);
  }
}
function readyMessage() {
  $('status').setAttribute('data-state', 'ready');
  if (boardView !== 'columns' && stream?.done && !active.some(word => word && !word.support) && stream.words.size) {
    finishLesson();
    return;
  }
  if (!total && $('level').value === 'favorites') {
    $('status').textContent = book.unavailable.size ? 'Карточки недоступны. Проверьте подключение и повторите подборку.'
      : 'Нет избранных слов для этого фильтра. Нажмите на звезду рядом со словом в другой подборке.';
    return;
  }
  if (!total && $('level').value === 'custom') {
    $('status').textContent = book.words.size ? 'Попробуйте выбрать другую букву.' : 'Словарь пуст. Откройте настройки подборки и нажмите «Управление словарём».';
    return;
  }
  $('status').textContent = active.some(Boolean)
    ? listening() ? '' : boardView === 'columns' ? 'Выберите слово и подходящий перевод.' : boardView === 'choice' ? 'Выберите один правильный перевод.' : 'Введите один из переводов из словаря. Регистр, ё/е и пробелы не учитываются.'
    : chunks.length ? completed === total ? 'Подборка пройдена! Повторите её или выберите другую.' : 'Доступные слова закончились. Выберите режим заново, чтобы повторить пропущенные слова.' : 'В этой подборке пока нет слов.';
}
function finishLesson() {
  if (lessonEnded) return;
  pauseActivity();
  lessonEnded = true;
  if (listening()) {
    clearTimeout(advanceTimer);
    voice.stop();
    playerState('idle', '');
    generation++;
    stream.close();
    $('listen-finish').hidden = true;
    $('retry').hidden = true;
  }
  clearCelebration();
  $('lesson-summary').hidden = false;
  $('exercise').hidden = true;
  $('board-viewport').hidden = true;
  $('column-labels').hidden = true;
  const pairs = boardView === 'columns';
  $('pair-stats').hidden = true;
  $('lesson-stats').hidden = pairs || listening();
  $('pair-result').hidden = !pairs && !listening();
  if (listening()) {
    $('lesson-result').textContent = $('pair-result').textContent = `Заданий — ${stream.turn}. С первой попытки — ${stream.cleanCount}.`;
    $('continue-lesson').textContent = 'Ещё одна тренировка';
  } else if (pairs) {
    generation++;
    stream.close();
    $('retry').hidden = true;
    const result = `Найдено пар — ${stream.turn}. Точность — ${accuracy()}. Серия 🔥 ${pairStreak}. Рекорд — ${pairBest}.`;
    $('pair-result').textContent = result;
    $('lesson-result').textContent = result;
    $('continue-lesson').textContent = 'Играть снова ↻';
  } else {
    $('summary-words').textContent = stream.words.size;
    $('summary-first-try').textContent = stream.firstTry;
    $('summary-review').textContent = stream.mistakes.size;
    $('lesson-result').textContent = `Слов: ${stream.words.size}. ${stream.firstTry} — верно с первой попытки, ${stream.mistakes.size} — повторили после ошибки или подсказки.`;
    $('continue-lesson').textContent = !reviewing && completed === total ? 'Повторить подборку ↻' : 'Следующая тренировка →';
  }
  $('status').textContent = 'Тренировка завершена. Можно отдохнуть или продолжить.';
  $('continue-lesson').focus();
}
$('finish-pairs').addEventListener('click', finishLesson);
$('continue-lesson').addEventListener('click', () => start(boardView !== 'columns' && (reviewing || completed === total)));
function showError() {
  $('status').setAttribute('data-state', 'error');
  $('status').textContent = 'Не удалось загрузить новые слова. Можно продолжить с уже загруженными словами.';
  $('retry').hidden = false;
}
function syncRight() {
  if (boardView === 'columns') {
    if (selected && !active.some(word => word?.id === selected.id)) selected = null;
    if (!active.some(Boolean)) queuedMatch = null;
  }
  // Shuffle the whole translation column so a replacement's position isn't a hint.
  right = shuffle(active);
}
function replenish() {
  if (pumping) return pumping;
  const current = stream, token = generation;
  const work = async () => {
    try {
      for (let slot = 0; slot < active.length; slot++) {
        if (active[slot]) continue;
        await current.prepare(active);
        if (token !== generation) return;
        active[slot] = current.take(active, true);
        if (active[slot]) syncRight();
        render();
        // Do not scan other chunks to resolve identical translations.
        if (!active[slot] && !current.done) break;
      }
      if (token !== generation) return;
      updateProgress(); saveLater();
      $('retry').hidden = true;
      if (!busy) readyMessage();
    } catch {
      if (token === generation) showError();
    } finally {
      if (token === generation) pumping = null;
    }
  };
  pumping = Promise.resolve().then(work);
  return pumping;
}
function start(review = false) {
  pauseActivity();
  voice.stop();
  playerState('idle', '');
  $('exercise').setAttribute('data-phase', '');
  for (const element of [$('exercise'), $('board-viewport'), $('pair-streak'), ...choiceButtons]) {
    effects.get(element)?.cancel();
  }
  heard = revealed = attempted = autoplay = false;
  prepared = queuedRate = undefined;
  automaticAt = -Infinity;
  reviewing = review;
  lessonEnded = false;
  $('lesson-summary').hidden = true;
  setBoardView(boardView);
  clearTimeout(advanceTimer);
  autoAdvancing = false;
  pairStreak = pairAttempts = 0;
  question = null; options = []; answered = false; answerPool = [];
  $('answer-feedback').setAttribute('data-state', '');
  $('answer-feedback').textContent = '';
  $('answer-input').setAttribute('aria-invalid', 'false');
  clearCelebration();
  stream?.close();
  generation++;
  pumping = null; selected = null; queuedMatch = null; busy = false; feedback = [];
  active = Array(listening() ? 1 : 5).fill(null); right = Array(5).fill(null);
  const kind = $('level').value;
  refreshVoice();
  if (kind === 'favorites') book.unavailable.clear();
  refreshCounts();
  const mixed = kind === 'mixed';
  $('mix-settings').hidden = !mixed;
  const dynamic = personal.has(kind);
  const collection = dynamic ? { chunks: allChunks } : collections.get(kind) || manifest;
  chunks = collection.chunks.filter(chunk => (mixed || dynamic || $('level').value === 'all' || chunk.level === $('level').value)
    && (chunk === book.chunk || $('letter').value === 'all' || chunk.letter === $('letter').value));
  if (mixed) chunks = mix.filter(chunks);
  // Freeze membership for the current training, including endless pair cycles.
  const letter = $('letter').value;
  const snapshot = dynamic && (myWords.has(kind) ? book.select(chunks, kind, letter)
    : reviews.select(chunks, kind, Date.now(), (chunk, id) => book.matches(chunk, id, letter)));
  if (dynamic) chunks = [...snapshot.selected].map(([chunk, ids]) => ({
    ...chunk, selectedIds: ids, accepts: id => ids.has(id),
  }));
  total = dynamic ? snapshot.count : chunks.reduce((sum, chunk) => sum + chunk.count, 0);
  completed = dynamic ? chunks.reduce((sum, chunk) =>
    sum + [...progress.get(chunk)].filter(chunk.accepts).length, 0) : chunks.reduce((sum, chunk) => sum + progress.count(chunk), 0);
  const pairs = boardView === 'columns';
  const smart = $('smart').checked;
  const sourceProgress = reviewing && !pairs && !smart && !dynamic ? { count: () => 0, get: () => new Set(), migrate() {} } : progress;
  const prioritizeNew = myWords.has(kind) && !pairs && !smart && !reviewing && completed < total;
  if (prioritizeNew) {
    const hasNew = chunk => [...chunk.selectedIds].some(id => !progress.get(chunk).has(id));
    chunks.sort((a, b) => Number(hasNew(b)) - Number(hasNew(a)));
  }
  const selection = chunks;
  let singleChunk, planned = dynamic || smart ? total : undefined;
  function batchSource(batch, randomize, includeLearned) {
    return new ChunkStream(randomize ? shuffle(batch) : batch, sourceProgress, async (path, signal, chunk) => {
      let words = singleChunk;
      if (!words && chunk.path === book.chunk.path) words = book.cards();
      if (!words) {
        try { words = await getJSON(path, signal); }
        catch (error) {
          if (kind !== 'favorites' || signal.aborted) throw error;
          words = [];
        }
      }
      if (kind === 'favorites' && !signal.aborted) {
        const available = new Set(words.map(word => word.id));
        const before = chunk.selectedIds.size;
        for (const id of chunk.selectedIds) {
          if (available.has(id)) continue;
          chunk.selectedIds.delete(id);
          total--;
          if (progress.get(chunk).has(id)) completed--;
          if (!pairs) stream.planned = total;
          if (!book.unavailable.has(chunk.path)) book.unavailable.set(chunk.path, new Set());
          book.unavailable.get(chunk.path).add(id);
        }
        if (before !== chunk.selectedIds.size) refreshCounts();
      }
      if (prioritizeNew) {
        const learned = progress.get(chunk);
        words = [...words].sort((a, b) => Number(learned.has(a.id)) - Number(learned.has(b.id)));
      }
      if (pairs && selection.length === 1) singleChunk = words;
      if (!pairs && !signal.aborted) {
        const pool = listening() && chunk.accepts ? words.filter(word => chunk.accepts(word.id)) : words;
        answerPool = [...answerPool, ...pool].slice(-200);
      }
      return randomize ? shuffle(words) : words;
    }, count => { if (!dynamic) completed += count; }, includeLearned);
  }
  function category(batch, randomize, includeLearned) {
    if (!mixed) return batchSource(batch, randomize, includeLearned);
    return new LevelStream(batch, group => {
      const source = batchSource(group, randomize, includeLearned);
      source.prefetch = false;
      return source;
    }, mix.weights);
  }
  function createSource(randomize, repeat = false) {
    if (smart) {
      const { groups, count } = reviews.plan(selection);
      if (count) {
        planned = count;
        return new MixedStream(groups.map((group, index) => category(group, randomize, dynamic || index !== 0)), mixed ? levelConflict : undefined);
      }
    }
    const source = category(selection, randomize, repeat || pairs || dynamic || smart);
    return mixed ? new MixedStream([source], levelConflict) : source;
  }
  const length = Number($('listen-length').value) || Infinity;
  stream = listening() ? new ListeningSession(cycle => createSource(cycle || reviewing, cycle || completed === total), length)
    : pairs ? new PairSession(cycle => createSource(reviewing || cycle)) : new StudySession(createSource(reviewing || (smart && myWords.has(kind))));
  if (!pairs) stream.planned = planned;
  $('retry').hidden = true; $('status').setAttribute('data-state', 'loading'); $('status').textContent = 'Загружаем слова…'; render();
  void replenish();
}
async function choose(side, id, keyboard = false) {
  if (lessonEnded || !active.some(word => word?.id === id) || queuedMatch || feedback.some(item => item.side === side && item.id === id)) return;
  if (!selected || selected.side === side) {
    sounds.play('select');
    if (side === 'english' && selected?.id !== id) pronounce(active.find(word => word?.id === id));
    selected = selected?.id === id && selected.side === side ? null : { side, id };
    render();
    if (selected && keyboard) focusFirstAvailable(side === 'english' ? 'russian' : 'english');
    return;
  }
  if (busy) {
    queuedMatch = { side, id };
    render();
    return;
  }
  const first = selected; selected = null; busy = true;
  const correct = first.id === id, token = generation;
  sounds.play(correct ? 'match' : 'wrong');
  if (correct) {
    const word = active.find(word => word?.id === id);
    if (side === 'english') pronounce(word);
    const clean = stream.answer(word);
    record(word, clean ? 'clean' : 'correction');
    if (clean) completed += progress.add(word.chunk, id);
    pairStreak++;
    replay($('pair-streak'), [{ scale: '1' }, { scale: '1.1' }, { scale: '1' }], 160);
    if (pairStreak > pairBest) {
      pairBest = pairStreak;
      try { storage.setItem(bestKey, String(pairBest)); } catch { progress.failed = true; }
    }
    flushProgress();
    celebrate();
  }
  else {
    pairStreak = 0; clearCelebration();
    for (const word of active) if (word && (word.id === first.id || word.id === id)) {
      record(word, 'wrong', word.id === first.id);
      stream.mistake(word);
    }
  }
  pairAttempts++;
  feedback = [{ ...first, correct }, { side, id, correct }];
  render();
  $('status').textContent = correct ? 'Верно!' : 'Пока не совпало. Попробуйте другую пару.';
  await new Promise(resolve => setTimeout(resolve, correct ? 130 : 180));
  if (token !== generation) return;
  feedback = [];
  busy = false;
  if (correct) {
    const slot = active.findIndex(word => word?.id === id);
    active[slot] = null;
    const translation = right.findIndex(word => word?.id === id);
    right[translation] = null;
    // Synchronous replacement from the small buffer, without waiting for fetch.
    active[slot] = stream.take(active);
    syncRight();
    render();
    // Animate the matched slots, never reveal the shuffled translation's new position.
    for (const button of [cards.english[slot], cards.russian[translation]]) {
      if (!button.disabled) replay(button, [
        { opacity: 0, transform: 'translateY(6px) scale(.97)' },
        { opacity: 1, transform: 'none' },
      ], 120);
    }
    playQueuedMatch();
    if (pumping) await pumping;
    if (token !== generation) return;
    void replenish();
  } else {
    render();
    playQueuedMatch();
  }
}
function playQueuedMatch() {
  const next = queuedMatch;
  queuedMatch = null;
  if (next) void choose(next.side, next.id);
}
function updateTotal() {
  $('total-count').textContent = allChunks.reduce((sum, chunk) => sum + chunk.count, 0);
}
setupEditor(book, removed => {
  if (removed) {
    progress.remove(book.chunk, removed);
    reviews.remove(book.chunk, removed);
  }
  updateTotal();
  if (personal.has($('level').value)) start(reviewing);
  else { refreshCounts(); updateProgress(); }
});
async function init() {
  try {
    if (globalThis.navigator?.serviceWorker) void navigator.serviceWorker.register('./sw.js');
    const [base, ...loaded] = await Promise.all([
      getJSON('data/manifest.json'),
      ...COLLECTIONS.map(item => getJSON(`data/${item.directory}/manifest.json`)),
    ]);
    ({ manifest, collections, allChunks } = buildCollections(base,
      Object.fromEntries(COLLECTIONS.map((item, index) => [item.id, loaded[index]]))));
    allChunks.push(book.chunk);
    updateTotal();
    reviews.load(allChunks);
    activity.unlock(allChunks.reduce((sum, chunk) => sum + progress.count(chunk), 0));
    refreshDate();
    for (const label of ['Мои слова', 'Повторение']) {
      const group = document.createElement('optgroup');
      group.label = label;
      for (const [kind, item] of personal) {
        if (myWords.has(kind) !== (label === 'Мои слова')) continue;
        item.option = new Option(item.label, kind);
        group.append(item.option);
      }
      $('level').append(group);
    }
    $('open-dictionary').disabled = false;
    for (const group of COLLECTION_GROUPS) {
      const element = document.createElement('optgroup');
      element.label = group.label;
      if (group.id === 'levels') {
        const available = levels.filter(id => manifest.chunks.some(chunk => chunk.level === id && chunk.count > 0));
        if (available.length) {
          mix = setupLevels($, storage, available, () => start(), () => { progress.failed = true; });
          element.append(new Option(levelLabel('mixed'), 'mixed'));
        }
      }
      for (const item of collections.values()) {
        if (item.group === group.id) element.append(new Option(levelLabel(item.id), item.id));
      }
      if (group.id === 'other' && manifest.levels.includes('ungraded')) element.append(new Option('Без уровня', 'ungraded'));
      $('level').append(element);
    }
    for (const letter of [...new Set([...allChunks.map(chunk => chunk.letter).filter(letter => letter !== '*'), ...'abcdefghijklmnopqrstuvwxyz'])].sort()) $('letter').add(new Option(letter.toUpperCase(), letter));
    if (manifest.levels.includes('A1')) $('level').value = 'A1';
    setupDiagnostic($, storage, manifest.chunks, getJSON, createStar, () => {
      pauseActivity();
      voice.stop();
      autoplay = false;
      queuedRate = undefined;
      playerState('idle', 'Нажмите динамик, чтобы продолжить');
      if (autoAdvancing && listening()) {
        clearTimeout(advanceTimer);
        nextQuestion();
      }
    }, preset => {
      $('letter').value = 'all';
      $('level').value = 'mixed';
      saveSelection();
      $('mix-preset').value = preset;
      $('mix-preset').dispatchEvent(new Event('change'));
    });
    restoreSelection();
    start();
  } catch { showError(); }
}
function changeSelection() {
  if (!manifest) return;
  saveSelection();
  start();
}
$('smart').addEventListener('change', () => {
  try { storage.setItem('vocoby-smart', $('smart').checked ? '1' : '0'); }
  catch { progress.failed = true; }
  if (manifest) start(reviewing);
});
$('level').addEventListener('change', changeSelection);
$('letter').addEventListener('change', changeSelection);
$('restart').addEventListener('click', () => {
  if (manifest) start(true);
});
$('retry').addEventListener('click', () => manifest ? replenish() : init());
init();
