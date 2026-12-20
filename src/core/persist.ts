/** Save / load complete network configurations (JSON, localStorage). */
import {
  N, NN, UF, CF, U, C, UNIT_DEFAULT, CONN_DEFAULT,
  DEFAULT_GLOBAL, DEFAULT_EXCITATION, DEFAULT_IO, type UnitKey, type ConnKey,
} from './model';
import {
  Network, DEFAULT_EVOLUTION, DEFAULT_RANDOMIZER, SLOTS_PER_COLUMN,
  type ControlLayout, type MidiMapping,
} from './network';

export const FORMAT = 'net49';
export const VERSION = 1;

export interface SavedNetwork {
  format: typeof FORMAT;
  version: number;
  name: string;
  savedAt: string;
  unitKeys: string[];
  units: number[][]; // 49 × unitKeys
  connKeys: string[];
  /** sparse: only connections that differ from defaults; [src, dst, ...connKeys] */
  connections: number[][];
  global: any; excitation: any; io: any; evolution: any; randomizer: any;
  midi: MidiMapping[];
  layouts: ControlLayout[];
  activeLayout: number;
}

const UKEYS = Object.keys(U) as UnitKey[];
const CKEYS = Object.keys(C) as ConnKey[];

export function serialize(net: Network): SavedNetwork {
  const units: number[][] = [];
  for (let i = 0; i < N; i++) units.push(UKEYS.map((k) => round(net.units[i * UF + U[k]])));
  const connections: number[][] = [];
  for (let idx = 0; idx < NN; idx++) {
    let differs = false;
    for (const k of CKEYS) if (net.matrix[idx * CF + C[k]] !== CONN_DEFAULT[k]) { differs = true; break; }
    if (differs) connections.push([(idx / N) | 0, idx % N, ...CKEYS.map((k) => round(net.matrix[idx * CF + C[k]]))]);
  }
  const { inputDeviceId, outputDeviceId, ...ioRest } = net.io;
  return {
    format: FORMAT, version: VERSION, name: net.name, savedAt: new Date().toISOString(),
    unitKeys: UKEYS, units, connKeys: CKEYS, connections,
    global: { ...net.global }, excitation: { ...net.excitation },
    io: { ...ioRest, inputDeviceId, outputDeviceId },
    evolution: { ...net.evolution }, randomizer: { ...net.randomizer },
    midi: net.midi.map((m) => ({ ...m })),
    layouts: net.layouts.map((l) => ({ ...l, slots: [...l.slots] })),
    activeLayout: net.activeLayout,
  };
}

function round(v: number) { return Math.round(v * 1e6) / 1e6; }

export class LoadError extends Error {}

/** validates and applies a saved network. Physical feedback & input are always disarmed on load. */
export function deserialize(net: Network, raw: unknown) {
  const d = raw as SavedNetwork;
  if (!d || typeof d !== 'object' || d.format !== FORMAT) throw new LoadError('not a net49 file');
  if (!Array.isArray(d.units) || d.units.length !== N) throw new LoadError(`expected exactly ${N} units, found ${Array.isArray(d.units) ? d.units.length : 'none'}`);
  const uk = Array.isArray(d.unitKeys) ? d.unitKeys : UKEYS;
  const ck = Array.isArray(d.connKeys) ? d.connKeys : CKEYS;

  for (let i = 0; i < N; i++) {
    for (const k of UKEYS) net.units[i * UF + U[k]] = UNIT_DEFAULT[k];
    const row = d.units[i];
    if (!Array.isArray(row)) continue;
    uk.forEach((k, j) => { if (k in U && Number.isFinite(row[j])) net.setUnit(i, k as UnitKey, row[j], true); });
  }
  net.clearMatrix(false);
  for (const row of d.connections ?? []) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const s = row[0], t = row[1];
    if (!(Number.isInteger(s) && Number.isInteger(t) && s >= 0 && s < N && t >= 0 && t < N)) continue;
    ck.forEach((k, j) => { if (k in C && Number.isFinite(row[j + 2])) net.setConn(s, t, k as ConnKey, row[j + 2], true); });
  }
  net.global = { ...DEFAULT_GLOBAL, ...pickNums(d.global, DEFAULT_GLOBAL) };
  net.excitation = { ...DEFAULT_EXCITATION, ...pickNums(d.excitation, DEFAULT_EXCITATION) };
  net.io = { ...DEFAULT_IO, ...pickNums(d.io, DEFAULT_IO), physicalFeedback: false, inputEnabled: false };
  net.evolution = { ...DEFAULT_EVOLUTION, ...pickNums(d.evolution, DEFAULT_EVOLUTION) };
  net.randomizer = { ...DEFAULT_RANDOMIZER, ...pickNums(d.randomizer, DEFAULT_RANDOMIZER) };
  net.midi = Array.isArray(d.midi) ? d.midi.filter((m) => m && typeof m.paramId === 'string').map((m) => ({ ...m })) : [];
  net.layouts = Array.isArray(d.layouts) && d.layouts.length
    ? d.layouts.map((l) => normalizeLayout(l))
    : [defaultLayout()];
  net.activeLayout = Math.min(net.layouts.length - 1, Math.max(0, d.activeLayout | 0));
  net.name = typeof d.name === 'string' ? d.name : 'untitled';
  net.emit({ k: 'all' });
}

