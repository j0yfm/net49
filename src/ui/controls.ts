/**
 * Parameter-bound controls. Every control carries data-param="<id>" so it can
 * be MIDI-learnt, assigned to the performance bank, and kept in sync.
 */
import { h } from './dom';
import { fromNorm, toNorm, type ParamDef, type ParamRegistry } from '../core/params';

interface Bound { el: HTMLElement; update(): void }

export class Binder {
  private items: Bound[] = [];
  lastTouched: string | null = null;
  onTouch: ((id: string) => void) | null = null;
  constructor(public reg: ParamRegistry) {}

  add(el: HTMLElement, update: () => void) { this.items.push({ el, update }); update(); }

  refresh() {
    const keep: Bound[] = [];
    for (const b of this.items) {
      if (!b.el.isConnected) continue;
      keep.push(b);
      if (b.el.offsetParent !== null || b.el.closest('details[open]')) b.update();
    }
    this.items = keep;
  }

  touch(id: string) { this.lastTouched = id; this.onTouch?.(id); }

  /* ---------- horizontal slider row: label | slider | value ---------- */
  row(id: string, labelOverride?: string): HTMLElement {
    const def = this.reg.get(id);
    if (!def) return h('div', { class: 'ctl missing' }, `? ${id}`);
    if (def.toggle) return this.toggleRow(id, labelOverride);
    const lab = h('span', { class: 'lab', title: id }, labelOverride ?? def.label);
    const steps = def.integer ? def.max - def.min : 1000;
    const input = h('input', { type: 'range', min: 0, max: steps, step: 1 }) as HTMLInputElement;
    const val = h('span', { class: 'val' });
    const el = h('div', { class: 'ctl row', dataset: { param: id } }, lab, input, val);
    let dragging = false;
    input.addEventListener('pointerdown', () => { dragging = true; this.touch(id); });
    input.addEventListener('pointerup', () => { dragging = false; });
    input.addEventListener('input', () => { def.set(def.integer ? def.min + +input.value : fromNorm(def, +input.value / steps)); val.textContent = def.format(def.get()); });
    // fine numeric entry
    val.addEventListener('dblclick', () => {
      const s = prompt(`${def.label} (${def.min} … ${def.max})`, String(def.get()));
      if (s !== null && s.trim() !== '' && Number.isFinite(+s)) def.set(+s);
    });
    this.add(el, () => {
      const v = def.get();
      if (!dragging) input.value = String(def.integer ? v - def.min : Math.round(toNorm(def, v) * steps));
      val.textContent = def.format(v);
      if (labelOverride === undefined) lab.textContent = def.label;
    });
    return el;
  }

  toggleRow(id: string, labelOverride?: string): HTMLElement {
    const def = this.reg.get(id);
    if (!def) return h('div', { class: 'ctl missing' }, `? ${id}`);
    const btn = h('button', { class: 'tog' });
    const el = h('div', { class: 'ctl row', dataset: { param: id } }, h('span', { class: 'lab' }, labelOverride ?? def.label), btn);
    bindButton(this, def, btn, id);
    return el;
  }

  /* ---------- select for integer params with labelled options (e.g. mode) ---------- */
  select(id: string, options: readonly string[], labelOverride?: string): HTMLElement {
    const def = this.reg.get(id);
    if (!def) return h('div', { class: 'ctl missing' }, `? ${id}`);
    const sel = h('select', null, options.map((o, i) => h('option', { value: String(i) }, `${i} ${o}`))) as HTMLSelectElement;
    const el = h('div', { class: 'ctl row', dataset: { param: id } }, h('span', { class: 'lab' }, labelOverride ?? def.label), sel);
    sel.addEventListener('pointerdown', () => this.touch(id));
    sel.addEventListener('change', () => def.set(+sel.value));
    this.add(el, () => { const v = String(Math.round(def.get())); if (document.activeElement !== sel && sel.value !== v) sel.value = v; });
    return el;
  }

