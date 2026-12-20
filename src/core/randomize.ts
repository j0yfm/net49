/**
 * Randomised topology generation. Operates on structure and parameter
 * relationships only — never on musical patterns. Always respects safety caps.
 */
import { N, NN, CF, C, MODE_COUNT, cidx, csrc, cdst, type UnitKey } from './model';
import type { Network, RandomizerSettings } from './network';
import { Rng } from './rng';

const GRID = 7;
const gx = (i: number) => i % GRID;
const gy = (i: number) => (i / GRID) | 0;

export function targetCount(r: RandomizerSettings, maxActive: number) {
  const want = r.count > 0 ? Math.round(r.count) : Math.round(r.density * NN);
  return Math.max(0, Math.min(want, NN, Math.floor(maxActive)));
}

function pickPair(rng: Rng, r: RandomizerSettings, indeg: Int32Array): [number, number] {
  if (rng.chance(r.selfProb)) { const u = rng.int(N); return [u, u]; }
  const s = rng.int(N);
  let d = s;
  for (let tries = 0; tries < 16 && d === s; tries++) {
    switch (r.distribution) {
      case 'local': { // neighbours on a 7×7 lattice (Chebyshev radius 1–2)
        const rad = rng.chance(0.7) ? 1 : 2;
        const x = Math.min(GRID - 1, Math.max(0, gx(s) + rng.int(2 * rad + 1) - rad));
        const y = Math.min(GRID - 1, Math.max(0, gy(s) + rng.int(2 * rad + 1) - rad));
        d = y * GRID + x;
        break;
      }
      case 'clustered': { // 7 clusters (rows) with sparse inter-cluster bridges
        d = rng.chance(0.85) ? gy(s) * GRID + rng.int(GRID) : rng.int(N);
        break;
      }
      case 'scale-free': { // preferential attachment on in-degree
        let tot = 0;
        for (let i = 0; i < N; i++) tot += indeg[i] + 1;
        let t = rng.next() * tot;
        d = 0;
        for (let i = 0; i < N; i++) { t -= indeg[i] + 1; if (t <= 0) { d = i; break; } }
        break;
      }
      case 'ring': d = (s + 1 + rng.int(3)) % N; break;
      default: d = rng.int(N);
    }
  }
  return [s, d];
}

function writeConn(net: Network, idx: number, r: RandomizerSettings, rng: Rng) {
  const m = net.matrix, o = idx * CF;
  const maxS = Math.min(1, Math.max(0, r.maxStrength));
  // exponential distribution with the requested mean, clipped at the maximum
  let s = -Math.log(1 - rng.next() * 0.999) * r.avgStrength;
  s = Math.min(maxS, Math.max(0.01, s));
  m[o + C.active] = 1;
  m[o + C.strength] = s;
  m[o + C.polarity] = rng.chance(r.positive) ? 1 : -1;
  m[o + C.atten] = 1;
  m[o + C.delay] = rng.chance(r.delayProb) ? rng.next() * 0.6 : 0;
  m[o + C.filter] = rng.chance(r.filterProb) ? rng.next() * 0.8 : 0;
  m[o + C.mod] = rng.chance(r.modProb) ? rng.range(-1, 1) : 0;
}

export function randomizeUnits(net: Network, rng: Rng, intensity = 1) {
  const keys: UnitKey[] = ['inGain', 'bias', 'nonlin', 'feedback', 'intensity', 'time'];
  for (let i = 0; i < N; i++) {
    if (!rng.chance(intensity)) continue;
    net.setUnit(i, 'mode', rng.int(MODE_COUNT), true);
    for (const k of keys) {
      const cur = net.getUnit(i, k);
      let v: number;
      switch (k) {
        case 'inGain': v = rng.range(0.3, 2); break;
        case 'bias': v = rng.chance(0.7) ? 0 : rng.range(-0.3, 0.3); break;
        case 'feedback': v = rng.chance(0.6) ? 0 : rng.range(-0.6, 0.6); break;
        default: v = rng.next();
      }
      net.setUnit(i, k, cur + (v - cur) * intensity, true);
    }
  }
  net.emit({ k: 'units' });
}

/** Generates a new (or partially replaced) topology. Returns number of active connections. */
export function randomizeTopology(net: Network, r: RandomizerSettings = net.randomizer, rng = new Rng(r.seed || undefined)): number {
  const K = targetCount(r, net.global.maxActive);
  const m = net.matrix;
  const intensity = Math.min(1, Math.max(0, r.intensity));
  // decide which existing connections survive
  const keep: number[] = [];
  for (let i = 0; i < NN; i++) {
    if (m[i * CF + C.active] >= 0.5) {
      if (!rng.chance(intensity)) keep.push(i);
      else m[i * CF + C.active] = 0;
    }
  }
  while (keep.length > K) { const j = rng.int(keep.length); m[keep[j] * CF + C.active] = 0; keep.splice(j, 1); }
  let count = keep.length;
  const indeg = new Int32Array(N);
  for (const i of keep) indeg[cdst(i)]++;
  let guard = 0;
  while (count < K && guard++ < NN * 20) {
    const [s, d] = pickPair(rng, r, indeg);
    const idx = cidx(s, d);
    if (m[idx * CF + C.active] < 0.5) { writeConn(net, idx, r, rng); count++; indeg[d]++; }
    if (count < K && s !== d && rng.chance(r.reciprocalProb)) {
      const rev = cidx(d, s);
      if (m[rev * CF + C.active] < 0.5) { writeConn(net, rev, r, rng); count++; indeg[s]++; }
    }
  }
  if (r.unitParams) randomizeUnits(net, rng, intensity);
  net.emit({ k: 'matrix' });
  return count;
}

/** utility used by tests and the UI */
export function topologyStats(net: Network) {
  let active = 0, self = 0, recip = 0, pos = 0, sumS = 0, maxS = 0;
  for (let i = 0; i < NN; i++) {
    if (!net.isActive(i)) continue;
    active++;
    const s = csrc(i), d = cdst(i);
    if (s === d) self++;
    else if (net.isActive(cidx(d, s))) recip++;
    if (net.getConnI(i, 'polarity') > 0) pos++;
    const st = net.getConnI(i, 'strength');
    sumS += st; if (st > maxS) maxS = st;
  }
  return { active, self, reciprocalPairs: recip / 2, positive: pos, avgStrength: active ? sumS / active : 0, maxStrength: maxS, density: active / NN };
}
