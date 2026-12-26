import { Midi } from "@tonejs/midi";
import { MIDI_MAX, MIDI_MIN } from "../lib/notes";

export interface SongNote {
    midi: number;
    time: number; // segundos (tiempo de canción a velocidad 1x)
    duration: number;
    velocity: number;
    hand: 0 | 1; // 0 = derecha / pista principal, 1 = izquierda / acompañamiento
}

export interface OriginalAudioTrack {
    buffer: AudioBuffer;
    /** Desplazamiento (s) aplicado por LEAD_IN: songTime = audioTime + timeOffset. */
    timeOffset: number;
}

export interface Song {
    id: string;
    title: string;
    notes: SongNote[];
    duration: number;
    minMidi: number;
    maxMidi: number;
    /** Pista de audio original decodificada en memoria (solo canciones extraídas de audio/vídeo). */
    originalAudio?: OriginalAudioTrack;
}

/** Silencio inicial para que las notas tengan tiempo de caer hacia el teclado. */
export const LEAD_IN = 2.0;

/**
 * Construye una Song normalizada conservando el rango completo de 88 teclas (A0..C8, MIDI 21..108)
 * sin recortar ni plegar ninguna nota.
 */
export function buildSong(
    id: string,
    title: string,
    raw: SongNote[],
    originalAudioBuffer?: AudioBuffer,
): Song {
    const filtered = raw
        .filter(n => n.midi >= MIDI_MIN && n.midi <= MIDI_MAX)
        .map(n => ({ ...n }))
        .sort((a, b) => a.time - b.time || a.midi - b.midi);

    // Evitar duplicados exactos en el mismo instante
    const notes: SongNote[] = [];
    for (const n of filtered) {
        let dup: SongNote | undefined;
        for (let i = notes.length - 1; i >= 0; i--) {
            if (n.time - notes[i].time >= 0.015) break;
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
    const baseDuration = end + 0.8;
    const duration = originalAudioBuffer
        ? Math.max(baseDuration, originalAudioBuffer.duration + shift + 0.35)
        : baseDuration;

    return {
        id,
        title,
        notes,
        duration,
        minMidi,
        maxMidi,
        ...(originalAudioBuffer
            ? { originalAudio: { buffer: originalAudioBuffer, timeOffset: shift } }
            : {}),
    };
}

export function parseMidiArrayBuffer(
    buf: ArrayBuffer,
    id: string,
    fallbackTitle: string,
    preferFallbackTitle = false,
): Song {
    const midi = new Midi(buf);
    // Pistas con notas, ignorando percusión (canal 10 -> índice 9)
    const tracks = midi.tracks.filter(t => t.notes.length > 0 && t.channel !== 9);
    if (!tracks.length) throw new Error("empty");

    let raw: SongNote[];
    if (tracks.length >= 2) {
        const avg = (t: (typeof tracks)[number]) => t.notes.reduce((s, n) => s + n.midi, 0) / t.notes.length;
        const rightIdx = tracks.reduce((best, t, i) => (avg(t) > avg(tracks[best]) ? i : best), 0);
        raw = tracks.flatMap((t, i) =>
            t.notes.map(n => ({
                midi: n.midi,
                time: n.time,
                duration: n.duration,
                velocity: n.velocity,
                hand: (i === rightIdx ? 0 : 1) as 0 | 1,
            })),
        );
    } else {
        raw = tracks[0].notes.map(n => ({
            midi: n.midi,
            time: n.time,
            duration: n.duration,
            velocity: n.velocity,
            hand: (n.midi >= 60 ? 0 : 1) as 0 | 1,
        }));
    }
    const cleanFallback = fallbackTitle.trim();
    const midiName = (midi.name || "").trim();
    const title = (preferFallbackTitle ? cleanFallback || midiName : midiName || cleanFallback) || "Canción MIDI";
    return buildSong(id, title, raw);
}

export async function parseMidiFile(file: File): Promise<Song> {
    const buf = await file.arrayBuffer();
    const fallback = file.name.replace(/\.(mid|midi)$/i, "");
    return parseMidiArrayBuffer(buf, `file:${file.name}:${file.size}`, fallback, false);
}
