/**
 * Parameter registry: every exposed variable has a string id so it can be
 * placed on the virtual control bank, MIDI-mapped and saved.
 *
 *   u.<unit>.<key>          unit parameter            (u.12.nonlin)
 *   su.<key>                parameter of the SELECTED unit
 *   c.<src>.<dst>.<key>     connection parameter      (c.3.17.strength)
 *   sc.<key>                parameter of the SELECTED connection
 *   g.<key>                 global / safety           (g.masterGain)
 *   x.<key>                 excitation                (x.noiseDb)
 *   io.<key>                audio I/O                 (io.inputGain)
 *   e.<key>                 evolution                 (e.speed)
 *   r.<key>                 randomiser                (r.density)
 *   a.<name>                momentary action          (a.impulse)
 */
import { N, U, C, UNIT_RANGES, CONN_RANGES, MODES, cidx, csrc, cdst, type UnitKey, type ConnKey } from './model';
import type { Network } from './network';

export interface ParamDef {
  id: string;
  label: string;
  short: string;
  min: number;
  max: number;
  integer?: boolean;
  toggle?: boolean;
  action?: boolean;
  get(): number;
  set(v: number): void;
  format(v: number): string;
}

type Num = { label: string; min: number; max: number; integer?: boolean; toggle?: boolean; fmt?: (v: number) => string };

export const GLOBAL_PARAMS: Record<string, Num> = {
  masterGain: { label: 'master output gain', min: 0, max: 1, fmt: (v) => db(v) },
  mute: { label: 'output mute', min: 0, max: 1, toggle: true },
  limiterCeiling: { label: 'limiter ceiling', min: 0.05, max: 0.95, fmt: (v) => db(v) },
  maxConnGain: { label: 'max connection gain', min: 0, max: 4 },
  maxActive: { label: 'max active connections', min: 16, max: 2401, integer: true },
  unitCeiling: { label: 'unit ceiling', min: 0.25, max: 8 },
  smoothingMs: { label: 'smoothing (ms)', min: 2, max: 500 },
};
export const EXCITE_PARAMS: Record<string, Num> = {
  noiseDb: { label: 'noise level (dBFS)', min: -160, max: -20, fmt: (v) => `${v.toFixed(0)} dB` },
  noiseOn: { label: 'noise on', min: 0, max: 1, toggle: true },
  perturbRate: { label: 'perturbation rate /s', min: 0, max: 50 },
  perturbAmp: { label: 'perturbation amplitude', min: 0, max: 1 },
  impulseAmp: { label: 'impulse amplitude', min: 0, max: 1 },
  initialImpulse: { label: 'initial impulse', min: 0, max: 1, toggle: true },
};
export const IO_PARAMS: Record<string, Num> = {
  inputGain: { label: 'input gain', min: 0, max: 2 },
  monitor: { label: 'input monitoring', min: 0, max: 1 },
  feedbackGain: { label: 'physical feedback gain', min: 0, max: 1 },
  protectDb: { label: 'protection threshold', min: -60, max: 0, fmt: (v) => `${v.toFixed(0)} dB` },
};
export const EVO_PARAMS: Record<string, Num> = {
  enabled: { label: 'evolution on', min: 0, max: 1, toggle: true },
  speed: { label: 'evolution speed (steps/s)', min: 0.05, max: 20 },
  maxChange: { label: 'max change / step', min: 1, max: 64, integer: true },
  maxDensity: { label: 'max density', min: 0, max: 1 },
  maxStrength: { label: 'max strength', min: 0, max: 1 },
  minPersistence: { label: 'min persistence (s)', min: 0, max: 120 },
  randomness: { label: 'randomness', min: 0, max: 1 },
  paramDrift: { label: 'parameter drift', min: 0, max: 1 },
  learningRate: { label: 'learning rate', min: 0, max: 1 },
  targetLevel: { label: 'homeostatic target', min: 0.001, max: 0.5 },
};
export const RAND_PARAMS: Record<string, Num> = {
  density: { label: 'connection density', min: 0, max: 1 },
  count: { label: 'active connections (0=density)', min: 0, max: 2401, integer: true },
  avgStrength: { label: 'average strength', min: 0, max: 1 },
  maxStrength: { label: 'max strength', min: 0, max: 1 },
  positive: { label: 'positive polarity ratio', min: 0, max: 1 },
  selfProb: { label: 'self-feedback prob.', min: 0, max: 1 },
  reciprocalProb: { label: 'reciprocal prob.', min: 0, max: 1 },
  intensity: { label: 'randomisation intensity', min: 0, max: 1 },
  delayProb: { label: 'delay prob.', min: 0, max: 1 },
  filterProb: { label: 'filter prob.', min: 0, max: 1 },
  modProb: { label: 'modulation prob.', min: 0, max: 1 },
};

export function db(v: number) { return v <= 0 ? '−∞ dB' : `${(20 * Math.log10(v)).toFixed(1)} dB`; }
const fmtDefault = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(3));

export type Actions = Record<string, { label: string; run(): void }>;

export class ParamRegistry {
  private cache = new Map<string, ParamDef | null>();
  constructor(private net: Network, private actions: Actions) {}

  invalidate() { this.cache.clear(); }

  get(id: string): ParamDef | null {
    if (this.cache.has(id)) return this.cache.get(id)!;
    const d = this.build(id);
    this.cache.set(id, d);
    return d;
  }

