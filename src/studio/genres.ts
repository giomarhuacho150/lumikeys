import type { InstrumentId } from '../audio/engine';
import type { PaletteId } from '../visual/themes';

export type GenreId = 'clasico' | 'lofi' | 'cinematografico' | 'nocturno';

export interface GenreDef {
  id: GenreId;
  name: string;
  hint: string;
  instrument: InstrumentId;
  reverb: number;
  decay: number;
  palette: PaletteId;
}

export const GENRE_ORDER: readonly GenreId[] = ['clasico', 'lofi', 'cinematografico', 'nocturno'] as const;

export const GENRES: Record<GenreId, GenreDef> = {
  clasico: {
    id: 'clasico',
    name: 'Clásico',
    hint: 'Grand · Sala media',
    instrument: 'grand',
    reverb: 0.42,
    decay: 2.5,
    palette: 'zafiro',
  },
  lofi: {
    id: 'lofi',
    name: 'Lo-Fi',
    hint: 'Felt · Cálido',
    instrument: 'felt',
    reverb: 0.36,
    decay: 3.6,
    palette: 'ambar',
  },
  cinematografico: {
    id: 'cinematografico',
    name: 'Cinematográfico',
    hint: 'Grand · Reverb amplia',
    instrument: 'grand',
    reverb: 0.82,
    decay: 5.2,
    palette: 'amatista',
  },
  nocturno: {
    id: 'nocturno',
    name: 'Nocturno',
    hint: 'Electric · Suave',
    instrument: 'epiano',
    reverb: 0.46,
    decay: 2.4,
    palette: 'zafiro',
  },
};

export const INSTRUMENT_DECAY: Record<InstrumentId, number> = {
  grand: 2.5,
  felt: 3.6,
  epiano: 2.4,
};

export const INSTRUMENT_LABEL: Record<InstrumentId, string> = {
  grand: 'Grand',
  felt: 'Felt',
  epiano: 'Electric',
};

export const PRACTICE_SPEEDS = [0.5, 0.75, 1, 1.25] as const;
