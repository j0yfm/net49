/**
 * Autonomous evolution. Configurable mathematical rules and stochastic
 * processes modify topology and parameters. There is no aesthetic objective:
 * no rule listens for "better" sound. Rules may read signal *levels* (a
 * physical quantity), e.g. Hebbian co-activity or homeostatic activity bounds.
 *
 * All changes are clamped by evolution limits AND the global safety limits.
 */
import { N, NN, CF, C, MODE_COUNT, cidx, cdst, csrc, type UnitKey } from './model';
import type { Network } from './network';
import { Rng } from './rng';

export interface EvolutionReport { changedConns: number[]; changedUnits: number[]; ops: string[] }

export class Evolver {
  /** time (s) each connection was created */
  readonly born = new Float64Array(NN).fill(-1e9);
  private acc = 0;
  rng: Rng;
  constructor(seed?: number) { this.rng = new Rng(seed); }

  /** advance by dt seconds; returns report if a step happened */
  tick(net: Network, dt: number, now: number, levels: Float32Array | null): EvolutionReport | null {
    const e = net.evolution;
    if (!e.enabled) { this.acc = 0; return null; }
    this.acc += dt * Math.min(20, Math.max(0.05, e.speed));
    if (this.acc < 1) return null;
    this.acc = Math.min(this.acc - 1, 1);
    return this.step(net, now, levels);
  }

