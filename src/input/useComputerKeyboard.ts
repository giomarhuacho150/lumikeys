import { useEffect, useRef } from 'react';
import { audio } from '../audio/engine';
import {
  KEY_MAP,
  MAX_BASE_OCTAVE,
  MAX_CODE_TO_MIDI,
  MIN_BASE_OCTAVE,
  OCTAVE_DOWN,
  OCTAVE_DOWN_ARROW,
  OCTAVE_UP,
  OCTAVE_UP_ARROW,
  SUSTAIN,
  hasSharpInMax,
  type KeyMapMode,
} from '../lib/keymap';
import { toneNote } from '../lib/notes';
import { notes } from './noteBus';

const NOTE_PCS: Record<string, number> = {
  C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11,
};

function toneNoteToMidi(note: string): number {
  const m = /^([A-G]#?)(-?\d)$/.exec(note);
  if (!m) return -1;
  return (parseInt(m[2], 10) + 1) * 12 + NOTE_PCS[m[1]];
}

const isTextField = (el: EventTarget | null) => {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const t = (el as HTMLInputElement).type;
    return !['range', 'checkbox', 'radio', 'button', 'file'].includes(t);
  }
  return false;
};

/**
 * Teclado del ordenador → notas.
 * Usa SIEMPRE KeyboardEvent.code (posición física, 100 % compatible ES/LATAM/US).
 * Guarda un Map<string, string> (e.code → nota exacta disparada) para evitar notas colgadas
 * cuando el usuario suelta Shift antes que la tecla principal.
 */
export function useComputerKeyboard(
  mode: KeyMapMode,
  octave: number,
  setOctave: (o: number) => void,
  enabled = true,
) {
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const octaveRef = useRef(octave);
  octaveRef.current = octave;
  const setRef = useRef(setOctave);
  setRef.current = setOctave;

  useEffect(() => {
    if (!enabled) return;
    // e.code → nombre exacto de nota disparada (p. ej. "C#4") para soltar siempre la misma nota en keyup
    const activeByCode = new Map<string, string>();
    let spaceHeld = false;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTextField(e.target)) return;
      const code = e.code;

      if (code === SUSTAIN) {
        e.preventDefault();
        void audio.unlock();
        if (!e.repeat) {
          spaceHeld = true;
          audio.pressPedal();
        }
        return;
      }

      if (modeRef.current === 'max') {
        const baseMidi = MAX_CODE_TO_MIDI[code];
        if (baseMidi === undefined) return;
        e.preventDefault();
        void audio.unlock();
        if (e.repeat || activeByCode.has(code)) return;
        const midi = e.shiftKey && hasSharpInMax(baseMidi) ? baseMidi + 1 : baseMidi;
        activeByCode.set(code, toneNote(midi));
        notes.noteOn(midi, 0.86, 'pc');
        return;
      }

      // Modo REAL (2 octavas tipo DAW con cambio de octava en Flechas o Z/X)
      if (code === OCTAVE_DOWN_ARROW || code === OCTAVE_DOWN) {
        e.preventDefault();
        if (!e.repeat) setRef.current(Math.max(MIN_BASE_OCTAVE, octaveRef.current - 1));
        return;
      }
      if (code === OCTAVE_UP_ARROW || code === OCTAVE_UP) {
        e.preventDefault();
        if (!e.repeat) setRef.current(Math.min(MAX_BASE_OCTAVE, octaveRef.current + 1));
        return;
      }

      const semi = KEY_MAP[code];
      if (semi === undefined) return;
      e.preventDefault();
      void audio.unlock();
      if (e.repeat || activeByCode.has(code)) return;
      const midi = (octaveRef.current + 1) * 12 + semi;
      activeByCode.set(code, toneNote(midi));
      notes.noteOn(midi, 0.86, 'pc');
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const code = e.code;
      if (code === SUSTAIN) {
        if (!isTextField(e.target)) e.preventDefault();
        if (spaceHeld) {
          spaceHeld = false;
          audio.releasePedal();
        }
        return;
      }
      const firedNote = activeByCode.get(code);
      if (firedNote !== undefined) {
        e.preventDefault();
        activeByCode.delete(code);
        const midi = toneNoteToMidi(firedNote);
        if (midi >= 0) notes.noteOff(midi);
      }
    };

    const releaseAll = () => {
      activeByCode.forEach((firedNote) => {
        const midi = toneNoteToMidi(firedNote);
        if (midi >= 0) notes.noteOff(midi);
      });
      activeByCode.clear();
      if (spaceHeld) {
        spaceHeld = false;
        audio.releasePedal();
      }
    };
    const onVis = () => document.hidden && releaseAll();

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseAll);
      document.removeEventListener('visibilitychange', onVis);
      releaseAll();
    };
  }, [mode, enabled]);
}
