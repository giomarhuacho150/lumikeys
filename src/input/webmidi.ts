import { audio } from '../audio/engine';
import { notes } from './noteBus';

export interface MidiDevice {
  id: string;
  name: string;
  manufacturer: string;
}

export type MidiPermission = 'idle' | 'scanning' | 'granted' | 'denied' | 'unsupported';

export interface MidiSnapshot {
  supported: boolean;
  permission: MidiPermission;
  devices: MidiDevice[];
  selectedId: string | 'all';
  error: string | null;
}

type Listener = () => void;

type MidiNavigator = Navigator & {
  requestMIDIAccess?: (options?: { sysex?: boolean }) => Promise<MIDIAccess>;
};

/**
 * Controlador Web MIDI API para teclados y pianos USB.
 * Mantiene soporte completo para Note On/Off, velocidad y pedal Sustain (CC 64),
 * permitiendo activar/re-escanear dispositivos y elegir un piano específico.
 */
class WebMidiManager {
  private access: MIDIAccess | null = null;
  private listeners = new Set<Listener>();
  private snapshot: MidiSnapshot = {
    supported: typeof navigator !== 'undefined' && typeof (navigator as MidiNavigator).requestMIDIAccess === 'function',
    permission:
      typeof navigator !== 'undefined' && typeof (navigator as MidiNavigator).requestMIDIAccess === 'function'
        ? 'idle'
        : 'unsupported',
    devices: [],
    selectedId: 'all',
    error: null,
  };

  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = (): MidiSnapshot => this.snapshot;

  private update(patch: Partial<MidiSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((l) => l());
  }

  private handleMessage = (inputId: string) => (e: MIDIMessageEvent) => {
    if (this.snapshot.selectedId !== 'all' && this.snapshot.selectedId !== inputId) return;
    const d = e.data;
    if (!d || d.length < 2) return;
    const cmd = d[0] & 0xf0;
    const a = d[1];
    const b = d.length > 2 ? d[2] : 0;

    if (cmd === 0x90 && b > 0) {
      void audio.unlock();
      notes.noteOn(a, Math.max(0.08, b / 127), 'midi');
    } else if (cmd === 0x80 || (cmd === 0x90 && b === 0)) {
      notes.noteOff(a);
    } else if (cmd === 0xb0 && a === 64) {
      audio.setSustain(b >= 64);
    } else if (cmd === 0xb0 && a === 123) {
      notes.releaseAll();
    }
  };

  private bindInputs() {
    if (!this.access) return;
    const devices: MidiDevice[] = [];
    this.access.inputs.forEach((input) => {
      input.onmidimessage = this.handleMessage(input.id);
      if (input.state === 'connected') {
        devices.push({
          id: input.id,
          name: (input.name || 'Piano MIDI').trim(),
          manufacturer: (input.manufacturer || '').trim(),
        });
      }
    });

    let nextSelected = this.snapshot.selectedId;
    if (nextSelected !== 'all' && !devices.some((d) => d.id === nextSelected)) {
      nextSelected = devices.length === 1 ? devices[0].id : 'all';
    } else if (nextSelected === 'all' && devices.length === 1) {
      nextSelected = devices[0].id;
    }

    this.update({
      supported: true,
      permission: 'granted',
      devices,
      selectedId: nextSelected,
      error: null,
    });
  }

  /** Intenta conectar o re-escanear dispositivos MIDI USB. */
  async scan(): Promise<void> {
    const nav = navigator as MidiNavigator;
    if (!nav.requestMIDIAccess) {
      this.update({
        supported: false,
        permission: 'unsupported',
        devices: [],
        error: 'Tu navegador no soporta Web MIDI API (usa Chrome, Edge u Opera).',
      });
      return;
    }

    this.update({ permission: 'scanning', error: null });
    try {
      if (this.access) {
        this.access.onstatechange = null;
        this.access.inputs.forEach((i) => (i.onmidimessage = null));
      }
      const access = await nav.requestMIDIAccess({ sysex: false });
      this.access = access;
      access.onstatechange = () => this.bindInputs();
      this.bindInputs();
    } catch {
      this.update({
        supported: true,
        permission: 'denied',
        devices: [],
        error: 'Permiso MIDI denegado o bloqueado por el navegador.',
      });
    }
  }

  selectDevice(id: string | 'all') {
    if (id !== 'all' && !this.snapshot.devices.some((d) => d.id === id)) return;
    notes.releaseAll();
    this.update({ selectedId: id });
  }

  dispose() {
    if (this.access) {
      this.access.onstatechange = null;
      this.access.inputs.forEach((i) => (i.onmidimessage = null));
      this.access = null;
    }
  }
}

export const midiManager = new WebMidiManager();
