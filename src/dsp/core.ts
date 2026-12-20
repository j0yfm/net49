/**
 * NetworkCore — the real-time DSP of the 49-unit network.
 *
 * Runs inside the AudioWorklet (see worklet/processor.ts) and in Node for tests.
 * No allocation happens inside process(). All buffers are allocated once.
 *
 * Feedback without recursion: every unit reads the *previous* outputs of its
 * sources (a one-sample delay at minimum, more when a connection delay is set)
 * from per-unit history ring buffers. Each sample is therefore a fixed two-pass
 * computation: (1) gather all connection contributions, (2) update all units.
 * There is no graph traversal at audio rate.
 */
import {
  N, NN, UF, CF, U, C, MAX_CONN_DELAY_S, MAX_UNIT_DELAY_S,
  DEFAULT_GLOBAL, DEFAULT_EXCITATION,
  type GlobalSettings, type ExcitationSettings,
} from '../core/model';

const HIST = 8192; // per-unit output history (>= 80 ms @ 96 kHz)
const HMASK = HIST - 1;
const UDL = 32768; // per-unit variable delay line (>= 330 ms @ 96 kHz)
const UMASK = UDL - 1;
const SCOPE = 512;
const TWO_PI = Math.PI * 2;

export interface CoreStats {
  levels: Float32Array;
  peaks: Float32Array;
  sat: Uint8Array;
  outPeak: number;
  outSq: number;
  outCount: number;
  grMin: number;
  clips: number;
  inSq: number;
  inCount: number;
  nanResets: number;
}

export class NetworkCore {
  readonly sr: number;

  /* configuration targets (written from messages) */
  readonly unitT = new Float32Array(N * UF);
  readonly matT = new Float32Array(NN * CF);
  g: GlobalSettings = { ...DEFAULT_GLOBAL };
  ex: ExcitationSettings = { ...DEFAULT_EXCITATION };
  inputGain = 0;
  inputEnabled = false;
  monitor = 0;
  physicalFeedback = false;
  feedbackGain = 0.05;
  protectThresh = 0.25;

  /* smoothed unit parameters (continuous ones only) */
  private readonly unitS = new Float32Array(N * UF);

  /* connection routing state */
  private readonly srcOf = new Int16Array(NN);
  private readonly dstOf = new Int16Array(NN);
  private readonly allowed = new Uint8Array(NN);
  private readonly gTarget = new Float32Array(NN);
  private readonly gCur = new Float32Array(NN);
  private readonly modCur = new Float32Array(NN);
  private readonly modTarget = new Float32Array(NN);
  private readonly dCur = new Float32Array(NN); // delay in samples (smoothed)
  private readonly dTarget = new Float32Array(NN);
  private readonly fCoef = new Float32Array(NN); // 0 = bypass
  private readonly fState = new Float32Array(NN);
  private readonly list = new Int32Array(NN);
  private listLen = 0;
  private listDirty = true;
  private readonly scratch = new Float32Array(NN);
  activeCount = 0;
  cappedCount = 0;
  /** extra cap imposed by graceful degradation (<= g.maxActive) */
  degradeCap = Infinity;

  /* signal state */
  private readonly y = new Float32Array(N);
  private readonly inBus = new Float32Array(N);
  private readonly modBus = new Float32Array(N);
  private readonly hist = new Float32Array(N * HIST);
  private hw = 0;
  private readonly udl = new Float32Array(N * UDL);
  private uw = 0;
  private readonly s1 = new Float32Array(N);
  private readonly s2 = new Float32Array(N);
  private readonly s3 = new Float32Array(N);
  private readonly env = new Float32Array(N);
  private readonly dcx = new Float32Array(N);
  private readonly dcy = new Float32Array(N);
  private readonly kick = new Float32Array(N); // pending impulses

