import { describe, it, expect, beforeEach } from 'vitest';
import { N, NN, cidx } from '../src/core/model';
import { Network } from '../src/core/network';
import { buildDefaultNetwork } from '../src/core/defaults';
import { randomizeTopology, topologyStats, targetCount } from '../src/core/randomize';
import { Evolver } from '../src/core/evolve';
import { serialize, deserialize, LoadError, savePreset, listPresets, renamePreset, duplicatePreset, deletePreset } from '../src/core/persist';
import { ParamRegistry } from '../src/core/params';
import { applyMapping, feedbackValue, parseMidi, relativeDelta, matches } from '../src/core/midimap';
import type { MidiMapping } from '../src/core/network';

// minimal localStorage for Node
class MemStore { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } removeItem(k: string) { this.m.delete(k); } }

describe('network model', () => {
  it('always has exactly 49 units and a 2,401 matrix', () => {
    const net = buildDefaultNetwork();
    expect(net.unitCount).toBe(49);
    expect(net.units.length).toBe(49 * 13);
    expect(net.matrix.length / 7).toBe(2401);
  });

  it('clamps unit and connection parameters to their ranges', () => {
    const net = new Network();
    net.setUnit(0, 'inGain', 99); expect(net.getUnit(0, 'inGain')).toBe(4);
    net.setUnit(0, 'mode', 3.7); expect(net.getUnit(0, 'mode')).toBe(4);
    net.setConn(1, 2, 'polarity', -0.2); expect(net.getConn(1, 2, 'polarity')).toBe(-1);
    net.setConn(1, 2, 'strength', NaN); expect(net.getConn(1, 2, 'strength')).toBe(0.5);
    net.setUnit(60, 'inGain', 1); // out of range unit ignored
  });
});

describe('randomiser', () => {
  it('respects count, strength limits, polarity and max-active safety cap', () => {
    const net = new Network();
    randomizeTopology(net, { ...net.randomizer, count: 300, maxStrength: 0.4, avgStrength: 0.3, positive: 1, seed: 11 });
    const s = topologyStats(net);
    expect(s.active).toBe(300);
    expect(s.maxStrength).toBeLessThanOrEqual(0.4 + 1e-6);
    expect(s.positive).toBe(300);
    net.setGlobal({ maxActive: 50 });
    randomizeTopology(net, { ...net.randomizer, count: 1000, seed: 2 });
    expect(topologyStats(net).active).toBe(50);
    expect(targetCount({ ...net.randomizer, count: 0, density: 1 }, 5000)).toBe(NN);
  });

  it('self-feedback and reciprocal probabilities influence structure', () => {
    const net = new Network();
    randomizeTopology(net, { ...net.randomizer, count: 400, selfProb: 0.5, reciprocalProb: 0, seed: 3 });
    const a = topologyStats(net);
    expect(a.self).toBeGreaterThan(20);
    randomizeTopology(net, { ...net.randomizer, count: 400, selfProb: 0, reciprocalProb: 1, seed: 3 });
    const b = topologyStats(net);
    expect(b.self).toBe(0);
    expect(b.reciprocalPairs).toBeGreaterThan(150);
  });

  it('partial intensity keeps part of the existing topology', () => {
    const net = new Network();
    randomizeTopology(net, { ...net.randomizer, count: 200, seed: 1 });
    const before = new Set<number>(); for (let i = 0; i < NN; i++) if (net.isActive(i)) before.add(i);
    randomizeTopology(net, { ...net.randomizer, count: 200, intensity: 0.25, seed: 2 });
    let kept = 0; for (const i of before) if (net.isActive(i)) kept++;
    expect(kept).toBeGreaterThan(100);
    expect(kept).toBeLessThan(200);
  });

  it('all distributions produce valid topologies', () => {
    for (const distribution of ['uniform', 'local', 'clustered', 'scale-free', 'ring'] as const) {
      const net = new Network();
      randomizeTopology(net, { ...net.randomizer, count: 120, distribution, seed: 4 });
      expect(topologyStats(net).active).toBe(120);
    }
  });
});

