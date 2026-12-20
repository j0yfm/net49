# 49 — a nonlinear feedback network instrument

A browser instrument made of **exactly 49 nonlinear processing units** joined by a fully addressable
**49 × 49 directed connection matrix** (2,401 connections, self-connections included). The units run in
an AudioWorklet. Sound comes from the feedback relationships, the excitation and the physical audio path.
The instrument has no oscillators used as sound sources, no notes, no scales, no samples and no presets of sounds.

The network comes first and the sound second.

---

## Quick start (local)

```bash
npm install
npm run dev          # http://localhost:5173  (localhost counts as a secure context: mic + MIDI work)
```

Open it in **desktop Chrome** (or Edge), press **START AUDIO**, then try these:

* **randomise topology** in the sidebar, then *randomise*
* **autonomous evolution**, then set *evolution on*. **FREEZE** stops it at any time.
* the **circuit** view, to examine one unit, its connections and its feedback loops
* the **performance** view, a bank of knobs, buttons and faders that you can MIDI-map

**Emergency stop:** click the red button or press **Escape**. The output goes silent at once, evolution freezes and physical feedback is disarmed.

## Commands

| command | what it does |
|---|---|
| `npm run dev` | dev server with hot reload |
| `npm test` | unit tests (Vitest, Node): DSP core, model, randomiser, evolution, persistence, MIDI maths |
| `npm run build` | type-check + production build into `dist/` |
| `npm run smoke` | end-to-end test in headless Chrome against the production build (real AudioWorklet, fake mic) |
| `npm run build:single` | additionally writes `dist-single/index.html`, a single self-contained file |
| `npm run preview` | serve `dist/` locally |

## Deploying to GitHub Pages

1. Create a GitHub repository and push this folder to its `main` branch:
   ```bash
   git init && git add . && git commit -m "49"
   git branch -M main
   git remote add origin https://github.com/<you>/<repo>.git
   git push -u origin main
   ```
2. On GitHub, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. The workflow `.github/workflows/deploy.yml` runs the tests, builds the app and deploys `dist/`.
   The site appears at `https://<you>.github.io/<repo>/`.

The build uses relative paths (`base: './'`), so the site works under any repository name without configuration.
GitHub Pages serves over HTTPS, which `getUserMedia` and Web MIDI need. There is no server, database, API or paid service.

---

## Architecture

```
src/
  core/model.ts        constants, parameter layouts, worklet message protocol
  core/network.ts      main-thread model: 49 units, 2,401-entry matrix, all settings, events
  core/randomize.ts    structural randomisation (uniform / local / clustered / scale-free / ring)
  core/evolve.ts       autonomous evolution (stochastic / hebbian / homeostatic rules)
  core/params.ts       parameter registry — every variable has an id (u.12.nonlin, c.3.17.strength, …)
  core/midimap.ts      MIDI mapping maths (absolute / relative / toggle / momentary, range, invert)
  core/persist.ts      JSON save/load, local presets, autosave
  dsp/core.ts          NetworkCore — the real-time DSP (pure TS, runs in the worklet and in Node tests)
  worklet/processor.ts AudioWorkletProcessor wrapper, metering, load estimate, graceful degradation
  audio/engine.ts      AudioContext, device selection, physical input, start/stop/panic
  midi/midi.ts         Web MIDI, learn, dispatch, LED/CC feedback
  ui/…                 network view, circuit view, performance view, sidebar panels
```

### How feedback works without recursion

Every unit writes its output into its own ring buffer (8,192 samples). For each sample the engine
(1) collects all active connections, each reading its source's *previous* output (at least one sample
earlier, or up to 80 ms with a connection delay), into each destination's input bus and modulation bus,
and then (2) updates all 49 units. The cost per sample is fixed and there is no graph traversal, so
self-feedback, reciprocal feedback and arbitrary cycles are all just entries in the matrix.

Only active connections are processed. Each one has a smoothed gain, smoothed modulation depth, smoothed
fractional delay and an optional one-pole filter. Switching a connection on or off ramps its gain over the
smoothing time (30 ms by default), so changing the topology causes no clicks. A connection that has faded
out is dropped from the processing list at the end of the block.

