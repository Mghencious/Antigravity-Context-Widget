(function (root) {
  'use strict';

  const RELEASE_LEAD_MS = 40;
  const IDLE_MS = 60_000;
  const JITTER_RANGE = 0.04;
  const SOFT_BELLY = Object.freeze({
    pitch: 0.68,
    body: 0.35,
    air: 0.15,
    pop: 0.18,
    pressDur: 0.23,
    relDur: 0.15,
    q: 2.4
  });

  function releaseTime(now, pressEnd) {
    return Math.max(now, pressEnd - RELEASE_LEAD_MS / 1000);
  }

  function computeHoldFactor(heldSeconds) {
    if (!Number.isFinite(heldSeconds)) return 0;
    return Math.min(1, Math.max(0, (heldSeconds - 0.14) / 0.62));
  }

  function synthesizeChime(context, release) {
    const duration = release ? 0.12 : 0.16;
    const sampleRate = context.sampleRate;
    const buffer = context.createBuffer(1, Math.round(sampleRate * duration), sampleRate);
    const samples = buffer.getChannelData(0);
    const pitch = release ? 620 : 440;
    for (let index = 0; index < samples.length; index += 1) {
      const time = index / sampleRate;
      const envelope = Math.sin(Math.PI * Math.min(1, time / duration)) ** 2 * Math.exp(-time * 9);
      const phase = 2 * Math.PI * (pitch * time + (release ? 160 : -290) * time * time);
      samples[index] = 0.37 * envelope * (Math.sin(phase) + 0.18 * Math.sin(2 * phase));
    }
    return buffer;
  }

  function synthesizeFallback(context, release) {
    const duration = release ? SOFT_BELLY.relDur : SOFT_BELLY.pressDur;
    const sampleRate = context.sampleRate;
    const buffer = context.createBuffer(1, Math.round(sampleRate * duration), sampleRate);
    const samples = buffer.getChannelData(0);
    const base = (release ? 520 : 340) * SOFT_BELLY.pitch;
    for (let index = 0; index < samples.length; index += 1) {
      const time = index / sampleRate;
      const envelope = Math.sin(Math.PI * Math.min(1, time / duration)) ** 1.6 * Math.exp(-time * 6.5);
      const phase = 2 * Math.PI * (base * time + (release ? 210 : 360) * time * time);
      samples[index] = 0.34 * envelope * Math.sin(phase);
    }
    return buffer;
  }

  function supportsRealtimeSynth(context) {
    return typeof context.createOscillator === 'function' && typeof context.createBiquadFilter === 'function';
  }

  function createNoiseBuffer(context) {
    const length = Math.max(1, Math.floor(context.sampleRate * 0.4));
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let index = 0; index < length; index += 1) data[index] = Math.random() * 2 - 1;
    return buffer;
  }

  class AudioEngine {
    constructor(
      readAudio,
      createContext = () => new AudioContext({ latencyHint: 'interactive' }),
      random = Math.random
    ) {
      this.readAudio = readAudio;
      this.createContext = createContext;
      this.random = random;
      this.context = null;
      this.idleTimer = null;
      this.config = { sound: false, volume: 0, soundPreset: 'synth' };
      this.generation = 0;
      this.assetKey = '';
      this.pressEnd = 0;
      this.pressStartedAt = null;
      this.activeJitter = 1;
      this.pendingRelease = null;
      this.customBuffers = { press: null, release: null };
    }

    initialize() {
      if (this.context) return this.context;
      const context = this.createContext();
      this.context = context;
      this.gain = context.createGain();
      if (typeof context.createDynamicsCompressor === 'function') {
        const compressor = context.createDynamicsCompressor();
        compressor.threshold.value = -10;
        compressor.knee.value = 12;
        compressor.ratio.value = 4;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.08;
        this.gain.connect(compressor);
        compressor.connect(context.destination);
      } else {
        this.gain.connect(context.destination);
      }
      this.chime = { press: synthesizeChime(context, false), release: synthesizeChime(context, true) };
      this.fallbackSynth = { press: synthesizeFallback(context, false), release: synthesizeFallback(context, true) };
      this.noiseBuffer = createNoiseBuffer(context);
      this.setGain();
      this.sleepLater();
      return context;
    }

    setGain() {
      if (this.gain) this.gain.gain.value = this.config.volume / 100;
    }

    configure(settings, assetRevision) {
      this.config = settings;
      this.setGain();
      const key = settings.soundPreset + ':' + assetRevision;
      if (key === this.assetKey) return;
      this.assetKey = key;
      const generation = ++this.generation;
      if (settings.soundPreset !== 'custom') {
        this.customBuffers = { press: null, release: null };
        return;
      }
      this.initialize();
      this.customBuffers = { press: null, release: null };
      Promise.all(['press', 'release'].map(async slot => {
        try {
          const data = await this.readAudio(slot);
          return [slot, data ? await this.decode(data) : null];
        } catch {
          return [slot, null];
        }
      })).then(entries => {
        if (generation === this.generation) this.customBuffers = Object.fromEntries(entries);
      });
    }

    async decode(bytes) {
      const data = Uint8Array.from(bytes);
      const decoded = await this.initialize().decodeAudioData(data.buffer);
      if (decoded.duration > 30) throw new Error('音效须短于 30 秒');
      return decoded;
    }

    resume() {
      const context = this.initialize();
      if (context.state !== 'running') context.resume().catch(() => {});
      return context;
    }

    sleepLater(extra = 0) {
      clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => {
        if (this.context.state === 'running') this.context.suspend().catch(() => {});
      }, IDLE_MS + extra * 1000);
    }

    nextJitter() {
      return 1 - JITTER_RANGE + this.random() * (JITTER_RANGE * 2);
    }

    playBuffer(buffer, when, playbackRate = 1) {
      const player = this.context.createBufferSource();
      player.buffer = buffer;
      if (playbackRate !== 1 && player.playbackRate) player.playbackRate.value = playbackRate;
      player.connect(this.gain);
      player.onended = () => player.disconnect();
      player.start(when);
      this.sleepLater(when - this.context.currentTime + buffer.duration / Math.max(0.25, playbackRate));
      return {
        stop: () => {
          try { player.stop(); } catch {}
          try { player.disconnect(); } catch {}
        }
      };
    }

    scheduleAir(when, duration, frequency, peak, sources, nodes) {
      if (peak <= 0.002 || !this.noiseBuffer) return;
      const source = this.context.createBufferSource();
      source.buffer = this.noiseBuffer;
      const filter = this.context.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(frequency, when);
      filter.Q.value = 2.6;
      const gain = this.context.createGain();
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.linearRampToValueAtTime(peak, when + Math.min(0.018, duration * 0.3));
      gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);
      source.connect(filter);
      filter.connect(gain);
      gain.connect(this.gain);
      source.start(when);
      source.stop(when + duration + 0.01);
      sources.push(source);
      nodes.push(source, filter, gain);
    }

    playSoftBellyPress(when, jitter) {
      if (!supportsRealtimeSynth(this.context)) {
        return {
          duration: SOFT_BELLY.pressDur,
          handle: this.playBuffer(this.fallbackSynth.press, when, jitter)
        };
      }
      const context = this.context;
      const dur = SOFT_BELLY.pressDur;
      const pMul = SOFT_BELLY.pitch * jitter;
      const sources = [];
      const nodes = [];

      const osc1 = context.createOscillator();
      const osc2 = context.createOscillator();
      osc1.type = 'triangle';
      osc2.type = 'triangle';
      osc1.frequency.setValueAtTime(490 * pMul, when);
      osc1.frequency.exponentialRampToValueAtTime(1060 * pMul, when + dur * 0.58);
      osc1.frequency.exponentialRampToValueAtTime(840 * pMul, when + dur);
      osc2.frequency.setValueAtTime(493 * pMul, when);
      osc2.frequency.exponentialRampToValueAtTime(1065 * pMul, when + dur * 0.58);
      osc2.frequency.exponentialRampToValueAtTime(842 * pMul, when + dur);

      const mix = context.createGain();
      mix.gain.value = 1;
      const band = context.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.setValueAtTime(1150 * pMul, when);
      band.frequency.exponentialRampToValueAtTime(1750 * pMul, when + dur * 0.66);
      band.Q.value = SOFT_BELLY.q;

      const lowpass = context.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.setValueAtTime(2500, when);

      const env = context.createGain();
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(0.58, when + 0.022);
      env.gain.setValueAtTime(0.52, when + dur * 0.62);
      env.gain.exponentialRampToValueAtTime(0.0001, when + dur);

      osc1.connect(mix);
      osc2.connect(mix);
      mix.connect(band);
      band.connect(lowpass);
      lowpass.connect(env);
      env.connect(this.gain);

      const sub = context.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(210 * pMul, when);
      sub.frequency.exponentialRampToValueAtTime(340 * pMul, when + dur * 0.5);
      sub.frequency.exponentialRampToValueAtTime(230 * pMul, when + dur);
      const subGain = context.createGain();
      subGain.gain.setValueAtTime(0.0001, when);
      subGain.gain.linearRampToValueAtTime(0.32 * SOFT_BELLY.body, when + 0.02);
      subGain.gain.exponentialRampToValueAtTime(0.0001, when + dur * 0.92);
      sub.connect(subGain);
      subGain.connect(this.gain);

      osc1.start(when);
      osc2.start(when);
      sub.start(when);
      osc1.stop(when + dur + 0.01);
      osc2.stop(when + dur + 0.01);
      sub.stop(when + dur + 0.01);
      sources.push(osc1, osc2, sub);
      nodes.push(osc1, osc2, mix, band, lowpass, env, sub, subGain);

      this.scheduleAir(when, dur * 0.55, 2200 * pMul, 0.24 * SOFT_BELLY.air, sources, nodes);

      const cleanup = () => {
        for (const node of nodes) {
          try { node.disconnect(); } catch {}
        }
      };
      osc1.onended = cleanup;
      this.sleepLater(when - context.currentTime + dur + 0.02);

      return {
        duration: dur,
        handle: {
          stop: () => {
            for (const source of sources) {
              try { source.stop(); } catch {}
            }
            cleanup();
          }
        }
      };
    }

    playSoftBellyRelease(when, jitter, holdFactor) {
      const stretch = 1 + holdFactor * 0.26;
      const hShift = 1 - holdFactor * 0.10;
      const dur = SOFT_BELLY.relDur * stretch;

      if (!supportsRealtimeSynth(this.context)) {
        return this.playBuffer(this.fallbackSynth.release, when, jitter * hShift);
      }
      const context = this.context;
      const pMul = SOFT_BELLY.pitch * jitter;
      const sources = [];
      const nodes = [];

      const osc = context.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(760 * pMul * hShift, when);
      osc.frequency.exponentialRampToValueAtTime(1240 * pMul, when + dur * 0.45);
      osc.frequency.exponentialRampToValueAtTime(720 * pMul, when + dur);

      const band = context.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.setValueAtTime(1450 * pMul, when);
      band.Q.value = Math.max(2.2, SOFT_BELLY.q + 0.3);

      const env = context.createGain();
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(0.52, when + 0.016);
      env.gain.exponentialRampToValueAtTime(0.0001, when + dur);

      osc.connect(band);
      band.connect(env);
      env.connect(this.gain);

      const sub = context.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(240 * pMul * hShift, when);
      sub.frequency.exponentialRampToValueAtTime(410 * pMul, when + dur * 0.45);
      const subGain = context.createGain();
      subGain.gain.setValueAtTime(0.0001, when);
      subGain.gain.linearRampToValueAtTime(0.24 * SOFT_BELLY.body, when + 0.012);
      subGain.gain.exponentialRampToValueAtTime(0.0001, when + dur * 0.85);
      sub.connect(subGain);
      subGain.connect(this.gain);

      const popOsc = context.createOscillator();
      popOsc.type = 'sine';
      popOsc.frequency.setValueAtTime(220 * pMul * hShift, when + 0.006);
      popOsc.frequency.exponentialRampToValueAtTime((1380 + holdFactor * 240) * pMul, when + 0.056);
      const popGain = context.createGain();
      popGain.gain.setValueAtTime(0.0001, when + 0.006);
      popGain.gain.linearRampToValueAtTime(0.45 * SOFT_BELLY.pop, when + 0.014);
      popGain.gain.exponentialRampToValueAtTime(0.0001, when + 0.095);
      popOsc.connect(popGain);
      popGain.connect(this.gain);

      osc.start(when);
      sub.start(when);
      popOsc.start(when + 0.006);
      osc.stop(when + dur + 0.01);
      sub.stop(when + dur + 0.01);
      popOsc.stop(when + 0.11);
      sources.push(osc, sub, popOsc);
      nodes.push(osc, band, env, sub, subGain, popOsc, popGain);

      this.scheduleAir(when, dur * 0.5, 2500 * pMul, 0.16 * SOFT_BELLY.air, sources, nodes);

      const cleanup = () => {
        for (const node of nodes) {
          try { node.disconnect(); } catch {}
        }
      };
      osc.onended = cleanup;
      this.sleepLater(when - context.currentTime + Math.max(dur, 0.11) + 0.02);

      return {
        stop: () => {
          for (const source of sources) {
            try { source.stop(); } catch {}
          }
          cleanup();
        }
      };
    }

    press(force = false) {
      if (!force && !this.config.sound) return;
      const context = this.resume();
      if (this.pendingRelease && this.pendingRelease.when > context.currentTime) this.pendingRelease.stop();
      this.pendingRelease = null;
      const now = context.currentTime;
      this.pressStartedAt = now;
      this.activeJitter = this.nextJitter();
      if (this.config.soundPreset === 'custom' && this.customBuffers.press) {
        this.playBuffer(this.customBuffers.press, now);
        this.pressEnd = now + this.customBuffers.press.duration;
        return;
      }
      const played = this.playSoftBellyPress(now, this.activeJitter);
      this.pressEnd = now + played.duration;
    }

    release(force = false) {
      if (!force && !this.config.sound) return;
      const context = this.resume();
      const now = context.currentTime;
      const heldSeconds = this.pressStartedAt === null ? 0 : Math.max(0, now - this.pressStartedAt);
      this.pressStartedAt = null;
      const holdFactor = computeHoldFactor(heldSeconds);
      const when = releaseTime(now, this.pressEnd);
      if (this.config.soundPreset === 'custom' && this.customBuffers.release) {
        const handle = this.playBuffer(this.customBuffers.release, when);
        this.pendingRelease = { when, stop: handle.stop };
        return;
      }
      const handle = this.playSoftBellyRelease(when, this.activeJitter, holdFactor);
      this.pendingRelease = { when, stop: handle.stop };
    }

    async preview(slot) {
      const context = this.resume();
      const data = await this.readAudio(slot);
      if (data) {
        const buffer = await this.decode(data);
        this.playBuffer(buffer, context.currentTime);
        return;
      }
      const jitter = this.nextJitter();
      if (slot === 'release') this.playSoftBellyRelease(context.currentTime, jitter, 0);
      else this.playSoftBellyPress(context.currentTime, jitter);
    }

    complete() {
      if (!this.config.sound || !this.config.volume) return;
      const context = this.resume();
      const now = context.currentTime;
      this.playBuffer(this.chime.press, now);
      this.playBuffer(this.chime.release, now + 0.15);
    }
  }

  const api = { AudioEngine, releaseTime, computeHoldFactor, RELEASE_LEAD_MS, SOFT_BELLY };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.widgetAudio = api;
})(globalThis);
