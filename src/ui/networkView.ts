/**
 * Network view: all 49 units on a 7×7 lattice with their active connections,
 * plus the full 49×49 matrix. Everything drawn is derived from the model and
 * from meter frames reported by the audio engine — no decorative animation.
 */
import { N, NN, CF, C, MODES, cidx, csrc, cdst, type MeterFrame } from '../core/model';
import type { Network } from '../core/network';
import { h } from './dom';

const GRID = 7;

export class NetworkView {
  readonly el: HTMLElement;
  private graph: HTMLCanvasElement;
  private mat: HTMLCanvasElement;
  private info: HTMLElement;
  private hoverConn = -1;
  private hoverCell = -1;
  highlight: number[] = []; // a feedback path (unit indices) to highlight
  private pos: { x: number; y: number }[] = [];
  private r = 10;

  constructor(private net: Network, private getMeter: () => MeterFrame | null, private onEdit: (idx: number) => void) {
    this.graph = h('canvas', { class: 'graph' });
    this.mat = h('canvas', { class: 'matrix' });
    this.info = h('div', { class: 'hint' });
    const legend = h('div', { class: 'legend' },
      h('span', null, h('i', { class: 'sw pos' }), '+ polarity'),
      h('span', null, h('i', { class: 'sw neg' }), '− polarity'),
      h('span', null, 'line width = |gain|, opacity = measured source level × gain; ring = unit level; pink outline = unit at safety ceiling'),
    );
    this.el = h('div', { class: 'view netview' },
      h('div', { class: 'graph-wrap' }, this.graph),
      h('div', { class: 'matrix-wrap' },
        h('div', { class: 'mat-title' }, 'connection matrix — rows: source, columns: destination. click = select, shift-click = toggle active, alt-click = flip polarity'),
        this.mat, this.info),
      legend,
    );
    this.graph.addEventListener('pointermove', (e) => this.graphMove(e));
    this.graph.addEventListener('pointerleave', () => { this.hoverConn = -1; });
    this.graph.addEventListener('click', (e) => this.graphClick(e));
    this.mat.addEventListener('pointermove', (e) => this.matMove(e));
    this.mat.addEventListener('pointerleave', () => { this.hoverCell = -1; this.info.textContent = ''; });
    this.mat.addEventListener('click', (e) => this.matClick(e));
  }

