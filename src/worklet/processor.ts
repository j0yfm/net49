/// AudioWorklet entry — wraps NetworkCore. Loaded with audioWorklet.addModule().
import { NetworkCore, SCOPE_SIZE } from '../dsp/core';
import { N, type ToWorklet } from '../core/model';

// Minimal declarations for the AudioWorkletGlobalScope (keeps DOM lib types usable elsewhere)
declare const sampleRate: number;
declare const currentFrame: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}

const now: () => number =
  typeof (globalThis as any).performance?.now === 'function'
    ? () => (globalThis as any).performance.now()
    : () => Date.now();

class Net49Processor extends AudioWorkletProcessor {
  private core = new NetworkCore(sampleRate);
  private blocks = 0;
  private reportEvery: number;
  private busyMs = 0;
  private lastReportFrame = 0;
  private hot = 0;
  private cool = 0;
  private loadEst = -1;
  private alive = true;

  constructor() {
    super();
    this.reportEvery = Math.max(1, Math.round(sampleRate / 128 / 30)); // ~30 Hz
    this.port.onmessage = (e: MessageEvent<ToWorklet | { t: 'dispose' }>) => this.onMsg(e.data);
  }

  private onMsg(m: ToWorklet | { t: 'dispose' }) {
    const c = this.core;
    switch (m.t) {
      case 'units': c.setUnits(m.data); break;
      case 'unit': c.setUnit(m.i, m.data); break;
      case 'matrix': c.setMatrix(m.data); break;
      case 'conns': c.setConns(m.idx, m.data); break;
      case 'global': c.setGlobal(m.g); break;
      case 'excite': c.setExcitation(m.e); break;
      case 'io': c.setIO(m); break;
      case 'impulse': c.impulse(m.unit, m.amp); break;
      case 'reset': c.reset(); break;
      case 'panic': c.setPanic(m.on); break;
      case 'probe': c.probeUnit = Math.max(0, Math.min(N - 1, m.unit | 0)); break;
      case 'seed': c.setSeed(m.seed); break;
      case 'dispose': this.alive = false; break;
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    if (!out || out.length === 0) return this.alive;
    const l = out[0];
    const r = out.length > 1 ? out[1] : out[0];
    const inp = inputs[0] && inputs[0].length > 0 ? inputs[0][0] : null;
    const t0 = now();
    try {
      this.core.process(inp, l, r, l.length);
    } catch (err) {
      // never let an exception kill the audio thread: silence and reset
      l.fill(0); if (r !== l) r.fill(0);
      this.core.reset();
      this.port.postMessage({ t: 'error', message: String(err) });
    }
    this.busyMs += now() - t0;
    if (r !== l && out.length > 1) { /* stereo already written */ }

    if (++this.blocks >= this.reportEvery) {
      this.blocks = 0;
      this.report();
    }
    return this.alive;
  }

  private report() {
    const c = this.core;
    const frames = currentFrame - this.lastReportFrame;
    this.lastReportFrame = currentFrame;
    const audioMs = (frames / sampleRate) * 1000;
    const load = audioMs > 0 ? this.busyMs / audioMs : 0;
    this.busyMs = 0;
    this.loadEst = this.loadEst < 0 ? load : this.loadEst * 0.8 + load * 0.2;

    // graceful degradation: shed the weakest connections when DSP load is too high
    if (this.loadEst > 0.75) { if (++this.hot > 6) { this.hot = 0; c.setDegradeCap(Math.max(16, c.activeCount * 0.8)); } }
    else this.hot = 0;
    if (this.loadEst < 0.35 && Number.isFinite(c.degradeCap)) {
      if (++this.cool > 60) {
        this.cool = 0;
        const next = c.degradeCap * 1.15;
        c.setDegradeCap(next >= c.g.maxActive ? Infinity : next);
      }
    } else this.cool = 0;

    const st = c.takeStats();
    const scope = new Float32Array(SCOPE_SIZE);
    c.scopeSnapshot(scope);
    this.port.postMessage({
      t: 'meter',
      levels: st.levels.slice(),
      peaks: st.peaks.slice(),
      sat: st.sat.slice(),
      outPeak: st.outPeak,
      outRms: Math.sqrt(st.outSq / Math.max(1, st.outCount)),
      gr: st.grMin,
      clips: st.clips,
      inRms: Math.sqrt(st.inSq / Math.max(1, st.inCount)),
      protect: c.protectionGain,
      active: c.activeCount,
      capped: c.cappedCount,
      degraded: Number.isFinite(c.degradeCap),
      load: this.loadEst,
      nanResets: st.nanResets,
      scope,
      probe: c.probeUnit,
      sr: sampleRate,
    });
    c.clearStats();
  }
}

registerProcessor('net49', Net49Processor);
