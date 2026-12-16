import { PrepForm } from "./PrepForm";

export const dynamic = "force-dynamic";

/** No model call while rendering: the draft only runs when the founder presses the button. */
export default function PrepPage() {
  return (
    <main>
      <h1>Sprint-circle prep</h1>
      <p className="muted">
        A draft of what you thought, what you ran, what you learned and what you decided, built
        only from what you logged. It is not saved.
      </p>
      <PrepForm />
    </main>
  );
}
