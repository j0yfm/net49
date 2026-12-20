/**
 * Network — the main-thread model of the instrument: 49 units, the full
 * 2,401-entry connection matrix and every configuration block.
 * The audio engine subscribes to change events and mirrors them to the worklet.
 */
import {
  N, NN, UF, CF, U, C, UNIT_DEFAULT, CONN_DEFAULT, UNIT_RANGES, CONN_RANGES,
  DEFAULT_GLOBAL, DEFAULT_EXCITATION, DEFAULT_IO, cidx,
  type UnitKey, type ConnKey, type GlobalSettings, type ExcitationSettings, type IOSettings,
} from './model';

export interface EvolutionSettings {
  enabled: boolean;
  rule: 'stochastic' | 'hebbian' | 'homeostatic';
  speed: number; // steps per second (0.05 .. 20)
  maxChange: number; // max operations per step (1 .. 64)
  maxDensity: number; // 0..1 fraction of 2,401
  maxStrength: number; // 0..1
  minPersistence: number; // seconds a connection must exist before it can be removed
  randomness: number; // 0..1
  paramDrift: number; // 0..1 amount of unit-parameter drift
  learningRate: number; // 0..1 (hebbian / homeostatic)
  targetLevel: number; // homeostatic target RMS per unit
}

export const DEFAULT_EVOLUTION: EvolutionSettings = {
  enabled: false,
  rule: 'stochastic',
  speed: 1,
  maxChange: 4,
  maxDensity: 0.12,
  maxStrength: 0.8,
  minPersistence: 5,
  randomness: 0.5,
  paramDrift: 0.1,
  learningRate: 0.2,
  targetLevel: 0.1,
};

export type Distribution = 'uniform' | 'local' | 'clustered' | 'scale-free' | 'ring';

export interface RandomizerSettings {
  density: number; // 0..1 (used when count = 0)
  count: number; // explicit number of active connections (0 = use density)
  avgStrength: number;
  maxStrength: number;
  positive: number; // 0..1 probability of positive polarity
  selfProb: number;
  reciprocalProb: number;
  distribution: Distribution;
  intensity: number; // 0..1 how much of the existing topology is replaced
  delayProb: number;
  filterProb: number;
  modProb: number;
  unitParams: boolean; // also randomise unit modes/parameters
  seed: number; // 0 = random
}

export const DEFAULT_RANDOMIZER: RandomizerSettings = {
  density: 0.06,
  count: 0,
  avgStrength: 0.35,
  maxStrength: 0.8,
  positive: 0.6,
  selfProb: 0.05,
  reciprocalProb: 0.15,
  distribution: 'uniform',
  intensity: 1,
  delayProb: 0.3,
  filterProb: 0.2,
  modProb: 0.15,
  unitParams: false,
  seed: 0,
};

export interface MidiMapping {
  id: string;
  paramId: string;
  device: string; // input name, or '*' for any
  channel: number; // 0..15, -1 = any
  type: 'cc' | 'note';
  number: number;
  min: number; // 0..1 of param range
  max: number;
  invert: boolean;
  mode: 'absolute' | 'relative' | 'toggle' | 'momentary';
}

export type SlotKind = 'knob' | 'button' | 'fader';
export interface ControlLayout {
  name: string;
  columns: number;
  /** column-major: per column 3 knobs, 2 buttons, 1 fader; then one master fader */
  slots: (string | null)[];
  master: string | null;
}
export const SLOTS_PER_COLUMN = 6;
export const slotKind = (k: number): SlotKind => (k < 3 ? 'knob' : k < 5 ? 'button' : 'fader');

type Ev =
  | { k: 'unit'; i: number }
  | { k: 'units' }
  | { k: 'conns'; idx: number[] }
  | { k: 'matrix' }
  | { k: 'global' } | { k: 'excite' } | { k: 'io' } | { k: 'evo' } | { k: 'rand' }
  | { k: 'midi' } | { k: 'layouts' } | { k: 'selection' } | { k: 'all' };

