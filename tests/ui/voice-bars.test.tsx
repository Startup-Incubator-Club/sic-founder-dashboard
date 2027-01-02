// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceBars } from "@/app/(founder)/(gated)/record/VoiceBars";
import { BARS, barLevels, listen, openAudio } from "@/app/(founder)/(gated)/record/voice";

const spectrum = (fill: (hz: number) => number) => {
  const bins = new Uint8Array(512);
  const hzPerBin = 48_000 / 1024;
  bins.forEach((_, i) => (bins[i] = fill(i * hzPerBin)));
  return barLevels(bins, 48_000);
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("barLevels", () => {
  it("is flat when nothing is heard", () => {
    const levels = spectrum(() => 0);
    expect(levels).toHaveLength(BARS);
    expect(Math.max(...levels)).toBe(0);
  });

  it("ignores the quiet hiss of an empty room", () => {
    expect(Math.max(...spectrum(() => 20))).toBe(0);
  });

  it("rises with a voice, more for a louder one, and stays within 0 to 1", () => {
    const quiet = spectrum((hz) => (hz > 100 && hz < 3000 ? 110 : 0));
    const loud = spectrum((hz) => (hz > 100 && hz < 3000 ? 255 : 0));
    expect(Math.max(...quiet)).toBeGreaterThan(0.1);
    expect(Math.max(...loud)).toBeGreaterThan(Math.max(...quiet));
    expect(Math.max(...loud)).toBeLessThanOrEqual(1);
  });

  it("does not react to sound far above a voice", () => {
    expect(Math.max(...spectrum((hz) => (hz > 9000 ? 255 : 0)))).toBe(0);
  });

  it("mirrors around the middle", () => {
    const levels = spectrum((hz) => Math.max(0, 255 - hz / 12));
    expect(levels).toEqual([...levels].reverse());
  });
});

describe("listening to the microphone", () => {
  it("gives up quietly where the browser has no AudioContext or refuses one", () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(openAudio()).toBeNull();
    expect(listen(null, {} as MediaStream)).toBeNull();
    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("no"); } });
    expect(openAudio()).toBeNull();
  });

  it("never plays the microphone back through the speakers", () => {
    const analyser = { connect: vi.fn() };
    const source = { connect: vi.fn() };
    const audio = {
      createAnalyser: () => analyser,
      createMediaStreamSource: () => source,
      resume: vi.fn(async () => {}),
      destination: {},
    } as unknown as AudioContext;
    expect(listen(audio, {} as MediaStream)).toBe(analyser);
    expect(source.connect).toHaveBeenCalledWith(analyser);
    expect(analyser.connect).not.toHaveBeenCalled();
    expect(audio.resume).toHaveBeenCalled();
  });
});

describe("VoiceBars", () => {
  it("moves the bars with the sound and stops drawing when it goes away", () => {
    let draw: ((t: number) => void) | null = null;
    vi.stubGlobal("requestAnimationFrame", (f: (t: number) => void) => ((draw = f), 7));
    const cancel = vi.fn();
    vi.stubGlobal("cancelAnimationFrame", cancel);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    let loud = 0;
    const analyser = {
      frequencyBinCount: 512,
      context: { sampleRate: 48_000 },
      getByteFrequencyData: (a: Uint8Array) => a.fill(loud),
    } as unknown as AnalyserNode;
    const { container, unmount } = render(<VoiceBars analyser={analyser} />);
    const bars = [...container.querySelectorAll("i")] as HTMLElement[];
    expect(bars).toHaveLength(BARS);
    expect(container.firstElementChild!.getAttribute("aria-hidden")).toBe("true");
    const scale = (b: HTMLElement) => Number(/scaleY\(([\d.]+)\)/.exec(b.style.transform)![1]);
    draw!(1000);
    const still = scale(bars[BARS / 2]);
    loud = 220;
    draw!(2000);
    expect(scale(bars[BARS / 2])).toBeGreaterThan(still);
    unmount();
    expect(cancel).toHaveBeenCalledWith(7);
  });
});
