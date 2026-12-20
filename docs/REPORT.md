# Technical report

## 1. What has been implemented

| requirement (spec §) | implementation |
|---|---|
| exactly 49 units (§1) | `N = 49` is a compile-time constant. Unit storage is a fixed `Float32Array(49 × 13)`. Loading a file with any other number of units is rejected (`LoadError`). Neither evolution nor randomisation can add or remove units, and tests check this. |
| 2,401-connection matrix (§1, §5) | `Float32Array(2401 × 7)`: active, strength, polarity, attenuation, delay, filter, modulation depth. Every entry is addressable by `(src, dst)` and by parameter id `c.<src>.<dst>.<key>`. |
| self, reciprocal, cross-coupling, multiplication, modulation (§1) | All are entries of the matrix. Connection modulation feeds a per-unit modulation bus, which is used by multiply, cross-modulate, signal-dependent amp, variable delay and filter. |
| AudioWorklet engine (§3) | `dsp/core.ts`, wrapped by `worklet/processor.ts`. Buffers are allocated once and nothing is allocated in `process()`. The only allocations on the audio thread are meter reports at about 30 Hz. |
| feedback without recursion (§3) | Per-unit output history ring buffers. Each sample is computed in two passes: gather the connections, then update the units. Connections have a minimum delay of one sample. |
| live topology changes without clicks (§3) | Per-connection smoothed gain, modulation and delay. A connection that has faded out is removed from the processing list at the end of the block. |
| 16 mathematical operations (§4) | Listed in the README. Every mode has input/output gain, bias, nonlinearity, feedback, intensity, temporal response and attenuation. |
| randomised topology (§5) | Five spatial distributions. Controls for density or count, average and maximum strength, polarity ratio, self-feedback and reciprocal probability, intensity, delay/filter/modulation probability, optional unit randomisation and a seed. Randomisation is clamped by *max active*. |
| autonomous evolution (§6) | Stochastic, Hebbian and homeostatic rules. Controls for speed, maximum change per step, maximum density, maximum strength, minimum persistence, randomness, parameter drift, learning rate and target level. Freeze, and single-step. |
| excitation (§7) | Noise from −160 to −20 dBFS (or off), perturbations, impulses (all or selected), initial impulse, a per-unit excitation weight and per-unit routing of the external input. |
| physical I/O (§8) | `enumerateDevices`, input via `getUserMedia` with all voice processing disabled, output selection via `setSinkId` where available, input gain, monitoring, mute, armed physical feedback with its own loop gain, input protection, start/stop procedures. |
| MIDI and MIDImix (§9) | Web MIDI with learn (click a control, then move a controller), reassignment, editable parameter id, several controls per parameter, min/max range, inversion, absolute/relative/toggle/momentary modes, per-device or any-device matching, LED feedback via notes, CC echo to named devices, and an editable MIDImix factory template. |
| parameter exposure (§10) | `ParamRegistry`: every unit, connection, global, excitation, I/O, evolution and randomiser variable, plus actions, has an id. Ids can address the *selected* unit or connection (`su.*`, `sc.*`). Layouts are configurable and saved with the network. |
| three views (§11) | Network view (canvas graph plus matrix, both drawn from model and meter data), circuit view (unit, connections, scope, feedback-loop examiner) and performance view (configurable bank). |
| persistence (§12) | Save, load, duplicate, rename, delete, export and import JSON. Autosave. Default network. |
| safety (§13) | Limiter and ceiling, unit ceilings, DC blockers, NaN guards, denormal flush, gain caps, emergency stop, engine reset, controlled shutdown, clip indicator, 1.5 s fade-in. The engine never raises the master level automatically. |
| GitHub Pages (§14) | Vite + TypeScript, relative base, workflow `deploy.yml` (test → build → smoke → deploy). No runtime dependencies. |
| performance (§16) | Sparse processing list, per-unit coefficients recomputed every 16 samples, a fast rational tanh, a configurable max-active cap, DSP-load estimate and graceful degradation. |

## 2. What has been tested

**Unit tests (`npm test`, 27 tests, all passing):**

* the default network at 44.1 kHz and 48 kHz: finite output, below the limiter ceiling, non-silent
* all 16 modes under extreme settings (gain 4, drive 40, feedback ±1, dense random topology with strong
  modulation): output stays finite, every unit stays within its ceiling and the master stays within the limiter