  step(net: Network, now: number, levels: Float32Array | null): EvolutionReport {
    const e = net.evolution;
    const rng = this.rng;
    const m = net.matrix;
    const changed = new Set<number>();
    const changedUnits = new Set<number>();
    const ops: string[] = [];
    const maxS = Math.min(1, Math.max(0, e.maxStrength));
    const capActive = Math.min(Math.round(Math.min(1, Math.max(0, e.maxDensity)) * NN), net.global.maxActive);
    let active = net.activeCount();
    const nOps = Math.max(1, Math.min(64, Math.round(e.maxChange)));
    const rnd = Math.min(1, Math.max(0, e.randomness));

    const pickActive = (): number => {
      if (active === 0) return -1;
      let k = rng.int(active);
      for (let i = 0; i < NN; i++) if (m[i * CF + C.active] >= 0.5 && k-- === 0) return i;
      return -1;
    };
    const create = (idx: number) => {
      if (active >= capActive || m[idx * CF + C.active] >= 0.5) return;
      const o = idx * CF;
      m[o + C.active] = 1;
      m[o + C.strength] = Math.min(maxS, 0.02 + rng.next() * 0.2 * (0.5 + rnd));
      m[o + C.polarity] = rng.chance(0.55) ? 1 : -1;
      m[o + C.atten] = 1;
      this.born[idx] = now; active++; changed.add(idx); ops.push(`+${csrc(idx)}→${cdst(idx)}`);
    };
    const remove = (idx: number) => {
      if (idx < 0 || m[idx * CF + C.active] < 0.5) return;
      if (now - this.born[idx] < e.minPersistence) return;
      m[idx * CF + C.active] = 0; active--; changed.add(idx); ops.push(`−${csrc(idx)}→${cdst(idx)}`);
    };
    const setStrength = (idx: number, v: number) => {
      const o = idx * CF;
      m[o + C.strength] = Math.min(maxS, Math.max(0, v));
      changed.add(idx);
    };

    // enforce the density cap even if the user lowered it
    while (active > capActive) { const i = pickActive(); if (i < 0) break; m[i * CF + C.active] = 0; active--; changed.add(i); ops.push('cap'); }

    if (e.rule === 'stochastic' || rng.chance(rnd * 0.5)) {
      for (let k = 0; k < nOps; k++) {
        const r = rng.next();
        if (r < 0.25) create(cidx(rng.int(N), rng.int(N)));
        else if (r < 0.45) remove(pickActive());
        else if (r < 0.85) { const i = pickActive(); if (i >= 0) setStrength(i, m[i * CF + C.strength] + rng.gauss() * 0.1 * (0.2 + rnd)); }
        else if (r < 0.92) { const i = pickActive(); if (i >= 0) { m[i * CF + C.polarity] *= -1; changed.add(i); ops.push(`±${csrc(i)}→${cdst(i)}`); } }
        else { const i = pickActive(); if (i >= 0) { m[i * CF + C.delay] = Math.min(1, Math.max(0, m[i * CF + C.delay] + rng.gauss() * 0.1)); changed.add(i); } }
      }
    }

    if (levels && e.rule === 'hebbian') {
      // Δw = η (a_src · a_dst − λ w): co-active pairs strengthen, others decay
      const eta = e.learningRate * 4;
      let budget = nOps * 4;
      for (let i = 0; i < NN && budget > 0; i++) {
        if (m[i * CF + C.active] < 0.5) continue;
        const a = Math.min(1, levels[csrc(i)] * 4), b = Math.min(1, levels[cdst(i)] * 4);
        const w = m[i * CF + C.strength];
        const dw = eta * (a * b - 0.1 * w) * 0.1;
        if (Math.abs(dw) > 1e-4) { setStrength(i, w + dw); budget--; }
        if (m[i * CF + C.strength] < 0.005) remove(i);
      }
      // co-active but unconnected pairs may connect
      for (let k = 0; k < nOps; k++) {
        const s = rng.int(N), d = rng.int(N);
        if (levels[s] * levels[d] > 0.0004 && rng.chance(e.learningRate)) create(cidx(s, d));
      }
    }

    if (levels && e.rule === 'homeostatic') {
      // each unit pushes its incoming weights toward a target activity
      const tgt = Math.max(1e-4, e.targetLevel);
      for (let k = 0; k < nOps; k++) {
        const u = rng.int(N);
        const err = (tgt - levels[u]) / tgt; // >0 too quiet, <0 too loud
        const factor = 1 + Math.max(-0.5, Math.min(0.5, err * e.learningRate * 0.2));
        let hasIn = false;
        for (let s = 0; s < N; s++) {
          const idx = cidx(s, u);
          if (m[idx * CF + C.active] < 0.5) continue;
          hasIn = true;
          setStrength(idx, m[idx * CF + C.strength] * factor);
        }
        if (!hasIn && err > 0) create(cidx(rng.int(N), u));
        if (err < -2) { // far too active: prune one incoming connection
          for (let s = 0; s < N; s++) { const idx = cidx(s, u); if (m[idx * CF + C.active] >= 0.5) { remove(idx); break; } }
        }
      }
    }

    // unit-parameter drift
    if (e.paramDrift > 0) {
      const keys: UnitKey[] = ['nonlin', 'intensity', 'time', 'bias', 'feedback'];
      const n = Math.max(1, Math.round(nOps * e.paramDrift));
      for (let k = 0; k < n; k++) {
        if (!rng.chance(e.paramDrift)) continue;
        const u = rng.int(N);
        if (rng.chance(0.03 * rnd)) net.setUnit(u, 'mode', rng.int(MODE_COUNT), true);
        else {
          const key = keys[rng.int(keys.length)];
          net.setUnit(u, key, net.getUnit(u, key) + rng.gauss() * 0.05 * e.paramDrift, true);
        }
        changedUnits.add(u);
      }
    }

    return { changedConns: [...changed], changedUnits: [...changedUnits], ops };
  }

  /** mark existing connections as born now (after load / randomise) */
  markAll(net: Network, now: number) {
    for (let i = 0; i < NN; i++) this.born[i] = net.isActive(i) ? now : -1e9;
  }
  /** record a connection created by the user */
  touch(idx: number, now: number) { this.born[idx] = now; }
}

export function applyEvolution(net: Network, rep: EvolutionReport) {
  if (rep.changedConns.length) net.emit({ k: 'conns', idx: rep.changedConns });
  for (const u of rep.changedUnits) net.emit({ k: 'unit', i: u });
}