  /* per-unit coefficients, recomputed every 16 samples from smoothed params */
  private readonly kIn = new Float32Array(N);
  private readonly kBias = new Float32Array(N);
  private readonly kFb = new Float32Array(N);
  private readonly kInten = new Float32Array(N);
  private readonly kTime = new Float32Array(N);
  private readonly kDrive = new Float32Array(N);
  private readonly kTc = new Float32Array(N);
  private readonly kF = new Float32Array(N);
  private readonly kGg = new Float32Array(N);
  private readonly kNl = new Float32Array(N);
  private readonly kOut = new Float32Array(N);
  private readonly kNoise = new Float32Array(N);
  private readonly kExt = new Float32Array(N);
  private readonly kL = new Float32Array(N);
  private readonly kR = new Float32Array(N);
  private readonly kMode = new Int32Array(N);

  /* master */
  private masterCur = 0;
  private muteCur = 1;
  private limGain = 1;
  private mdcxL = 0; private mdcyL = 0; private mdcxR = 0; private mdcyR = 0;
  private inEnv = 0;
  private protectGain = 1;
  private panic = false;

  /* rng */
  private rs = 0x9e3779b9 | 0;

  /* probe / scope */
  probeUnit = 0;
  readonly scope = new Float32Array(SCOPE);
  private scopeW = 0;

  /* per-report stats */
  readonly stats: CoreStats = {
    levels: new Float32Array(N), peaks: new Float32Array(N), sat: new Uint8Array(N),
    outPeak: 0, outSq: 0, outCount: 0, grMin: 1, clips: 0, inSq: 0, inCount: 0, nanResets: 0,
  };
  private readonly lvlSq = new Float32Array(N);
  private lvlCount = 0;

  /* precomputed coefficients */
  private smoothC = 0.001;
  private readonly dcR: number;
  private limRel: number;
  private protectAtk: number;
  private protectRel: number;

  constructor(sampleRate: number) {
    this.sr = sampleRate;
    for (let i = 0; i < NN; i++) { this.srcOf[i] = (i / N) | 0; this.dstOf[i] = i % N; this.dCur[i] = 1; this.dTarget[i] = 1; }
    this.dcR = 1 - (TWO_PI * 8) / sampleRate; // ~8 Hz DC blocker
    this.limRel = Math.exp(-1 / (0.15 * sampleRate));
    this.protectAtk = Math.exp(-1 / (0.01 * sampleRate));
    this.protectRel = 1 - Math.exp(-1 / (4 * sampleRate));
    this.setGlobal(this.g);
    this.reset();
  }

  /* ------------------------------------------------------------------ config */

  setSeed(seed: number) { this.rs = (seed | 0) || 1; }

  setUnits(data: Float32Array) {
    this.unitT.set(data.subarray(0, N * UF));
  }

  setUnit(i: number, data: Float32Array) {
    if (i < 0 || i >= N) return;
    this.unitT.set(data.subarray(0, UF), i * UF);
  }

  setMatrix(data: Float32Array) {
    this.matT.set(data.subarray(0, NN * CF));
    for (let i = 0; i < NN; i++) this.deriveConn(i);
    this.listDirty = true;
    this.applyCaps();
  }

