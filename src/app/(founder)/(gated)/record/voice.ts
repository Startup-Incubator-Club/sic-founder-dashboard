// Turns the live microphone into bar heights. Only for showing that the recorder hears something:
// nothing here is saved or sent, and recording carries on if any of it fails.

/** Even, so the left half mirrors the right. */
export const BARS = 32;

/** Where most of a voice sits. */
const LOW_HZ = 90;
const HIGH_HZ = 4000;
/** Below this share of full scale it is room hiss, not a voice. */
const FLOOR = 0.15;

/** Call this straight from the tap: iPhones only start sound from a tap. */
export function openAudio(): AudioContext | null {
  try {
    return typeof AudioContext === "undefined" ? null : new AudioContext();
  } catch {
    return null;
  }
}

/** Measures the stream. The result is never connected to the speakers, so nobody hears themselves. */
export function listen(audio: AudioContext | null, stream: MediaStream): AnalyserNode | null {
  if (!audio) return null;
  try {
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.75;
    analyser.maxDecibels = -20;
    analyser.minDecibels = -80;
    audio.createMediaStreamSource(stream).connect(analyser);
    void audio.resume().catch(() => {});
    return analyser;
  } catch {
    return null;
  }
}

/** One height per bar, 0 to 1: low sounds in the middle, higher ones towards both ends. */
export function barLevels(bins: Uint8Array, sampleRate: number): number[] {
  const hzPerBin = sampleRate / 2 / bins.length;
  const half = BARS / 2;
  const edge = (i: number) => LOW_HZ * (HIGH_HZ / LOW_HZ) ** (i / half);
  const right = Array.from({ length: half }, (_, i) => {
    const from = Math.floor(edge(i) / hzPerBin);
    const to = Math.max(from + 1, Math.ceil(edge(i + 1) / hzPerBin));
    let sum = 0;
    for (let b = from; b < to; b++) sum += bins[b] ?? 0;
    const level = sum / (to - from) / 255;
    return Math.max(0, (level - FLOOR) / (1 - FLOOR));
  });
  return [...right].reverse().concat(right);
}