  private fit(c: HTMLCanvasElement) {
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, hh = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(hh * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(hh * dpr); }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h: hh };
  }

  private layout(w: number, hh: number) {
    const m = 36;
    const s = Math.min(w, hh) - 2 * m;
    const ox = (w - s) / 2, oy = (hh - s) / 2;
    this.r = Math.max(6, s / GRID / 5);
    this.pos = [];
    for (let i = 0; i < N; i++) this.pos.push({ x: ox + ((i % GRID) + 0.5) * (s / GRID), y: oy + (((i / GRID) | 0) + 0.5) * (s / GRID) });
  }

  /** control point for a connection curve (bends so reciprocal pairs separate) */
  private ctrl(s: number, d: number) {
    const a = this.pos[s], b = this.pos[d];
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    const bend = Math.min(40, len * 0.18);
    return { x: mx - (dy / len) * bend, y: my + (dx / len) * bend };
  }

  draw() {
    const meter = this.getMeter();
    const lv = meter?.levels;
    const sat = meter?.sat;
    const { ctx, w, h: hh } = this.fit(this.graph);
    this.layout(w, hh);
    ctx.clearRect(0, 0, w, hh);
    const m = this.net.matrix;
    const hl = new Set<number>();
    for (let k = 0; k < this.highlight.length; k++) hl.add(cidx(this.highlight[k], this.highlight[(k + 1) % this.highlight.length]));

    // connections
    for (let i = 0; i < NN; i++) {
      if (m[i * CF + C.active] < 0.5) continue;
      const s = csrc(i), d = cdst(i);
      const g = m[i * CF + C.strength] * m[i * CF + C.atten];
      const pol = m[i * CF + C.polarity];
      const act = lv ? Math.min(1, Math.sqrt(lv[s] * g * 6)) : 0;
      const alpha = 0.12 + 0.88 * act;
      const sel = i === this.net.selConn || i === this.hoverConn;
      ctx.strokeStyle = hl.has(i) ? '#d9c51a' : pol > 0 ? `rgba(47,111,184,${alpha})` : `rgba(224,36,90,${alpha})`;
      ctx.lineWidth = sel ? 3 : 0.5 + g * 2.5;
      if (hl.has(i)) ctx.lineWidth = 3;
      ctx.beginPath();
      if (s === d) {
        const p = this.pos[s];
        ctx.arc(p.x + this.r * 0.9, p.y - this.r * 0.9, this.r * 0.75, 0, Math.PI * 2);
      } else {
        const a = this.pos[s], b = this.pos[d], c = this.ctrl(s, d);
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(c.x, c.y, b.x, b.y);
        // direction mark at 70 %
        const t = 0.7, x = (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x, y = (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y;
        ctx.moveTo(x + 2, y); ctx.arc(x, y, 2, 0, Math.PI * 2);
      }
      ctx.stroke();
      if (m[i * CF + C.mod] !== 0 && sel) {
        ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]);
      }
    }

    // units
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < N; i++) {
      const p = this.pos[i];
      const l = lv ? lv[i] : 0;
      const ldb = l > 0 ? Math.max(0, Math.min(1, (20 * Math.log10(l) + 80) / 80)) : 0;
      ctx.beginPath(); ctx.arc(p.x, p.y, this.r, 0, Math.PI * 2);
      ctx.fillStyle = '#e6eef0'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = '#33444a'; ctx.stroke();
      // level ring (proportional to measured RMS, log scale −80..0 dB)
      if (ldb > 0) {
        ctx.beginPath(); ctx.arc(p.x, p.y, this.r - 2, -Math.PI / 2, -Math.PI / 2 + ldb * Math.PI * 2);
        ctx.lineWidth = 3; ctx.strokeStyle = '#3fae3f'; ctx.stroke();
      }
      if (sat && sat[i]) { ctx.beginPath(); ctx.arc(p.x, p.y, this.r + 2, 0, Math.PI * 2); ctx.lineWidth = 1.5; ctx.strokeStyle = '#e0245a'; ctx.stroke(); }
      if (i === this.net.selUnit) { ctx.beginPath(); ctx.arc(p.x, p.y, this.r + 5, 0, Math.PI * 2); ctx.lineWidth = 2; ctx.strokeStyle = '#141414'; ctx.stroke(); }
      ctx.fillStyle = '#111';
      ctx.fillText(String(i), p.x, p.y);
    }
    if (this.hoverConn >= 0) {
      const s = csrc(this.hoverConn), d = cdst(this.hoverConn);
      ctx.textAlign = 'left'; ctx.fillStyle = '#111';
      ctx.fillText(`${s} → ${d}  gain ${(this.net.connGain(this.hoverConn)).toFixed(3)}`, 8, 12);
    }
    this.drawMatrix(lv);
  }

  private drawMatrix(lv?: Float32Array) {
    const { ctx, w, h: hh } = this.fit(this.mat);
    const s = Math.floor(Math.min(w, hh) / N);
    const ox = Math.floor((w - s * N) / 2), oy = 0;
    ctx.clearRect(0, 0, w, hh);
    ctx.fillStyle = '#e6eef0';
    ctx.fillRect(ox, oy, s * N, s * N);
    const m = this.net.matrix;
    for (let i = 0; i < NN; i++) {
      if (m[i * CF + C.active] < 0.5) continue;
      const r = csrc(i), c = cdst(i);
      const g = m[i * CF + C.strength] * m[i * CF + C.atten];
      const act = lv ? Math.min(1, Math.sqrt(lv[r] * g * 6)) : 0;
      const a = 0.25 + 0.75 * Math.max(g, act);
      ctx.fillStyle = m[i * CF + C.polarity] > 0 ? `rgba(47,111,184,${a})` : `rgba(224,36,90,${a})`;
      ctx.fillRect(ox + c * s, oy + r * s, s - (s > 4 ? 1 : 0), s - (s > 4 ? 1 : 0));
    }
    // grid every 7
    ctx.strokeStyle = 'rgba(0,0,0,0.15)'; ctx.lineWidth = 1;
    for (let k = 0; k <= N; k += 7) {
      ctx.beginPath(); ctx.moveTo(ox + k * s + 0.5, oy); ctx.lineTo(ox + k * s + 0.5, oy + N * s); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(ox, oy + k * s + 0.5); ctx.lineTo(ox + N * s, oy + k * s + 0.5); ctx.stroke();
    }
    // diagonal (self-connections)
    ctx.strokeStyle = 'rgba(29,95,209,0.25)';
    ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox + N * s, oy + N * s); ctx.stroke();
    const mark = (i: number, col: string) => {
      if (i < 0) return;
      ctx.strokeStyle = col; ctx.lineWidth = 1.5;
      ctx.strokeRect(ox + cdst(i) * s - 0.5, oy + csrc(i) * s - 0.5, s + 1, s + 1);
    };
    mark(this.net.selConn, '#141414');
    mark(this.hoverCell, '#d9c51a');
    // selected unit row / column
    ctx.fillStyle = 'rgba(236,217,35,0.18)';
    ctx.fillRect(ox, oy + this.net.selUnit * s, N * s, s);
    ctx.fillRect(ox + this.net.selUnit * s, oy, s, N * s);
    (this.mat as any)._geom = { ox, oy, s };
  }

  private cellAt(e: PointerEvent | MouseEvent) {
    const g = (this.mat as any)._geom; if (!g) return -1;
    const rect = this.mat.getBoundingClientRect();
    const c = Math.floor((e.clientX - rect.left - g.ox) / g.s), r = Math.floor((e.clientY - rect.top - g.oy) / g.s);
    if (r < 0 || r >= N || c < 0 || c >= N) return -1;
    return cidx(r, c);
  }
  private matMove(e: PointerEvent) {
    this.hoverCell = this.cellAt(e);
    if (this.hoverCell < 0) { this.info.textContent = ''; return; }
    const i = this.hoverCell;
    const act = this.net.isActive(i);
    this.info.textContent = `${csrc(i)} → ${cdst(i)}  ${act ? `active  gain ${this.net.connGain(i).toFixed(3)}` : 'inactive'}   [${MODES[this.net.getUnit(csrc(i), 'mode')]} → ${MODES[this.net.getUnit(cdst(i), 'mode')]}]`;
  }
  private matClick(e: MouseEvent) {
    const i = this.cellAt(e);
    if (i < 0) return;
    if (e.shiftKey) { this.net.setConnI(i, 'active', this.net.isActive(i) ? 0 : 1); this.onEdit(i); }
    else if (e.altKey) { this.net.setConnI(i, 'polarity', -this.net.getConnI(i, 'polarity')); }
    this.net.select(csrc(i), i);
  }

  private nearest(e: PointerEvent | MouseEvent) {
    const rect = this.graph.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    for (let i = 0; i < N; i++) { const p = this.pos[i]; if (p && Math.hypot(p.x - x, p.y - y) <= this.r + 2) return { unit: i, conn: -1 }; }
    let best = -1, bd = 6;
    const m = this.net.matrix;
    for (let i = 0; i < NN; i++) {
      if (m[i * CF + C.active] < 0.5) continue;
      const s = csrc(i), d = cdst(i);
      let dist: number;
      if (s === d) { const p = this.pos[s]; dist = Math.abs(Math.hypot(p.x + this.r * 0.9 - x, p.y - this.r * 0.9 - y) - this.r * 0.75); }
      else {
        const a = this.pos[s], b = this.pos[d], c = this.ctrl(s, d);
        dist = Infinity;
        for (let t = 0.05; t < 0.96; t += 0.05) {
          const px = (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x, py = (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y;
          const dd = Math.hypot(px - x, py - y); if (dd < dist) dist = dd;
        }
      }
      if (dist < bd) { bd = dist; best = i; }
    }
    return { unit: -1, conn: best };
  }
  private graphMove(e: PointerEvent) { this.hoverConn = this.nearest(e).conn; }
  private graphClick(e: MouseEvent) {
    const n = this.nearest(e);
    if (n.unit >= 0) this.net.select(n.unit);
    else if (n.conn >= 0) this.net.select(csrc(n.conn), n.conn);
  }
}
