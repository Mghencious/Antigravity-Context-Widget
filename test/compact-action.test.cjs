'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CompactAction } = require('../src/domain/compact-action.cjs');
const { mascotFrame } = require('../src/domain/state-machine.cjs');
const row = (id, used, checkpoint = null) => ({ id, context: { stepIndex: checkpoint?.index ?? 1, used, checkpoint } });
const start = Date.UTC(2026, 10, 29);
const marker = { index: 4, at: new Date(start + 1000).toISOString() };

test('compact accepts one request, requires a fresh checkpoint on its own conversation and reports measured release', () => {
  const action = new CompactAction();
  const prior = { index: 2, at: new Date(start - 10000).toISOString() };
  const req = action.begin(row('one', 25000, prior), 'total', start);
  assert.ok(req);
  assert.equal(action.begin(row('other', 31000), 'total', start), null);
  action.update([row('other', 1000, marker), row('one', 2000, prior)], 'total', start + 2000);
  assert.equal(action.view().phase, 'pending');
  action.update([row('one', 25000, marker)], 'total', start + 3000);
  assert.equal(action.view().phase, 'done');
  assert.equal(action.view().released, undefined);
  const after = row('one', 12000, marker);
  after.context.stepIndex = marker.index + 1;
  action.update([after], 'total', start + 4000);
  assert.equal(action.view().released, 13000);
  assert.equal(mascotFrame({ checkpoint: marker }, start + 4000), 'proud');
  assert.equal(mascotFrame({ checkpoint: marker }, start + 5000), 'idle');
  action.update([], 'total', start + 30000);
  assert.equal(action.view(), null);
});

test('compact times out, accepts a retry and ignores a late transport error for the old request', () => {
  const action = new CompactAction();
  const target = row('one', 23000);
  const old = action.begin(target, 'total', start);
  action.update([], 'total', start + 90_000);
  assert.equal(action.view().phase, 'error');
  const next = action.begin(target, 'total', start + 90_001);
  action.fail(old, 'late');
  assert.equal(action.view().phase, 'pending');
  action.fail(next, 'wrong conversation');
  assert.equal(action.view().message, 'wrong conversation');
});
