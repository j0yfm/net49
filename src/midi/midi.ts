/**
 * Web MIDI integration: device discovery, MIDI learn, mapping dispatch and
 * bidirectional feedback (LEDs on MIDImix mute / rec-arm buttons, CC echo).
 */
import type { MidiMapping, Network } from '../core/network';
import type { ParamRegistry } from '../core/params';
import { applyMapping, feedbackValue, matches, parseMidi, type MidiEvent } from '../core/midimap';

export interface PortInfo { id: string; name: string; manufacturer: string; state: string }

let uid = 0;
export const newMappingId = () => `m${Date.now().toString(36)}${(uid++).toString(36)}`;

export class MidiManager {
  access: MIDIAccess | null = null;
  status = 'not requested';
  learnTarget: string | null = null;
  learning = false;
  lastEvent: MidiEvent | null = null;
  /** inputs the user has disabled (by name) */
  disabled = new Set<string>();
  onChange: (() => void) | null = null;
  onLearned: ((m: MidiMapping) => void) | null = null;
  private lastSent = new Map<string, number>();

  constructor(private net: Network, private reg: ParamRegistry) {}

  get supported() { return typeof navigator !== 'undefined' && typeof (navigator as any).requestMIDIAccess === 'function'; }

  async request() {
    if (!this.supported) { this.status = 'Web MIDI not supported in this browser (use Chrome/Edge)'; this.onChange?.(); return; }
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this.status = 'ready';
      this.access.onstatechange = () => { this.bindInputs(); this.onChange?.(); };
      this.bindInputs();
    } catch (err) {
      this.status = `MIDI access denied: ${String((err as Error)?.message ?? err)}`;
    }
    this.onChange?.();
  }

  inputs(): PortInfo[] {
    if (!this.access) return [];
    return [...this.access.inputs.values()].map((p) => ({ id: p.id, name: p.name ?? p.id, manufacturer: p.manufacturer ?? '', state: p.state }));
  }
  outputs(): PortInfo[] {
    if (!this.access) return [];
    return [...this.access.outputs.values()].map((p) => ({ id: p.id, name: p.name ?? p.id, manufacturer: p.manufacturer ?? '', state: p.state }));
  }

  private bindInputs() {
    if (!this.access) return;
    for (const inp of this.access.inputs.values()) {
      inp.onmidimessage = (e: MIDIMessageEvent) => {
        if (!e.data) return;
        const name = inp.name ?? inp.id;
        if (this.disabled.has(name)) return;
        const ev = parseMidi(e.data, name);
        if (ev) this.handle(ev);
      };
    }
  }

  startLearn() { this.learning = true; this.learnTarget = null; this.onChange?.(); }
  stopLearn() { this.learning = false; this.learnTarget = null; this.onChange?.(); }
  setLearnTarget(paramId: string) { this.learnTarget = paramId; this.onChange?.(); }

  handle(ev: MidiEvent) {
    this.lastEvent = ev;
    if (this.learning && this.learnTarget) {
      if (ev.type === 'note' && !ev.on) return; // learn on press
      const def = this.reg.get(this.learnTarget);
      if (!def) return;
      const m: MidiMapping = {
        id: newMappingId(), paramId: this.learnTarget, device: ev.device, channel: ev.channel,
        type: ev.type, number: ev.number, min: 0, max: 1, invert: false,
        mode: ev.type === 'note' ? (def.action ? 'momentary' : 'toggle') : 'absolute',
      };
      this.net.midi.push(m);
      this.net.emit({ k: 'midi' });
      this.learnTarget = null; // stay in learn mode for the next assignment
      this.onLearned?.(m);
      this.onChange?.();
      this.sendFeedback(true);
      return;
    }
    for (const m of this.net.midi) {
      if (!matches(m, ev)) continue;
      const def = this.reg.get(m.paramId);
      if (!def) continue;
      const v = applyMapping(m, ev, def, def.get());
      if (v !== null) def.set(v);
    }
    this.onChange?.();
  }

  /** echo current parameter values to controller outputs (LEDs / motorised controls) */
  sendFeedback(force = false) {
    if (!this.access) return;
    const outs = [...this.access.outputs.values()];
    if (!outs.length) return;
    for (const m of this.net.midi) {
      const def = this.reg.get(m.paramId);
      if (!def) continue;
      const val = feedbackValue(m, def, def.get());
      const key = `${m.id}`;
      if (!force && this.lastSent.get(key) === val) continue;
      this.lastSent.set(key, val);
      const ch = m.channel < 0 ? 0 : m.channel;
      // only notes drive LEDs on the MIDImix; CC echo is harmless for controllers that ignore it
      const msg = m.type === 'note' ? [0x90 | ch, m.number, val] : [0xb0 | ch, m.number, val];
      for (const o of outs) {
        const name = o.name ?? '';
        if (m.device !== '*' && !namesMatch(name, m.device)) continue;
        if (m.type === 'cc' && m.device === '*') continue; // avoid echoing CCs to every device
        try { o.send(msg); } catch { /* port closed */ }
      }
    }
  }
}

/** input and output ports of one device usually share (most of) a name */
function namesMatch(out: string, inp: string) {
  const norm = (s: string) => s.toLowerCase().replace(/\b(in|out|input|output|midi)\b/g, '').replace(/[^a-z0-9]/g, '');
  return norm(out) === norm(inp) || out.includes(inp) || inp.includes(out);
}