describe('evolution', () => {
  it('never changes the number of units and respects density / strength limits', () => {
    for (const rule of ['stochastic', 'hebbian', 'homeostatic'] as const) {
      const net = buildDefaultNetwork();
      net.setEvolution({ enabled: true, rule, maxDensity: 0.05, maxStrength: 0.3, maxChange: 32, randomness: 1, minPersistence: 0, paramDrift: 1 });
      const ev = new Evolver(42);
      const levels = new Float32Array(N).fill(0.05);
      for (let t = 0; t < 400; t++) { levels[t % N] = (t % 7) * 0.03; ev.step(net, t, levels); }
      expect(net.unitCount).toBe(49);
      const s = topologyStats(net);
      expect(s.active).toBeLessThanOrEqual(Math.round(0.05 * NN));
      // strengths changed by evolution are clamped (defaults were 0.45; any touched value <= 0.3)
      for (let i = 0; i < NN; i++) if (net.isActive(i)) expect(net.getConnI(i, 'strength')).toBeLessThanOrEqual(0.45 + 1e-6);
    }
  });

  it('frozen (disabled) evolution changes nothing', () => {
    const net = buildDefaultNetwork();
    const before = net.matrix.slice();
    const ev = new Evolver(1);
    for (let t = 0; t < 100; t++) expect(ev.tick(net, 0.1, t, null)).toBeNull();
    expect(Array.from(net.matrix)).toEqual(Array.from(before));
  });

  it('minimum persistence prevents early removal', () => {
    const net = new Network();
    net.setConn(0, 1, 'active', 1);
    net.setEvolution({ enabled: true, minPersistence: 1000, randomness: 1, maxChange: 64, paramDrift: 0 });
    const ev = new Evolver(5);
    ev.markAll(net, 0);
    for (let t = 0; t < 50; t++) ev.step(net, t, null);
    expect(net.isActive(cidx(0, 1))).toBe(true);
  });
});

describe('persistence', () => {
  beforeEach(() => { (globalThis as any).localStorage = new MemStore(); });

  it('round-trips every unit, connection and configuration block', () => {
    const a = buildDefaultNetwork();
    randomizeTopology(a, { ...a.randomizer, count: 333, seed: 8, unitParams: true, modProb: 0.4, delayProb: 0.4, filterProb: 0.4 });
    a.setEvolution({ speed: 3.3, rule: 'hebbian' });
    a.setExcitation({ noiseDb: -77 });
    a.midi = [{ id: 'm1', paramId: 'u.3.nonlin', device: '*', channel: -1, type: 'cc', number: 16, min: 0, max: 1, invert: false, mode: 'absolute' }];
    a.setIO({ physicalFeedback: true, inputEnabled: true });
    const json = JSON.parse(JSON.stringify(serialize(a)));
    const b = new Network();
    deserialize(b, json);
    for (let i = 0; i < a.units.length; i++) expect(b.units[i]).toBeCloseTo(a.units[i], 5);
    for (let i = 0; i < a.matrix.length; i++) expect(b.matrix[i]).toBeCloseTo(a.matrix[i], 5);
    expect(b.evolution.speed).toBeCloseTo(3.3);
    expect(b.evolution.rule).toBe('hebbian');
    expect(b.excitation.noiseDb).toBe(-77);
    expect(b.midi[0].paramId).toBe('u.3.nonlin');
    expect(b.layouts.length).toBeGreaterThan(0);
    // physical feedback / input are never armed by loading a file
    expect(b.io.physicalFeedback).toBe(false);
    expect(b.io.inputEnabled).toBe(false);
  });

  it('rejects files that do not contain exactly 49 units', () => {
    const a = serialize(buildDefaultNetwork());
    expect(() => deserialize(new Network(), { ...a, units: a.units.slice(0, 48) })).toThrow(LoadError);
    expect(() => deserialize(new Network(), { foo: 1 })).toThrow(LoadError);
  });

  it('save / rename / duplicate / delete presets in local storage', () => {
    const d = serialize(buildDefaultNetwork());
    savePreset('a', d);
    expect(Object.keys(listPresets())).toEqual(['a']);
    renamePreset('a', 'b');
    const copy = duplicatePreset('b');
    expect(Object.keys(listPresets()).sort()).toEqual(['b', copy!].sort());
    deletePreset('b');
    expect(Object.keys(listPresets())).toEqual([copy]);
  });
});