/** keep only keys that exist in the defaults, with the same type */
function pickNums<T extends object>(src: any, def: T): Partial<T> {
  const out: any = {};
  if (!src || typeof src !== 'object') return out;
  for (const k of Object.keys(def)) {
    const dv = (def as any)[k], v = src[k];
    if (typeof v === typeof dv && (typeof v !== 'number' || Number.isFinite(v))) out[k] = v;
  }
  return out;
}

export function normalizeLayout(l: any): ControlLayout {
  const columns = Math.min(16, Math.max(1, (l?.columns | 0) || 8));
  const slots: (string | null)[] = [];
  for (let k = 0; k < columns * SLOTS_PER_COLUMN; k++) slots.push(typeof l?.slots?.[k] === 'string' ? l.slots[k] : null);
  return { name: typeof l?.name === 'string' ? l.name : 'layout', columns, slots, master: typeof l?.master === 'string' ? l.master : 'g.masterGain' };
}

/** default performance layout: 8 columns × (3 knobs, 2 buttons, 1 fader) + master */
export function defaultLayout(): ControlLayout {
  const cols: (string | null)[][] = [
    ['su.inGain', 'su.bias', 'su.nonlin', 'a.impulseSel', 'a.prevUnit', 'su.outLevel'],
    ['su.feedback', 'su.intensity', 'su.time', 'a.nextUnit', 'a.nextMode', 'su.outGain'],
    ['sc.strength', 'sc.delay', 'sc.filter', 'sc.active', 'sc.polarity', 'sc.atten'],
    ['sc.mod', 'su.extRoute', 'su.excite', 'a.selectNextConn', 'a.selectPrevConn', 'su.atten'],
    ['x.noiseDb', 'x.perturbRate', 'x.perturbAmp', 'x.noiseOn', 'a.impulse', 'x.impulseAmp'],
    ['e.speed', 'e.randomness', 'e.maxChange', 'e.enabled', 'a.evolveStep', 'e.maxDensity'],
    ['r.density', 'r.avgStrength', 'r.positive', 'a.randomize', 'a.randomizeUnits', 'r.intensity'],
    ['g.maxConnGain', 'g.unitCeiling', 'io.feedbackGain', 'g.mute', 'a.reset', 'io.inputGain'],
  ];
  return { name: 'default', columns: 8, slots: cols.flat(), master: 'g.masterGain' };
}

/* -------------------------------------------------------------- local store */
const KEY = 'net49.presets.v1';
const SESSION = 'net49.session.v1';

function store(): Storage | null { try { return globalThis.localStorage ?? null; } catch { return null; } }

export function listPresets(): Record<string, SavedNetwork> {
  try { return JSON.parse(store()?.getItem(KEY) ?? '{}') ?? {}; } catch { return {}; }
}
function writePresets(p: Record<string, SavedNetwork>) {
  try { store()?.setItem(KEY, JSON.stringify(p)); return true; } catch { return false; }
}
export function savePreset(name: string, data: SavedNetwork) { const p = listPresets(); p[name] = { ...data, name }; return writePresets(p); }
export function deletePreset(name: string) { const p = listPresets(); delete p[name]; return writePresets(p); }
export function renamePreset(from: string, to: string) {
  const p = listPresets(); if (!p[from] || !to) return false;
  p[to] = { ...p[from], name: to }; if (to !== from) delete p[from]; return writePresets(p);
}
export function duplicatePreset(name: string) {
  const p = listPresets(); if (!p[name]) return null;
  let n = `${name} copy`, k = 2; while (p[n]) n = `${name} copy ${k++}`;
  p[n] = { ...p[name], name: n }; writePresets(p); return n;
}
export function saveSession(data: SavedNetwork) { try { store()?.setItem(SESSION, JSON.stringify(data)); } catch { /* quota */ } }
export function loadSession(): SavedNetwork | null { try { const s = store()?.getItem(SESSION); return s ? JSON.parse(s) : null; } catch { return null; } }
