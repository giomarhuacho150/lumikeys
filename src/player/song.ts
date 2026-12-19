import { Midi } from '@tonejs/midi';
import { MAX_MIDI_HI, MAX_MIDI_LO } from '../lib/keymap';

export interface SongNote {
  midi: number;
  time: number; // segundos (tiempo de canción a velocidad 1x)
  duration: number;
  velocity: number;
  hand: 0 | 1; // 0 = derecha / pista principal, 1 = izquierda / acompañamiento
}

export interface Song {
  id: string;
  title: string;
  notes: SongNote[];
  duration: number;
  minMidi: number;
  maxMidi: number;
}

/** Silencio inicial para que las notas tengan tiempo de caer hacia el teclado. */
export const LEAD_IN = 2;

/** Pliega notas fuera del rango 61 teclas (C2–C7) por octavas conservando la clase tonal exacta. */
function foldTo61Keys(midi: number): number {
  let m = midi;
  while (m < MAX_MIDI_LO) m += 12;
  while (m > MAX_MIDI_HI) m -= 12;
  return m;
}

export function buildSong(id: string, title: string, raw: SongNote[]): Song {
  const folded = raw
    .filter((n) => n.midi >= 21 && n.midi <= 108)
    .map((n) => ({ ...n, midi: foldTo61Keys(n.midi) }))
    .sort((a, b) => a.time - b.time || a.midi - b.midi);

  // Evitar duplicados exactos en el mismo instante tras plegar octavas
  const notes: SongNote[] = [];
  for (const n of folded) {
    let dup: SongNote | undefined;
    for (let i = notes.length - 1; i >= 0; i--) {
      if (n.time - notes[i].time >= 0.018) break;
      if (notes[i].midi === n.midi) {
        dup = notes[i];
        break;
      }
    }
    if (dup) {
      dup.duration = Math.max(dup.duration, n.duration);
      dup.velocity = Math.max(dup.velocity, n.velocity);
      continue;
    }
    notes.push(n);
  }

  const first = notes.length ? notes[0].time : 0;
  const shift = LEAD_IN - first;
  let end = 0;
  let minMidi = 127;
  let maxMidi = 0;
  for (const n of notes) {
    n.time += shift;
    end = Math.max(end, n.time + n.duration);
    minMidi = Math.min(minMidi, n.midi);
    maxMidi = Math.max(maxMidi, n.midi);
  }
  return { id, title, notes, duration: end + 0.5, minMidi, maxMidi };
}

/** Ejercicio melódico corto para probar el Modo Aprender sin subir un .mid. */
export function createQuickPracticeSong(): Song {
  const melody: Array<[number, number]> = [
    [60, 0.55],
    [62, 0.4],
    [64, 0.4],
    [65, 0.4],
    [67, 0.4],
    [67, 0.4],
    [69, 0.55],
    [67, 0.65],
    [65, 0.4],
    [64, 0.4],
    [62, 0.4],
    [60, 0.85],
  ];
  let t = 0;
  const raw: SongNote[] = melody.map(([midi, duration]) => {
    const n: SongNote = {
      midi,
      time: t,
      duration: duration * 0.92,
      velocity: 0.78,
      hand: 0,
    };
    t += duration;
    return n;
  });
  return buildSong('quick-practice', 'Práctica rápida', raw);
}

export async function parseMidiFile(file: File): Promise<Song> {
  const buf = await file.arrayBuffer();
  const midi = new Midi(buf);
  // Pistas con notas, ignorando percusión (canal 10 -> índice 9)
  const tracks = midi.tracks.filter((t) => t.notes.length > 0 && t.channel !== 9);
  if (!tracks.length) throw new Error('empty');

  let raw: SongNote[];
  if (tracks.length >= 2) {
    const avg = (t: (typeof tracks)[number]) => t.notes.reduce((s, n) => s + n.midi, 0) / t.notes.length;
    const rightIdx = tracks.reduce((best, t, i) => (avg(t) > avg(tracks[best]) ? i : best), 0);
    raw = tracks.flatMap((t, i) =>
      t.notes.map((n) => ({
        midi: n.midi,
        time: n.time,
        duration: n.duration,
        velocity: n.velocity,
        hand: (i === rightIdx ? 0 : 1) as 0 | 1,
      })),
    );
  } else {
    raw = tracks[0].notes.map((n) => ({
      midi: n.midi,
      time: n.time,
      duration: n.duration,
      velocity: n.velocity,
      hand: (n.midi >= 60 ? 0 : 1) as 0 | 1,
    }));
  }
  const title = (midi.name || file.name.replace(/\.(mid|midi)$/i, '')).trim() || 'Canción MIDI';
  return buildSong(`file:${file.name}:${file.size}`, title, raw);
}
