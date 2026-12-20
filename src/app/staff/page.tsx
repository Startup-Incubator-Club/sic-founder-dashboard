import Link from "next/link";
import { MeetingList } from "@/components/signals/MeetingList";
import { isStaffLike } from "@/lib/data/ctx";
import { bookingMode } from "@/lib/signals/booking";
import { cohortRows, type Risk } from "@/lib/staff/cohort";
import { requireStaffCtx } from "./guard";

export const dynamic = "force-dynamic";

const RISK: Record<Risk, string> = {
  ok: "On track",
  stalled: "Stalled: nothing new in two weeks",
  thin_data: "Thin data",
};

export default async function CohortPage() {
  const ctx = await requireStaffCtx();
  const rows = await cohortRows(ctx);
  return (
    <main>
      <h1>Cohort</h1>
      {ctx.role === "staff" && (
        <p>
          <Link href="/staff/invite">Invite people and create teams</Link>
        </p>
      )}
      <p className="muted">Reading a team here is written to its access log, which the founders can see.</p>
      {isStaffLike(ctx.role) && <MeetingList rows={rows} mode={bookingMode(process.env.KESHIF_BOOKING_RELEASE)} />}
      {rows.length === 0 && <p className="muted">No teams are visible to you.</p>}
      {rows.map((r) => (
        <article key={r.teamId} className="card">
          <p>
            <Link href={`/staff/founder/${r.teamId}`}>
              <strong>{r.name}</strong>
            </Link>{" "}
            <span className="muted">Tier {r.tier}</span>
          </p>
          <p>{RISK[r.risk]}</p>
          <p className="muted">Interviews in the latest week: {r.pace}</p>
          {r.nextGate ? (
            <p className="muted">
              Next gate: {r.nextGate}.{" "}
              {r.missing.length === 0 ? "Checklist complete." : <>Missing: {r.missing.join("; ")}.</>}
            </p>
          ) : (
            <p className="muted">Every tier cleared.</p>
          )}
        </article>
      ))}
    </main>
  );
}
