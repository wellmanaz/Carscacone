/*
 * Mesa Trails sound: an original desert-frontier loop and the game's sound
 * effects, all synthesised live with the Web Audio API (no audio files).
 *
 * Browsers only allow sound after a press, a click or a key, so unlock() is
 * called on every input until the audio context is running.
 * Volumes are levels 0 (off) to 5, set separately for music and effects.
 * Without Web Audio (Node tests, old browsers) every call does nothing.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MesaAudio = factory();
})(this, function () {
  'use strict';

  const MAX_LEVEL = 5;
  const BPM = 88;
  const EIGHTH = 60 / BPM / 2;
  const hz = (n) => 440 * Math.pow(2, (n - 69) / 12);

  // Chord voicings, MIDI numbers: [bass, three upper notes].
  const CH = {
    Am: [45, 52, 57, 60],
    G: [43, 50, 55, 59],
    F: [41, 48, 53, 57],
    E: [40, 47, 52, 56],
    Dm: [38, 50, 53, 57],
    C: [36, 48, 52, 55],
  };
  // One chord per bar (8 eighths), 8 bars per section.
  const PROG_A = ['Am', 'Am', 'G', 'G', 'F', 'F', 'E', 'E'];
  const PROG_B = ['Dm', 'Dm', 'Am', 'Am', 'C', 'G', 'E', 'E'];
  // Guitar-ish picking over a bar: index into the chord voicing.
  const PICK = [0, 2, 1, 3, 2, 1, 3, 2];
  // Lead lines: [eighth within the section, midi, length in eighths].
  const LEAD_A = [
    [2, 69, 2], [4, 72, 2], [6, 76, 4], [12, 74, 2], [14, 72, 2],
    [16, 71, 6], [24, 67, 2], [26, 69, 2], [28, 71, 4],
    [34, 72, 2], [36, 69, 2], [38, 65, 6], [46, 67, 2],
    [48, 68, 4], [52, 71, 2], [54, 74, 2], [56, 76, 8],
  ];
  const LEAD_B = [
    [2, 74, 2], [4, 77, 4], [8, 76, 2], [10, 74, 2], [12, 72, 4],
    [16, 76, 4], [20, 72, 2], [22, 69, 2], [24, 72, 6],
    [32, 67, 2], [34, 72, 2], [36, 76, 4],
    [40, 74, 2], [42, 71, 2], [44, 67, 4],
    [48, 68, 2], [50, 71, 2], [52, 76, 4], [56, 71, 4], [60, 68, 4],
  ];
  // The loop: picking alone, then the tune, the bridge, then picking again.
  const SECTIONS = [
    { prog: PROG_A, lead: null, drums: false },
    { prog: PROG_A, lead: LEAD_A, drums: true },
    { prog: PROG_B, lead: LEAD_B, drums: true },
    { prog: PROG_A, lead: null, drums: true },
  ];
  const SECTION_STEPS = 64;
  const LOOP_STEPS = SECTION_STEPS * SECTIONS.length;

  function Sound(opts) {
    const o = opts || {};
    const w = o.window || (typeof window !== 'undefined' ? window : null);
    this.AC = w && (w.AudioContext || w.webkitAudioContext);
    this.ctx = null;
    this.musicLevel = 3;
    this.effectsLevel = 4;
    this.step = 0;
    this.nextTime = 0;
    this.timer = null;
    this.duckUntil = 0;
  }

  Sound.prototype.available = function () { return !!this.AC; };
  Sound.prototype.running = function () { return !!this.ctx && this.ctx.state === 'running'; };

  // Call from any user input. Creates the context the first time, resumes it if the browser held it.
  Sound.prototype.unlock = function () {
    try { this.start(); } catch (e) { this.AC = null; this.ctx = null; clearInterval(this.timer); this.timer = null; }
  };

  Sound.prototype.start = function () {
    if (!this.AC) return;
    if (!this.ctx) {
      try { this.ctx = new this.AC(); } catch (e) { this.AC = null; return; }
      const c = this.ctx;
      this.out = c.createDynamicsCompressor();
      this.out.threshold.value = -14;
      this.out.ratio.value = 3;
      this.out.connect(c.destination);
      this.musicBus = c.createGain();
      this.effectsBus = c.createGain();
      this.musicBus.connect(this.out);
      this.effectsBus.connect(this.out);
      // A soft echo for the tune: a wide, open-air feel.
      this.echo = c.createDelay(1);
      this.echo.delayTime.value = EIGHTH * 3;
      const fb = c.createGain();
      fb.gain.value = 0.28;
      this.echoOut = c.createGain();
      this.echoOut.gain.value = 0.22;
      this.echo.connect(fb);
      fb.connect(this.echo);
      this.echo.connect(this.echoOut);
      this.echoOut.connect(this.musicBus);
      this.applyLevels();
    }
    if (this.ctx.state === 'suspended' && this.ctx.resume) {
      try { const p = this.ctx.resume(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* try again next input */ }
    }
    if (!this.timer) {
      this.nextTime = this.ctx.currentTime + 0.15;
      this.timer = setInterval(() => this.schedule(), 50);
    }
  };

  Sound.prototype.setLevels = function (music, effects) {
    const m = Math.max(0, Math.min(MAX_LEVEL, music | 0));
    const e = Math.max(0, Math.min(MAX_LEVEL, effects | 0));
    if (m === this.musicLevel && e === this.effectsLevel) return;
    this.musicLevel = m;
    this.effectsLevel = e;
    this.applyLevels();
  };

  Sound.prototype.musicGain = function () { return 0.55 * Math.pow(this.musicLevel / MAX_LEVEL, 1.5); };
  Sound.prototype.effectsGain = function () { return 0.7 * Math.pow(this.effectsLevel / MAX_LEVEL, 1.5); };

  Sound.prototype.applyLevels = function () {
    if (!this.ctx || !this.musicBus) return;
    const t = this.ctx.currentTime;
    const ducked = t < this.duckUntil ? 0.3 : 1;
    this.musicBus.gain.setTargetAtTime(this.musicGain() * ducked, t, 0.08);
    this.effectsBus.gain.setTargetAtTime(this.effectsGain(), t, 0.03);
  };

  // Turn the music down for a moment (the end-of-game fanfare).
  Sound.prototype.duck = function (seconds) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.duckUntil = t + seconds;
    this.musicBus.gain.setTargetAtTime(this.musicGain() * 0.3, t, 0.08);
    this.musicBus.gain.setTargetAtTime(this.musicGain(), t + seconds, 0.6);
  };

  // ---------- music ----------

  Sound.prototype.schedule = function () {
    try { this.scheduleNotes(); } catch (e) { /* a missed note must never break the game */ }
  };

  Sound.prototype.scheduleNotes = function () {
    const c = this.ctx;
    if (!c || c.state !== 'running' || !this.musicBus) return;
    // After the tab slept, start again from now instead of firing a backlog of notes.
    if (this.nextTime < c.currentTime - 0.2) this.nextTime = c.currentTime + 0.05;
    const ahead = c.currentTime + 0.3;
    while (this.nextTime < ahead) {
      if (this.musicLevel > 0) this.playStep(this.step, this.nextTime);
      this.step = (this.step + 1) % LOOP_STEPS;
      this.nextTime += EIGHTH;
    }
  };

  Sound.prototype.playStep = function (step, t) {
    const sec = SECTIONS[Math.floor(step / SECTION_STEPS)];
    const local = step % SECTION_STEPS;
    const bar = Math.floor(local / 8);
    const beat = local % 8;
    const chord = CH[sec.prog[bar]];
    // Long, soft chord bed at the start of each chord.
    if (beat === 0 && (bar === 0 || sec.prog[bar] !== sec.prog[bar - 1])) {
      const bars = sec.prog[bar + 1] === sec.prog[bar] ? 2 : 1;
      this.pad(chord.slice(1), t, bars * 8 * EIGHTH);
    }
    const idx = PICK[beat];
    if (idx === 0) this.pluck(hz(chord[0]), t, 0.9, 0.24);
    else this.pluck(hz(chord[idx]), t, 0.55, beat % 2 ? 0.08 : 0.11);
    if (beat === 5) this.pluck(hz(chord[0] + 7), t, 0.45, 0.1);
    if (sec.drums) {
      this.shaker(t, beat % 2 ? 0.05 : 0.025);
      if (beat === 0 || beat === 3) this.tom(t, beat === 0 ? 0.32 : 0.18);
    }
    if (sec.lead) {
      sec.lead.forEach(([s, n, len]) => { if (s === local) this.flute(hz(n), t, len * EIGHTH * 0.92); });
    }
  };

  Sound.prototype.pluck = function (freq, t, dur, vol) {
    const c = this.ctx;
    const o = c.createOscillator();
    const o2 = c.createOscillator();
    const f = c.createBiquadFilter();
    const g = c.createGain();
    o.type = 'sawtooth';
    o2.type = 'triangle';
    o.frequency.value = freq;
    o2.frequency.value = freq;
    o2.detune.value = 6;
    f.type = 'lowpass';
    f.Q.value = 2;
    f.frequency.setValueAtTime(Math.min(8000, freq * 9), t);
    f.frequency.exponentialRampToValueAtTime(Math.max(200, freq * 1.5), t + dur * 0.6);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.connect(f); o2.connect(f); f.connect(g); g.connect(this.musicBus);
    o.start(t); o2.start(t);
    o.stop(t + dur + 0.05); o2.stop(t + dur + 0.05);
  };

  Sound.prototype.pad = function (notes, t, dur) {
    const c = this.ctx;
    const g = c.createGain();
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 900;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.05, t + 0.8);
    g.gain.setValueAtTime(0.05, t + dur - 0.6);
    g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.3);
    notes.forEach((n, i) => {
      const o = c.createOscillator();
      o.type = 'triangle';
      o.frequency.value = hz(n);
      o.detune.value = (i - 1) * 7;
      o.connect(f);
      o.start(t);
      o.stop(t + dur + 0.4);
    });
    f.connect(g); g.connect(this.musicBus);
  };

  Sound.prototype.flute = function (freq, t, dur) {
    const c = this.ctx;
    const o = c.createOscillator();
    const o2 = c.createOscillator();
    const vib = c.createOscillator();
    const vibAmt = c.createGain();
    const g = c.createGain();
    o.type = 'sine';
    o2.type = 'triangle';
    o.frequency.value = freq;
    o2.frequency.value = freq * 2;
    vib.frequency.value = 5.2;
    vibAmt.gain.setValueAtTime(0, t);
    vibAmt.gain.linearRampToValueAtTime(Math.min(14, dur * 18), t + Math.min(0.5, dur));
    vib.connect(vibAmt); vibAmt.connect(o.detune); vibAmt.connect(o2.detune);
    const g2 = c.createGain();
    g2.gain.value = 0.18;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.11, t + 0.06);
    g.gain.setValueAtTime(0.09, t + Math.max(0.07, dur - 0.08));
    g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.12);
    o.connect(g); o2.connect(g2); g2.connect(g);
    g.connect(this.musicBus); g.connect(this.echo);
    [o, o2, vib].forEach((x) => { x.start(t); x.stop(t + dur + 0.2); });
    // A breath at the start of the note.
    this.noise(this.musicBus, t, 0.07, 'bandpass', freq * 2, 0.025);
  };

  Sound.prototype.shaker = function (t, vol) { this.noise(this.musicBus, t, 0.05, 'highpass', 6000, vol); };

  Sound.prototype.tom = function (t, vol) {
    const c = this.ctx;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(130, t);
    o.frequency.exponentialRampToValueAtTime(70, t + 0.25);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    o.connect(g); g.connect(this.musicBus);
    o.start(t); o.stop(t + 0.4);
  };

  Sound.prototype.noise = function (bus, t, dur, type, freq, vol) {
    const c = this.ctx;
    if (!this.noiseBuf) {
      const n = Math.floor(c.sampleRate * 1);
      this.noiseBuf = c.createBuffer(1, n, c.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    }
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    src.connect(f); f.connect(g); g.connect(bus);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  };

  // ---------- effects ----------

  // Effects queued in the same frame are spread out a little (see play()).
  Sound.prototype.now = function () { return this.ctx.currentTime + (this.at || 0); };

  // A pitched blip on the effects bus.
  Sound.prototype.blip = function (freq, to, dur, type, vol, delay) {
    const c = this.ctx;
    const t = this.now() + (delay || 0);
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.connect(g); g.connect(this.effectsBus);
    o.start(t); o.stop(t + dur + 0.03);
  };

  Sound.prototype.bell = function (freq, vol, delay, dur) {
    const d = dur || 0.9;
    this.blip(freq, 0, d, 'sine', vol, delay);
    this.blip(freq * 2.01, 0, d * 0.5, 'sine', vol * 0.35, delay);
    this.blip(freq * 3.02, 0, d * 0.25, 'sine', vol * 0.15, delay);
  };

  const EFFECTS = {
    menu(s) { s.blip(880, 0, 0.05, 'triangle', 0.22); },
    select(s) { s.blip(660, 990, 0.09, 'triangle', 0.28); s.blip(1320, 0, 0.08, 'sine', 0.12, 0.06); },
    back(s) { s.blip(620, 380, 0.1, 'triangle', 0.26); },
    type(s) { s.blip(1500, 0, 0.03, 'square', 0.07); s.noise(s.effectsBus, s.now(), 0.02, 'highpass', 3000, 0.1); },
    move(s) { s.blip(1250, 0, 0.03, 'sine', 0.11); },
    rotate(s) {
      s.noise(s.effectsBus, s.now(), 0.07, 'bandpass', 1800, 0.22);
      s.blip(520, 760, 0.06, 'triangle', 0.16);
    },
    jump(s) { s.blip(400, 1200, 0.12, 'sine', 0.12); s.noise(s.effectsBus, s.now(), 0.1, 'bandpass', 2500, 0.06); },
    zoom(s, arg) { s.blip(arg > 0 ? 500 : 700, arg > 0 ? 700 : 500, 0.08, 'sine', 0.12); },
    place(s) {
      // A wooden tile set down on the table.
      s.blip(210, 95, 0.14, 'triangle', 0.42);
      s.blip(420, 300, 0.05, 'square', 0.05);
      s.noise(s.effectsBus, s.now(), 0.06, 'lowpass', 1200, 0.25);
    },
    bad(s) { s.blip(150, 0, 0.12, 'square', 0.15); s.blip(118, 0, 0.16, 'square', 0.15, 0.11); },
    scout(s) { s.blip(392, 0, 0.18, 'triangle', 0.22); s.blip(587, 0, 0.3, 'triangle', 0.22, 0.09); },
    noscout(s) { s.blip(440, 330, 0.12, 'triangle', 0.22); },
    takeback(s) { s.blip(300, 520, 0.12, 'triangle', 0.26); },
    score(s, points) {
      // Rising notes: more for bigger scores.
      const scale = [72, 76, 79, 84, 88, 91, 96];
      const n = Math.max(2, Math.min(scale.length, 2 + Math.floor((points || 1) / 3)));
      for (let i = 0; i < n; i++) s.bell(hz(scale[i]), 0.16, i * 0.075, 0.5);
    },
    turn(s) { s.bell(hz(81), 0.15, 0, 0.7); s.bell(hz(76), 0.12, 0.12, 0.8); },
    help(s) { s.blip(500, 800, 0.08, 'sine', 0.18); },
    connect(s) { s.blip(523, 0, 0.08, 'sine', 0.18); s.blip(784, 0, 0.12, 'sine', 0.18, 0.08); },
    over(s) {
      s.duck(4);
      const notes = [69, 73, 76, 81];
      notes.forEach((n, i) => s.bell(hz(n), 0.2, i * 0.16, 0.6));
      [69, 73, 76, 81].forEach((n) => s.bell(hz(n), 0.1, 0.7, 2.2));
      s.tomFx(0.7);
    },
  };

  Sound.prototype.tomFx = function (delay) {
    const c = this.ctx;
    const t = this.now() + delay;
    const o = c.createOscillator();
    const g = c.createGain();
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(55, t + 0.5);
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
    o.connect(g); g.connect(this.effectsBus);
    o.start(t); o.stop(t + 0.8);
  };

  Sound.prototype.play = function (name, arg, delay) {
    if (!this.running() || this.effectsLevel === 0 || !EFFECTS[name]) return;
    this.at = delay || 0;
    try { EFFECTS[name](this, arg); } catch (e) { /* a sound must never break the game */ }
    this.at = 0;
  };

  return {
    create: (opts) => new Sound(opts),
    MAX_LEVEL,
    EFFECTS: Object.keys(EFFECTS),
    LOOP_SECONDS: LOOP_STEPS * EIGHTH,
  };
});
