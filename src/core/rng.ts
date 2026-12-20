/** Small seedable PRNG (mulberry32) so randomisation/evolution are reproducible and testable. */
export class Rng {
  private s: number;
  constructor(seed = (Math.random() * 2 ** 32) >>> 0) { this.s = seed >>> 0; }
  /** uniform [0,1) */
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number) { return a + (b - a) * this.next(); }
  int(n: number) { return Math.floor(this.next() * n); }
  chance(p: number) { return this.next() < p; }
  /** approx. normal (mean 0, sd 1) */
  gauss() { let u = 0; for (let i = 0; i < 6; i++) u += this.next(); return (u - 3) * 1.414; }
  get seed() { return this.s; }
}
