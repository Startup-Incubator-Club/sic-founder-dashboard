import { accessWhat, type AccessEntry } from "@/lib/data/accessLog";
import { laDate } from "@/lib/gates/gateDay";

const ROLES = { founder: "founder", staff: "SIC staff", keshif: "Keshif partner", reviewer: "reviewer" };

export function AccessLogList({ entries }: { entries: AccessEntry[] }) {
  if (entries.length === 0) {
    return <p className="muted">No one outside the team has looked at this data yet.</p>;
  }
  return (
    <ul>
      {entries.map((e, i) => (
        <li key={i}>
          {laDate(e.at)}: <strong>{e.readerName}</strong> ({ROLES[e.readerRole]}), {accessWhat(e.what).toLowerCase()}
        </li>
      ))}
    </ul>
  );
}
