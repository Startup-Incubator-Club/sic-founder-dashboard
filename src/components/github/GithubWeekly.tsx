import type { GithubWeek } from "@/lib/data/github";

const WEEK_LABEL = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const weekOf = (d: string) => WEEK_LABEL.format(new Date(`${d}T00:00:00Z`));

const STATS: { key: keyof Omit<GithubWeek, "weekStart">; label: string; short: string }[] = [
  { key: "mergedPrs", label: "Merged pull requests", short: "PRs" },
  { key: "productionDeployments", label: "Production deployments", short: "Deploys" },
  { key: "activeDays", label: "Active days", short: "Days" },
  { key: "issuesClosed", label: "Issues closed", short: "Issues" },
];

/**
 * "GitHub this week": four numbers for this week, then the last four weeks. Numbers only
 * (no commit counts, no repo names). `weeks` is newest first, as lastWeeks() returns it.
 * Props only: the founder home and the staff founder page load and audit the data.
 */
export function GithubWeekly({ weeks, audience }: { weeks: GithubWeek[]; audience: "founder" | "staff" }) {
  if (weeks.length === 0) return null;
  const [current] = weeks;
  return (
    <section aria-labelledby="github-weekly">
      <h2 id="github-weekly">GitHub this week</h2>
      <div className="grid2">
        {STATS.map((s) => (
          <div className="card" key={s.key}>
            <strong>{current[s.key]}</strong>
            <br />
            <span className="muted">{s.label}</span>
          </div>
        ))}
      </div>
      <div className="table-wrap">
        <table>
          <caption className="muted">Last {weeks.length} weeks (Monday start, Pacific time)</caption>
          <thead>
            <tr>
              <th scope="col">Week of</th>
              {STATS.map((s) => (
                <th scope="col" key={s.key} title={s.label}>
                  {s.short}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((w) => (
              <tr key={w.weekStart}>
                <td>{weekOf(w.weekStart)}</td>
                {STATS.map((s) => (
                  <td key={s.key}>{w[s.key]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">
        {audience === "founder"
          ? "From the repositories you connected. SIC staff and the Keshif partner see these numbers too; never your code."
          : "Shared by the founders when they connected GitHub. Numbers only; the hub never reads their code."}
      </p>
    </section>
  );
}
