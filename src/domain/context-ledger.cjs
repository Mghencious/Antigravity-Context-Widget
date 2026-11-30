'use strict';

const { defaults } = require('./settings.cjs');

function contextLedger(steps, settings = defaults, now = Date.now(), checkpoint = null) {
  const usedBy = step => step.input + step.cache + (settings.tokenMode === 'input' ? 0 : step.output);
  const current = steps.at(-1);
  if (!current) return {
    stepIndex: null, stepAt: null, used: null, capacity: settings.capacity, remaining: null,
    percent: null, level: 'idle', cacheHitPercent: null, roundsToWarn: null, roundsToLimit: null, compacted: null
  };

  const used = usedBy(current);
  const percent = used / settings.capacity * 100;
  const input = current.input + current.cache;
  const changes = [];
  let compacted = null;
  for (let index = steps.length - 1; index > 0; index -= 1) {
    if (checkpoint && steps[index - 1].index <= checkpoint.index && steps[index].index >= checkpoint.index) break;
    const previous = usedBy(steps[index - 1]);
    const delta = usedBy(steps[index]) - previous;
    if (-delta >= 50_000 && -delta / previous >= 0.35) {
      const at = Date.parse(steps[index].at);
      if (Number.isFinite(at) && now - at >= 0 && now - at <= 20_000) compacted = { released: -delta, at };
      break;
    }
    if (changes.length < 3) changes.push(delta);
  }
  // A checkpoint's own tokens are the cost of producing the summary. Compare the
  // ordinary model readings on either side, including small successful releases.
  if (checkpoint) {
    const before = steps.findLast(step => step.index < checkpoint.index);
    const after = steps.find(step => step.index > checkpoint.index);
    if (before && after) {
      const at = Date.parse(after.at);
      const released = usedBy(before) - usedBy(after);
      if (released > 0 && now >= at && now - at <= 20_000) compacted = { released, at };
    }
  }
  const average = changes.length ? changes.reduce((sum, value) => sum + value, 0) / changes.length : 0;
  const remaining = Math.max(0, settings.capacity - used);
  const rounds = balance => balance <= 0 ? 0 : average > 0 ? Math.floor(balance / average) : null;
  return {
    stepIndex: current.index,
    stepAt: current.at,
    used,
    capacity: settings.capacity,
    remaining,
    percent,
    level: percent >= settings.critical ? 'critical' : percent >= settings.warn ? 'high' : 'idle',
    cacheHitPercent: input ? current.cache / input * 100 : null,
    roundsToWarn: rounds(settings.capacity * settings.warn / 100 - used),
    roundsToLimit: rounds(remaining),
    compacted
  };
}

module.exports = { contextLedger };
