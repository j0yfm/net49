/**
 * Circuit view: the selected unit, its incoming and outgoing connections, the
 * selected connection, and an examiner for feedback loops through the unit.
 */
import { N, CF, C, MODES, cidx, csrc, cdst, type MeterFrame, type ConnKey } from '../core/model';
import type { Network } from '../core/network';
import { fromNorm, toNorm } from '../core/params';
import type { Binder } from './controls';
import { h, clear } from './dom';

export class CircuitView {
  readonly el: HTMLElement;
  private unitBox = h('div', { class: 'cv-unit' });
  private connBox = h('div', { class: 'cv-conn' });
  private inBox = h('div', { class: 'cv-list' });
  private outBox = h('div', { class: 'cv-list' });
  private loopBox = h('div', { class: 'cv-loops' });
  private scope = h('canvas', { class: 'scope' });
  private meterEl = h('div', { class: 'cv-meter' });
  private loopLen = 4;
  private builtFor = '';

  constructor(
    private net: Network, private b: Binder, private getMeter: () => MeterFrame | null,
    private setHighlight: (path: number[]) => void, private sendToBank: (id: string) => void,
    private onConnCreated: (idx: number) => void,
  ) {
    this.el = h('div', { class: 'view circuit' },
      h('div', { class: 'cv-col' }, h('h3', null, 'selected unit'), this.unitBox, this.meterEl, this.scope,
        h('h3', null, 'selected connection'), this.connBox),
      h('div', { class: 'cv-col wide' }, h('h3', null, 'incoming'), this.inBox, h('h3', null, 'outgoing'), this.outBox),
      h('div', { class: 'cv-col' }, h('h3', null, 'feedback paths through unit'), this.loopBox),
    );
  }

  private sig() {
    // rebuild key: selection + topology of the selected unit
    const u = this.net.selUnit;
    let s = `${u}|${this.net.selConn}|`;
    for (let k = 0; k < N; k++) s += (this.net.isActive(cidx(k, u)) ? 1 : 0) + '' + (this.net.isActive(cidx(u, k)) ? 1 : 0);
    return s;
  }

  update() {
    const sig = this.sig();
    if (sig !== this.builtFor) { this.builtFor = sig; this.build(); }
    this.drawScope();
  }

  private build() {
    const u = this.net.selUnit;
    const b = this.b;
    clear(this.unitBox).append(
      h('div', { class: 'cv-title' }, `unit ${u}`, h('button', { class: 'small', onclick: () => this.sendToBank(`u.${u}.nonlin`) }, '→ bank (nonlin)')),
      b.select(`u.${u}.mode`, MODES, 'processing mode'),
      ...(['inGain', 'outGain', 'bias', 'nonlin', 'feedback', 'intensity', 'time', 'atten', 'excite', 'outLevel', 'pan', 'extRoute'] as const)
        .map((k) => withBank(b.row(`u.${u}.${k}`, k), () => this.sendToBank(`u.${u}.${k}`))),
    );

    const ci = this.net.selConn;
    clear(this.connBox);
    if (ci < 0) this.connBox.append(h('div', { class: 'hint' }, 'click a line in the network view, a matrix cell, or a row below'));
    else {
      const s = csrc(ci), d = cdst(ci);
      this.connBox.append(
        h('div', { class: 'cv-title' }, `${s} → ${d}${s === d ? ' (self)' : this.net.isActive(cidx(d, s)) ? ' (reciprocal)' : ''}`,
          h('button', { class: 'small', onclick: () => this.net.select(s) }, `go to ${s}`),
          h('button', { class: 'small', onclick: () => this.net.select(d, ci) }, `go to ${d}`)),
        ...(['active', 'strength', 'polarity', 'atten', 'delay', 'filter', 'mod'] as ConnKey[])
          .map((k) => withBank(k === 'polarity' ? b.toggleRow(`c.${s}.${d}.${k}`) : b.row(`c.${s}.${d}.${k}`), () => this.sendToBank(`c.${s}.${d}.${k}`))),
      );
    }

    this.buildList(this.inBox, true);
    this.buildList(this.outBox, false);
    this.buildLoops();
  }

