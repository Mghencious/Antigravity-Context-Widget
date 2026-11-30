'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AudioEngine, releaseTime, computeHoldFactor, SOFT_BELLY } = require('../src/renderer/audio-engine.js');

function paramStub(initial = 0) {
  return {
    value: initial,
    events: [],
    setValueAtTime(v, t) { this.value = v; this.events.push(['set', v, t]); },
    linearRampToValueAtTime(v, t) { this.value = v; this.events.push(['lin', v, t]); },
    exponentialRampToValueAtTime(v, t) { this.value = v; this.events.push(['exp', v, t]); }
  };
}

function createRealtimeContext() {
  const oscs = [];
  const buffers = [];
  const context = {
    state: 'running',
    currentTime: 1,
    sampleRate: 1000,
    destination: {},
    createBuffer(_channels, count, rate) {
      return { duration: count / rate, getChannelData: () => new Float32Array(count) };
    },
    createGain() { return { connect() {}, disconnect() {}, gain: paramStub(1) }; },
    createDynamicsCompressor() {
      return {
        connect() {},
        threshold: paramStub(),
        knee: paramStub(),
        ratio: paramStub(),
        attack: paramStub(),
        release: paramStub()
      };
    },
    createBiquadFilter() {
      return { type: 'lowpass', frequency: paramStub(), Q: paramStub(), connect() {}, disconnect() {} };
    },
    createOscillator() {
      const osc = {
        type: 'sine',
        frequency: paramStub(),
        connect() {},
        disconnect() {},
        start(when) { this.when = when; },
        stop(when) { this.stopAt = when; if (when === undefined) this.stopped = true; }
      };
      oscs.push(osc);
      return osc;
    },
    createBufferSource() {
      const track = {
        playbackRate: paramStub(1),
        connect() {},
        disconnect() {},
        start(when) { this.when = when; },
        stop(when) { this.stopAt = when; if (when === undefined) this.stopped = true; }
      };
      buffers.push(track);
      return track;
    }
  };
  return { context, oscs, buffers };
}

test('rapid presses cancel only queued release and schedule 40ms overlap without interrupting press', t => {
  const { context, oscs } = createRealtimeContext();
  const audio = new AudioEngine(async () => null, () => context, () => 0.5);
  t.after(() => clearTimeout(audio.idleTimer));
  audio.configure({ sound: true, volume: 50, soundPreset: 'synth' }, 0);
  audio.press();
  const pressOscs = oscs.slice();
  assert.equal(pressOscs.length, 3);
  assert.equal(pressOscs[0].when, 1);

  context.currentTime = 1.02;
  audio.release();
  const releaseOscs = oscs.slice(3);
  assert.equal(releaseOscs.length, 3);
  assert.ok(Math.abs(releaseOscs[0].when - (1 + SOFT_BELLY.pressDur - 0.04)) < 1e-9);

  context.currentTime = 1.03;
  audio.press();
  assert.equal(pressOscs[0].stopped, undefined);
  assert.equal(releaseOscs[0].stopped, true);

  context.currentTime = 2;
  audio.release();
  const lateReleaseOscs = oscs.slice(9);
  assert.equal(lateReleaseOscs[0].when, 2);
  assert.equal(releaseTime(1.14, 1.16), 1.14);
});

test('soft-belly default applies ±4% jitter and hold squish without combo escalation', t => {
  const { context, oscs } = createRealtimeContext();
  const seq = [0, 1]; // -4% then +4%
  const audio = new AudioEngine(async () => null, () => context, () => seq.shift() ?? 0.5);
  t.after(() => clearTimeout(audio.idleTimer));
  audio.configure({ sound: true, volume: 50, soundPreset: 'synth' }, 0);

  // Quick tap with -4% jitter
  audio.press();
  const firstStartHz = oscs[0].frequency.events[0][1];
  assert.ok(Math.abs(firstStartHz - 490 * SOFT_BELLY.pitch * 0.96) < 1e-6);
  context.currentTime = 1.05;
  audio.release();
  const quickRelDur = oscs[3].stopAt - oscs[3].when - 0.01;
  assert.ok(Math.abs(quickRelDur - SOFT_BELLY.relDur) < 1e-6);

  // Long hold (>= 760ms) with +4% jitter stretches release and deepens pitch slightly
  context.currentTime = 2.0;
  audio.press();
  const secondStartHz = oscs[6].frequency.events[0][1];
  assert.ok(Math.abs(secondStartHz - 490 * SOFT_BELLY.pitch * 1.04) < 1e-6);
  context.currentTime = 2.8;
  audio.release();
  const longRelOsc = oscs[9];
  const longRelDur = longRelOsc.stopAt - longRelOsc.when - 0.01;
  assert.ok(Math.abs(longRelDur - SOFT_BELLY.relDur * 1.26) < 1e-6);
  assert.ok(Math.abs(longRelOsc.frequency.events[0][1] - 760 * SOFT_BELLY.pitch * 1.04 * 0.90) < 1e-6);
  assert.equal(computeHoldFactor(0.1), 0);
  assert.equal(computeHoldFactor(0.8), 1);
});

test('complete tone still uses clean chime buffers independent of press sound', t => {
  const { context, buffers } = createRealtimeContext();
  const audio = new AudioEngine(async () => null, () => context, () => 0.5);
  t.after(() => clearTimeout(audio.idleTimer));
  audio.configure({ sound: true, volume: 45, soundPreset: 'synth' }, 0);
  audio.complete();
  assert.equal(buffers.length, 2);
  assert.equal(buffers[0].when, 1);
  assert.ok(Math.abs(buffers[1].when - 1.15) < 1e-9);
});
