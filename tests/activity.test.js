import test from 'node:test';
import assert from 'node:assert/strict';
import { Activity, accuracy, localDay } from '../activity.js';

function memory() {
  const values = new Map();
  return { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
}
const at = offset => new Date(2026, 11, 31 + offset, 12).getTime();
const word = { chunk: { path: 'a' }, id: 'one' };
const clean = (a, offset) => a.answer(word, 'clean', true, 0, at(offset));

test('accuracy and unique views use rolling local dates and source identities', () => {
  const a = new Activity(memory());
  assert.equal(accuracy({ answers: 0 }), '—');
  a.answer(word, 'clean', true, 1, at(-7));
  clean(a, -6);
  clean(a, 0);
  a.answer(word, 'wrong', true, 0, at(0));
  a.view({ ...word, chunk: { path: 'b' } }, at(-7));
  const week = a.summary(['a', 'a', 'b'], 7, 42, at(0));
  assert.deepEqual(week, { answers: 3, correct: 2, learned: 0, views: 1, ms: 0, listens: 0, listenCorrect: 0 });
  assert.equal(accuracy(week), '67%');
  assert.equal(a.summary(['a', 'b'], 30, 42, at(0)).views, 2);
  assert.equal(a.summary(['a'], 0, 42, at(0)).learned, 42);
});

test('one independent attempt per presentation, including pair mistakes and retries', () => {
  const a = new Activity(memory()), other = { ...word, id: 'two' };
  const submit = (w, result, primary = true) => a.answer(w, result, primary, 0, at(0));
  submit(word, 'wrong');
  submit(other, 'wrong', false);
  submit(word, 'wrong');
  submit(word, 'correction');
  submit(other, 'correction');
  submit(word, 'hint');
  submit({ ...word, support: true }, 'clean');
  submit(word, 'clean');
  submit(other, 'typo');
  submit(other, 'clean');
  assert.deepEqual(a.state.days[localDay(at(0))], { answers: 4, correct: 2, ms: 0, learned: 0 });
});

test('goal changes do not revoke or duplicate an earned day', () => {
  const a = new Activity(memory());
  assert.equal(a.state.goal, 50);
  for (const n of [0, -1, 0.5, NaN]) assert.equal(a.setGoal(n), false);
  for (let i = 0; i < 12; i++) clean(a, 0);
  assert.equal(a.current(at(0)), 0);
  a.setGoal(12, at(0));
  a.setGoal(100, at(0));
  clean(a, 0);
  assert.equal(a.current(at(0)), 1);
  assert.equal(a.state.days[localDay(at(0))].met, 12);
});

test('streak survives morning and year boundary, resets after a missed day, best persists', () => {
  const storage = memory(), a = new Activity(storage);
  a.setGoal(1, at(0));
  clean(a, 0);
  clean(a, 0);
  assert.equal(a.current(at(1)), 1);
  clean(a, 1);
  assert.equal(a.current(at(2)), 2);
  assert.equal(a.current(at(3)), 0);
  clean(a, 3);
  a.flush();
  const b = new Activity(storage);
  assert.equal(b.current(at(3)), 1);
  assert.equal(b.state.best, 2);
  assert.equal(b.state.goal, 1);
  assert.equal(b.summary(['a'], 1, 0, at(3)).views, 1);
});

test('active time splits at local midnight and excludes pauses and idle beyond 60 seconds', () => {
  const a = new Activity(memory());
  const midnight = new Date(2027, 0, 1).getTime();
  a.interact(midnight - 20000);
  a.pause(midnight + 120000);
  a.interact(midnight + 180000);
  a.pause(midnight + 181000);
  a.pause(midnight + 190000);
  assert.equal(a.state.days['2026-12-31'].ms, 20000);
  assert.equal(a.state.days['2027-01-01'].ms, 41000);
});

test('earned achievements are permanent and announced once across reloads', () => {
  const storage = memory(), a = new Activity(storage);
  a.setGoal(1, at(0));
  for (let i = 0; i < 100; i++) clean(a, Math.min(i, 29));
  assert.equal(a.unlock(5000).length, 10);
  assert.deepEqual(a.unlock(5000), []);
  a.flush();
  const b = new Activity(storage);
  b.answer(word, 'wrong', true, 0, at(30));
  assert.equal(b.state.run, 0);
  assert.deepEqual(b.unlock(5000), []);
  assert.equal(b.state.awards.length, 10);
});

test('existing study streak continues without inventing past goal completions', () => {
  const storage = memory();
  storage.setItem('vocoby-study-stats-v1', JSON.stringify({ streak: 6, lastDay: localDay(at(-1)) }));
  const a = new Activity(storage);
  clean(a, 0);
  clean(a, 0);
  a.flush();
  const b = new Activity(storage);
  assert.equal(b.studyStreak(at(0)), 7);
  assert.equal(b.current(at(0)), 0);
  assert.equal(b.state.best, 0);
});

test('damaged activity and view records do not block practice or get overwritten', () => {
  const disk = memory(), key = 'vocoby-activity-v1';
  disk.setItem(key, '{}');
  disk.setItem(key + ':a', '[null]');
  let failed = false;
  const activity = new Activity(disk, () => { failed = true; });
  clean(activity, 0);
  activity.view(word, at(0));
  activity.flush();
  assert.ok(failed);
  assert.equal(activity.state.days[localDay(at(0))].answers, 1);
  assert.equal(disk.getItem(key), '{}');
  assert.equal(disk.getItem(key + ':a'), '[null]');
});
