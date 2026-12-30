import type { ChecklistItem } from "@/lib/gates/checklist";

/** Each piece of evidence is one tube: lit when it's in, dark while it's missing. */
export function TierProgress({ items }: { items: ChecklistItem[] }) {
  if (items.length === 0) {
    return <p className="muted">Nothing to track yet.</p>;
  }
  return (
    <ul className="tubes-list">
      {items.map((i) => {
        const have = Math.min(i.have, i.need);
        return (
          <li key={i.key} className="tier-item">
            <span className="tubes" aria-hidden="true">
              {Array.from({ length: i.need }, (_, n) => (
                <span key={n} className={n < have ? "tube lit" : "tube"} />
              ))}
            </span>
            <div>
              <p>
                <strong>{i.label}</strong>: {have} of {i.need}
                {i.met ? " (done)" : ""}
              </p>
              {!i.met && (
                <p className="muted">
                  missing: {i.need - i.have} more, {i.label}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