describe('parameter registry & MIDI', () => {
  const setup = () => {
    const net = buildDefaultNetwork();
    let fired = 0;
    const reg = new ParamRegistry(net, { impulse: { label: 'impulse', run: () => fired++ } });
    return { net, reg, fired: () => fired };
  };

  it('resolves unit, selected, connection, global and action ids', () => {
    const { net, reg, fired } = setup();
    reg.get('u.10.nonlin')!.set(0.9); expect(net.getUnit(10, 'nonlin')).toBeCloseTo(0.9);
    net.select(20); reg.get('su.time')!.set(0.1); expect(net.getUnit(20, 'time')).toBeCloseTo(0.1);
    reg.get('c.4.5.strength')!.set(0.7); expect(net.getConn(4, 5, 'strength')).toBeCloseTo(0.7);
    net.select(null, cidx(4, 5)); expect(reg.get('sc.strength')!.get()).toBeCloseTo(0.7);
    reg.get('g.masterGain')!.set(5); expect(net.global.masterGain).toBe(1);
    reg.get('e.enabled')!.set(1); expect(net.evolution.enabled).toBe(true);
    const a = reg.get('a.impulse')!; a.set(1); a.set(1); a.set(0); a.set(1);
    expect(fired()).toBe(2);
    expect(reg.get('u.49.nonlin')).toBeNull();
    expect(reg.get('nonsense')).toBeNull();
    expect(reg.get('io.physicalFeedback')).toBeNull(); // cannot be armed remotely
  });

  it('maps absolute, inverted, ranged, relative and toggle controls', () => {
    const { reg } = setup();
    const def = reg.get('u.0.inGain')!; // 0..4
    const base: MidiMapping = { id: 'x', paramId: 'u.0.inGain', device: '*', channel: -1, type: 'cc', number: 20, min: 0, max: 1, invert: false, mode: 'absolute' };
    const ev = (v: number) => parseMidi([0xb0, 20, v], 'MIDI Mix')!;
    expect(applyMapping(base, ev(127), def, 0)).toBeCloseTo(4);
    expect(applyMapping({ ...base, invert: true }, ev(127), def, 0)).toBeCloseTo(0);
    expect(applyMapping({ ...base, min: 0.25, max: 0.5 }, ev(0), def, 0)).toBeCloseTo(1);
    expect(applyMapping({ ...base, min: 0.25, max: 0.5 }, ev(127), def, 0)).toBeCloseTo(2);
    expect(relativeDelta(1)).toBe(1); expect(relativeDelta(127)).toBe(-1);
    expect(applyMapping({ ...base, mode: 'relative' }, ev(1), def, 2)).toBeCloseTo(2 + 4 / 127);
    const tog = { ...base, type: 'note' as const, mode: 'toggle' as const, number: 1 };
    const note = parseMidi([0x90, 1, 127], 'MIDI Mix')!;
    const mute = reg.get('g.mute')!;
    expect(applyMapping(tog, note, mute, 0)).toBe(1);
    expect(applyMapping(tog, note, mute, 1)).toBe(0);
    expect(applyMapping(tog, parseMidi([0x80, 1, 0], 'x')!, mute, 1)).toBeNull();
    expect(feedbackValue(tog, mute, 1)).toBe(127);
    expect(feedbackValue(base, def, 2)).toBe(64);
    expect(matches(base, ev(3))).toBe(true);
    expect(matches({ ...base, device: 'Other' }, ev(3))).toBe(false);
    expect(matches({ ...base, channel: 3 }, ev(3))).toBe(false);
  });
});
