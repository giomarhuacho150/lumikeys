// Paletas sobrias para la escena 3D (notas, luces, chispas) y la interfaz.

export type PaletteId = 'zafiro' | 'amatista' | 'ambar' | 'esmeralda';

export const PALETTE_ORDER: readonly PaletteId[] = ['zafiro', 'amatista', 'ambar', 'esmeralda'] as const;
export const DEFAULT_PALETTE: PaletteId = 'zafiro';

export const PALETTE_LABEL: Record<PaletteId, string> = {
  zafiro: 'Zafiro',
  amatista: 'Amatista',
  ambar: 'Ámbar',
  esmeralda: 'Esmeralda',
};

export interface ScenePalette {
  id: PaletteId;
  name: string;
  /** Color principal de notas (mano derecha / teclas blancas). */
  note: string;
  /** Color secundario de notas (mano izquierda / teclas negras). */
  note2: string;
  /** Núcleo luminoso interior de las notas. */
  core: string;
  /** Chispas: tono claro y tono rico. */
  sparkA: string;
  sparkB: string;
  /** Luz dinámica que cae sobre el teclado y el lacado. */
  light: string;
  /** Tokens de interfaz. */
  ui: string;
  uiBright: string;
}

export const PALETTES: Record<PaletteId, ScenePalette> = {
  zafiro: {
    id: 'zafiro',
    name: 'Zafiro / Hielo',
    note: '#38bdf8',
    note2: '#60a5fa',
    core: '#ffffff',
    sparkA: '#ffffff',
    sparkB: '#fde68a',
    light: '#7dd3fc',
    ui: '#38bdf8',
    uiBright: '#bae6fd',
  },
  amatista: {
    id: 'amatista',
    name: 'Amatista',
    note: '#a855f7',
    note2: '#e879f9',
    core: '#faf5ff',
    sparkA: '#fde68a',
    sparkB: '#f59e0b',
    light: '#c084fc',
    ui: '#c084fc',
    uiBright: '#f5d0fe',
  },
  ambar: {
    id: 'ambar',
    name: 'Ámbar Estudio',
    note: '#f59e0b',
    note2: '#fbbf24',
    core: '#fffbeb',
    sparkA: '#fff7ed',
    sparkB: '#f97316',
    light: '#fbbf24',
    ui: '#fbbf24',
    uiBright: '#fde68a',
  },
  esmeralda: {
    id: 'esmeralda',
    name: 'Esmeralda',
    note: '#10b981',
    note2: '#34d399',
    core: '#ecfdf5',
    sparkA: '#ffffff',
    sparkB: '#6ee7b7',
    light: '#34d399',
    ui: '#10b981',
    uiBright: '#a7f3d0',
  },
};

export function nextPaletteId(id: PaletteId): PaletteId {
  const i = PALETTE_ORDER.indexOf(id);
  return PALETTE_ORDER[(i + 1) % PALETTE_ORDER.length];
}

export type CameraView = 'studio' | 'low' | 'top';
export const VIEW_ORDER: readonly CameraView[] = ['studio', 'low', 'top'] as const;
export const VIEW_LABEL: Record<CameraView, string> = {
  studio: '3D Estudio',
  low: '3D Bajo',
  top: 'Cenital',
};
export function nextView(v: CameraView): CameraView {
  return VIEW_ORDER[(VIEW_ORDER.indexOf(v) + 1) % VIEW_ORDER.length];
}
