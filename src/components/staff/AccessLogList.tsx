import { accessWhat, type AccessEntry } from "@/lib/data/accessLog";
import { laDate } from "@/lib/gates/gateDay";

const ROLES = { founder: "founder", staff: "SIC staff", keshif: "Keshif partner", reviewer: "reviewer" };

/** A label in the middle of a sentence: only its first letter goes lower case, so "GitHub" keeps its capitals. */
const midSentence = (label: string) => label.charAt(0).toLowerCase() + label.slice(1);

export function AccessLogList({ entries }: { entries: AccessEntry[] }) {
  if (entries.length === 0) {
    return <p className="muted">No one outside the team has looked at this data yet.</p>;
  }
  return (
    <ul className="log">
      {entries.map((e, i) => (
        <li key={i}>
          <span className="muted">{laDate(e.at)}</span>
          <span>
            <strong>{e.readerName}</strong> ({ROLES[e.readerRole]}), {midSentence(accessWhat(e.what))}
          </span>
        </li>
      ))}
    </ul>
  );
}
