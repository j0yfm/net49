import './styles.css';
import { N, NN, MODE_COUNT, csrc } from './core/model';
import { Network } from './core/network';
import { buildDefaultNetwork } from './core/defaults';
import { ParamRegistry, type Actions } from './core/params';
import { randomizeTopology, randomizeUnits } from './core/randomize';
import { Evolver, applyEvolution } from './core/evolve';
import { serialize, deserialize, saveSession, loadSession } from './core/persist';
import { Rng } from './core/rng';
import { AudioEngine } from './audio/engine';
import { MidiManager } from './midi/midi';
import { Binder } from './ui/controls';
import { h } from './ui/dom';
import { NetworkView } from './ui/networkView';
import { CircuitView } from './ui/circuitView';
import { PerformanceView } from './ui/performanceView';
import { buildSidebar } from './ui/panels';

type ViewName = 'network' | 'circuit' | 'performance';

export class App {
  net = new Network();
  evolver = new Evolver();
  engine: AudioEngine;
  reg: ParamRegistry;
  binder: Binder;
  midi: MidiManager;
  actions: Actions;
  ticks: (() => void)[] = [];
  slowTicks: (() => void)[] = [];
  evoLog: string[] = [];
  view: ViewName = 'network';
  private dirty = false;
  private netView!: NetworkView;
  private circuitView!: CircuitView;
  private perfView!: PerformanceView;
  private clipHold = 0;

  constructor(root: HTMLElement) {
    const restored = loadSession();
    if (restored) { try { deserialize(this.net, restored); } catch { buildDefaultNetwork(this.net); } }
    else buildDefaultNetwork(this.net);
    this.evolver.markAll(this.net, now());

    this.engine = new AudioEngine(this.net);
    const sel = () => this.net.selUnit;
    const stepConn = (dir: number) => {
      const start = this.net.selConn < 0 ? (dir > 0 ? -1 : NN) : this.net.selConn;
      for (let k = 1; k <= NN; k++) {
        const i = (((start + dir * k) % NN) + NN) % NN;
        if (this.net.isActive(i)) { this.net.select(csrc(i), i); return; }
      }
    };
    this.actions = {
      impulse: { label: 'impulse all', run: () => this.engine.impulse(-1, this.net.excitation.impulseAmp) },
      impulseSel: { label: 'impulse sel.', run: () => this.engine.impulse(sel(), this.net.excitation.impulseAmp) },
      randomize: { label: 'randomise', run: () => { randomizeTopology(this.net); this.evolver.markAll(this.net, now()); } },
      randomizeUnits: { label: 'rand. units', run: () => randomizeUnits(this.net, new Rng(), this.net.randomizer.intensity) },
      clearMatrix: { label: 'clear conns', run: () => { if (confirm('deactivate all 2,401 connections?')) this.net.clearMatrix(); } },
      freeze: { label: 'freeze', run: () => this.net.setEvolution({ enabled: false }) },
      evolveStep: { label: 'evolve step', run: () => this.evolveOnce() },
      reset: { label: 'reset state', run: () => this.engine.reset() },
      panic: { label: 'EMERGENCY', run: () => this.panic() },
      nextUnit: { label: 'next unit', run: () => this.net.select((sel() + 1) % N) },
      prevUnit: { label: 'prev unit', run: () => this.net.select((sel() + N - 1) % N) },
      nextMode: { label: 'next mode', run: () => this.net.setUnit(sel(), 'mode', (this.net.getUnit(sel(), 'mode') + 1) % MODE_COUNT) },
      selectNextConn: { label: 'next conn', run: () => stepConn(1) },
      selectPrevConn: { label: 'prev conn', run: () => stepConn(-1) },
    };
    this.reg = new ParamRegistry(this.net, this.actions);
    this.binder = new Binder(this.reg);
    this.midi = new MidiManager(this.net, this.reg);

    this.net.on((e) => { if (e.k !== 'selection') this.dirty = true; });
    this.build(root);
    this.loops();
    this.keyboard();
    this.learnCapture();
    if (this.midi.supported) void this.midi.request();
  }