  private buildList(box: HTMLElement, incoming: boolean) {
    const u = this.net.selUnit;
    clear(box);
    const head = h('div', { class: 'cl-row head' }, h('span', null, incoming ? 'from' : 'to'), h('span', null, 'on'), h('span', null, 'strength'), h('span', null, '±'), h('span', null, 'atten'), h('span', null, 'delay'), h('span', null, 'filter'), h('span', null, 'mod'), h('span', null, 'level'));
    box.append(head);
    let n = 0;
    for (let k = 0; k < N; k++) {
      const idx = incoming ? cidx(k, u) : cidx(u, k);
      if (!this.net.isActive(idx)) continue;
      n++;
      box.append(this.connRow(idx, k));
    }
    if (!n) box.append(h('div', { class: 'hint' }, 'none'));
    // add connection
    const sel = h('select', null, Array.from({ length: N }, (_, i) => h('option', { value: String(i) }, String(i)))) as HTMLSelectElement;
    sel.value = String(u);
    box.append(h('div', { class: 'cl-add' }, incoming ? 'add from ' : 'add to ', sel,
      h('button', { class: 'small', onclick: () => {
        const other = +sel.value;
        const idx = incoming ? cidx(other, u) : cidx(u, other);
        this.net.setConnI(idx, 'active', 1);
        this.onConnCreated(idx);
        this.net.select(null, idx);
      } }, 'connect')));
  }

  private connRow(idx: number, other: number) {
    const s = csrc(idx), d = cdst(idx);
    const mini = (key: ConnKey) => {
      const id = `c.${s}.${d}.${key}`;
      const def = this.b.reg.get(id)!;
      const inp = h('input', { type: 'range', min: 0, max: 1000, title: `${def.label}` }) as HTMLInputElement;
      const wrap = h('span', { class: 'ctl mini', dataset: { param: id } }, inp);
      let drag = false;
      inp.addEventListener('pointerdown', () => { drag = true; this.b.touch(id); });
      inp.addEventListener('pointerup', () => { drag = false; });
      inp.addEventListener('input', () => def.set(fromNorm(def, +inp.value / 1000)));
      this.b.add(wrap, () => { if (!drag) inp.value = String(Math.round(toNorm(def, def.get()) * 1000)); inp.title = `${def.label}: ${def.format(def.get())}`; });
      return wrap;
    };
    const tog = (key: ConnKey, onTxt: string, offTxt: string) => {
      const id = `c.${s}.${d}.${key}`;
      const def = this.b.reg.get(id)!;
      const btn = h('button', { class: 'tog small' });
      const wrap = h('span', { class: 'ctl', dataset: { param: id } }, btn);
      btn.addEventListener('pointerdown', () => this.b.touch(id));
      btn.addEventListener('click', () => def.set(key === 'polarity' ? -def.get() : def.get() >= 0.5 ? 0 : 1));
      this.b.add(wrap, () => { const v = def.get(); const on = key === 'polarity' ? v > 0 : v >= 0.5; btn.textContent = on ? onTxt : offTxt; btn.classList.toggle('on', on); });
      return wrap;
    };
    const lvl = h('span', { class: 'lvl' });
    this.b.add(lvl, () => {
      const m = this.getMeter();
      const v = m ? m.levels[s] * Math.abs(this.net.connGain(idx)) * this.net.global.maxConnGain : 0;
      lvl.textContent = v > 0 ? `${(20 * Math.log10(v)).toFixed(0)}` : '−∞';
    });
    const row = h('div', { class: `cl-row${idx === this.net.selConn ? ' sel' : ''}` },
      h('button', { class: 'small link', onclick: () => this.net.select(null, idx) }, `${other}${s === d ? '↺' : ''}`),
      tog('active', '●', '○'), mini('strength'), tog('polarity', '+', '−'), mini('atten'), mini('delay'), mini('filter'), mini('mod'), lvl);
    return row;
  }

