'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { contextLedger } = require('../src/domain/context-ledger.cjs');
const { defaults } = require('../src/domain/settings.cjs');

const now = Date.parse('2026-11-22T10:00:13Z');
const step = (index, input, cache = 0, output = 0, at = '2026-11-22T10:00:00Z') => ({ index, input, cache, output, at });

test('confirmed checkpoint compares ordinary readings and excludes the summary generation cost', () => {
  const marker = { index: 5, at: '2026-11-22T10:00:00Z' };
  const steps = [step(4, 41_745), step(5, 145_249), step(6, 28_609)];
  assert.equal(contextLedger(steps, defaults, now, marker).compacted.released, 13_136);
  steps[0] = step(4, 26_443);
  assert.equal(contextLedger(steps, defaults, now, marker).compacted, null);
});

test('context sums the configured fields, computes cache over input and applies threshold boundaries', () => {
  const rows = [step(4, 60_000, 600_000, 40_000)];
  const context = contextLedger(rows, defaults, now);
  assert.equal(context.used, 700_000);
  assert.equal(context.percent, 70);
  assert.equal(context.level, 'high');
  assert.equal(context.remaining, 300_000);
  assert.equal(context.cacheHitPercent, 600_000 / 660_000 * 100);
  assert.equal(contextLedger(rows, { ...defaults, tokenMode: 'input' }, now).used, 660_000);
  assert.equal(contextLedger([step(6, 850_000)], defaults, now).level, 'critical');
  assert.equal(contextLedger([step(7, 1_100_000)], defaults, now).remaining, 0);
  assert.equal(contextLedger([], defaults, now).percent, null);
});

test('nearby compaction drop is transient and rounds use up to three post-compaction increases', () => {
  const steps = [step(1, 70_000), step(2, 620_000), step(5, 100_000)];
  assert.deepEqual(contextLedger(steps, defaults, now).compacted, { released: 520_000, at: Date.parse(steps[2].at) });
  assert.equal(contextLedger(steps, defaults, now + 8_000).compacted, null);
  assert.equal(contextLedger([step(2, 119_000), step(5, 70_000)], defaults, now).compacted, null);
  assert.equal(contextLedger([step(2, 200_000), step(5, 145_000)], defaults, now).compacted, null);
  steps.push(step(6, 120_000));
  assert.equal(contextLedger(steps, defaults, now).roundsToWarn, 29);
  steps.push(step(7, 140_000), step(8, 160_000));
  const fresh = contextLedger(steps, defaults, now);
  assert.equal(fresh.roundsToWarn, 27);
  assert.equal(fresh.roundsToLimit, 42);
  assert.equal(fresh.compacted.released, 520_000);
  assert.equal(contextLedger(steps, defaults, now + 8_000).compacted, null);
  assert.equal(contextLedger([step(1, 6000), step(2, 5000)]).roundsToLimit, null);
});