  setConns(idx: Int32Array, data: Float32Array) {
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      if (i < 0 || i >= NN) continue;
      this.matT.set(data.subarray(k * CF, k * CF + CF), i * CF);
      this.deriveConn(i);
    }
    this.listDirty = true;
    this.applyCaps();
  }

  setGlobal(g: GlobalSettings) {
    this.g = { ...g };
    this.g.maxActive = Math.max(0, Math.min(NN, Math.floor(g.maxActive)));
    this.g.limiterCeiling = Math.min(0.98, Math.max(0.01, g.limiterCeiling));
    this.g.maxConnGain = Math.min(4, Math.max(0, g.maxConnGain));
    this.g.unitCeiling = Math.min(8, Math.max(0.1, g.unitCeiling));
    this.g.masterGain = Math.min(1, Math.max(0, g.masterGain));
    this.smoothC = 1 - Math.exp(-1 / (Math.max(1, g.smoothingMs) * 0.001 * this.sr));
    for (let i = 0; i < NN; i++) this.deriveConn(i);
    this.listDirty = true;
    this.applyCaps();
  }

  setExcitation(e: ExcitationSettings) { this.ex = { ...e }; }

  setIO(o: { inputGain: number; monitor: number; physicalFeedback: boolean; feedbackGain: number; protectDb: number; inputEnabled: boolean }) {
    this.inputGain = Math.min(2, Math.max(0, o.inputGain));
    this.inputEnabled = !!o.inputEnabled;
    this.monitor = Math.min(1, Math.max(0, o.monitor));
    this.physicalFeedback = !!o.physicalFeedback;
    this.feedbackGain = Math.min(1, Math.max(0, o.feedbackGain));
    this.protectThresh = Math.pow(10, Math.min(0, Math.max(-60, o.protectDb)) / 20);
  }

  impulse(unit: number, amp: number) {
    const a = Math.max(-1, Math.min(1, amp));
    if (unit < 0) for (let i = 0; i < N; i++) this.kick[i] += a * (this.rand() > 0 ? 1 : -1);
    else if (unit < N) this.kick[unit] += a;
  }

  setPanic(on: boolean) {
    this.panic = on;
    if (on) { this.muteCur = 0; this.reset(); }
  }

  /** clears every signal state; configuration is kept */
  reset() {
    this.y.fill(0); this.hist.fill(0); this.udl.fill(0);
    this.s1.fill(0); this.s2.fill(0); this.s3.fill(0); this.env.fill(0);
    this.dcx.fill(0); this.dcy.fill(0); this.fState.fill(0); this.kick.fill(0);
    this.limGain = 1; this.mdcxL = this.mdcyL = this.mdcxR = this.mdcyR = 0;
    this.inEnv = 0; this.protectGain = 1;
    // smoothed params jump to targets after a reset (no ramp from stale values)
    this.unitS.set(this.unitT);
    for (let i = 0; i < NN; i++) { this.gCur[i] = this.gTarget[i]; this.modCur[i] = this.modTarget[i]; this.dCur[i] = this.dTarget[i]; }
    this.listDirty = true;
  }

  private deriveConn(i: number) {
    const o = i * CF;
    const m = this.matT;
    const strength = Math.min(1, Math.max(0, m[o + C.strength]));
    const atten = Math.min(1, Math.max(0, m[o + C.atten]));
    const pol = m[o + C.polarity] < 0 ? -1 : 1;
    const gk = Math.min(this.g.maxConnGain, strength * atten * this.g.maxConnGain);
    this.gTarget[i] = this.allowed[i] ? pol * gk : 0;
    const md = Math.max(-1, Math.min(1, m[o + C.mod]));
    this.modTarget[i] = this.allowed[i] ? md * atten : 0;
    const d = Math.min(1, Math.max(0, m[o + C.delay]));
    this.dTarget[i] = 1 + d * d * (MAX_CONN_DELAY_S * this.sr - 1);
    if (this.dTarget[i] > HIST - 4) this.dTarget[i] = HIST - 4;
    const f = Math.min(1, Math.max(0, m[o + C.filter]));
    if (f <= 0.001) this.fCoef[i] = 0;
    else {
      const fc = 20 * Math.pow(1000, 1 - f); // 20 kHz .. 20 Hz
      this.fCoef[i] = 1 - Math.exp((-TWO_PI * Math.min(fc, this.sr * 0.45)) / this.sr);
    }
  }

  /** decide which connections may be processed (maxActive / degradation cap) */
  private applyCaps() {
    const m = this.matT;
    const cap = Math.min(this.g.maxActive, this.degradeCap);
    let n = 0;
    for (let i = 0; i < NN; i++) {
      if (m[i * CF + C.active] >= 0.5) {
        this.scratch[n++] = m[i * CF + C.strength] * m[i * CF + C.atten] + Math.abs(m[i * CF + C.mod]) * 0.5;
      }
    }
    let thresh = -1;
    let ties = Infinity; // how many entries equal to thresh may still pass
    if (n > cap && cap <= 0) { thresh = Infinity; ties = 0; }
    else if (n > cap) {
      // k-th largest via quickselect on the scratch prefix (no allocation)
      thresh = cap > 0 ? select(this.scratch, n, n - cap) : Infinity;
      // count values strictly above thresh to know how many ties to admit
      let above = 0;
      for (let j = 0; j < n; j++) if (this.scratch[j] > thresh) above++;
      ties = cap - above;
    }
    let allowedN = 0;
    for (let i = 0; i < NN; i++) {
      let ok = 0;
      if (m[i * CF + C.active] >= 0.5) {
        if (thresh < 0) ok = 1;
        else {
          const v = m[i * CF + C.strength] * m[i * CF + C.atten] + Math.abs(m[i * CF + C.mod]) * 0.5;
          if (v > thresh) ok = 1;
          else if (v === thresh && ties > 0) { ok = 1; ties--; }
        }
      }
      if (ok !== this.allowed[i]) { this.allowed[i] = ok; }
      allowedN += ok;
      this.deriveConn(i);
    }
    this.activeCount = allowedN;
    this.cappedCount = n - allowedN;
    this.listDirty = true;
  }

  setDegradeCap(cap: number) {
    const c = Math.max(16, Math.floor(cap));
    if (c === this.degradeCap) return;
    this.degradeCap = c;
    this.applyCaps();
  }

  private rebuildList() {
    let n = 0;
    for (let i = 0; i < NN; i++) {
      if (this.allowed[i] || this.gCur[i] !== 0 || this.modCur[i] !== 0) this.list[n++] = i;
    }
    this.listLen = n;
    this.listDirty = false;
  }

  /* -------------------------------------------------------------------- rng */
  private rand(): number { // uniform -1..1
    let x = this.rs;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.rs = x;
    return (x | 0) / 2147483648;
  }

  /* ---------------------------------------------------------------- process */

  /**
   * @param input  mono external input (may be null)
   * @param outL   left output
   * @param outR   right output
   */
  process(input: Float32Array | null, outL: Float32Array, outR: Float32Array, frames: number) {
    if (this.listDirty) this.rebuildList();

    if (this.panic) { outL.fill(0, 0, frames); outR.fill(0, 0, frames); return; }

    const sr = this.sr;
    const y = this.y, inBus = this.inBus, modBus = this.modBus, hist = this.hist, udl = this.udl;
    const s1 = this.s1, s2 = this.s2, s3 = this.s3, env = this.env, dcx = this.dcx, dcy = this.dcy;
    const unitS = this.unitS, unitT = this.unitT;
    const list = this.list, listLen = this.listLen;
    const srcOf = this.srcOf, dstOf = this.dstOf, gCur = this.gCur, gT = this.gTarget;
    const modCur = this.modCur, modT = this.modTarget, dCur = this.dCur, dT = this.dTarget;
    const fCoef = this.fCoef, fState = this.fState, kick = this.kick;
    const sc = this.smoothC;
    const sc16 = 1 - Math.pow(1 - sc, 16);
    const kIn = this.kIn, kBias = this.kBias, kFb = this.kFb, kInten = this.kInten, kTime = this.kTime;
    const kDrive = this.kDrive, kTc = this.kTc, kGg = this.kGg, kNl = this.kNl, kOut = this.kOut;
    const kNoise = this.kNoise, kExt = this.kExt, kL = this.kL, kR = this.kR, kMode = this.kMode;
    let rs = this.rs;
    const dsc = sc * 0.25; // delay changes are slewed more gently
    const ceil = this.g.unitCeiling;
    const invCeil = 1 / ceil;
    const satLevel = ceil * 0.95;
    const dcR = this.dcR;
    const st = this.stats;
    const lvlSq = this.lvlSq, peaks = st.peaks, sat = st.sat;

    // excitation
    const noiseAmp = this.ex.noiseOn ? Math.pow(10, this.ex.noiseDb / 20) : 0;
    const perturbP = this.ex.perturbRate / sr;
    const perturbAmp = this.ex.perturbAmp;

    // external input routing gain (protection can only reduce it)
    const extUser = this.inputEnabled ? this.inputGain * (this.physicalFeedback ? this.feedbackGain : 1) : 0;
    const protectT = this.physicalFeedback ? this.protectThresh : Math.min(this.protectThresh, 0.1);
    const monitor = this.inputEnabled ? this.monitor : 0;

    // output normalisation by number of contributing units (config-based, never signal-based)
    let sendSum = 0;
    for (let i = 0; i < N; i++) sendSum += unitT[i * UF + U.outLevel] > 0.0001 ? 1 : 0;
    const mixNorm = sendSum > 0 ? 1 / Math.sqrt(sendSum) : 0;

    const masterT = this.g.mute ? 0 : this.g.masterGain;
    const muteT = this.g.mute ? 0 : 1;
    const ceilOut = this.g.limiterCeiling;
    let removed = false;

    for (let s = 0; s < frames; s++) {
      /* --- parameter smoothing (continuous unit params) --- */
      if ((s & 15) === 0) {
        for (let k = 0; k < N * UF; k++) unitS[k] += (unitT[k] - unitS[k]) * sc16;
        this.updateCoeffs(noiseAmp, extUser);
      }

      /* --- external input & protection --- */
      let ext = 0;
      if (input !== null && (extUser > 0 || monitor > 0)) {
        const xin = input[s];
        const a = xin < 0 ? -xin : xin;
        this.inEnv = a > this.inEnv ? a : this.inEnv * this.protectAtk;
        if (this.inEnv > protectT) this.protectGain *= 0.9995; // fast duck (~ -4 dB / 10 ms @48k)
        else if (this.protectGain < 1) this.protectGain += (1 - this.protectGain) * this.protectRel;
        ext = xin * this.protectGain;
        st.inSq += xin * xin; st.inCount++;
      }

      /* --- gather connections (reads previous outputs from history) --- */
      inBus.fill(0); modBus.fill(0);
      const hw = this.hw;
      for (let k = 0; k < listLen; k++) {
        const i = list[k];
        let g = gCur[i];
        const gt = gT[i];
        if (g !== gt) {
          g += (gt - g) * sc;
          if (gt === 0 && g < 1e-6 && g > -1e-6) { g = 0; removed = true; }
          gCur[i] = g;
        }
        let md = modCur[i];
        const mt = modT[i];
        if (md !== mt) {
          md += (mt - md) * sc;
          if (mt === 0 && md < 1e-6 && md > -1e-6) { md = 0; removed = true; }
          modCur[i] = md;
        }
        if (g === 0 && md === 0) continue;
        const src = srcOf[i];
        let d = dCur[i];
        const dt = dT[i];
        if (d !== dt) { d += (dt - d) * dsc; if (d - dt < 0.01 && dt - d < 0.01) d = dt; dCur[i] = d; }
        let v: number;
        if (d <= 1.0001) v = y[src];
        else {
          const di = d | 0;
          const fr = d - di;
          const base = src * HIST;
          const a = hist[base + ((hw - di) & HMASK)];
          const b = hist[base + ((hw - di - 1) & HMASK)];
          v = a + (b - a) * fr;
        }
        const fc = fCoef[i];
        if (fc !== 0) { const fs = fState[i] + (v - fState[i]) * fc; fState[i] = fs; v = fs; }
        const dst = dstOf[i];
        inBus[dst] += g * v;
        if (md !== 0) modBus[dst] += md * v;
      }

      /* --- excitation events --- */
      if (perturbP > 0) {
        rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5;
        if (((rs >>> 0) / 4294967296) < perturbP) {
          this.rs = rs;
          const u = ((this.rand() * 0.5 + 0.5) * N) | 0;
          kick[u < N ? u : N - 1] += perturbAmp * this.rand();
          rs = this.rs;
        }
      }

      /* --- units --- */
      let mixL = 0, mixR = 0;
      const nhw = (hw + 1) & HMASK;
      const uw = this.uw;
      for (let i = 0; i < N; i++) {
        const mode = kMode[i];
        const drive = kDrive[i];
        const inten = kInten[i];
        const time = kTime[i];
        const tc = kTc[i];
        const nl = kNl[i];
        const prev = y[i];
        let x = inBus[i] * kIn[i] + kBias[i] + kFb[i] * prev + ext * kExt[i] + kick[i];
        const na = kNoise[i];
        if (na !== 0) { rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5; x += na * ((rs | 0) / 2147483648); }
        kick[i] = 0;
        const mb = modBus[i];

        let out: number;
        switch (mode) {
          case 0: { // nonlinear amplification (expansive)
            const u = drive * x;
            out = u * (1 + inten * 2 * u * u);
            break;
          }
          case 1: out = ftanh(drive * x); break; // soft saturation
          case 2: { // hard saturation
            const c = 1 - 0.95 * inten;
            const u = drive * x;
            out = u > c ? c : u < -c ? -c : u;
            break;
          }
          case 3: { // wave folding (triangle <-> sine)
            const u = drive * x;
            let t = (u + 1) * 0.25; t -= Math.floor(t);
            const tri = 1 - 4 * (t > 0.5 ? t - 0.5 : 0.5 - t);
            out = tri + (Math.sin(u * Math.PI * 0.5) - tri) * inten;
            break;
          }
          case 4: { // rectification (half -> full)
            const u = drive * x;
            const half = u > 0 ? u : 0;
            const full = u < 0 ? -u : u;
            out = half + (full - half) * inten;
            break;
          }
          case 5: { // signal multiplication: input x (modulation bus + own memory)
            out = drive * x * (mb + inten * prev);
            break;
          }
          case 6: { // leaky integration
            const leak = (1 - inten) * tc * 0.5 + 1e-5;
            let v = s1[i] * (1 - leak) + x * tc * drive;
            v = v > 8 ? 8 : v < -8 ? -8 : v;
            s1[i] = v; out = v;
            break;
          }
          case 7: { // differentiation (+ optional smoothing by time)
            const dxv = (x - s1[i]) * drive * (1 + inten * 7);
            s1[i] = x;
            s2[i] += (dxv - s2[i]) * tc;
            out = s2[i];
            break;
          }
          case 8: { // slew limiting (asymmetric by intensity)
            const target = drive * x;
            const up = tc * 2, down = tc * 2 * (1 - 0.95 * inten);
            let v = s1[i];
            const dv = target - v;
            v += dv > up ? up : dv < -down ? -down : dv;
            s1[i] = v; out = v;
            break;
          }
          case 9: { // variable delay, length by time, modulated by mod bus
            const base = i * UDL;
            udl[base + uw] = x;
            let len = (0.0005 + time * MAX_UNIT_DELAY_S) * sr * (1 + inten * mb);
            const maxLen = Math.min(UDL - 4, MAX_UNIT_DELAY_S * sr * 2);
            len = len < 1 ? 1 : len > maxLen ? maxLen : len;
            const li = len | 0, fr = len - li;
            const a = udl[base + ((uw - li) & UMASK)];
            const b = udl[base + ((uw - li - 1) & UMASK)];
            out = ftanh((a + (b - a) * fr) * drive);
            break;
          }
          case 10: { // TPT state-variable filter, nonlinear integrators, resonant band-pass
            let gg = kGg[i] * (1 + 0.5 * mb);
            gg = gg < 0.0005 ? 0.0005 : gg > 8 ? 8 : gg;
            const k = 2 - 1.98 * inten;
            const v0 = ftanh(x * drive * 0.25) * 4 / drive;
            const hp = (v0 - (k + gg) * s1[i] - s2[i]) / (1 + gg * (k + gg));
            const bp = gg * hp + s1[i];
            const lp = gg * bp + s2[i];
            s1[i] = gg * hp + bp;
            s2[i] = gg * bp + lp;
            if (!(s1[i] < 16 && s1[i] > -16)) s1[i] = 0;
            if (!(s2[i] < 16 && s2[i] > -16)) s2[i] = 0;
            out = bp * k;
            break;
          }
          case 11: { // dynamic gain (bounded unit-level AGC/expander)
            const a = x < 0 ? -x : x;
            env[i] += (a - env[i]) * (a > env[i] ? tc : tc * 0.05);
            let gn = Math.pow(0.25 / (env[i] + 0.01), inten);
            gn = gn > 8 ? 8 : gn;
            out = x * gn * (0.5 + nl);
            break;
          }
          case 12: { // signal-dependent amplification (gain follows the mod bus)
            const a = mb < 0 ? -mb : mb;
            env[i] += (a - env[i]) * tc;
            out = drive * x * ((1 - inten) + inten * 8 * env[i]);
            break;
          }
          case 13: // cross-modulation (phase of x modulated by mod bus)
            out = Math.sin(Math.PI * (drive * x + 4 * inten * mb + s3[i]));
            s3[i] = (s3[i] + tc * 0.01 * mb) % 2;
            break;
          case 14: { // asymmetric transfer
            const u = x;
            out = u >= 0 ? ftanh(drive * u) : ftanh(drive * (1 - 0.95 * inten) * u) * (1 - 0.5 * inten);
            break;
          }
          default: { // 15: nonlinear feedback transformation (adaptive neuron)
            const kself = 1 + 2 * inten;
            const v = ftanh(drive * x + kself * s1[i] - 2 * s2[i]);
            s1[i] = v;
            s2[i] += (v - s2[i]) * tc * 0.1;
            out = v;
          }
        }

        out *= kOut[i];

        // DC management
        const dc = out - dcx[i] + dcR * dcy[i];
        dcx[i] = out; dcy[i] = dc;
        out = dc;

        // numeric safety
        if (!(out < 1e6 && out > -1e6)) { // catches NaN and Inf
          out = 0; s1[i] = s2[i] = s3[i] = env[i] = dcx[i] = dcy[i] = 0;
          st.nanResets++;
        }
        // soft unit ceiling (safety, cannot be disabled)
        const aout = out < 0 ? -out : out;
        if (aout > ceil * 0.5) {
          out = ceil * ftanh(out * invCeil);
          if (aout > satLevel) sat[i] = 1;
        }
        y[i] = out;
        hist[i * HIST + nhw] = out;
        lvlSq[i] += out * out;
        if (aout > peaks[i]) peaks[i] = aout;
        mixL += out * kL[i];
        mixR += out * kR[i];
      }
      this.hw = nhw;
      this.uw = (uw + 1) & UMASK;
      this.lvlCount++;

      if (this.probeUnit >= 0) {
        this.scope[this.scopeW] = y[this.probeUnit];
        this.scopeW = (this.scopeW + 1) & (SCOPE - 1);
      }

      /* --- master: DC block, gain, monitor, limiter, ceiling --- */
      mixL *= mixNorm; mixR *= mixNorm;
      let l = mixL - this.mdcxL + dcR * this.mdcyL; this.mdcxL = mixL; this.mdcyL = l;
      let r = mixR - this.mdcxR + dcR * this.mdcyR; this.mdcxR = mixR; this.mdcyR = r;
      this.masterCur += (masterT - this.masterCur) * sc;
      this.muteCur += (muteT - this.muteCur) * 0.01;
      const mg = this.masterCur * this.muteCur;
      l *= mg; r *= mg;
      if (monitor > 0 && input !== null) { const mv = input[s] * monitor * this.protectGain * this.muteCur; l += mv; r += mv; }

      const pk = Math.max(l < 0 ? -l : l, r < 0 ? -r : r);
      if (pk > ceilOut) st.clips++;
      const need = pk > ceilOut ? ceilOut / pk : 1;
      if (need < this.limGain) this.limGain = need; // instant attack
      else this.limGain = 1 - (1 - this.limGain) * this.limRel;
      l *= this.limGain; r *= this.limGain;
      // final hard ceiling (belt and braces)
      l = l > ceilOut ? ceilOut : l < -ceilOut ? -ceilOut : l;
      r = r > ceilOut ? ceilOut : r < -ceilOut ? -ceilOut : r;
      if (!(l === l)) l = 0; if (!(r === r)) r = 0;
      outL[s] = l; outR[s] = r;

      const opk = Math.max(l < 0 ? -l : l, r < 0 ? -r : r);
      if (opk > st.outPeak) st.outPeak = opk;
      st.outSq += (l * l + r * r) * 0.5; st.outCount++;
      if (this.limGain < st.grMin) st.grMin = this.limGain;
    }

    this.rs = rs;
    // denormal flush, once per block
    for (let i = 0; i < N; i++) {
      if (s1[i] < 1e-20 && s1[i] > -1e-20) s1[i] = 0;
      if (s2[i] < 1e-20 && s2[i] > -1e-20) s2[i] = 0;
      if (env[i] < 1e-20) env[i] = 0;
      if (dcy[i] < 1e-20 && dcy[i] > -1e-20) dcy[i] = 0;
      if (y[i] < 1e-25 && y[i] > -1e-25) y[i] = 0;
    }
    for (let k = 0; k < listLen; k++) { const i = list[k]; const f = fState[i]; if (f < 1e-20 && f > -1e-20) fState[i] = 0; }
    if (removed) this.listDirty = true;
  }

  private updateCoeffs(noiseAmp: number, extUser: number) {
    const S = this.unitS, T = this.unitT, sr = this.sr;
    for (let i = 0; i < N; i++) {
      const o = i * UF;
      this.kMode[i] = T[o + U.mode] | 0; // discrete: not smoothed
      this.kIn[i] = S[o + U.inGain];
      this.kBias[i] = S[o + U.bias];
      this.kFb[i] = S[o + U.feedback];
      this.kInten[i] = S[o + U.intensity];
      const time = S[o + U.time];
      this.kTime[i] = time;
      const nl = S[o + U.nonlin];
      this.kNl[i] = nl;
      this.kDrive[i] = 1 + nl * nl * 39;
      const fHz = 20000 * Math.pow(0.001, time); // 20 kHz .. 20 Hz
      this.kF[i] = fHz;
      this.kTc[i] = 1 - Math.exp((-TWO_PI * fHz) / sr);
      this.kGg[i] = Math.tan((Math.PI * Math.min(fHz, sr * 0.45)) / sr);
      this.kOut[i] = S[o + U.outGain] * S[o + U.atten];
      this.kNoise[i] = noiseAmp * S[o + U.excite];
      this.kExt[i] = extUser * S[o + U.extRoute];
      const send = S[o + U.outLevel] > 0.0001 ? S[o + U.outLevel] : 0;
      const p = S[o + U.pan];
      this.kL[i] = send * (p > 0 ? 1 - p : 1);
      this.kR[i] = send * (p < 0 ? 1 + p : 1);
    }
  }

  /** collects and resets per-report statistics */
  takeStats(): CoreStats {
    const st = this.stats;
    const n = this.lvlCount || 1;
    for (let i = 0; i < N; i++) { st.levels[i] = Math.sqrt(this.lvlSq[i] / n); this.lvlSq[i] = 0; }
    this.lvlCount = 0;
    return st;
  }

  clearStats() {
    const st = this.stats;
    st.peaks.fill(0); st.sat.fill(0);
    st.outPeak = 0; st.outSq = 0; st.outCount = 0; st.grMin = 1; st.clips = 0; st.inSq = 0; st.inCount = 0;
  }

  get protectionGain() { return this.protectGain; }
  get processedConnections() { return this.listLen; }
  /** current output of a unit (tests / probing) */
  unitOut(i: number) { return this.y[i]; }
  scopeSnapshot(dst: Float32Array) {
    for (let k = 0; k < SCOPE; k++) dst[k] = this.scope[(this.scopeW + k) & (SCOPE - 1)];
  }
}

/** fast tanh (Padé 3/2, clamped) — max error ~2% near |x|=2, exact limits ±1 */
function ftanh(x: number): number {
  if (x > 3) return 1;
  if (x < -3) return -1;
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}

/** quickselect: returns the k-th smallest (0-based) of a[0..n) — reorders a */
function select(a: Float32Array, n: number, k: number): number {
  let lo = 0, hi = n - 1;
  while (lo < hi) {
    const pivot = a[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else return a[k];
  }
  return a[k];
}

export const SCOPE_SIZE = SCOPE;