  /* ------------------------------------------------------------------ UI */
  private build(root: HTMLElement) {
    const engineBtn = h('button', { class: 'start' }, 'START AUDIO');
    engineBtn.addEventListener('click', async () => {
      if (this.engine.state === 'running') await this.engine.stop();
      else { await this.engine.start(); if (this.net.io.inputEnabled) this.engine.attachInput(); }
    });
    const panicBtn = h('button', { class: 'panic', title: 'Escape key' }, 'EMERGENCY STOP');
    panicBtn.addEventListener('click', () => (this.engine.panicked ? this.engine.releasePanic() : this.panic()));
    const learnBtn = h('button', { class: 'learn' }, 'MIDI LEARN');
    learnBtn.addEventListener('click', () => (this.midi.learning ? this.midi.stopLearn() : this.midi.startLearn()));
    const meters = h('div', { class: 'meters mono' });
    const outBar = h('div', { class: 'bar' }, h('i'));
    const clip = h('span', { class: 'clip' }, 'CLIP');
    const tabs = (['network', 'circuit', 'performance'] as ViewName[]).map((v) => {
      const t = h('button', { class: 'tab', onclick: () => this.setView(v) }, v);
      t.dataset.view = v;
      return t;
    });
    const header = h('header', null,
      h('div', { class: 'brand' }, h('b', null, '49'), h('span', null, 'nonlinear feedback network')),
      engineBtn, panicBtn,
      h('div', { class: 'hdr-master' }, this.binder.row('g.masterGain', 'master'), this.binder.toggleRow('g.mute', 'mute')),
      outBar, clip, meters, learnBtn, h('nav', null, tabs));

    this.netView = new NetworkView(this.net, () => this.engine.lastMeter, (idx) => this.evolver.touch(idx, now()));
    this.circuitView = new CircuitView(this.net, this.binder, () => this.engine.lastMeter,
      (p) => { this.netView.highlight = p; }, (id) => { if (this.perfView.addParam(id)) this.flash(`added ${id} to the performance bank`); },
      (idx) => this.evolver.touch(idx, now()));
    this.perfView = new PerformanceView(this.net, this.binder);
    const main = h('main', null, this.netView.el, this.circuitView.el, this.perfView.el);
    const toast = h('div', { class: 'toast' });
    (this as any)._toast = toast;
    root.append(header, h('div', { class: 'body' }, buildSidebar(this), main), toast);
    this.setView('network');

    this.ticks.push(() => {
      const st = this.engine.state;
      engineBtn.textContent = st === 'running' ? 'STOP AUDIO' : st === 'starting' ? 'starting…' : 'START AUDIO';
      engineBtn.classList.toggle('on', st === 'running');
      panicBtn.textContent = this.engine.panicked ? 'RELEASE STOP' : 'EMERGENCY STOP';
      panicBtn.classList.toggle('on', this.engine.panicked);
      learnBtn.classList.toggle('on', this.midi.learning);
      learnBtn.textContent = this.midi.learning ? (this.midi.learnTarget ? `LEARN → ${this.midi.learnTarget}` : 'LEARN: click a control') : 'MIDI LEARN';
      document.body.classList.toggle('learning', this.midi.learning);
      document.querySelectorAll('.learn-target').forEach((e) => e.classList.remove('learn-target'));
      if (this.midi.learnTarget) document.querySelectorAll(`[data-param="${CSS.escape(this.midi.learnTarget)}"]`).forEach((e) => e.classList.add('learn-target'));
      const m = this.engine.lastMeter;
      if (m && st === 'running') {
        const pk = m.outPeak > 0 ? 20 * Math.log10(m.outPeak) : -120;
        (outBar.firstChild as HTMLElement).style.width = `${Math.max(0, Math.min(100, ((pk + 60) / 60) * 100))}%`;
        if (m.clips > 0) this.clipHold = 10;
        clip.classList.toggle('on', this.clipHold-- > 0);
        const fmt = (v: number) => (v > 0 ? (20 * Math.log10(v)).toFixed(1) : '−∞');
        meters.textContent = `out ${fmt(m.outPeak)} pk ${fmt(m.outRms)} rms · lim ${(20 * Math.log10(Math.max(1e-6, m.gr))).toFixed(1)} dB · dsp ${m.load < 0 ? '?' : (m.load * 100).toFixed(0) + '%'} · conns ${m.active}${m.capped ? ` (+${m.capped} capped)` : ''}${(m as any).degraded ? ' DEGRADED' : ''} · ${m.sr} Hz${m.nanResets ? ` · guard resets ${m.nanResets}` : ''}`;
      } else {
        meters.textContent = st === 'error' ? `engine error: ${this.engine.lastError}` : 'audio stopped';
        (outBar.firstChild as HTMLElement).style.width = '0%';
        clip.classList.remove('on');
      }
    });
  }

