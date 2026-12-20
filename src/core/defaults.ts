/** The default initial network: sparse, low-gain, safe to activate. */
import { N, MODE_COUNT, cidx } from './model';
import { Network } from './network';
import { defaultLayout } from './persist';
import { Rng } from './rng';

export function buildDefaultNetwork(net = new Network()): Network {
  const rng = new Rng(4949);
  net.clearUnits();
  net.clearMatrix(false);
  for (let i = 0; i < N; i++) {
    net.setUnit(i, 'mode', (i * 7) % MODE_COUNT, true); // spread the operation types structurally
    net.setUnit(i, 'nonlin', 0.2 + rng.next() * 0.4, true);
    net.setUnit(i, 'intensity', rng.next(), true);
    net.setUnit(i, 'time', 0.2 + rng.next() * 0.6, true);
    net.setUnit(i, 'outLevel', i % 3 === 0 ? 0.6 : 0.15, true);
    net.setUnit(i, 'pan', ((i % 7) - 3) / 3.5, true);
    net.setUnit(i, 'extRoute', i < 7 ? 0.5 : 0, true);
  }
  // directed ring with alternating polarity + a few deterministic long-range links
  for (let i = 0; i < N; i++) {
    const a = cidx(i, (i + 1) % N);
    net.setConnI(a, 'active', 1, true);
    net.setConnI(a, 'strength', 0.45, true);
    net.setConnI(a, 'polarity', i % 2 ? -1 : 1, true);
    if (i % 4 === 0) net.setConnI(a, 'delay', 0.2 + rng.next() * 0.3, true);
  }
  for (let k = 0; k < 40; k++) {
    const s = rng.int(N), d = rng.int(N);
    const idx = cidx(s, d);
    net.setConnI(idx, 'active', 1, true);
    net.setConnI(idx, 'strength', 0.1 + rng.next() * 0.3, true);
    net.setConnI(idx, 'polarity', rng.chance(0.5) ? 1 : -1, true);
    if (rng.chance(0.3)) net.setConnI(idx, 'mod', rng.range(-0.8, 0.8), true);
    if (rng.chance(0.25)) net.setConnI(idx, 'filter', rng.next() * 0.6, true);
  }
  net.layouts = [defaultLayout()];
  net.activeLayout = 0;
  net.name = 'default';
  net.emit({ k: 'all' });
  return net;
}
