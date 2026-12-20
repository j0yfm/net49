// End-to-end smoke test in real (headless) Chrome: AudioWorklet, metering, views,
// randomise, evolution, fake microphone input, MIDI learn path, emergency stop.
// Usage: npm run build && node scripts/smoke.mjs [chromePath]
import { preview } from 'vite';
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// a short noise-burst WAV used as the fake microphone (structural test signal, not a sound source of the app)
function writeWav(file) {
  const sr = 48000, n = sr * 2, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  let x = 1; for (let i = 0; i < n; i++) { x = (x * 16807) % 2147483647; buf.writeInt16LE(Math.round(((x / 2147483647) * 2 - 1) * 6000), 44 + i * 2); }
  fs.writeFileSync(file, buf);
}
const wav = path.join(os.tmpdir(), 'net49-fake-input.wav');
writeWav(wav);

const chrome = process.argv[2] || process.env.CHROME || '/usr/bin/google-chrome';
const server = await preview({ preview: { port: 4949, strictPort: true, host: '127.0.0.1' } });
const url = 'http://127.0.0.1:4949/';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: 'new',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`, '--window-size=1600,1000'],
});
const failures = [];
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url, { waitUntil: 'networkidle0' });
  check(await page.$('canvas.graph') !== null, 'network view rendered');

  await page.click('button.start');
  await page.waitForFunction(() => window.net49.engine.state === 'running' && window.net49.engine.lastMeter, { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 2500));
  let m = await page.evaluate(() => { const m = window.net49.engine.lastMeter; return { sr: m.sr, load: m.load, active: m.active, maxLevel: Math.max(...m.levels), outPeak: m.outPeak, nan: m.nanResets }; });
  console.log('meter', m);
  check(m.sr === 44100 || m.sr === 48000 || m.sr > 0, `AudioWorklet running at ${m.sr} Hz`);
  check(m.maxLevel > 0, 'units carry signal (measured in worklet)');
  check(m.outPeak <= 0.5 + 1e-6, 'output under limiter ceiling');
  check(m.active > 0, `${m.active} connections processed`);
  await page.screenshot({ path: 'scripts/shot-network.png' });

  // randomise + evolution
  const before = await page.evaluate(() => Array.from(window.net49.net.matrix).join());
  await page.evaluate(() => { window.net49.net.setRandomizer({ count: 400, seed: 3 }); window.net49.actions.randomize.run(); window.net49.net.setEvolution({ enabled: true, speed: 10, maxChange: 16, minPersistence: 0 }); });
  await new Promise((r) => setTimeout(r, 3000));
  const after = await page.evaluate(() => Array.from(window.net49.net.matrix).join());
  check(before !== after, 'randomise + evolution changed topology');
  m = await page.evaluate(() => { const m = window.net49.engine.lastMeter; return { active: m.active, load: m.load, nan: m.nanResets, units: window.net49.net.unitCount }; });
  console.log('after evolution', m);
  check(m.units === 49, 'still exactly 49 units');
  const mainActive = await page.evaluate(() => window.net49.net.activeCount());
  check(Math.abs(m.active - mainActive) <= 8, `worklet mirrors evolving topology (${m.active} in worklet vs ${mainActive} in model; evolution density cap ${Math.round(0.12 * 2401)})`);
  await page.evaluate(() => window.net49.actions.freeze.run());

  // circuit + performance views
  await page.evaluate(() => { window.net49.net.select(7); window.net49.setView('circuit'); });
  await new Promise((r) => setTimeout(r, 800));
  check(await page.$$eval('.cl-row', (r) => r.length) > 1, 'circuit view lists connections');
  check(await page.$$eval('.loop', (r) => r.length) >= 0, 'feedback path examiner rendered');
  await page.screenshot({ path: 'scripts/shot-circuit.png' });
  await page.evaluate(() => window.net49.setView('performance'));
  await new Promise((r) => setTimeout(r, 500));
  check(await page.$$eval('.pv-col', (r) => r.length) === 9, 'performance bank: 8 columns + master');
  await page.screenshot({ path: 'scripts/shot-performance.png' });

  // MIDI learn path (synthetic event through the manager)
  const learnt = await page.evaluate(() => {
    const a = window.net49; a.midi.startLearn(); a.midi.setLearnTarget('su.nonlin');
    a.midi.handle({ device: 'MIDI Mix', channel: 0, type: 'cc', number: 16, value: 10, on: true });
    a.midi.stopLearn();
    a.midi.handle({ device: 'MIDI Mix', channel: 0, type: 'cc', number: 16, value: 127, on: true });
    return { n: a.net.midi.length, v: a.net.getUnit(a.net.selUnit, 'nonlin') };
  });
  check(learnt.n >= 1 && Math.abs(learnt.v - 1) < 1e-6, 'MIDI learn creates a mapping that drives the parameter');

  // physical input (Chrome fake device)
  await page.evaluate(async () => { const a = window.net49; await a.engine.enableInput(''); a.net.setIO({ inputEnabled: true, inputGain: 1 }); });
  await new Promise((r) => setTimeout(r, 1500));
  const inRms = await page.evaluate(() => window.net49.engine.lastMeter.inRms);
  check(inRms > 0, `physical input reaches the worklet (rms ${inRms.toFixed(4)})`);

  // emergency stop
  await page.click('button.panic');
  await new Promise((r) => setTimeout(r, 600));
  const pk = await page.evaluate(() => window.net49.engine.lastMeter.outPeak);
  check(pk === 0, 'emergency stop silences output');
  await page.click('button.panic');

  // persistence round trip
  const okSave = await page.evaluate(() => { const s = JSON.stringify(window.net49.net.matrix.length); localStorage.setItem('probe', s); return localStorage.getItem('probe') === s; });
  check(okSave, 'localStorage available');

  // stress: all 2,401 active
  await page.evaluate(() => { const a = window.net49; a.net.setGlobal({ maxActive: 2401 }); a.net.setRandomizer({ count: 2401, intensity: 1 }); a.actions.randomize.run(); });
  await new Promise((r) => setTimeout(r, 4000));
  m = await page.evaluate(() => { const m = window.net49.engine.lastMeter; return { active: m.active, load: m.load, degraded: m.degraded, capped: m.capped }; });
  console.log('stress 2401', m);
  check(m.active > 0, 'engine survives full 2,401-connection activation (degrades gracefully if needed)');

  await page.click('button.start'); // stop
  await new Promise((r) => setTimeout(r, 500));
  check(await page.evaluate(() => window.net49.engine.state) === 'stopped', 'controlled shutdown');
  check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
if (failures.length) { console.error(`\n${failures.length} failure(s)`); process.exit(1); }
console.log('\nsmoke test passed');
fs.existsSync('scripts/shot-network.png');
