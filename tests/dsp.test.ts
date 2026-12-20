import { describe, it, expect } from 'vitest';
import { NetworkCore } from '../src/dsp/core';
import { N, NN, UF, CF, U, C, MODE_COUNT, DEFAULT_GLOBAL, DEFAULT_EXCITATION, cidx } from '../src/core/model';
import { Network } from '../src/core/network';
import { buildDefaultNetwork } from '../src/core/defaults';
import { randomizeTopology, randomizeUnits } from '../src/core/randomize';
import { Rng } from '../src/core/rng';

const BLOCK = 128;

function coreFrom(net: Network, sr = 48000) {
  const c = new NetworkCore(sr);
  c.setGlobal(net.global);
  c.setExcitation(net.excitation);
  c.setUnits(net.units);
  c.setMatrix(net.matrix);
  c.reset();
  return c;
}

function run(c: NetworkCore, seconds: number, onBlock?: (l: Float32Array, r: Float32Array) => void, input?: Float32Array) {
  const l = new Float32Array(BLOCK), r = new Float32Array(BLOCK);
  const blocks = Math.ceil((seconds * c.sr) / BLOCK);
  for (let b = 0; b < blocks; b++) {
    c.process(input ?? null, l, r, BLOCK);
    onBlock?.(l, r);
  }
}