* signal extinction: with no excitation the network is exactly silent
* decay: a damped ring returns to silence after an impulse
* self-oscillation under strong positive self-feedback, bounded by the ceilings and the limiter
* topology changes while running: the largest sample step when a connection is switched on abruptly stays below 0.02
* the max-active cap keeps exactly the N strongest connections, and the cap can be set to 0
* sample checks that arbitrary (src, dst) connections carry signal inside the engine
* external input routing, and protection ducking a runaway input below −20 dB
* the emergency stop produces digital silence immediately
* 40 random topology and unit changes while running: no NaN, and the processing list stays bounded
* the randomiser respects count, maximum strength, polarity, the max-active cap, self/reciprocal probabilities, partial intensity and all five distributions
* evolution keeps 49 units, the density cap and the strength cap under all three rules. A frozen network does not change. Minimum persistence is honoured.
* persistence round trip of every unit, connection and settings block. A file with 48 units is rejected. Physical feedback and input are disarmed on load. Local presets support save, rename, duplicate and delete.
* parameter registry ids, including selected unit/connection and actions. `io.physicalFeedback` is not addressable remotely.
* MIDI maths: absolute, inverted, ranged, relative (two's complement), toggle, LED feedback values, and device/channel matching

**Browser smoke test (`npm run smoke`, headless Chrome, production build, all passing):** the AudioWorklet loads and
runs. Unit levels are measured in the worklet, and the output stays under the ceiling. Randomise plus evolution changes the
topology and the worklet's active count matches the model. The circuit and performance views render. MIDI learn
creates a working mapping. Physical input from Chrome's fake capture device reaches the worklet. The emergency stop
silences the output. Activating all 2,401 connections makes the engine shed the weakest ones and keep running. Controlled
shutdown works. No page errors are reported.

**Measured cost.** These figures come from the build machine, a small shared cloud VM that is several times slower than a typical laptop:
in Node, about 0.75 ms per 128-sample block (28 % of real time at 48 kHz) for the 49 units alone, plus about 0.0009 ms per active connection per block.
In headless Chrome the default network (87 connections) reported about 17–34 % estimated DSP load and 288 connections about 40–48 %.
Activating 2,401 connections exceeded this VM's budget, and the engine degraded to about 400. Expect roughly 3–5× more
headroom on a modern laptop. The default cap is 600 active connections, and it is adjustable up to 2,401.

**Not tested automatically:** a real Akai MIDImix (no hardware was available here), real `setSinkId`
output switching, and real electrical feedback loops. The code paths are standard Web MIDI and Web Audio calls,
and they should be checked on your own hardware.

## 3. Browser limitations

* **Analog hardware.** A browser cannot address the laptop's codec, preamps or analog circuitry. The instrument uses
  the real input and output devices through the OS audio stack, and the physical loop exists in the cable or the air.
* **Latency.** Loop latency through the OS and browser is typically 20–80 ms. The internal network loops have one-sample resolution.
* **Output device selection** needs `AudioContext.setSinkId` (Chrome/Edge 110+). Firefox and Safari use the system default.
* **Web MIDI** is supported in Chrome, Edge and Opera, and in Firefox with permission. Safari has no Web MIDI.
* **Secure context.** The microphone and MIDI need HTTPS or localhost. GitHub Pages provides HTTPS.
* **Device names** are hidden until microphone permission has been granted once.
* **DSP-load metering** is an estimate. The AudioWorkletGlobalScope has no reliable high-resolution clock in every
  browser, so the load is averaged from coarse timestamps. Treat it as a trend.
* **Background tabs.** Chrome may throttle timers in background tabs. Audio keeps running, but evolution steps slow down.
* **Mono input.** The first input channel is used.

## 4. Engineering decisions

* **Main-thread evolution.** Evolution runs on the main thread so the model, UI, MIDI feedback and saved state stay authoritative.
  The worklet receives batched diffs once per animation frame. Evolution rules never run at audio rate.
* **The default network** is a 49-unit directed ring with alternating polarity, plus 40 seeded long-range connections. The unit modes
  are spread over the 16 operations by index (`i·7 mod 16`), a structural choice rather than a sonic one. The master is at −18 dB with the limiter at −6 dBFS.
* **Output summing** is normalised by 1/√(number of units sending to the output). This depends only on the configuration, never on the signal.
* **Protection** works only on the input path and can only reduce gain. The master is never raised automatically.
* **Physical feedback** cannot be armed by MIDI, by loading a file or by evolution.
