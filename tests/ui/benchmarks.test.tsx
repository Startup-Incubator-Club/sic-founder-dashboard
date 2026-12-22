// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BenchmarkBar } from "@/components/charts/BenchmarkBar";

afterEach(cleanup);

const metric = (over = {}) => ({
  key: "interviewsPerWeek" as const, yours: 3.5, median: 2.5, p25: null, p75: null, n: 5, ...over,
});

describe("BenchmarkBar", () => {
  it("renders median and yours", () => {
    render(<BenchmarkBar benchmarks={{ available: true, metrics: [metric()] }} />);
    expect(screen.getByText(/Interviews per week/)).toBeTruthy();
    expect(screen.getByText(/Yours: 3\.5/)).toBeTruthy();
    expect(screen.getByText(/Cohort median: 2\.5/)).toBeTruthy();
    expect(screen.getByText(/5 teams/)).toBeTruthy();
  });

  it("formats funnelConversion as a percentage and spend with two decimals", () => {
    render(
      <BenchmarkBar
        benchmarks={{
          available: true,
          metrics: [
            metric({ key: "funnelConversion", yours: 0.25, median: 0.4, p25: 0.1, p75: 0.5 }),
            metric({ key: "spendPerExperiment", yours: 12.5, median: 20, p25: null, p75: null }),
          ],
        }}
      />,
    );
    expect(screen.getByText(/Yours: 25%/)).toBeTruthy();
    expect(screen.getByText(/Cohort median: 40%/)).toBeTruthy();
    expect(screen.getByText(/Middle half: 10% to 50%/)).toBeTruthy();
    expect(screen.getByText(/Yours: \$12\.50/)).toBeTruthy();
    expect(screen.getByText(/Cohort median: \$20\.00/)).toBeTruthy();
  });

  it("shows no data yet when yours is null", () => {
    render(<BenchmarkBar benchmarks={{ available: true, metrics: [metric({ yours: null })] }} />);
    expect(screen.getByText(/no data yet/)).toBeTruthy();
  });

  it("hides the band when p25 is null and shows it when present", () => {
    const { rerender } = render(<BenchmarkBar benchmarks={{ available: true, metrics: [metric()] }} />);
    expect(screen.queryByText(/Middle half/)).toBeNull();
    rerender(<BenchmarkBar benchmarks={{ available: true, metrics: [metric({ p25: 1.5, p75: 4 })] }} />);
    expect(screen.getByText(/Middle half: 1\.5 to 4/)).toBeTruthy();
  });

  it("renders nothing when available is false", () => {
    const { container } = render(<BenchmarkBar benchmarks={{ available: false }} />);
    expect(container.innerHTML).toBe("");
  });
});