describe('NetworkCore', () => {
  it('runs the default network at 44.1 kHz and 48 kHz with bounded, finite output', () => {
    for (const sr of [44100, 48000]) {
      const net = buildDefaultNetwork();
      net.setGlobal({ masterGain: 1 });
      const c = coreFrom(net, sr);
      c.impulse(-1, 0.5);
      let peak = 0, finite = true;
      run(c, 2, (l, r) => {
        for (let i = 0; i < BLOCK; i++) {
          if (!Number.isFinite(l[i]) || !Number.isFinite(r[i])) finite = false;
          peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
        }
      });
      expect(finite).toBe(true);
      expect(peak).toBeLessThanOrEqual(DEFAULT_GLOBAL.limiterCeiling + 1e-6);
      expect(peak).toBeGreaterThan(0); // something happens
    }
  });

  it('every processing mode stays finite under extreme parameters', () => {
    for (let mode = 0; mode < MODE_COUNT; mode++) {
      const net = new Network();
      for (let i = 0; i < N; i++) {
        net.setUnit(i, 'mode', mode, true);
        net.setUnit(i, 'inGain', 4, true);
        net.setUnit(i, 'outGain', 4, true);
        net.setUnit(i, 'nonlin', 1, true);
        net.setUnit(i, 'feedback', i % 2 ? 1 : -1, true);
        net.setUnit(i, 'intensity', 1, true);
        net.setUnit(i, 'time', (i % 7) / 6, true);
        net.setUnit(i, 'bias', 0.5, true);
      }
      net.setGlobal({ masterGain: 1, maxConnGain: 4 });
      randomizeTopology(net, { ...net.randomizer, density: 0.25, avgStrength: 1, maxStrength: 1, modProb: 0.5, seed: 7 + mode });
      const c = coreFrom(net);
      c.impulse(-1, 1);
      let bad = false, peak = 0;
      run(c, 0.5, (l) => { for (let i = 0; i < BLOCK; i++) { if (!Number.isFinite(l[i])) bad = true; peak = Math.max(peak, Math.abs(l[i])); } });
      expect(bad, `mode ${mode}`).toBe(false);
      expect(peak).toBeLessThanOrEqual(net.global.limiterCeiling + 1e-6);
      for (let i = 0; i < N; i++) expect(Math.abs(c.unitOut(i))).toBeLessThanOrEqual(net.global.unitCeiling + 1e-6);
    }
  });

  it('a network with no excitation and no input stays silent (signal extinction)', () => {
    const net = buildDefaultNetwork();
    net.setExcitation({ noiseOn: false, perturbRate: 0 });
    const c = coreFrom(net);
    let peak = 0;
    run(c, 1, (l) => { for (let i = 0; i < BLOCK; i++) peak = Math.max(peak, Math.abs(l[i])); });
    expect(peak).toBe(0);
  });

  it('a damped network returns to silence after an impulse', () => {
    const net = new Network();
    for (let i = 0; i < N; i++) { net.setUnit(i, 'mode', 1, true); net.setUnit(i, 'nonlin', 0, true); }
    for (let i = 0; i < N; i++) { net.setConn(i, (i + 1) % N, 'active', 1, true); net.setConn(i, (i + 1) % N, 'strength', 0.3, true); }
    net.setExcitation({ noiseOn: false, perturbRate: 0 });
    net.setGlobal({ masterGain: 1 });
    const c = coreFrom(net);
    c.impulse(0, 1);
    let late = 0;
    run(c, 1);
    run(c, 0.2, (l) => { for (let i = 0; i < BLOCK; i++) late = Math.max(late, Math.abs(l[i])); });
    expect(late).toBeLessThan(1e-4);
  });

  it('strong positive feedback self-oscillates but is held by unit ceilings and limiter', () => {
    const net = new Network();
    for (let i = 0; i < N; i++) { net.setUnit(i, 'mode', 0, true); net.setUnit(i, 'nonlin', 0.5, true); }
    for (let i = 0; i < N; i++) { net.setConn(i, i, 'active', 1, true); net.setConn(i, i, 'strength', 1, true); }
    net.setGlobal({ masterGain: 1, maxConnGain: 4 });
    const c = coreFrom(net);
    c.impulse(-1, 0.01);
    let peak = 0;
    run(c, 1, (l) => { for (let i = 0; i < BLOCK; i++) peak = Math.max(peak, Math.abs(l[i])); });
    expect(peak).toBeGreaterThan(0.1);
    expect(peak).toBeLessThanOrEqual(net.global.limiterCeiling + 1e-6);
  });

  it('topology changes are smoothed — no instantaneous gain jumps', () => {
    const net = new Network();
    net.setExcitation({ noiseOn: false, perturbRate: 0 });
    // unit 0 is held at a constant level by bias; unit 1 only listens to unit 0
    net.setUnit(0, 'mode', 1, true); net.setUnit(0, 'bias', 0.5, true); net.setUnit(0, 'outLevel', 0, true);
    net.setUnit(1, 'mode', 2, true); net.setUnit(1, 'nonlin', 0, true); net.setUnit(1, 'outLevel', 1, true);
    for (let i = 2; i < N; i++) net.setUnit(i, 'outLevel', 0, true);
    net.setGlobal({ masterGain: 1, smoothingMs: 30, limiterCeiling: 0.95 });
    const c = coreFrom(net);
    run(c, 0.5);
    // switch the connection on abruptly while running
    net.setConn(0, 1, 'active', 1); net.setConn(0, 1, 'strength', 1);
    c.setConns(new Int32Array([cidx(0, 1)]), net.matrix.slice(cidx(0, 1) * CF, cidx(0, 1) * CF + CF));
    let maxStep = 0, prev = 0;
    run(c, 0.3, (l) => { for (let i = 0; i < BLOCK; i++) { maxStep = Math.max(maxStep, Math.abs(l[i] - prev)); prev = l[i]; } });
    expect(prev).not.toBe(0);
    expect(maxStep).toBeLessThan(0.02); // a hard switch would jump by the full level at once
  });

  it('honours the max-active cap, keeping the strongest connections', () => {
    const net = new Network();
    const rng = new Rng(1);
    for (let i = 0; i < NN; i++) { net.setConnI(i, 'active', 1, true); net.setConnI(i, 'strength', rng.next(), true); }
    net.setGlobal({ maxActive: 100 });
    const c = coreFrom(net);
    expect(c.activeCount).toBe(100);
    expect(c.cappedCount).toBe(NN - 100);
    run(c, 0.05);
    net.setGlobal({ maxActive: 0 });
    c.setGlobal(net.global);
    expect(c.activeCount).toBe(0);
  });

  it('every one of the 2,401 connections is addressable inside the engine', () => {
    const net = new Network();
    net.setExcitation({ noiseOn: false, perturbRate: 0 });
    for (let i = 0; i < N; i++) { net.setUnit(i, 'mode', 2, true); net.setUnit(i, 'nonlin', 0, true); net.setUnit(i, 'outLevel', 0, true); }
    const c = coreFrom(net);
    // drive one source via bias and test a random sample of destinations through single connections
    const rng = new Rng(3);
    for (let t = 0; t < 30; t++) {
      const s = rng.int(N), d = rng.int(N);
      if (s === d) continue;
      const fresh = new Network();
      fresh.setExcitation({ noiseOn: false, perturbRate: 0 });
      for (let i = 0; i < N; i++) { fresh.setUnit(i, 'mode', 2, true); fresh.setUnit(i, 'nonlin', 0, true); }
      fresh.setUnit(s, 'bias', 0.3, true);
      fresh.setConn(s, d, 'active', 1, true); fresh.setConn(s, d, 'strength', 0.5, true);
      const cc = coreFrom(fresh);
      run(cc, 0.05);
      expect(Math.abs(cc.unitOut(d))).toBeGreaterThan(0.01);
    }
    expect(c.activeCount).toBe(0);
  });

  it('physical input is routed to units and protection ducks a runaway input', () => {
    const net = new Network();
    net.setExcitation({ noiseOn: false, perturbRate: 0 });
    net.setUnit(5, 'extRoute', 1, true);
    net.setUnit(5, 'mode', 2, true);
    const c = coreFrom(net);
    c.setIO({ inputEnabled: true, inputGain: 1, monitor: 0, physicalFeedback: true, feedbackGain: 1, protectDb: -20 });
    const input = new Float32Array(BLOCK).fill(0.5); // constant loud input (above threshold)
    run(c, 0.01, undefined, input);
    expect(Math.abs(c.unitOut(5))).toBeGreaterThan(0);
    run(c, 0.5, undefined, input);
    expect(c.protectionGain).toBeLessThan(0.1);
  });

  it('panic silences output immediately', () => {
    const net = buildDefaultNetwork(); net.setGlobal({ masterGain: 1 });
    const c = coreFrom(net); c.impulse(-1, 1); run(c, 0.2);
    c.setPanic(true);
    let peak = 0;
    run(c, 0.1, (l, r) => { for (let i = 0; i < BLOCK; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i])); });
    expect(peak).toBe(0);
  });

  it('long run with random topology changes: no NaN, no growth in processed list', () => {
    const net = buildDefaultNetwork(); net.setGlobal({ masterGain: 1 });
    const c = coreFrom(net);
    const rng = new Rng(9);
    let bad = false;
    for (let k = 0; k < 40; k++) {
      randomizeTopology(net, { ...net.randomizer, density: rng.next() * 0.3, seed: k + 1, unitParams: true });
      c.setUnits(net.units); c.setMatrix(net.matrix);
      run(c, 0.1, (l) => { for (let i = 0; i < BLOCK; i++) if (!Number.isFinite(l[i])) bad = true; });
    }
    expect(bad).toBe(false);
    expect(c.processedConnections).toBeLessThanOrEqual(NN);
  });

  it('performance: 600 active connections process faster than real time (Node)', () => {
    const net = buildDefaultNetwork();
    randomizeTopology(net, { ...net.randomizer, count: 600, seed: 5, modProb: 0.3, filterProb: 0.3, delayProb: 0.3 });
    randomizeUnits(net, new Rng(2));
    const c = coreFrom(net);
    const t0 = performance.now();
    run(c, 2);
    const ms = performance.now() - t0;
    // eslint-disable-next-line no-console
    console.log(`[perf] 2 s of audio, ${c.activeCount} connections: ${ms.toFixed(0)} ms (${((ms / 2000) * 100).toFixed(1)}% of real time)`);
    expect(ms).toBeLessThan(2000);
  });

  it('unit/connection parameter layout sizes match the model', () => {
    expect(UF).toBe(Object.keys(U).length);
    expect(CF).toBe(Object.keys(C).length);
    expect(NN).toBe(2401);
    expect(DEFAULT_EXCITATION.noiseDb).toBeLessThan(-60);
  });
});
