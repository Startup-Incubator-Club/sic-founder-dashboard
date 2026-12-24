import type { SpendEntry } from "@/lib/data/types";
import { SPEND_QUESTION } from "@/lib/gates/questions";
import { provenanceShort } from "@/lib/intake/provenance";

const dollars = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** Spend entries have no link to experiments, so they are listed with what each said it bought. */
export function SpendTable({ spend }: { spend: SpendEntry[] }) {
  const total = spend.reduce((s, e) => s + e.amount_cents, 0);
  return (
    <div>
      {spend.length === 0 ? (
        <p className="muted">No spend logged.</p>
      ) : (
        <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Spent on</th>
              <th scope="col">Amount</th>
              <th scope="col">What it bought</th>
              <th scope="col">Origin</th>
            </tr>
          </thead>
          <tbody>
            {spend.map((e) => (
              <tr key={e.id}>
                <td>{e.what}</td>
                <td>{dollars(e.amount_cents)}</td>
                <td>{e.outcome_bought ?? "Not said"}</td>
                <td>{provenanceShort(e)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td>{dollars(total)}</td>
              <td />
              <td />
            </tr>
          </tfoot>
        </table>
        </div>
      )}
      <p>
        <strong>{SPEND_QUESTION}</strong>
      </p>
    </div>
  );
}
