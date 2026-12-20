/** Pure MIDI-mapping maths (testable without Web MIDI). */
import type { MidiMapping } from './network';
import { fromNorm, toNorm, type ParamDef } from './params';

export interface MidiEvent { device: string; channel: number; type: 'cc' | 'note'; number: number; value: number; on: boolean }

/** parse a raw MIDI message into a CC / note event (or null) */
export function parseMidi(data: Uint8Array | number[], device: string): MidiEvent | null {
  if (!data || data.length < 3) return null;
  const st = data[0] & 0xf0, ch = data[0] & 0x0f;
  if (st === 0xb0) return { device, channel: ch, type: 'cc', number: data[1], value: data[2], on: data[2] > 0 };
  if (st === 0x90) return { device, channel: ch, type: 'note', number: data[1], value: data[2], on: data[2] > 0 };
  if (st === 0x80) return { device, channel: ch, type: 'note', number: data[1], value: 0, on: false };
  return null;
}

export function matches(m: MidiMapping, ev: MidiEvent) {
  return m.type === ev.type && m.number === ev.number && (m.channel < 0 || m.channel === ev.channel) && (m.device === '*' || m.device === ev.device);
}

/** relative encoders: 1..63 = +, 65..127 = − (two's complement); also 64±n "binary offset" */
export function relativeDelta(v: number): number {
  if (v === 0 || v === 64) return 0;
  return v < 64 ? v : v - 128;
}

/**
 * Compute the new parameter value for an incoming event.
 * Returns null when the event should not change the parameter.
 */
export function applyMapping(m: MidiMapping, ev: MidiEvent, def: ParamDef, current: number): number | null {
  const lo = Math.min(1, Math.max(0, m.min));
  const hi = Math.min(1, Math.max(0, m.max));
  switch (m.mode) {
    case 'absolute': {
      let n = ev.value / 127;
      if (m.invert) n = 1 - n;
      return fromNorm(def, lo + n * (hi - lo));
    }
    case 'relative': {
      const d = relativeDelta(ev.value) / 127;
      let n = toNorm(def, current);
      n = Math.min(Math.max(lo, hi), Math.max(Math.min(lo, hi), n + (m.invert ? -d : d)));
      return fromNorm(def, n);
    }
    case 'toggle': {
      if (!ev.on) return null; // act on press only
      const isOn = toNorm(def, current) >= 0.5;
      return fromNorm(def, isOn !== m.invert ? lo : hi);
    }
    case 'momentary': {
      const pressed = ev.on !== m.invert;
      return fromNorm(def, pressed ? hi : lo);
    }
  }
  return null;
}

/** value to send back to the controller for LED / motor feedback (0..127) */
export function feedbackValue(m: MidiMapping, def: ParamDef, current: number): number {
  const lo = Math.min(m.min, m.max), hi = Math.max(m.min, m.max);
  let n = toNorm(def, current);
  if (m.mode === 'toggle' || m.mode === 'momentary') return (n >= 0.5) !== m.invert ? 127 : 0;
  n = hi > lo ? (n - lo) / (hi - lo) : 0;
  if (m.invert) n = 1 - n;
  return Math.round(Math.min(1, Math.max(0, n)) * 127);
}

/**
 * Akai MIDImix factory-default controls (channel 1). Used only as an editable
 * template — every assignment can be re-learnt or edited afterwards.
 */
export const MIDIMIX_DEFAULT = {
  knobs: [ [16, 17, 18], [20, 21, 22], [24, 25, 26], [28, 29, 30], [46, 47, 48], [50, 51, 52], [54, 55, 56], [58, 59, 60] ],
  faders: [19, 23, 27, 31, 49, 53, 57, 61],
  master: 62,
  mute: [1, 4, 7, 10, 13, 16, 19, 22], // notes, LED feedback supported
  recArm: [3, 6, 9, 12, 15, 18, 21, 24],
};