  flash(msg: string) {
    const t = (this as any)._toast as HTMLElement;
    t.textContent = msg; t.classList.add('on');
    clearTimeout((t as any)._h); (t as any)._h = setTimeout(() => t.classList.remove('on'), 1800);
  }

  setView(v: ViewName) {
    this.view = v;
    document.querySelectorAll<HTMLElement>('nav .tab').forEach((t) => t.classList.toggle('on', t.dataset.view === v));
    this.netView.el.hidden = v !== 'network';
    this.circuitView.el.hidden = v !== 'circuit';
    this.perfView.el.hidden = v !== 'performance';
  }

  /* --------------------------------------------------------------- loops */
  private loops() {
    const frame = () => {
      if (this.view === 'network') this.netView.draw();
      else if (this.view === 'circuit') this.circuitView.update();
      else this.perfView.update();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    setInterval(() => { this.binder.refresh(); for (const t of this.ticks) t(); this.midi.sendFeedback(); }, 100);
    setInterval(() => { for (const t of this.slowTicks) t(); }, 1000);
    // evolution clock (main thread; changes are posted to the worklet)
    let last = now();
    setInterval(() => {
      const t = now(), dt = Math.min(0.5, t - last); last = t;
      const rep = this.evolver.tick(this.net, dt, t, this.engine.lastMeter?.levels ?? null);
      if (rep) this.logEvolution(rep);
    }, 50);
    // autosave
    setInterval(() => { if (this.dirty) { this.dirty = false; saveSession(serialize(this.net)); } }, 4000);
    window.addEventListener('beforeunload', () => saveSession(serialize(this.net)));
  }

  private evolveOnce() {
    const rep = this.evolver.step(this.net, now(), this.engine.lastMeter?.levels ?? null);
    this.logEvolution(rep);
  }
  private logEvolution(rep: ReturnType<Evolver['step']>) {
    applyEvolution(this.net, rep);
    if (rep.ops.length || rep.changedConns.length) {
      this.evoLog.push(`${new Date().toLocaleTimeString()}  ${rep.ops.slice(0, 6).join(' ') || ''} Δ${rep.changedConns.length} conns Δ${rep.changedUnits.length} units`);
      if (this.evoLog.length > 50) this.evoLog.splice(0, 25);
    }
  }

  /* ------------------------------------------------------------- safety */
  panic() {
    this.engine.panic();
    this.net.setEvolution({ enabled: false });
    if (this.net.io.physicalFeedback) this.net.setIO({ physicalFeedback: false });
    this.flash('emergency stop — output silenced, evolution frozen, physical feedback disarmed');
  }

  load(data: unknown) {
    deserialize(this.net, data);
    this.reg.invalidate();
    this.evolver.markAll(this.net, now());
    if (this.engine.inputActive) this.engine.disableInput();
    this.engine.reset();
  }
  loadDefault() {
    buildDefaultNetwork(this.net);
    this.net.midi = this.net.midi ?? [];
    this.evolver.markAll(this.net, now());
  }

  /* ----------------------------------------------------------- keyboard */
  private keyboard() {
    window.addEventListener('keydown', (e) => {
      const typing = (e.target as HTMLElement)?.matches?.('input[type=text],input[type=number],select,textarea');
      if (e.key === 'Escape') { this.midi.stopLearn(); this.panic(); e.preventDefault(); return; }
      if (typing) return;
      if (e.key === '1') this.setView('network');
      else if (e.key === '2') this.setView('circuit');
      else if (e.key === '3') this.setView('performance');
      else if (e.key === 'i') this.actions.impulse.run();
      else if (e.key === 'f') this.actions.freeze.run();
    });
  }

  /** while learning, clicks on controls choose the learn target instead of changing values */
  private learnCapture() {
    const handler = (e: Event) => {
      if (!this.midi.learning) return;
      const t = (e.target as HTMLElement)?.closest?.('[data-param]') as HTMLElement | null;
      if (!t || t.closest('.learn')) return;
      e.preventDefault(); e.stopPropagation();
      if (e.type === 'pointerdown') this.midi.setLearnTarget(t.dataset.param!);
    };
    for (const ev of ['pointerdown', 'mousedown', 'click', 'input', 'change', 'wheel', 'dblclick']) document.addEventListener(ev, handler, { capture: true, passive: false });
    this.midi.onLearned = (m) => this.flash(`mapped ${m.type === 'cc' ? 'CC' : 'note'} ${m.number} (${m.device}) → ${m.paramId}`);
  }
}

const now = () => performance.now() / 1000;

const app = new App(document.getElementById('app')!);
(window as any).net49 = app; // for inspection from the console

