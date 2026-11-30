'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { normalize, SettingsStore, defaults, buckets } = require('../src/domain/settings.cjs');
const { AudioStore } = require('../src/domain/audio-store.cjs');
const { pickQuip } = require('../src/domain/quips.cjs');
const { temporary } = require('./fixtures.cjs');
const library = require('../assets/quips/zh-CN.json');

test('settings clamp dependency ranges and store merged settings atomically', t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const settings = normalize({
    warn: 105, critical: -2, capacity: 0, volume: -300, theme: 'unknown', scale: 1000,
    customQuips: [{ text: '  一句  ', bucket: 'nope', enabled: false }, { text: ' ' }, null]
  });
  assert.equal(settings.warn, 99);
  assert.equal(settings.critical, 100);
  assert.equal(settings.capacity, 1);
  assert.equal(settings.volume, 0);
  assert.equal(settings.scale, 145);
  assert.equal(settings.theme, defaults.theme);
  assert.deepEqual(settings.customQuips, [{ text: '一句', bucket: 'idle', enabled: false }]);
  const store = new SettingsStore(directory);
  assert.equal(settings.autoQuips, true);
  assert.equal(settings.autoQuipSeconds, 60);
  assert.equal(normalize({ autoQuipSeconds: -1 }).autoQuipSeconds, 1);
  assert.equal(normalize({ autoQuipSeconds: 86401 }).autoQuipSeconds, 86400);
  store.update({ autoQuips: false, autoQuipSeconds: 125 });
  store.update({ capacity: 333_333, miniPill: false });
  store.update({ theme: 'dark' });
  assert.deepEqual(new SettingsStore(directory).value, store.value);
  assert.deepEqual(fs.readdirSync(directory), ['settings.json']);
});

test('daily clicks, mood updates and drags select the intended pools and avoid immediate repeats', () => {
  const all = Object.values(library).flat();
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual(new Set(Object.keys(library)), new Set(buckets));
  const first = { random: () => 0, date: new Date(2026, 10, 30) };
  for (const bucket of ['idle', 'high', 'critical', 'compacted', 'drag']) {
    const options = { ...first, dragged: bucket === 'drag' };
    const context = { level: bucket === 'drag' ? 'critical' : bucket, compacted: bucket === 'compacted' };
    const expected = pickQuip(defaults, context, options);
    assert.equal(expected, library[bucket][0]);
    assert.notEqual(pickQuip(defaults, context, { ...options, previous: expected }), expected);
  }
  assert.equal(pickQuip(defaults, { level: 'critical' }, { ...first, clicked: true }), library.idle[0]);
});

test('Thursday lines join the shared pool only on local Thursdays and old click settings migrate', () => {
  const settings = normalize({ builtInQuips: false, customQuips: [
    { bucket: 'click', text: '日常' }, { bucket: 'thursday', text: '彩蛋' },
    { bucket: 'drag', text: '禁用', enabled: false }
  ] });
  assert.equal(settings.customQuips[0].bucket, 'idle');
  assert.equal(pickQuip(settings, {}, { dragged: true }), '');
  for (const clicked of [false, true]) {
    for (let day = 1; day <= 7; day++) {
      const date = new Date(2026, 11, day, 0, 0);
      const options = { clicked, date, random: () => 0.9999 };
      const isThursday = day === 3;
      assert.equal(pickQuip(settings, {}, options), isThursday ? '彩蛋' : '日常');
      const last = pickQuip(defaults, {}, options);
      assert.equal(library.thursday.includes(last), isThursday);
      if (isThursday) assert.equal(pickQuip(settings, {}, { ...options, previous: '彩蛋' }), '日常');
    }
  }
});

test('meal quips enter daily draws during their local hours, including after midnight', () => {
  const byHour = [
    'lateNight', 'lateNight', '', '', '', '', 'morning', 'morning', 'morning', 'morning', 'morning',
    'mealtime', 'mealtime', 'mealtime', '', '', '', 'mealtime', 'mealtime', 'mealtime', '', 'lateNight', 'lateNight', 'lateNight'
  ];
  const settings = normalize({ builtInQuips: false, customQuips:
    ['morning', 'mealtime', 'lateNight'].map(bucket => ({ bucket, text: bucket })) });
  byHour.forEach((expected, hour) => {
    const date = new Date(2026, 10, 30, hour, 0);
    assert.equal(pickQuip(settings, {}, { date, clicked: true }), expected);
    assert.equal(pickQuip(settings, {}, { date, dragged: true }), '');
    if (expected) assert.equal(pickQuip(defaults, {}, { date, random: () => .999 }), library[expected][0]);
  });
});

test('audio assets are isolated per slot and loaded from cached bytes', t => {
  const directory = temporary();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new AudioStore(directory);
  const bytes = Buffer.from([1, 2, 3]);
  assert.equal(store.get('press'), null);
  store.save('press', bytes);
  const pcm = store.get('press');
  pcm[0] = 100;
  assert.deepEqual(store.get('press'), Uint8Array.from(bytes));
  assert.deepEqual(new AudioStore(directory).state(), { press: true, release: false });
  store.clear('press');
  assert.equal(store.get('press'), null);
  assert.throws(() => store.get('../forbidden'));
  assert.equal(fs.existsSync(path.join(directory, 'release.audio')), false);
});