  private buildLoops() {
    const u = this.net.selUnit;
    clear(this.loopBox);
    const lenSel = h('select', null, [1, 2, 3, 4, 5, 6].map((n) => h('option', { value: String(n) }, String(n)))) as HTMLSelectElement;
    lenSel.value = String(this.loopLen);
    lenSel.addEventListener('change', () => { this.loopLen = +lenSel.value; this.buildLoops(); });
    const loops = findLoops(this.net, u, this.loopLen, 300);
    this.loopBox.append(
      h('div', { class: 'row-inline' }, 'max length ', lenSel, h('button', { class: 'small', onclick: () => this.setHighlight([]) }, 'clear highlight')),
      h('div', { class: 'hint' }, `${loops.length}${loops.length >= 300 ? '+' : ''} simple cycles through unit ${u}. loop gain = product of signed connection gains (before nonlinearities).`),
    );
    const list = h('div', { class: 'loops' });
    for (const L of loops.slice(0, 120)) {
      const g = L.gain;
      list.append(h('div', { class: `loop${Math.abs(g) >= 1 ? ' hot' : ''}`, onclick: () => this.setHighlight(L.path) },
        h('span', { class: 'lp' }, [...L.path, L.path[0]].join('→')),
        h('span', { class: 'lg' }, `${g >= 0 ? '+' : ''}${g.toFixed(3)}`)));
    }
    this.loopBox.append(list);
  }

  private drawScope() {
    const m = this.getMeter();
    const c = this.scope;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, hh = c.clientHeight;
    if (!w) return;
    if (c.width !== w * dpr) { c.width = w * dpr; c.height = hh * dpr; }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hh);
    ctx.strokeStyle = '#141414'; ctx.beginPath(); ctx.moveTo(0, hh / 2); ctx.lineTo(w, hh / 2); ctx.stroke();
    const u = this.net.selUnit;
    if (m && m.probe === u) {
      const sc = m.scope; const ceil = this.net.global.unitCeiling;
      ctx.strokeStyle = '#e0245a'; ctx.lineWidth = 1; ctx.beginPath();
      for (let i = 0; i < sc.length; i++) { const x = (i / (sc.length - 1)) * w, y = hh / 2 - (sc[i] / ceil) * (hh / 2 - 2); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.stroke();
      const l = m.levels[u], p = m.peaks[u];
      this.meterEl.textContent = `rms ${l > 0 ? (20 * Math.log10(l)).toFixed(1) : '−∞'} dB   peak ${p > 0 ? (20 * Math.log10(p)).toFixed(1) : '−∞'} dB   ${m.sat[u] ? 'AT CEILING' : ''}   probe: unit ${u} (±${ceil} full scale, ${m.scope.length} samples)`;
    } else this.meterEl.textContent = m ? 'probe switching…' : 'engine stopped — no measured signal';
  }
}

function withBank(el: HTMLElement, fn: () => void) {
  el.append(h('button', { class: 'small bank', title: 'send to performance bank', onclick: fn }, '⇢'));
  return el;
}

export interface Loop { path: number[]; gain: number }

/** enumerate simple directed cycles that start and end at `u` (bounded) */
export function findLoops(net: Network, u: number, maxLen: number, limit: number): Loop[] {
  const out: Loop[] = [];
  const m = net.matrix;
  const onPath = new Uint8Array(N);
  const path: number[] = [u];
  onPath[u] = 1;
  const k = net.global.maxConnGain;
  const dfs = (node: number, gain: number) => {
    if (out.length >= limit) return;
    for (let d = 0; d < N; d++) {
      const idx = node * N + d;
      if (m[idx * CF + C.active] < 0.5) continue;
      const g = gain * net.connGain(idx) * k;
      if (d === u) { out.push({ path: [...path], gain: g }); if (out.length >= limit) return; continue; }
      if (onPath[d] || path.length >= maxLen) continue;
      onPath[d] = 1; path.push(d);
      dfs(d, g);
      path.pop(); onPath[d] = 0;
    }
  };
  dfs(u, 1);
  out.sort((a, b) => Math.abs(b.gain) - Math.abs(a.gain));
  return out;
}