export class Network {
  readonly units = new Float32Array(N * UF);
  readonly matrix = new Float32Array(NN * CF);
  global: GlobalSettings = { ...DEFAULT_GLOBAL };
  excitation: ExcitationSettings = { ...DEFAULT_EXCITATION };
  io: IOSettings = { ...DEFAULT_IO };
  evolution: EvolutionSettings = { ...DEFAULT_EVOLUTION };
  randomizer: RandomizerSettings = { ...DEFAULT_RANDOMIZER };
  midi: MidiMapping[] = [];
  layouts: ControlLayout[] = [];
  activeLayout = 0;
  name = 'untitled';

  selUnit = 0;
  selConn = -1; // matrix index

  private listeners = new Set<(e: Ev) => void>();

  constructor() {
    this.clearUnits();
    this.clearMatrix(false);
  }

  get unitCount() { return N; } // fixed — the network never creates or removes units

  on(fn: (e: Ev) => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(e: Ev) { for (const fn of this.listeners) fn(e); }

  /* ------------------------------------------------------------ units */
  clearUnits() {
    for (let i = 0; i < N; i++) for (const k of Object.keys(U) as UnitKey[]) this.units[i * UF + U[k]] = UNIT_DEFAULT[k];
    this.emit({ k: 'units' });
  }
  getUnit(i: number, key: UnitKey) { return this.units[i * UF + U[key]]; }
  setUnit(i: number, key: UnitKey, v: number, silent = false) {
    if (i < 0 || i >= N || !Number.isFinite(v)) return;
    const r = UNIT_RANGES[key];
    let x = Math.min(r.max, Math.max(r.min, v));
    if (r.integer) x = Math.round(x);
    this.units[i * UF + U[key]] = x;
    if (!silent) this.emit({ k: 'unit', i });
  }

  /* ------------------------------------------------------- connections */
  clearMatrix(emit = true) {
    for (let i = 0; i < NN; i++) for (const k of Object.keys(C) as ConnKey[]) this.matrix[i * CF + C[k]] = CONN_DEFAULT[k];
    if (emit) this.emit({ k: 'matrix' });
  }
  getConn(src: number, dst: number, key: ConnKey) { return this.matrix[cidx(src, dst) * CF + C[key]]; }
  getConnI(idx: number, key: ConnKey) { return this.matrix[idx * CF + C[key]]; }
  setConn(src: number, dst: number, key: ConnKey, v: number, silent = false) {
    if (src < 0 || src >= N || dst < 0 || dst >= N) return;
    this.setConnI(cidx(src, dst), key, v, silent);
  }
  setConnI(idx: number, key: ConnKey, v: number, silent = false) {
    if (idx < 0 || idx >= NN || !Number.isFinite(v)) return;
    const r = CONN_RANGES[key];
    let x = Math.min(r.max, Math.max(r.min, v));
    if (key === 'polarity') x = x < 0 ? -1 : 1;
    else if (key === 'active') x = x >= 0.5 ? 1 : 0;
    this.matrix[idx * CF + C[key]] = x;
    if (!silent) this.emit({ k: 'conns', idx: [idx] });
  }
  isActive(idx: number) { return this.matrix[idx * CF + C.active] >= 0.5; }
  activeCount() { let n = 0; for (let i = 0; i < NN; i++) if (this.isActive(i)) n++; return n; }
  /** signed effective gain (before the engine's global max-gain scaling) */
  connGain(idx: number) {
    const o = idx * CF;
    return this.matrix[o + C.polarity] * this.matrix[o + C.strength] * this.matrix[o + C.atten];
  }

  /* ---------------------------------------------------------- settings */
  setGlobal(p: Partial<GlobalSettings>) { this.global = { ...this.global, ...p }; this.emit({ k: 'global' }); }
  setExcitation(p: Partial<ExcitationSettings>) { this.excitation = { ...this.excitation, ...p }; this.emit({ k: 'excite' }); }
  setIO(p: Partial<IOSettings>) { this.io = { ...this.io, ...p }; this.emit({ k: 'io' }); }
  setEvolution(p: Partial<EvolutionSettings>) { this.evolution = { ...this.evolution, ...p }; this.emit({ k: 'evo' }); }
  setRandomizer(p: Partial<RandomizerSettings>) { this.randomizer = { ...this.randomizer, ...p }; this.emit({ k: 'rand' }); }

  select(unit: number | null, conn?: number) {
    if (unit !== null && unit >= 0 && unit < N) this.selUnit = unit;
    if (conn !== undefined) this.selConn = conn;
    this.emit({ k: 'selection' });
  }
}