  /** commonly useful ids for pickers */
  suggestions(): string[] {
    const out: string[] = [];
    for (const k of Object.keys(U)) out.push(`su.${k}`);
    for (const k of Object.keys(C)) out.push(`sc.${k}`);
    for (const k of Object.keys(GLOBAL_PARAMS)) out.push(`g.${k}`);
    for (const k of Object.keys(EXCITE_PARAMS)) out.push(`x.${k}`);
    for (const k of Object.keys(IO_PARAMS)) out.push(`io.${k}`);
    for (const k of Object.keys(EVO_PARAMS)) out.push(`e.${k}`);
    for (const k of Object.keys(RAND_PARAMS)) out.push(`r.${k}`);
    for (const k of Object.keys(this.actions)) out.push(`a.${k}`);
    for (let i = 0; i < N; i++) for (const k of Object.keys(U)) out.push(`u.${i}.${k}`);
    return out;
  }

  private build(id: string): ParamDef | null {
    const p = id.split('.');
    const net = this.net;
    const unitDef = (getU: () => number, key: UnitKey, prefix: string): ParamDef | null => {
      if (!(key in U)) return null;
      const r = UNIT_RANGES[key];
      return {
        id, min: r.min, max: r.max, integer: r.integer,
        label: `${prefix} ${r.label}`, short: `${prefix} ${key}`,
        get: () => net.getUnit(getU(), key),
        set: (v) => net.setUnit(getU(), key, v),
        format: key === 'mode' ? (v) => MODES[Math.round(v)] ?? '?' : fmtDefault,
      };
    };
    const connDef = (getI: () => number, key: ConnKey, prefix: () => string): ParamDef | null => {
      if (!(key in C)) return null;
      const r = CONN_RANGES[key];
      return {
        id, min: r.min, max: r.max, integer: r.integer, toggle: key === 'active',
        get label() { return `${prefix()} ${r.label}`; },
        get short() { return `${prefix()} ${key}`; },
        get: () => { const i = getI(); return i < 0 ? 0 : net.getConnI(i, key); },
        set: (v) => { const i = getI(); if (i >= 0) net.setConnI(i, key, key === 'polarity' ? (v >= 0 ? 1 : -1) : v); },
        format: key === 'polarity' ? (v) => (v < 0 ? '−' : '+') : key === 'active' ? (v) => (v >= 0.5 ? 'on' : 'off') : fmtDefault,
      };
    };
    const objDef = (obj: () => any, setter: (o: any) => void, table: Record<string, Num>, key: string, prefix: string): ParamDef | null => {
      const r = table[key];
      if (!r) return null;
      return {
        id, min: r.min, max: r.max, integer: r.integer, toggle: r.toggle,
        label: r.label, short: `${prefix}${key}`,
        get: () => { const v = obj()[key]; return typeof v === 'boolean' ? (v ? 1 : 0) : v; },
        set: (v) => {
          let x = Math.min(r.max, Math.max(r.min, v));
          if (r.integer) x = Math.round(x);
          setter({ [key]: r.toggle ? x >= 0.5 : x });
        },
        format: r.fmt ?? (r.toggle ? (v) => (v >= 0.5 ? 'on' : 'off') : fmtDefault),
      };
    };
    switch (p[0]) {
      case 'u': {
        const i = +p[1];
        if (!(i >= 0 && i < N) || p.length !== 3) return null;
        return unitDef(() => i, p[2] as UnitKey, `U${i}`);
      }
      case 'su': return p.length === 2 ? unitDef(() => net.selUnit, p[1] as UnitKey, 'sel.unit') : null;
      case 'c': {
        const s = +p[1], d = +p[2];
        if (!(s >= 0 && s < N && d >= 0 && d < N) || p.length !== 4) return null;
        const i = cidx(s, d);
        return connDef(() => i, p[3] as ConnKey, () => `${s}→${d}`);
      }
      case 'sc': return p.length === 2 ? connDef(() => net.selConn, p[1] as ConnKey, () => (net.selConn < 0 ? 'sel.conn(none)' : `sel ${csrc(net.selConn)}→${cdst(net.selConn)}`)) : null;
      case 'g': return objDef(() => net.global, (o) => net.setGlobal(o), GLOBAL_PARAMS, p[1], '');
      case 'x': return objDef(() => net.excitation, (o) => net.setExcitation(o), EXCITE_PARAMS, p[1], '');
      case 'io': return objDef(() => net.io, (o) => net.setIO(o), IO_PARAMS, p[1], '');
      case 'e': return objDef(() => net.evolution, (o) => net.setEvolution(o), EVO_PARAMS, p[1], 'evo ');
      case 'r': return objDef(() => net.randomizer, (o) => net.setRandomizer(o), RAND_PARAMS, p[1], 'rand ');
      case 'a': {
        const a = this.actions[p[1]];
        if (!a) return null;
        let last = 0;
        return {
          id, min: 0, max: 1, action: true, toggle: true, label: a.label, short: a.label,
          get: () => last,
          set: (v) => { const on = v >= 0.5; if (on && last < 0.5) a.run(); last = on ? 1 : 0; },
          format: () => '',
        };
      }
    }
    return null;
  }
}

/** normalised (0..1) helpers */
export const toNorm = (d: ParamDef, v: number) => (d.max === d.min ? 0 : (v - d.min) / (d.max - d.min));
export const fromNorm = (d: ParamDef, n: number) => d.min + Math.min(1, Math.max(0, n)) * (d.max - d.min);
