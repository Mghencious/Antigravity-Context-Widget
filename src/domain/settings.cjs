'use strict';

const path = require('node:path');
const { readJson, writeAtomic } = require('../shared/atomic-store.cjs');

const buckets = Object.freeze(['idle', 'high', 'critical', 'compacted', 'drag', 'thursday', 'morning', 'mealtime', 'lateNight']);
const defaults = Object.freeze({
  capacity: 1_000_000,
  tokenMode: 'total',
  warn: 70,
  critical: 85,
  miniPill: true,
  stepNudge: true,
  nudgeSeconds: 4,
  mode: 'mascot',
  theme: 'system',
  scale: 100,
  attachment: 'host',
  dock: 'right',
  reducedMotion: false,
  builtInQuips: true,
  autoQuips: true,
  autoQuipSeconds: 60,
  customQuips: Object.freeze([]),
  sound: true,
  volume: 45,
  soundPreset: 'synth'
});

function integer(value, fallback, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.round(value)));
}

function option(value, fallback, allowed) {
  return allowed.includes(value) ? value : fallback;
}

function normalize(value) {
  if (!value || typeof value !== 'object') value = {};
  const boolean = key => typeof value[key] === 'boolean' ? value[key] : defaults[key];
  const warn = integer(value.warn, defaults.warn, 1, 99);
  const customQuips = Array.isArray(value.customQuips) ? value.customQuips
    .flatMap(item => {
      if (!item || typeof item.text !== 'string') return [];
      const text = item.text.trim().slice(0, 200);
      const bucket = item.bucket === 'click' ? 'idle' : option(item.bucket, 'idle', buckets);
      return text ? [{ text, bucket, enabled: item.enabled !== false }] : [];
    }).slice(0, 200) : [];
  return {
    capacity: integer(value.capacity, defaults.capacity, 1, Number.MAX_SAFE_INTEGER),
    tokenMode: option(value.tokenMode, defaults.tokenMode, ['total', 'input']),
    warn,
    critical: integer(value.critical, Math.max(defaults.critical, warn + 1), warn + 1, 100),
    miniPill: boolean('miniPill'),
    stepNudge: boolean('stepNudge'),
    nudgeSeconds: integer(value.nudgeSeconds, defaults.nudgeSeconds, 1, 20),
    mode: option(value.mode, defaults.mode, ['mascot', 'hud']),
    theme: option(value.theme, defaults.theme, ['system', 'light', 'dark']),
    scale: integer(value.scale, defaults.scale, 55, 145),
    attachment: option(value.attachment, defaults.attachment, ['host', 'desktop']),
    dock: option(value.dock, defaults.dock, ['left', 'right']),
    reducedMotion: boolean('reducedMotion'),
    builtInQuips: boolean('builtInQuips'),
    autoQuips: boolean('autoQuips'),
    autoQuipSeconds: integer(value.autoQuipSeconds, defaults.autoQuipSeconds, 1, 86400),
    customQuips,
    sound: boolean('sound'),
    volume: integer(value.volume, defaults.volume, 0, 100),
    soundPreset: option(value.soundPreset, defaults.soundPreset, ['synth', 'custom'])
  };
}

class SettingsStore {
  constructor(directory) {
    this.file = path.join(directory, 'settings.json');
    this.value = normalize(readJson(this.file));
  }

  update(patch) {
    const next = normalize({ ...this.value, ...patch });
    writeAtomic(this.file, JSON.stringify(next, null, 2) + '\n');
    this.value = next;
    return next;
  }
}

module.exports = { buckets, defaults, normalize, SettingsStore };
