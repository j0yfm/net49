/**
 * AudioEngine — owns the AudioContext, the AudioWorkletNode, the physical
 * input stream and output-device routing. Mirrors Network changes to the
 * worklet (batched once per animation frame).
 */
import { CF, NN, UF, type MeterFrame, type ToWorklet } from '../core/model';
import type { Network } from '../core/network';
import workletUrl from '../worklet/processor.ts?worker&url';

export type EngineState = 'stopped' | 'starting' | 'running' | 'error';

export interface DeviceInfo { id: string; label: string }

function resolveWorkletUrl(): string {
  const inline = (globalThis as any).__NET49_WORKLET_SOURCE__ as string | undefined;
  if (inline) return URL.createObjectURL(new Blob([inline], { type: 'text/javascript' }));
  return workletUrl;
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  node: AudioWorkletNode | null = null;
  private safety: GainNode | null = null;
  private inputStream: MediaStream | null = null;
  private inputSource: MediaStreamAudioSourceNode | null = null;
  state: EngineState = 'stopped';
  panicked = false;
  lastMeter: MeterFrame | null = null;
  lastError = '';
  inputError = '';
  onMeter: ((m: MeterFrame) => void) | null = null;
  onState: ((s: EngineState) => void) | null = null;

  private dirtyConns = new Set<number>();
  private dirtyUnits = new Set<number>();
  private flushQueued = false;
  private unsub: (() => void) | null = null;

  constructor(private net: Network) {
    this.unsub = net.on((e) => {
      if (!this.node) return;
      switch (e.k) {
        case 'unit': this.dirtyUnits.add(e.i); this.queue(); break;
        case 'units': for (let i = 0; i < 49; i++) this.dirtyUnits.add(i); this.queue(); break;
        case 'conns': for (const i of e.idx) this.dirtyConns.add(i); this.queue(); break;
        case 'matrix': this.post({ t: 'matrix', data: this.net.matrix.slice() }); break;
        case 'global': this.post({ t: 'global', g: { ...this.net.global } }); break;
        case 'excite': this.post({ t: 'excite', e: { ...this.net.excitation } }); break;
        case 'io': this.postIO(); break;
        case 'selection': this.post({ t: 'probe', unit: this.net.selUnit }); break;
        case 'all': this.pushAll(); break;
      }
    });
  }

  get sampleRate() { return this.ctx?.sampleRate ?? 0; }
  get supportsSinkId() { return typeof (AudioContext.prototype as any).setSinkId === 'function'; }

  private post(m: ToWorklet) { this.node?.port.postMessage(m); }
  private postIO() {
    const io = this.net.io;
    this.post({ t: 'io', inputGain: io.inputGain, monitor: io.monitor, physicalFeedback: io.physicalFeedback, feedbackGain: io.feedbackGain, protectDb: io.protectDb, inputEnabled: io.inputEnabled && !!this.inputSource });
  }

  private queue() {
    if (this.flushQueued) return;
    this.flushQueued = true;
    const run = () => { this.flushQueued = false; this.flush(); };
    if (typeof requestAnimationFrame === 'function' && document.visibilityState === 'visible') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  flush() {
    if (!this.node) { this.dirtyConns.clear(); this.dirtyUnits.clear(); return; }
    if (this.dirtyUnits.size) {
      if (this.dirtyUnits.size > 8) this.post({ t: 'units', data: this.net.units.slice() });
      else for (const i of this.dirtyUnits) this.post({ t: 'unit', i, data: this.net.units.slice(i * UF, i * UF + UF) });
      this.dirtyUnits.clear();
    }
    if (this.dirtyConns.size) {
      if (this.dirtyConns.size > NN / 4) this.post({ t: 'matrix', data: this.net.matrix.slice() });
      else {
        const idx = new Int32Array(this.dirtyConns);
        const data = new Float32Array(idx.length * CF);
        idx.forEach((i, k) => data.set(this.net.matrix.subarray(i * CF, i * CF + CF), k * CF));
        this.post({ t: 'conns', idx, data });
      }
      this.dirtyConns.clear();
    }
  }

  pushAll() {
    this.dirtyConns.clear(); this.dirtyUnits.clear();
    this.post({ t: 'global', g: { ...this.net.global } });
    this.post({ t: 'excite', e: { ...this.net.excitation } });
    this.post({ t: 'units', data: this.net.units.slice() });
    this.post({ t: 'matrix', data: this.net.matrix.slice() });
    this.post({ t: 'probe', unit: this.net.selUnit });
    this.postIO();
  }

  private setState(s: EngineState) { this.state = s; this.onState?.(s); }

  /** startup procedure: context → worklet → state → safety gain ramp → (optional) initial impulse */
  async start() {
    if (this.state === 'running' || this.state === 'starting') return;
    this.setState('starting');
    try {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      this.ctx = ctx;
      await ctx.audioWorklet.addModule(resolveWorkletUrl());
      const node = new AudioWorkletNode(ctx, 'net49', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
        channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
      });
      node.port.onmessage = (e) => {
        const m = e.data;
        if (m.t === 'meter') { this.lastMeter = m; this.onMeter?.(m); }
        else if (m.t === 'error') { this.lastError = m.message; }
      };
      node.onprocessorerror = () => { this.lastError = 'audio processor failed'; this.setState('error'); };
      const safety = ctx.createGain();
      safety.gain.value = 0;
      node.connect(safety).connect(ctx.destination);
      this.node = node; this.safety = safety;
      this.post({ t: 'seed', seed: (Math.random() * 2 ** 31) | 0 });
      this.pushAll();
      if (this.net.io.outputDeviceId) await this.setOutputDevice(this.net.io.outputDeviceId).catch(() => {});
      if (this.inputSource) this.inputSource.disconnect();
      await ctx.resume();
      // conservative startup: ramp the safety gain over 1.5 s
      safety.gain.setValueAtTime(0, ctx.currentTime);
      safety.gain.linearRampToValueAtTime(this.panicked ? 0 : 1, ctx.currentTime + 1.5);
      if (this.net.excitation.initialImpulse) this.impulse(-1, this.net.excitation.impulseAmp);
      this.setState('running');
    } catch (err) {
      this.lastError = String((err as Error)?.message ?? err);
      this.setState('error');
      await this.stop();
      this.setState('error');
    }
  }

  /** controlled shutdown: fade out, release input, close context */
  async stop() {
    const ctx = this.ctx;
    if (ctx && this.safety && ctx.state === 'running') {
      const t = ctx.currentTime;
      this.safety.gain.cancelScheduledValues(t);
      this.safety.gain.setValueAtTime(this.safety.gain.value, t);
      this.safety.gain.linearRampToValueAtTime(0, t + 0.12);
      await new Promise((r) => setTimeout(r, 150));
    }
    this.disableInput();
    if (this.node) { this.node.port.postMessage({ t: 'dispose' }); this.node.disconnect(); }
    this.node = null; this.safety = null; this.lastMeter = null;
    if (ctx) await ctx.close().catch(() => {});
    this.ctx = null;
    if (this.state !== 'error') this.setState('stopped');
  }

  /** emergency stop: silences immediately on both threads; network keeps its configuration */
  panic() {
    this.panicked = true;
    this.post({ t: 'panic', on: true });
    if (this.ctx && this.safety) {
      this.safety.gain.cancelScheduledValues(0);
      this.safety.gain.value = 0;
      this.safety.gain.setValueAtTime(0, this.ctx.currentTime);
    }
  }

  /** release the emergency stop (signal state was cleared; output fades back in) */
  releasePanic() {
    this.panicked = false;
    this.post({ t: 'panic', on: false });
    if (this.ctx && this.safety) {
      const t = this.ctx.currentTime;
      this.safety.gain.cancelScheduledValues(t);
      this.safety.gain.setValueAtTime(0, t);
      this.safety.gain.linearRampToValueAtTime(1, t + 1.5);
    }
  }

  reset() { this.post({ t: 'reset' }); }
  impulse(unit: number, amp: number) { this.post({ t: 'impulse', unit, amp }); }

  /* ---------------------------------------------------------------- devices */
  async listDevices(): Promise<{ inputs: DeviceInfo[]; outputs: DeviceInfo[] }> {
    if (!navigator.mediaDevices?.enumerateDevices) return { inputs: [], outputs: [] };
    const devs = await navigator.mediaDevices.enumerateDevices();
    const map = (k: MediaDeviceKind) => devs.filter((d) => d.kind === k).map((d, i) => ({ id: d.deviceId, label: d.label || `${k === 'audioinput' ? 'input' : 'output'} ${i + 1} (grant permission for names)` }));
    return { inputs: map('audioinput'), outputs: map('audiooutput') };
  }

  /** opens a physical input. All browser voice processing is disabled. */
  async enableInput(deviceId: string) {
    this.inputError = '';
    if (!navigator.mediaDevices?.getUserMedia) { this.inputError = 'getUserMedia unavailable (needs HTTPS or localhost)'; throw new Error(this.inputError); }
    this.disableInput();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: false, noiseSuppression: false, autoGainControl: false,
          channelCount: { ideal: 1 },
        },
      });
      this.inputStream = stream;
      if (this.ctx && this.node) {
        this.inputSource = this.ctx.createMediaStreamSource(stream);
        this.inputSource.connect(this.node);
      }
      this.postIO();
    } catch (err) {
      this.inputError = String((err as Error)?.message ?? err);
      throw err;
    }
  }

  /** reconnect an already-granted stream after a restart */
  attachInput() {
    if (this.inputStream && this.ctx && this.node && !this.inputSource) {
      this.inputSource = this.ctx.createMediaStreamSource(this.inputStream);
      this.inputSource.connect(this.node);
      this.postIO();
    }
  }

  disableInput() {
    this.inputSource?.disconnect();
    this.inputSource = null;
    this.inputStream?.getTracks().forEach((t) => t.stop());
    this.inputStream = null;
    this.postIO();
  }

  get inputActive() { return !!this.inputSource; }

  async setOutputDevice(id: string) {
    const ctx = this.ctx as any;
    if (!ctx || typeof ctx.setSinkId !== 'function') return false;
    await ctx.setSinkId(id || '');
    return true;
  }

  dispose() { this.unsub?.(); void this.stop(); }
}