### Processing modes (per unit)

`nonlinear amp · soft saturation · hard saturation · wave fold · rectify · multiply · integrate ·
differentiate · slew limit · variable delay · filter (SVF) · dynamic gain · signal-dependent amp ·
cross-modulate · asymmetric · nonlinear feedback`

Each unit has these parameters: input gain, output gain, bias, nonlinearity (drive 1–40), feedback
(internal one-sample self-feedback), intensity (amount specific to the mode), temporal response
(20 kHz … 20 Hz, or the delay length), attenuation, excitation weight, output send, pan and external input route.

Each connection has these parameters: active, strength, polarity, attenuation, delay (0–80 ms), filter (none … 20 Hz low-pass) and
modulation depth. Modulation feeds the destination's **modulation bus**, which drives multiplication,
cross-modulation, signal-dependent gain, the delay time and the filter cutoff.

## Operating the instrument

### Creating networks

* **Network view.** Click a unit or a line to select it. In the matrix, click a cell to select it, **shift-click** to switch it on or off and **alt-click** to flip its polarity.
* **Circuit view.** Shows the selected unit with all its parameters and a live oscilloscope of its output (the probe follows the selection). It lists the incoming and outgoing connections with inline controls and an *add from / add to* field. The **feedback paths** panel lists every simple cycle through the unit up to the length you choose, with its loop gain (the product of the signed linear gains). Click a cycle to highlight it in the network view. A loop gain of 1 or more is shown in red.
* **Randomise.** Set the density or an exact count, the average and maximum strength, the share of positive connections, the probability of self-feedback and of reciprocal connections, the delay, filter and modulation probability, the spatial distribution and the intensity (the share of the existing topology that gets replaced). You can also randomise the unit modes and parameters.

### Evolving networks

Turn on **autonomous evolution**. The rules are:

* **stochastic.** Random creation and removal (only after the *minimum persistence*), strength random walks, polarity flips and delay drift.
* **hebbian.** Each connection changes by Δw ∝ (source level × destination level − 0.1·w), using the levels measured in the worklet. Co-active units may connect.
* **homeostatic.** Each unit scales its incoming strengths toward a target RMS activity. A unit that is far too active prunes an input, and a silent unit without inputs gains one.

Limits: speed, maximum change per step, maximum density, maximum strength, minimum persistence, randomness,
parameter drift. Evolution always stays under the global *max active connections* and *max connection gain*.
No rule listens for "better" sound. The rules use only levels, which are physical quantities.
**FREEZE** (or `f`) stops evolution and leaves the network exactly as it is.

### Excitation

Continuous noise can be set from −160 dBFS upward or switched off. You can also set random perturbations (rate and amplitude),
fire manual impulses (to all units or the selected one) and choose whether an initial impulse fires at start.
Each unit also has its own excitation weight. Internal and external excitation can run at the same time. To test whether a network
sustains itself, set the noise and perturbations to zero and fire one impulse.

## Akai MIDImix

1. Connect the MIDImix over USB and press **connect MIDI** in the MIDI section (Chrome asks for permission).
2. Two ways to map it:
   * **Template.** *MIDImix template → layout* maps the factory-default controls onto the current
     performance layout. Column *n* gets three knobs, the mute button (with LED), the rec-arm button (with LED) and the fader, and the
     master fader drives the master slot. Factory defaults: knobs CC 16–18, 20–22, 24–26, 28–30, 46–48,
     50–52, 54–56, 58–60; faders CC 19, 23, 27, 31, 49, 53, 57, 61; master CC 62; mute notes 1, 4 … 22;
     rec-arm notes 3, 6 … 24 (channel 1).
   * **Learn.** Press **MIDI LEARN** in the header, click any on-screen control (it gets a blue outline), then move a
     MIDImix control. Learn mode stays on so you can map several controls in a row. Press the button again to leave. Escape also leaves learn mode, but it triggers the emergency stop as well.
