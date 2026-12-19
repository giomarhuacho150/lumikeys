// Mapeo del teclado físico usando SIEMPRE KeyboardEvent.code (independiente del idioma ES/LATAM/US).
// Soporta dos modos:
//  - MAX (61 teclas, por defecto): 36 teclas blancas continuas C2..C7 (1-0, Q-P, A-L, Z-M) + Shift para las 25 negras.
//  - REAL (2 octavas): mapeo clásico estilo DAW con cambio de octava en Flechas Izquierda/Derecha (o Z/X).

export type KeyMapMode = 'max' | 'real';

/** Modo de etiquetas visibles sobre las teclas 3D. */
export type KeyLabelMode = 'pc' | 'solfege' | 'letters' | 'off';
export const KEY_LABEL_ORDER: readonly KeyLabelMode[] = ['pc', 'solfege', 'letters', 'off'] as const;
export const KEY_LABEL_NAME: Record<KeyLabelMode, string> = {
  pc: 'PC (1–M)',
  solfege: 'Do-Re-Mi',
  letters: 'C-D-E',
  off: 'Oculto',
};

export const MAX_MIDI_LO = 36; // C2 (Do2)
export const MAX_MIDI_HI = 96; // C7 (Do7)

/** 36 teclas físicas en orden continuo de izquierda a derecha (C2..C7) para el Modo MAX. */
export const MAX_ROWS = {
  digits: ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0'],
  top: ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP'],
  home: ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL'],
  bottom: ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM'],
} as const;

export const MAX_WHITE_CODES: readonly string[] = [
  ...MAX_ROWS.digits,
  ...MAX_ROWS.top,
  ...MAX_ROWS.home,
  ...MAX_ROWS.bottom,
];

// Notas blancas (semitonos C=0, D=2, E=4, F=5, G=7, A=9, B=11)
const WHITE_STEPS = [0, 2, 4, 5, 7, 9, 11];
// Notas blancas que tienen sostenido encima (C, D, F, G, A)
const SHARPABLE_PCS = new Set([0, 2, 5, 7, 9]);

/** Mapa KeyboardEvent.code → MIDI de tecla blanca (36 blancas continuas: C2..C7). */
export const MAX_CODE_TO_MIDI: Record<string, number> = (() => {
  const out: Record<string, number> = {};
  MAX_WHITE_CODES.forEach((code, idx) => {
    const oct = Math.floor(idx / 7);
    const step = WHITE_STEPS[idx % 7];
    out[code] = MAX_MIDI_LO + oct * 12 + step;
  });
  return out;
})();

/** Indica si una tecla blanca del Modo MAX tiene sostenido asignable con Shift (C, D, F, G, A excepto C7). */
export function hasSharpInMax(whiteMidi: number): boolean {
  return whiteMidi < MAX_MIDI_HI && SHARPABLE_PCS.has(((whiteMidi % 12) + 12) % 12);
}

// ---------- Modo REAL (2 octavas estilo DAW) ----------
//  Fila de números (negras)   2 3   5 6 7   9 0   =
//  Fila QWERTY   (blancas)   Q W E R T Y U I O P [ ]     → octava base+1 … base+2 (Do a Sol)
//  Fila ASDF     (negras)      F G   J K L
//  Fila inferior (blancas)  C V B N M , . /             → octava base (Do a Do)
//  ← / → (o Z / X) = bajar / subir octava · Espacio = pedal Sustain

/** semitonos relativos a Do de la octava base (Modo REAL) */
export const KEY_MAP: Record<string, number> = {
  // octava inferior
  KeyC: 0, KeyF: 1, KeyV: 2, KeyG: 3, KeyB: 4, KeyN: 5, KeyJ: 6,
  KeyM: 7, KeyK: 8, Comma: 9, KeyL: 10, Period: 11, Slash: 12,
  // octava superior
  KeyQ: 12, Digit2: 13, KeyW: 14, Digit3: 15, KeyE: 16, KeyR: 17, Digit5: 18,
  KeyT: 19, Digit6: 20, KeyY: 21, Digit7: 22, KeyU: 23,
  KeyI: 24, Digit9: 25, KeyO: 26, Digit0: 27, KeyP: 28, BracketLeft: 29, Equal: 30, BracketRight: 31,
};

