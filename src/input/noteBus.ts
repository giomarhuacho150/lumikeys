import { audio } from '../audio/engine';
import { player } from '../player/player';

export type NoteSource = 'pc' | 'pointer' | 'midi';
type NoteListener = (midi: number, on: boolean, velocity: number) => void;

/**
 * Bus central de notas tocadas por el usuario (teclado PC, ratón/táctil, MIDI USB).
 * Lleva un contador por nota para que varias fuentes puedan mantener la misma tecla.
 */
class NoteBus {
  private counts = new Map<number, number>();
  private listeners = new Set<NoteListener>();

  on(fn: NoteListener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  isDown(midi: number) {
    return (this.counts.get(midi) ?? 0) > 0;
  }

  get active(): ReadonlyMap<number, number> {
    return this.counts;
  }

  noteOn(midi: number, velocity = 0.75, _source: NoteSource = 'pc') {
    if (midi < 21 || midi > 108) return;
    const c = this.counts.get(midi) ?? 0;
    this.counts.set(midi, c + 1);
    audio.noteOn(midi, velocity);
    player.userPress(midi);
    this.listeners.forEach((l) => l(midi, true, velocity));
  }

  noteOff(midi: number) {
    const c = this.counts.get(midi) ?? 0;
    if (c <= 0) return;
    if (c === 1) {
      this.counts.delete(midi);
      audio.noteOff(midi);
      this.listeners.forEach((l) => l(midi, false, 0));
    } else this.counts.set(midi, c - 1);
  }

  releaseAll() {
    [...this.counts.keys()].forEach((m) => {
      this.counts.set(m, 1);
      this.noteOff(m);
    });
  }
}

export const notes = new NoteBus();