3. In the mapping table you can edit the parameter, device (*any* or specific), min/max range (as a share of the parameter's range), inversion and mode
   (absolute / relative / toggle / momentary) of each mapping, or delete it. Several controls may drive the same parameter.
4. **Feedback.** Button LEDs follow the state of their parameters, for example *evolution on* or *mute*. CC values are echoed only to the
   device a mapping names.
5. Mappings and layouts are saved with the network.

If you have reprogrammed your MIDImix with Akai's editor, skip the template and use learn mode.

Performance slots can hold any parameter id. **su.\*** follows the selected unit and **sc.\*** the selected connection,
so one bank can play the whole network. Buttons such as *next unit* or *next conn* move the selection from the hardware.

## Physical audio and physical feedback

* **Input.** Choose the input device and press *input: ON*. The browser asks for microphone permission. Echo cancellation,
  noise suppression and automatic gain control are **turned off**. The input reaches units according to
  each unit's *external input route*. By default units 0–6 receive 0.5.
* **Output.** The browser's real audio output. The device can be chosen where the browser supports `AudioContext.setSinkId`
  (Chrome/Edge 110+). Otherwise the system default output is used.
* **Monitoring.** Direct input monitoring passes through the master limiter. It is 0 by default.

### Setting up an electrical feedback loop

You need a cable from the laptop's **headphone or line output** to an **audio input**. A USB audio interface is the
most reliable option: connect its output to its own input, or use loop-back cabling. Most laptops have no line input. Many have a
combined TRRS headset jack, which needs a TRRS splitter, and its microphone input is very sensitive, so
put a passive attenuator (for example −20 to −40 dB) in the cable. Without a cable, speaker → microphone gives an acoustic
loop.

Then:

1. Turn the system output volume down. Take headphones **off your ears**.
2. START AUDIO with the master level low (the default is −18 dB).
3. Turn on *input: ON* and select the interface input.
4. Press **physical feedback**. A confirmation explains the risks. Arming always starts with the loop gain at 0.05 or below.
5. Raise *physical feedback gain* and *master* slowly. Watch the input level, the protection value and the CLIP indicator.

Protection: when the input exceeds the *protection threshold* (−12 dBFS by default; −20 dBFS whenever
physical feedback is not armed), the input is ducked within a few milliseconds and recovers slowly.
Protection can only lower the gain. The master limiter (ceiling −6 dBFS by default) and the 1.5 s startup
fade-in always apply. Loading a file never arms the input or feedback, and physical feedback is not MIDI-mappable,
so it can only be armed by clicking the button and confirming.

The browser cannot reach the laptop's analog circuitry or codec directly. The physical loop
runs through the operating system's audio stack and the cable you provide, which adds the latency of the OS and
browser buffers (typically 10–40 ms each way).

## Safety summary

* master limiter (instant attack, 150 ms release) followed by a hard ceiling, with conservative startup levels
* every unit has a soft ceiling, a DC blocker (~8 Hz) and NaN/Inf guards that reset the unit's state
* denormals are flushed once per block, connection gains are capped (*max connection gain*) and the number of active connections is capped (*max active*)
* emergency stop (button, Escape, or a MIDI-mappable action) silences the output at once on both threads, freezes evolution and disarms feedback
* graceful degradation: if the estimated DSP load stays above ~75 %, the weakest connections are shed in
  steps and restored when the load falls. The header shows **DEGRADED** while this is active.
* the engine never raises the master level by itself

## Persistence

The **networks** section can save, load, duplicate, rename, delete, export and import JSON. A saved network includes all 49 units, all
2,401 connection states (stored sparsely, as changes from the defaults), evolution, excitation, I/O and safety
settings, MIDI mappings and control layouts. The current session is autosaved to `localStorage` every few seconds.

## Keyboard

`Esc` emergency stop · `1/2/3` views · `i` impulse · `f` freeze evolution. In a slider's value field, double-click to type a value.
On a knob, drag vertically (hold shift for fine steps), use the wheel, or double-click to type a value.

See [`docs/REPORT.md`](docs/REPORT.md) for the technical report: what is implemented and tested, browser limitations and design decisions.