export const OCTAVE_DOWN = 'KeyZ';
export const OCTAVE_UP = 'KeyX';
export const OCTAVE_DOWN_ARROW = 'ArrowLeft';
export const OCTAVE_UP_ARROW = 'ArrowRight';
export const SUSTAIN = 'Space';

export const MIN_BASE_OCTAVE = 1;
export const MAX_BASE_OCTAVE = 5;

const ALL_CODES = Array.from(new Set([...MAX_WHITE_CODES, ...Object.keys(KEY_MAP)]));

/** Etiquetas de respaldo para teclados ES/LATAM y US. */
const FALLBACK_ES: Record<string, string> = { BracketLeft: '`', BracketRight: '+', Equal: '¡', Slash: '-', Comma: ',', Period: '.' };
const FALLBACK_US: Record<string, string> = { BracketLeft: '[', BracketRight: ']', Equal: '=', Slash: '/', Comma: ',', Period: '.' };

function baseLabel(code: string): string | null {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return null;
}

export function fallbackLabels(): Record<string, string> {
  const lang = (navigator.languages?.[0] || navigator.language || 'es').toLowerCase();
  const table = lang.startsWith('en') ? FALLBACK_US : FALLBACK_ES;
  const out: Record<string, string> = {};
  for (const code of ALL_CODES) out[code] = baseLabel(code) ?? table[code] ?? '?';
  return out;
}

interface KeyboardWithLayout {
  getLayoutMap?: () => Promise<Map<string, string>>;
}

/** Intenta leer el layout físico real (Chrome/Edge). Devuelve null si no está disponible. */
export async function detectLayoutLabels(): Promise<Record<string, string> | null> {
  try {
    const kb = (navigator as Navigator & { keyboard?: KeyboardWithLayout }).keyboard;
    if (!kb?.getLayoutMap) return null;
    const map = await kb.getLayoutMap();
    const out = fallbackLabels();
    for (const code of ALL_CODES) {
      const ch = map.get(code);
      if (ch && ch.trim()) out[code] = ch.toUpperCase();
    }
    return out;
  } catch {
    return null;
  }
}

/** Etiquetas PC para las 61 teclas del Modo MAX (blancas: 1..M, negras: ⇧1..⇧B). */
export function labelsForMax(labels: Record<string, string>): Map<number, string> {
  const out = new Map<number, string>();
  for (const code of MAX_WHITE_CODES) {
    const midi = MAX_CODE_TO_MIDI[code];
    const ch = labels[code] ?? baseLabel(code) ?? '?';
    out.set(midi, ch);
    if (hasSharpInMax(midi)) {
      out.set(midi + 1, `⇧${ch}`);
    }
  }
  return out;
}

/** Mapa inverso midi → etiqueta para el Modo REAL en la octava base actual. */
export function labelsForOctave(base: number, labels: Record<string, string>): Map<number, string> {
  const root = (base + 1) * 12;
  const out = new Map<number, string>();
  for (const [code, semi] of Object.entries(KEY_MAP)) {
    const midi = root + semi;
    // Q y / comparten nota: priorizar la fila superior para la etiqueta
    if (out.has(midi) && code === 'Slash') continue;
    out.set(midi, labels[code] ?? '?');
  }
  return out;
}

/** Conjunto de notas MIDI alcanzables con el teclado del ordenador según el modo activo. */
export function mappedMidis(mode: KeyMapMode, octave: number): Set<number> {
  const out = new Set<number>();
  if (mode === 'max') {
    for (let m = MAX_MIDI_LO; m <= MAX_MIDI_HI; m++) out.add(m);
    return out;
  }
  const root = (octave + 1) * 12;
  for (const semi of Object.values(KEY_MAP)) out.add(root + semi);
  return out;
}
