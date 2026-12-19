// Utilidades musicales y geometría del teclado compartida (DOM + Canvas).

export const MIDI_MIN = 21; // A0
export const MIDI_MAX = 108; // C8

const LETTERS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SOLFEGE = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
const BLACK_PCS = new Set([1, 3, 6, 8, 10]);

export const isBlack = (midi: number): boolean => BLACK_PCS.has(((midi % 12) + 12) % 12);
export const pitchClass = (midi: number): number => ((midi % 12) + 12) % 12;
export const octaveOf = (midi: number): number => Math.floor(midi / 12) - 1;

export function noteName(midi: number, style: 'letters' | 'solfege' = 'letters', withOctave = true): string {
  const pc = pitchClass(midi);
  const base = style === 'solfege' ? SOLFEGE[pc] : LETTERS[pc];
  return withOctave ? `${base}${octaveOf(midi)}` : base;
}

/** Nombre de nota compatible con Tone.js ("C#4"). */
export const toneNote = (midi: number): string => `${LETTERS[pitchClass(midi)]}${octaveOf(midi)}`;

export interface KeyGeom {
  midi: number;
  black: boolean;
  /** posición izquierda normalizada 0..1 */
  x: number;
  /** ancho normalizado 0..1 */
  w: number;
}

// Desplazamiento de teclas negras (en fracciones de tecla blanca) para un aspecto realista.
const BLACK_OFFSET: Record<number, number> = { 1: -0.12, 3: 0.12, 6: -0.15, 8: 0, 10: 0.15 };
export const BLACK_WIDTH_RATIO = 0.6;

export interface KeyboardLayout {
  lo: number;
  hi: number;
  whiteCount: number;
  whiteW: number;
  keys: KeyGeom[];
  byMidi: Map<number, KeyGeom>;
}

/** Calcula la geometría normalizada del teclado entre lo y hi (inclusive). */
export function computeLayout(lo: number, hi: number): KeyboardLayout {
  // asegurar que los extremos son teclas blancas
  while (isBlack(lo) && lo > MIDI_MIN) lo--;
  while (isBlack(hi) && hi < MIDI_MAX) hi++;
  let whiteCount = 0;
  for (let m = lo; m <= hi; m++) if (!isBlack(m)) whiteCount++;
  const whiteW = 1 / whiteCount;
  const keys: KeyGeom[] = [];
  let wi = 0;
  for (let m = lo; m <= hi; m++) {
    if (!isBlack(m)) {
      keys.push({ midi: m, black: false, x: wi * whiteW, w: whiteW });
      wi++;
    } else {
      const bw = whiteW * BLACK_WIDTH_RATIO;
      const center = wi * whiteW + (BLACK_OFFSET[pitchClass(m)] ?? 0) * whiteW;
      keys.push({ midi: m, black: true, x: center - bw / 2, w: bw });
    }
  }
  const byMidi = new Map(keys.map((k) => [k.midi, k]));
  return { lo, hi, whiteCount, whiteW, keys, byMidi };
}

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function formatTime(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, '0')}`;
}
