/** Sidebar panels: audio I/O, excitation, randomiser, evolution, safety, presets, MIDI. */
import type { App } from '../main';
import { h, clear, section } from './dom';
import { RAND_PARAMS, EVO_PARAMS } from '../core/params';
import { topologyStats } from '../core/randomize';
import {
  serialize, listPresets, savePreset, deletePreset, renamePreset, duplicatePreset, LoadError,
} from '../core/persist';
import { MIDIMIX_DEFAULT } from '../core/midimap';
import { newMappingId } from '../midi/midi';
import { SLOTS_PER_COLUMN, type Distribution, type MidiMapping } from '../core/network';

export function buildSidebar(app: App): HTMLElement {
  const b = app.binder;
  const side = h('aside', { class: 'side' });

  /* ---------------- audio I/O ---------------- */
  const inSel = h('select', { class: 'dev' }) as HTMLSelectElement;
  const outSel = h('select', { class: 'dev' }) as HTMLSelectElement;
  const ioStatus = h('div', { class: 'hint' });
  const fbBtn = h('button', { class: 'tog warn' }, 'physical feedback: OFF');
  const inBtn = h('button', { class: 'tog' }, 'input: OFF');
  const refreshDevices = async () => {
    const { inputs, outputs } = await app.engine.listDevices();
    clear(inSel).append(h('option', { value: '' }, 'default input'), ...inputs.map((d) => h('option', { value: d.id }, d.label)));
    clear(outSel).append(h('option', { value: '' }, 'default output'), ...outputs.map((d) => h('option', { value: d.id }, d.label)));
    inSel.value = app.net.io.inputDeviceId; outSel.value = app.net.io.outputDeviceId;
    outSel.disabled = !app.engine.supportsSinkId;
  };
  inSel.addEventListener('change', async () => {
    app.net.setIO({ inputDeviceId: inSel.value });
    if (app.net.io.inputEnabled) await toggleInput(true);
  });
  outSel.addEventListener('change', async () => {
    app.net.setIO({ outputDeviceId: outSel.value });
    try { await app.engine.setOutputDevice(outSel.value); } catch (e) { ioStatus.textContent = `output selection failed: ${e}`; }
  });
  const toggleInput = async (on: boolean) => {
    if (on) {
      try {
        await app.engine.enableInput(app.net.io.inputDeviceId);
        app.net.setIO({ inputEnabled: true });
        await refreshDevices();
      } catch {
        app.net.setIO({ inputEnabled: false });
      }
    } else { app.engine.disableInput(); app.net.setIO({ inputEnabled: false, physicalFeedback: false }); }
  };
  inBtn.addEventListener('click', () => toggleInput(!app.net.io.inputEnabled));
  fbBtn.addEventListener('click', () => {
    if (app.net.io.physicalFeedback) { app.net.setIO({ physicalFeedback: false }); return; }
    if (!app.net.io.inputEnabled) { alert('Enable the physical input first.'); return; }
    const ok = confirm(
      'ARM PHYSICAL FEEDBACK?\n\n' +
      'The network output will be fed back into the network through your physical audio input ' +
      '(cable from headphone/line out to line/mic in, or speaker → microphone).\n\n' +
      '• Start with the master output low and the feedback gain at its default (0.05).\n' +
      '• Do not wear headphones on your ears while experimenting.\n' +
      '• Input protection will duck the input when it exceeds the protection threshold.\n' +
      '• Emergency stop: the red button or the Escape key.\n\nArm now?');
    if (ok) app.net.setIO({ physicalFeedback: true, feedbackGain: Math.min(app.net.io.feedbackGain, 0.05) });
  });
  app.ticks.push(() => {
    inBtn.textContent = `input: ${app.net.io.inputEnabled ? 'ON' : 'OFF'}`;
    inBtn.classList.toggle('on', app.net.io.inputEnabled);
    fbBtn.textContent = `physical feedback: ${app.net.io.physicalFeedback ? 'ARMED' : 'OFF'}`;
    fbBtn.classList.toggle('on', app.net.io.physicalFeedback);
    const m = app.engine.lastMeter;
    ioStatus.textContent = [
      app.engine.inputError && `input error: ${app.engine.inputError}`,
      app.engine.ctx ? `sample rate ${app.engine.sampleRate} Hz, base latency ${((app.engine.ctx.baseLatency || 0) * 1000).toFixed(1)} ms` : 'engine stopped',
      m && app.net.io.inputEnabled ? `input ${m.inRms > 0 ? (20 * Math.log10(m.inRms)).toFixed(1) : '−∞'} dBFS rms, protection ${(20 * Math.log10(Math.max(1e-6, m.protect))).toFixed(1)} dB` : '',
      !app.engine.supportsSinkId ? 'output device selection not supported by this browser (uses system default)' : '',
    ].filter(Boolean).join(' · ');
  });
  navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
  void refreshDevices();

  side.append(section('audio input / output', [
    h('div', { class: 'ctl row' }, h('span', { class: 'lab' }, 'input device'), inSel),
    h('div', { class: 'ctl row' }, h('span', { class: 'lab' }, 'output device'), outSel),
    h('div', { class: 'row-inline' }, inBtn, h('button', { class: 'small', onclick: refreshDevices }, 'rescan')),
    b.row('io.inputGain'), b.row('io.monitor'),
    h('div', { class: 'hint' }, 'External input reaches units according to each unit\'s "external input route" (circuit view). Default: units 0–6.'),
    h('div', { class: 'row-inline' }, fbBtn),
    b.row('io.feedbackGain'), b.row('io.protectDb'),
    ioStatus,
  ], true));

  /* ---------------- excitation ---------------- */
  side.append(section('excitation', [
    b.row('x.noiseOn'), b.row('x.noiseDb'), b.row('x.perturbRate'), b.row('x.perturbAmp'), b.row('x.impulseAmp'), b.row('x.initialImpulse'),
    h('div', { class: 'row-inline' },
      h('button', { class: 'small', onclick: () => app.engine.impulse(-1, app.net.excitation.impulseAmp) }, 'impulse: all'),
      h('button', { class: 'small', onclick: () => app.engine.impulse(app.net.selUnit, app.net.excitation.impulseAmp) }, 'impulse: selected')),
    h('div', { class: 'hint' }, 'Per-unit excitation weight is set in the circuit view. Noise can be set down to −160 dBFS or switched off to test whether a network sustains itself.'),
  ]));

  /* ---------------- randomiser ---------------- */
  const distSel = h('select', null, (['uniform', 'local', 'clustered', 'scale-free', 'ring'] as Distribution[]).map((d) => h('option', { value: d }, d))) as HTMLSelectElement;
  distSel.addEventListener('change', () => app.net.setRandomizer({ distribution: distSel.value as Distribution }));
  const unitsChk = h('input', { type: 'checkbox' }) as HTMLInputElement;
  unitsChk.addEventListener('change', () => app.net.setRandomizer({ unitParams: unitsChk.checked }));
  const stats = h('div', { class: 'hint' });
  app.ticks.push(() => {
    distSel.value = app.net.randomizer.distribution; unitsChk.checked = app.net.randomizer.unitParams;
  });
  app.slowTicks.push(() => {
    const s = topologyStats(app.net);
    stats.textContent = `active ${s.active} (${(s.density * 100).toFixed(1)} %), self ${s.self}, reciprocal pairs ${s.reciprocalPairs}, positive ${s.positive}, mean strength ${s.avgStrength.toFixed(3)}, max ${s.maxStrength.toFixed(3)}`;
  });
  side.append(section('randomise topology', [
    ...Object.keys(RAND_PARAMS).map((k) => b.row(`r.${k}`)),
    h('div', { class: 'ctl row' }, h('span', { class: 'lab' }, 'connection distribution'), distSel),
    h('label', { class: 'ctl row' }, h('span', { class: 'lab' }, 'also randomise unit parameters'), unitsChk),
    h('div', { class: 'row-inline' },
      h('button', { onclick: () => app.actions.randomize.run() }, 'randomise'),
      h('button', { class: 'small', onclick: () => app.actions.randomizeUnits.run() }, 'units only'),
      h('button', { class: 'small', onclick: () => app.actions.clearMatrix.run() }, 'clear all connections')),
    stats,
  ]));

  /* ---------------- evolution ---------------- */
  const ruleSel = h('select', null, ['stochastic', 'hebbian', 'homeostatic'].map((r) => h('option', { value: r }, r))) as HTMLSelectElement;
  ruleSel.addEventListener('change', () => app.net.setEvolution({ rule: ruleSel.value as any }));
  const evoLog = h('div', { class: 'evo-log' });
  app.ticks.push(() => { ruleSel.value = app.net.evolution.rule; evoLog.textContent = app.evoLog.slice(-6).join('\n'); });
  side.append(section('autonomous evolution', [
    h('div', { class: 'row-inline' },
      h('button', { class: 'freeze', onclick: () => app.actions.freeze.run() }, 'FREEZE'),
      h('button', { class: 'small', onclick: () => app.actions.evolveStep.run() }, 'single step')),
    h('div', { class: 'ctl row' }, h('span', { class: 'lab' }, 'rule'), ruleSel),
    ...Object.keys(EVO_PARAMS).map((k) => b.row(`e.${k}`)),
    h('div', { class: 'hint' }, 'stochastic: random creation/removal/strength walks. hebbian: Δw ∝ (source level × destination level − decay·w). homeostatic: each unit scales its incoming weights toward a target activity level. No rule evaluates the sound.'),
    evoLog,
  ]));

  /* ---------------- safety ---------------- */
  side.append(section('safety & performance', [
    b.row('g.masterGain'), b.row('g.mute'), b.row('g.limiterCeiling'), b.row('g.maxConnGain'), b.row('g.maxActive'), b.row('g.unitCeiling'), b.row('g.smoothingMs'),
    h('div', { class: 'row-inline' },
      h('button', { class: 'small', onclick: () => app.engine.reset() }, 'reset engine state'),
      h('button', { class: 'small', onclick: () => app.panic() }, 'emergency stop')),
    h('div', { class: 'hint' }, 'The master limiter, unit ceilings, DC blockers and NaN guards cannot be bypassed by randomisation or evolution. The engine never raises the master level by itself. When DSP load stays above ~75 % the weakest connections are shed automatically (shown as "degraded").'),
  ]));

  /* ---------------- presets ---------------- */
  const list = h('select', { size: 6, class: 'presets' }) as HTMLSelectElement;
  const nameIn = h('input', { type: 'text', placeholder: 'name' }) as HTMLInputElement;
  const msg = h('div', { class: 'hint' });
  const refreshList = () => {
    const p = listPresets();
    clear(list).append(...Object.keys(p).sort().map((n) => h('option', { value: n }, `${n}  (${p[n].connections.length} conns, ${new Date(p[n].savedAt).toLocaleString()})`)));
  };
  list.addEventListener('change', () => { nameIn.value = list.value; });
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } }) as HTMLInputElement;
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files?.[0]; if (!f) return;
    try { app.load(JSON.parse(await f.text())); msg.textContent = `imported ${f.name}`; }
    catch (e) { msg.textContent = e instanceof LoadError ? `import failed: ${e.message}` : `import failed: invalid JSON`; }
    fileIn.value = '';
  });
  side.append(section('networks (presets)', [
    list, nameIn,
    h('div', { class: 'row-inline wrap' },
      h('button', { class: 'small', onclick: () => { const n = nameIn.value.trim() || app.net.name; app.net.name = n; msg.textContent = savePreset(n, serialize(app.net)) ? `saved "${n}"` : 'save failed (storage full?)'; refreshList(); } }, 'save'),
      h('button', { class: 'small', onclick: () => { const p = listPresets()[list.value]; if (!p) return; try { app.load(p); msg.textContent = `loaded "${list.value}"`; } catch (e) { msg.textContent = String(e); } } }, 'load'),
      h('button', { class: 'small', onclick: () => { const n = duplicatePreset(list.value); if (n) msg.textContent = `duplicated as "${n}"`; refreshList(); } }, 'duplicate'),
      h('button', { class: 'small', onclick: () => { const to = nameIn.value.trim(); if (list.value && to) renamePreset(list.value, to); refreshList(); } }, 'rename'),
      h('button', { class: 'small', onclick: () => { if (list.value && confirm(`delete "${list.value}"?`)) deletePreset(list.value); refreshList(); } }, 'delete'),
      h('button', { class: 'small', onclick: () => download(`${app.net.name || 'network'}.net49.json`, JSON.stringify(serialize(app.net), null, 1)) }, 'export JSON'),
      h('button', { class: 'small', onclick: () => fileIn.click() }, 'import JSON'),
      h('button', { class: 'small', onclick: () => { if (confirm('replace the current network with the default network?')) app.loadDefault(); } }, 'default network'),
    ),
    fileIn, msg,
    h('div', { class: 'hint' }, 'A saved network contains all 49 units, all 2,401 connection states, evolution, excitation and safety settings, MIDI mappings and control layouts. The current session is also autosaved. Loading never arms physical input or feedback.'),
  ]));
  refreshList();

  /* ---------------- MIDI ---------------- */
  side.append(buildMidiSection(app));
  return side;
}

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function buildMidiSection(app: App) {
  const midi = app.midi;
  const status = h('div', { class: 'hint' });
  const ports = h('div', { class: 'midi-ports' });
  const maps = h('div', { class: 'midi-maps' });
  const last = h('div', { class: 'hint mono' });
  let builtKey = '';

  const renderPorts = () => {
    clear(ports);
    for (const p of midi.inputs()) {
      const chk = h('input', { type: 'checkbox', checked: !midi.disabled.has(p.name) }) as HTMLInputElement;
      chk.addEventListener('change', () => { chk.checked ? midi.disabled.delete(p.name) : midi.disabled.add(p.name); });
      ports.append(h('label', { class: 'port' }, chk, ` in: ${p.name} ${p.state !== 'connected' ? `(${p.state})` : ''}${/midi ?mix/i.test(p.name) ? '  ← MIDImix' : ''}`));
    }
    for (const p of midi.outputs()) ports.append(h('div', { class: 'port' }, `out: ${p.name} (feedback)`));
  };

  const renderMaps = () => {
    clear(maps);
    if (!app.net.midi.length) { maps.append(h('div', { class: 'hint' }, 'no mappings')); return; }
    const head = h('div', { class: 'mm-row head' }, ...['parameter id', 'device', 'ch', '#', 'min', 'max', 'inv', 'mode', ''].map((t) => h('span', null, t)));
    maps.append(head);
    for (const m of app.net.midi) {
      const def = app.reg.get(m.paramId);
      const num = (key: 'min' | 'max', step = 0.01) => {
        const i = h('input', { type: 'number', min: 0, max: 1, step, value: String(m[key]) }) as HTMLInputElement;
        i.addEventListener('change', () => { m[key] = Math.min(1, Math.max(0, +i.value)); app.net.emit({ k: 'midi' }); });
        return i;
      };
      const inv = h('input', { type: 'checkbox', checked: m.invert }) as HTMLInputElement;
      inv.addEventListener('change', () => { m.invert = inv.checked; app.net.emit({ k: 'midi' }); });
      const mode = h('select', null, ['absolute', 'relative', 'toggle', 'momentary'].map((x) => h('option', { value: x }, x))) as HTMLSelectElement;
      mode.value = m.mode;
      mode.addEventListener('change', () => { m.mode = mode.value as MidiMapping['mode']; app.net.emit({ k: 'midi' }); });
      const pid = h('input', { type: 'text', value: m.paramId, list: 'param-ids', class: def ? '' : 'bad' }) as HTMLInputElement;
      pid.addEventListener('change', () => { if (app.reg.get(pid.value)) { m.paramId = pid.value; pid.classList.remove('bad'); app.net.emit({ k: 'midi' }); } else pid.classList.add('bad'); });
      const anyDev = h('button', { class: 'small', title: 'click: accept any device', onclick: () => { m.device = m.device === '*' ? (midi.lastEvent?.device ?? '*') : '*'; builtKey = ''; } }, m.device === '*' ? 'any' : m.device.slice(0, 8));
      maps.append(h('div', { class: 'mm-row' }, pid, anyDev,
        h('span', null, m.channel < 0 ? '*' : String(m.channel + 1)),
        h('span', null, `${m.type === 'cc' ? 'CC' : 'N'}${m.number}`),
        num('min'), num('max'), inv, mode,
        h('button', { class: 'small', onclick: () => { app.net.midi = app.net.midi.filter((x) => x !== m); app.net.emit({ k: 'midi' }); } }, '×')));
    }
  };

  app.ticks.push(() => {
    status.textContent = `${midi.status}${midi.learning ? ` · LEARN: ${midi.learnTarget ? `move a control for ${midi.learnTarget}` : 'click any control, then move a MIDI control'}` : ''}`;
    const e = midi.lastEvent;
    last.textContent = e ? `last: ${e.device} ch${e.channel + 1} ${e.type === 'cc' ? 'CC' : 'note'} ${e.number} = ${e.value}` : '';
    const key = `${app.net.midi.length}|${app.net.midi.map((m) => m.id + m.paramId + m.device + m.mode).join()}|${midi.inputs().map((p) => p.name + p.state).join()}`;
    if (key !== builtKey) { builtKey = key; renderPorts(); renderMaps(); }
  });

  const template = () => {
    const L = app.net.layouts[app.net.activeLayout];
    if (!L) return;
    if (app.net.midi.length && !confirm('Add MIDImix factory-default mappings for the current layout? (existing mappings are kept)')) return;
    const add = (paramId: string | null, type: 'cc' | 'note', number: number, mode: MidiMapping['mode']) => {
      if (!paramId) return;
      app.net.midi.push({ id: newMappingId(), paramId, device: '*', channel: 0, type, number, min: 0, max: 1, invert: false, mode });
    };
    for (let c = 0; c < Math.min(8, L.columns); c++) {
      const s = (k: number) => L.slots[c * SLOTS_PER_COLUMN + k];
      MIDIMIX_DEFAULT.knobs[c].forEach((cc, k) => add(s(k), 'cc', cc, 'absolute'));
      const btnMode = (id: string | null) => (id && app.reg.get(id)?.action ? 'momentary' : 'toggle');
      add(s(3), 'note', MIDIMIX_DEFAULT.mute[c], btnMode(s(3)));
      add(s(4), 'note', MIDIMIX_DEFAULT.recArm[c], btnMode(s(4)));
      add(s(5), 'cc', MIDIMIX_DEFAULT.faders[c], 'absolute');
    }
    add(L.master, 'cc', MIDIMIX_DEFAULT.master, 'absolute');
    app.net.emit({ k: 'midi' });
    midi.sendFeedback(true);
  };

  return section('MIDI (Akai MIDImix)', [
    h('div', { class: 'row-inline wrap' },
      h('button', { class: 'small', onclick: () => midi.request() }, 'connect MIDI'),
      h('button', { class: 'small', onclick: template }, 'MIDImix template → layout'),
      h('button', { class: 'small', onclick: () => midi.sendFeedback(true) }, 'resend LEDs'),
      h('button', { class: 'small', onclick: () => { if (confirm('remove all MIDI mappings?')) { app.net.midi = []; app.net.emit({ k: 'midi' }); } } }, 'clear all')),
    status, ports, last, maps,
    h('div', { class: 'hint' }, 'MIDI LEARN (header): click any on-screen control, move a physical control. Several controls may drive one parameter. The template assumes the MIDImix factory defaults (knobs CC16–60, faders CC19–61, master CC62, mute/rec-arm notes with LEDs on channel 1); edit or re-learn freely.'),
  ]);
}
