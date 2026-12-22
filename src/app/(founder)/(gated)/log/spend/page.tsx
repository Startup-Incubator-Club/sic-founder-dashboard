import { SpendForm } from "../forms";

export default function SpendPage() {
  return (
    <main>
      <h1>Log spend</h1>
      <p className="muted">
        Money you spent, and what it bought. The committee looks at spend next to the evidence it
        produced.
      </p>
      <SpendForm />
    </main>
  );
}
