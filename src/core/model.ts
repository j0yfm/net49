/**
 * Shared data model for the 49-unit network.
 * Everything here is plain data (typed arrays + small objects) so it can be
 * posted to the AudioWorklet, saved as JSON and tested in Node.
 */

export const N = 49;
export const NN = N * N; // 2,401 directed connections, self-connections included

/* ---------- processing modes (mathematical operations, not sounds) ---------- */
export const MODES = [
  'nonlinear amp',
  'soft saturation',
  'hard saturation',
  'wave fold',
  'rectify',
  'multiply',
  'integrate',
  'differentiate',
  'slew limit',
  'variable delay',
  'filter (SVF)',
  'dynamic gain',
  'signal-dep. amp',
  'cross-modulate',
  'asymmetric',
  'nonlinear feedback',
] as const;
export const MODE_COUNT = MODES.length;

/* ---------- unit parameter layout ---------- */
export const U = {
  mode: 0,
  inGain: 1, // 0..4
  outGain: 2, // 0..4
  bias: 3, // -1..1
  nonlin: 4, // 0..1  -> drive 1..40
  feedback: 5, // -1..1 internal self-feedback (one-sample)
  intensity: 6, // 0..1  mode-specific amount
  time: 7, // 0..1  temporal response (20 kHz .. 20 Hz, or delay length)
  atten: 8, // 0..1
  excite: 9, // 0..1  per-unit internal excitation weight
  outLevel: 10, // 0..1 send to master output
  pan: 11, // -1..1
  extRoute: 12, // 0..1 how much external (physical) input this unit receives
} as const;
export const UF = 13;
export type UnitKey = keyof typeof U;

export interface Range {
  min: number;
  max: number;
  step?: number;
  label: string;
  integer?: boolean;
}

export const UNIT_RANGES: Record<UnitKey, Range> = {
  mode: { min: 0, max: MODE_COUNT - 1, step: 1, integer: true, label: 'processing mode' },
  inGain: { min: 0, max: 4, label: 'input gain' },
  outGain: { min: 0, max: 4, label: 'output gain' },
  bias: { min: -1, max: 1, label: 'bias' },
  nonlin: { min: 0, max: 1, label: 'nonlinearity' },
  feedback: { min: -1, max: 1, label: 'feedback amount' },
  intensity: { min: 0, max: 1, label: 'processing intensity' },
  time: { min: 0, max: 1, label: 'temporal response' },
  atten: { min: 0, max: 1, label: 'attenuation' },
  excite: { min: 0, max: 1, label: 'excitation weight' },
  outLevel: { min: 0, max: 1, label: 'output send' },
  pan: { min: -1, max: 1, label: 'pan' },
  extRoute: { min: 0, max: 1, label: 'external input route' },
};

export const UNIT_DEFAULT: Record<UnitKey, number> = {
  mode: 1,
  inGain: 1,
  outGain: 1,
  bias: 0,
  nonlin: 0.3,
  feedback: 0,
  intensity: 0.5,
  time: 0.5,
  atten: 1,
  excite: 1,
  outLevel: 0.5,
  pan: 0,
  extRoute: 0,
};

/* ---------- connection parameter layout ---------- */
export const C = {
  active: 0, // 0 / 1
  strength: 1, // 0..1 (scaled by global max connection gain)
  polarity: 2, // +1 / -1
  atten: 3, // 0..1
  delay: 4, // 0..1  -> 1 sample .. 80 ms
  filter: 5, // 0..1  0 = no filtering, 1 = heavy low-pass
  mod: 6, // -1..1 modulation depth (feeds destination modulation bus)
} as const;
export const CF = 7;
export type ConnKey = keyof typeof C;

export const CONN_RANGES: Record<ConnKey, Range> = {
  active: { min: 0, max: 1, step: 1, integer: true, label: 'active' },
  strength: { min: 0, max: 1, label: 'strength' },
  polarity: { min: -1, max: 1, step: 2, integer: true, label: 'polarity' },
  atten: { min: 0, max: 1, label: 'attenuation' },
  delay: { min: 0, max: 1, label: 'delay' },
  filter: { min: 0, max: 1, label: 'filter' },
  mod: { min: -1, max: 1, label: 'modulation depth' },
};

