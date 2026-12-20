/**
 * Performance view: a configurable bank of knobs, buttons and faders.
 * Column shape (3 knobs, 2 buttons, 1 fader + master) mirrors a MIDImix strip,
 * but any parameter id can be placed in any slot and the bank has 1–16 columns.
 */
import { N } from '../core/model';
import { SLOTS_PER_COLUMN, slotKind, type Network } from '../core/network';
import { normalizeLayout } from '../core/persist';
import type { Binder } from './controls';
import { h, clear } from './dom';

export class PerformanceView {
  readonly el: HTMLElement;
  private bar = h('div', { class: 'pv-bar' });
  private bank = h('div', { class: 'pv-bank' });
  private edit = false;
  private built = '';
  private datalist: HTMLDataListElement;

  constructor(private net: Network, private b: Binder) {
    this.datalist = h('datalist', { id: 'param-ids' }, b.reg.suggestions().map((s) => h('option', { value: s })));
    this.el = h('div', { class: 'view perf' }, this.bar, this.bank, this.datalist,
      h('div', { class: 'hint' }, 'edit mode: type or pick a parameter id per slot, or press "use last" to take the parameter you last touched anywhere in the interface. ',
        'su.* follows the selected unit, sc.* the selected connection. MIDI LEARN works on every slot.'));
    net.on((e) => { if (e.k === 'layouts' || e.k === 'all') this.built = ''; });
  }

  get layout() {
    if (!this.net.layouts.length) this.net.layouts.push(normalizeLayout({ name: 'layout 1', columns: 8 }));
    this.net.activeLayout = Math.min(this.net.layouts.length - 1, Math.max(0, this.net.activeLayout));
    return this.net.layouts[this.net.activeLayout];
  }

  update() {
    const key = `${this.net.activeLayout}|${this.edit}|${JSON.stringify(this.layout)}`;
    if (key !== this.built) { this.built = key; this.render(); }
  }

  private changed() { this.net.emit({ k: 'layouts' }); this.built = ''; }

  private render() {
    const L = this.layout;
    const sel = h('select', null, this.net.layouts.map((l, i) => h('option', { value: String(i) }, l.name))) as HTMLSelectElement;
    sel.value = String(this.net.activeLayout);
    sel.addEventListener('change', () => { this.net.activeLayout = +sel.value; this.changed(); });
    clear(this.bar).append(
      h('span', { class: 'lab' }, 'layout'), sel,
      h('button', { class: 'small', onclick: () => { this.net.layouts.push(normalizeLayout({ name: `layout ${this.net.layouts.length + 1}`, columns: 8 })); this.net.activeLayout = this.net.layouts.length - 1; this.changed(); } }, 'new'),
      h('button', { class: 'small', onclick: () => { this.net.layouts.push({ ...L, name: `${L.name} copy`, slots: [...L.slots] }); this.net.activeLayout = this.net.layouts.length - 1; this.changed(); } }, 'duplicate'),
      h('button', { class: 'small', onclick: () => { const n = prompt('layout name', L.name); if (n) { L.name = n; this.changed(); } } }, 'rename'),
      h('button', { class: 'small', disabled: this.net.layouts.length < 2, onclick: () => { if (confirm(`delete layout "${L.name}"?`)) { this.net.layouts.splice(this.net.activeLayout, 1); this.net.activeLayout = 0; this.changed(); } } }, 'delete'),
      h('span', { class: 'lab' }, 'columns'),
      h('button', { class: 'small', onclick: () => this.setColumns(L.columns - 1) }, '−'),
      h('span', null, String(L.columns)),
      h('button', { class: 'small', onclick: () => this.setColumns(L.columns + 1) }, '+'),
      h('button', { class: `small${this.edit ? ' on' : ''}`, onclick: () => { this.edit = !this.edit; this.built = ''; } }, this.edit ? 'done editing' : 'edit slots'),
      h('button', { class: 'small', onclick: () => this.fillUnits() }, 'fill: units 0–n'),
    );

    clear(this.bank);
    for (let c = 0; c < L.columns; c++) {
      const col = h('div', { class: 'pv-col' }, h('div', { class: 'pv-colnum' }, String(c + 1)));
      for (let k = 0; k < SLOTS_PER_COLUMN; k++) col.append(this.slot(c * SLOTS_PER_COLUMN + k, slotKind(k)));
      this.bank.append(col);
    }
    const master = h('div', { class: 'pv-col master' }, h('div', { class: 'pv-colnum' }, 'M'));
    master.append(this.slotEl(L.master, 'fader', (id) => { L.master = id; this.changed(); }));
    this.bank.append(master);
  }

  private setColumns(n: number) {
    const L = this.layout;
    const next = normalizeLayout({ ...L, columns: Math.max(1, Math.min(16, n)) });
    Object.assign(L, next);
    this.changed();
  }

  private fillUnits() {
    const L = this.layout;
    for (let c = 0; c < L.columns; c++) {
      const u = Math.min(N - 1, c);
      const ids = [`u.${u}.nonlin`, `u.${u}.intensity`, `u.${u}.time`, `u.${u}.mode`, `u.${u}.feedback`, `u.${u}.outLevel`];
      ids.forEach((id, k) => (L.slots[c * SLOTS_PER_COLUMN + k] = id));
    }
    this.changed();
  }

  private slot(index: number, kind: 'knob' | 'button' | 'fader') {
    const L = this.layout;
    return this.slotEl(L.slots[index], kind, (id) => { L.slots[index] = id; this.changed(); });
  }

  private slotEl(id: string | null, kind: 'knob' | 'button' | 'fader', assign: (id: string | null) => void) {
    const ctl = !id ? h('div', { class: `ctl ${kind} empty` }, h('div', { class: 'k-empty' }, '·'))
      : kind === 'knob' ? this.b.knob(id) : kind === 'fader' ? this.b.fader(id) : this.b.button(id);
    const box = h('div', { class: `pv-slot ${kind}` }, ctl);
    if (this.edit) {
      const inp = h('input', { type: 'text', value: id ?? '', placeholder: 'param id', list: 'param-ids', class: 'pv-id' }) as HTMLInputElement;
      inp.addEventListener('change', () => {
        const v = inp.value.trim();
        if (!v) assign(null);
        else if (this.b.reg.get(v)) assign(v);
        else { inp.classList.add('bad'); }
      });
      box.append(inp,
        h('div', { class: 'row-inline' },
          h('button', { class: 'small', onclick: () => { if (this.b.lastTouched) assign(this.b.lastTouched); } }, 'use last'),
          h('button', { class: 'small', onclick: () => assign(null) }, 'clear')));
    }
    return box;
  }

  /** assign a parameter to the first empty slot of a fitting kind */
  addParam(id: string): boolean {
    const L = this.layout;
    const def = this.b.reg.get(id);
    if (!def) return false;
    const want = def.toggle ? 'button' : 'knob';
    for (let i = 0; i < L.slots.length; i++) {
      if (L.slots[i] === null && slotKind(i % SLOTS_PER_COLUMN) === want) { L.slots[i] = id; this.changed(); return true; }
    }
    for (let i = 0; i < L.slots.length; i++) if (L.slots[i] === null) { L.slots[i] = id; this.changed(); return true; }
    if (L.columns < 16) { this.setColumns(L.columns + 1); return this.addParam(id); }
    return false;
  }
}
