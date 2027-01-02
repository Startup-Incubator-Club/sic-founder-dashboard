"use client";

import { useEffect, useRef } from "react";
import { BARS, barLevels } from "./voice";

/** What a bar shrinks to in silence: a dot, so a flat row still reads as "on, but hearing nothing". */
const REST = 0.08;
const height = (level: number) => `scaleY(${(REST + (1 - REST) * level).toFixed(3)})`;

/** Bars that move with the microphone while recording. */
export function VoiceBars({ analyser }: { analyser: AnalyserNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bars = [...(box.current?.children ?? [])] as HTMLElement[];
    const bins = new Uint8Array(analyser.frequencyBinCount);
    // For people who turn motion off: a slow step a few times a second instead of a constant wobble.
    const gap = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 300 : 0;
    let last = -Infinity;
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (now - last < gap) return;
      last = now;
      analyser.getByteFrequencyData(bins);
      barLevels(bins, analyser.context.sampleRate).forEach((level, i) => {
        bars[i].style.transform = height(level);
      });
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [analyser]);
  return (
    <div className="voice" ref={box} aria-hidden="true">
      {Array.from({ length: BARS }, (_, i) => (
        <i key={i} style={{ transform: height(0) }} />
      ))}
    </div>
  );
}