export const CONN_DEFAULT: Record<ConnKey, number> = {
  active: 0,
  strength: 0.5,
  polarity: 1,
  atten: 1,
  delay: 0,
  filter: 0,
  mod: 0,
};

export const MAX_CONN_DELAY_S = 0.08;
export const MAX_UNIT_DELAY_S = 0.33;

export const cidx = (src: number, dst: number) => src * N + dst;
export const csrc = (idx: number) => (idx / N) | 0;
export const cdst = (idx: number) => idx % N;

/* ---------- global / excitation / safety settings ---------- */
export interface GlobalSettings {
  masterGain: number; // 0..1 (linear) — never changed automatically
  mute: boolean;
  limiterCeiling: number; // linear, e.g. 0.5 (-6 dBFS)
  maxConnGain: number; // hard cap on |strength*atten| after scaling
  maxActive: number; // cap on simultaneously processed connections
  unitCeiling: number; // soft ceiling of every unit output
  smoothingMs: number; // parameter / topology smoothing time
}

export interface ExcitationSettings {
  noiseDb: number; // -160 .. -20 dBFS, continuous low-level noise
  noiseOn: boolean;
  perturbRate: number; // events / second
  perturbAmp: number; // linear
  impulseAmp: number; // for manual / initial impulses
  initialImpulse: boolean;
}

export interface IOSettings {
  inputEnabled: boolean;
  inputGain: number; // 0..2
  monitor: number; // 0..1 direct input monitoring (through limiter)
  physicalFeedback: boolean; // armed only by explicit user action
  feedbackGain: number; // 0..1 loop coefficient when armed
  protectDb: number; // input level above which protection ducks the input
  inputDeviceId: string;
  outputDeviceId: string;
}

export const DEFAULT_GLOBAL: GlobalSettings = {
  masterGain: 0.12,
  mute: false,
  limiterCeiling: 0.5,
  maxConnGain: 1.5,
  maxActive: 600,
  unitCeiling: 2,
  smoothingMs: 30,
};

export const DEFAULT_EXCITATION: ExcitationSettings = {
  noiseDb: -90,
  noiseOn: true,
  perturbRate: 0.2,
  perturbAmp: 0.05,
  impulseAmp: 0.3,
  initialImpulse: true,
};

export const DEFAULT_IO: IOSettings = {
  inputEnabled: false,
  inputGain: 0.5,
  monitor: 0,
  physicalFeedback: false,
  feedbackGain: 0.05,
  protectDb: -12,
  inputDeviceId: '',
  outputDeviceId: '',
};

/* ---------- worklet message protocol ---------- */
export type ToWorklet =
  | { t: 'units'; data: Float32Array }
  | { t: 'unit'; i: number; data: Float32Array }
  | { t: 'matrix'; data: Float32Array }
  | { t: 'conns'; idx: Int32Array; data: Float32Array }
  | { t: 'global'; g: GlobalSettings }
  | { t: 'excite'; e: ExcitationSettings }
  | { t: 'io'; inputGain: number; monitor: number; physicalFeedback: boolean; feedbackGain: number; protectDb: number; inputEnabled: boolean }
  | { t: 'impulse'; unit: number; amp: number } // unit -1 = all
  | { t: 'reset' }
  | { t: 'panic'; on: boolean }
  | { t: 'probe'; unit: number }
  | { t: 'seed'; seed: number };

export interface MeterFrame {
  t: 'meter';
  levels: Float32Array; // RMS per unit
  peaks: Float32Array; // peak |y| per unit
  sat: Uint8Array; // unit hit its safety ceiling
  outPeak: number;
  outRms: number;
  gr: number; // limiter gain reduction (linear 0..1, 1 = none)
  clips: number; // pre-limiter overs since last frame
  inRms: number;
  protect: number; // protection gain 0..1
  active: number; // connections processed
  capped: number; // connections suppressed by caps/degradation
  load: number; // estimated DSP load (0..1), -1 unknown
  nanResets: number;
  scope: Float32Array; // probe unit waveform
  probe: number;
  sr: number;
}