  /* ---------- knob (vertical drag, wheel, double-click to type) ---------- */
  knob(id: string): HTMLElement {
    const def = this.reg.get(id);
    const wrap = h('div', { class: 'ctl knob', dataset: { param: id } });
    if (!def) { wrap.append(h('div', { class: 'k-empty' }, '—'), h('div', { class: 'k-lab' }, id)); return wrap; }
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 40 40');
    svg.setAttribute('class', 'k-svg');
    const track = document.createElementNS(ns, 'path');
    track.setAttribute('class', 'k-track');
    const arc = document.createElementNS(ns, 'path');
    arc.setAttribute('class', 'k-arc');
    const tick = document.createElementNS(ns, 'line');
    tick.setAttribute('class', 'k-tick');
    svg.append(track, arc, tick);
    track.setAttribute('d', arcPath(0, 1));
    const lab = h('div', { class: 'k-lab', title: id });
    const val = h('div', { class: 'k-val' });
    wrap.append(svg, val, lab);
    let startY = 0, startN = 0, drag = false;
    svg.addEventListener('pointerdown', (e) => {
      this.touch(id);
      drag = true; startY = e.clientY; startN = toNorm(def, def.get());
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const scale = e.shiftKey ? 1000 : 200;
      def.set(fromNorm(def, startN + (startY - e.clientY) / scale));
    });
    svg.addEventListener('pointerup', () => { drag = false; });
    svg.addEventListener('wheel', (e) => { e.preventDefault(); def.set(fromNorm(def, toNorm(def, def.get()) - Math.sign(e.deltaY) * (e.shiftKey ? 0.002 : 0.02))); }, { passive: false });
    svg.addEventListener('dblclick', () => {
      const s = prompt(`${def.label} (${def.min} … ${def.max})`, String(def.get()));
      if (s !== null && s.trim() !== '' && Number.isFinite(+s)) def.set(+s);
    });
    this.add(wrap, () => {
      const n = toNorm(def, def.get());
      arc.setAttribute('d', arcPath(0, n));
      const a = (-135 + 270 * n) * (Math.PI / 180);
      tick.setAttribute('x1', String(20 + Math.sin(a) * 6)); tick.setAttribute('y1', String(20 - Math.cos(a) * 6));
      tick.setAttribute('x2', String(20 + Math.sin(a) * 13)); tick.setAttribute('y2', String(20 - Math.cos(a) * 13));
      val.textContent = def.format(def.get());
      lab.textContent = def.short;
    });
    return wrap;
  }

  /* ---------- vertical fader ---------- */
  fader(id: string): HTMLElement {
    const def = this.reg.get(id);
    const wrap = h('div', { class: 'ctl fader', dataset: { param: id } });
    if (!def) { wrap.append(h('div', { class: 'k-empty' }, '—'), h('div', { class: 'k-lab' }, id)); return wrap; }
    const input = h('input', { type: 'range', min: 0, max: 1000, step: 1, class: 'vfader' }) as HTMLInputElement;
    const val = h('div', { class: 'k-val' });
    const lab = h('div', { class: 'k-lab', title: id });
    wrap.append(input, val, lab);
    let dragging = false;
    input.addEventListener('pointerdown', () => { dragging = true; this.touch(id); });
    input.addEventListener('pointerup', () => { dragging = false; });
    input.addEventListener('input', () => def.set(fromNorm(def, +input.value / 1000)));
    this.add(wrap, () => {
      if (!dragging) input.value = String(Math.round(toNorm(def, def.get()) * 1000));
      val.textContent = def.format(def.get());
      lab.textContent = def.short;
    });
    return wrap;
  }

  /* ---------- bank button ---------- */
  button(id: string): HTMLElement {
    const def = this.reg.get(id);
    const wrap = h('div', { class: 'ctl bbtn', dataset: { param: id } });
    if (!def) { wrap.append(h('button', { class: 'tog', disabled: true }, '—'), h('div', { class: 'k-lab' }, id)); return wrap; }
    const btn = h('button', { class: 'tog' });
    const lab = h('div', { class: 'k-lab', title: id });
    wrap.append(btn, lab);
    bindButton(this, def, btn, id);
    this.add(wrap, () => { lab.textContent = def.short; });
    return wrap;
  }
}

function bindButton(b: Binder, def: ParamDef, btn: HTMLButtonElement, id: string) {
  if (def.action) {
    btn.textContent = def.label;
    btn.classList.add('action');
    btn.addEventListener('pointerdown', () => { b.touch(id); def.set(1); btn.classList.add('on'); });
    const up = () => { def.set(0); btn.classList.remove('on'); };
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointerleave', up);
    btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { def.set(1); def.set(0); } });
    return;
  }
  btn.addEventListener('pointerdown', () => b.touch(id));
  btn.addEventListener('click', () => {
    if (def.toggle || def.integer) def.set(toNorm(def, def.get()) >= 0.5 ? def.min : def.max);
    else def.set(toNorm(def, def.get()) >= 0.5 ? def.min : def.max);
  });
  b.add(btn, () => {
    const on = toNorm(def, def.get()) >= 0.5;
    btn.classList.toggle('on', on);
    btn.textContent = def.toggle ? (on ? 'on' : 'off') : def.format(def.get());
  });
}

function arcPath(a0: number, a1: number) {
  const r = 15, cx = 20, cy = 20;
  const s = (-135 + 270 * a0) * (Math.PI / 180), e = (-135 + 270 * Math.max(a0 + 0.0001, a1)) * (Math.PI / 180);
  const x0 = cx + Math.sin(s) * r, y0 = cy - Math.cos(s) * r, x1 = cx + Math.sin(e) * r, y1 = cy - Math.cos(e) * r;
  const large = e - s > Math.PI ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
