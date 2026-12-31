/** Lines above the 0 line. */
const STEPS = 4;
/** Most dates that fit under the chart on a phone. */
const MAX_LABELS = 7;

/** "2026-12-14" as "12/14". */
const short = (w: string) => `${Number(w.slice(5, 7))}/${Number(w.slice(8, 10))}`;

/**
 * Interviews per week as a line. Plain SVG and CSS, hover tips included, so it adds nothing to the
 * page's JavaScript. Positions are percentages: the SVG stretches to the page, the text doesn't.
 */
export function Pace({ data }: { data: { week: string; count: number }[] }) {
  if (data.length === 0) {
    return <p className="muted">No interviews logged yet. Each one you log adds a point here.</p>;
  }
  const last = data.length - 1;
  const step = Math.max(1, Math.ceil(Math.max(...data.map((d) => d.count)) / STEPS));
  const x = (i: number) => (last === 0 ? 50 : (i / last) * 100);
  const y = (count: number) => 100 - (count / (step * STEPS)) * 100;
  const every = Math.ceil(data.length / MAX_LABELS);
  /** Hovering anywhere nearer to week i than to its neighbours shows week i. */
  const from = (i: number) => (i === 0 ? 0 : (x(i - 1) + x(i)) / 2);
  const to = (i: number) => (i === last ? 100 : (x(i) + x(i + 1)) / 2);

  return (
    <div>
      <div className="pace" aria-hidden="true">
        {Array.from({ length: STEPS + 1 }, (_, n) => (
          <span key={n} className="pace-grid" style={{ top: `${y(n * step)}%` }}>
            <span>{n * step}</span>
          </span>
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none">
          <polyline points={data.map((d, i) => `${x(i)},${y(d.count)}`).join(" ")} vectorEffect="non-scaling-stroke" />
        </svg>
        {data.map((d, i) => (
          <div key={d.week}>
            <span className="pace-hit" style={{ left: `${from(i)}%`, width: `${to(i) - from(i)}%` }} />
            <span className="pace-mark" data-only={last === 0 || undefined} data-side={x(i) > 50 ? "left" : "right"} style={{ left: `${x(i)}%` }}>
              <i style={{ top: `${y(d.count)}%` }} />
              <span className="pace-tip">
                <span className="muted">Week of {short(d.week)}</span>
                <span>Interviews: {d.count}</span>
              </span>
            </span>
            {(last - i) % every === 0 && (
              <span className="pace-label" style={{ left: `${x(i)}%` }}>
                {short(d.week)}
              </span>
            )}
          </div>
        ))}
      </div>
      <p className="muted small">
        Interviews per week (weeks start Monday). Latest week, {data[last].week}: {data[last].count}.
      </p>
    </div>
  );
}
