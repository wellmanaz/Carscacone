'use strict';
// The sound module against a strict stand-in for the Web Audio API, so a typo in
// code that only runs in a browser fails here instead of going quiet on the TV.
const test = require('node:test');
const assert = require('node:assert/strict');
const MesaAudio = require('../js/audio.js');

function fakeAudio() {
  const made = { nodes: 0, started: 0, stopped: 0 };
  const finite = (v, what) => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(what + ' not a finite number: ' + v); };
  function param(v) {
    return {
      value: v,
      setValueAtTime(x, t) { finite(x, 'value'); finite(t, 'time'); this.value = x; return this; },
      linearRampToValueAtTime(x, t) { finite(x, 'value'); finite(t, 'time'); return this; },
      exponentialRampToValueAtTime(x, t) { finite(x, 'value'); finite(t, 'time'); if (x <= 0) throw new RangeError('exponential ramp to ' + x); return this; },
      setTargetAtTime(x, t, k) { finite(x, 'value'); finite(t, 'time'); finite(k, 'constant'); return this; },
    };
  }
  function node(extra) {
    made.nodes++;
    return Object.assign({ connect(n) { if (!n) throw new Error('connect to nothing'); return n; }, disconnect() {} }, extra);
  }
  function source(extra) {
    let started = false;
    return node(Object.assign({
      start(t) { if (started) throw new Error('started twice'); if (t !== undefined) finite(t, 'start'); started = true; made.started++; },
      stop(t) { if (!started) throw new Error('stop before start'); finite(t, 'stop'); made.stopped++; },
    }, extra));
  }
  class Ctx {
    constructor() { this.currentTime = 0; this.state = 'suspended'; this.sampleRate = 8000; this.destination = node({}); }
    resume() { this.state = 'running'; return Promise.resolve(); }
    createOscillator() { return source({ type: 'sine', frequency: param(440), detune: param(0) }); }
    createGain() { return node({ gain: param(1) }); }
    createBiquadFilter() { return node({ type: 'lowpass', frequency: param(350), Q: param(1) }); }
    createDelay() { return node({ delayTime: param(0) }); }
    createDynamicsCompressor() { return node({ threshold: param(-24), ratio: param(12) }); }
    createBuffer(ch, n) { const d = new Float32Array(n); return { getChannelData: () => d }; }
    createBufferSource() { return source({ buffer: null }); }
  }
  return { Ctx, made };
}

test('without Web Audio every call is a harmless no-op', () => {
  const s = MesaAudio.create({ window: {} });
  assert.equal(s.available(), false);
  s.unlock();
  s.setLevels(5, 5);
  s.play('place');
  assert.equal(s.running(), false);
});

test('music plays a whole loop and every effect builds without errors', () => {
  const { Ctx, made } = fakeAudio();
  const s = MesaAudio.create({ window: { AudioContext: Ctx } });
  s.unlock();
  clearInterval(s.timer);
  assert.equal(s.running(), true, 'first press resumes the context');
  const end = MesaAudio.LOOP_SECONDS + 2;
  for (let t = 0; t < end; t += 0.05) { s.ctx.currentTime = t; s.schedule(); }
  assert.ok(made.started > 300, 'notes were scheduled: ' + made.started);
  assert.ok(s.step >= 0 && s.step < 256);
  const before = made.started;
  MesaAudio.EFFECTS.forEach((name) => s.play(name, 7, 0.1));
  assert.ok(made.started > before + MesaAudio.EFFECTS.length, 'each effect starts sounds');
});

test('levels: music off schedules no notes, effects off plays nothing, a sleeping tab skips ahead', () => {
  const { Ctx, made } = fakeAudio();
  const s = MesaAudio.create({ window: { AudioContext: Ctx } });
  s.unlock();
  clearInterval(s.timer);
  s.setLevels(0, 0);
  const before = made.started;
  for (let t = 0; t < 5; t += 0.05) { s.ctx.currentTime = t; s.schedule(); }
  s.play('over');
  assert.equal(made.started, before);
  s.setLevels(3, 4);
  s.ctx.currentTime = 600; // ten minutes in the background
  s.schedule();
  assert.ok(s.nextTime < 601, 'resumes from now instead of replaying the backlog');
});
