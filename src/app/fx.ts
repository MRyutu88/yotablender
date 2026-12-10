// Game-style sound effects, synthesized with Web Audio (no audio files, so they work offline).
// Short square-wave blips in the spirit of 8/16-bit menus. `play` is safe to call anywhere: it
// does nothing until sound is enabled and the first touch has unlocked audio.

export type Sfx =
  | 'tap' // any button
  | 'mode' // mode switch
  | 'open' // a wheel opens
  | 'close' // a wheel closes without running anything
  | 'hover' // the finger slides onto another slice
  | 'category' // a category opens its tools
  | 'run' // a tool or action runs
  | 'cut' // Cut / Loop Cut
  | 'delete'
  | 'undo'
  | 'redo'
  | 'error';

type Note = [freq: number, at: number, len: number, wave?: OscillatorType, gain?: number, slideTo?: number];

const SOUNDS: Record<Exclude<Sfx, 'cut' | 'delete'>, Note[]> = {
  tap: [[880, 0, 0.03, 'square', 0.035]],
  mode: [
    [523, 0, 0.045],
    [784, 0.045, 0.045],
    [1047, 0.09, 0.06],
  ],
  open: [
    [220, 0, 0.05],
    [440, 0.05, 0.06],
  ],
  close: [
    [440, 0, 0.05],
    [220, 0.05, 0.06],
  ],
  hover: [[1320, 0, 0.02, 'square', 0.025]],
  category: [
    [660, 0, 0.045],
    [990, 0.045, 0.06],
  ],
  run: [
    [523, 0, 0.04],
    [659, 0.04, 0.04],
    [784, 0.08, 0.04],
    [1047, 0.12, 0.07],
  ],
  undo: [
    [880, 0, 0.04, 'triangle', 0.08],
    [660, 0.04, 0.04, 'triangle', 0.08],
    [440, 0.08, 0.06, 'triangle', 0.08],
  ],
  redo: [
    [440, 0, 0.04, 'triangle', 0.08],
    [660, 0.04, 0.04, 'triangle', 0.08],
    [880, 0.08, 0.06, 'triangle', 0.08],
  ],
  error: [
    [196, 0, 0.08, 'square', 0.06],
    [147, 0.09, 0.12, 'square', 0.06],
  ],
};

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let enabled = true;
let noise: AudioBuffer | null = null;

function audio(): AudioContext | null {
  if (!enabled) return null;
  try {
    if (!ctx) {
      const A = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!A) return null;
      ctx = new A({ latencyHint: 'interactive' });
      master = ctx.createGain();
      master.gain.value = 0.9;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function tone(ac: AudioContext, [freq, at, len, wave = 'square', gain = 0.06, slideTo]: Note): void {
  const t = ac.currentTime + at;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = wave;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + len);
  // Square on/off with a tiny ramp: crisp like a chip, without clicks.
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.004);
  g.gain.setValueAtTime(gain, t + len * 0.85);
  g.gain.linearRampToValueAtTime(0, t + len);
  o.connect(g).connect(master!);
  o.start(t);
  o.stop(t + len + 0.01);
}

/** A burst of filtered noise: the "swish" of a blade or a crumble. */
function hiss(ac: AudioContext, at: number, len: number, from: number, to: number, gain: number): void {
  if (!noise) {
    noise = ac.createBuffer(1, Math.ceil(ac.sampleRate * 0.4), ac.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = ac.currentTime + at;
  const src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
  src.buffer = noise;
  f.type = 'bandpass';
  f.Q.value = 1.2;
  f.frequency.setValueAtTime(from, t);
  f.frequency.exponentialRampToValueAtTime(to, t + len);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  src.connect(f).connect(g).connect(master!);
  src.start(t);
  src.stop(t + len + 0.01);
}

export function play(name: Sfx): void {
  const ac = audio();
  if (!ac) return;
  try {
    if (name === 'cut') {
      hiss(ac, 0, 0.14, 1800, 7000, 0.18);
      tone(ac, [1568, 0.06, 0.05, 'square', 0.05]);
      tone(ac, [2093, 0.11, 0.07, 'square', 0.05]);
    } else if (name === 'delete') {
      hiss(ac, 0, 0.22, 2400, 300, 0.2);
      tone(ac, [330, 0, 0.16, 'square', 0.05, 110]);
    } else {
      for (const n of SOUNDS[name]) tone(ac, n);
    }
  } catch {
    /* audio is a nicety: never let it break an action */
  }
}

export function setSoundEnabled(on: boolean): void {
  enabled = on;
  if (!on && ctx?.state === 'running') void ctx.suspend();
}

/** Browsers only start audio from a user gesture: unlock on the first touch. */
export function installAudioUnlock(): void {
  const unlock = () => {
    if (audio()) window.removeEventListener('pointerdown', unlock, true);
  };
  window.addEventListener('pointerdown', unlock, true);
}
