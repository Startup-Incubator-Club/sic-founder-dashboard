import { InterviewForm } from "../forms";

export default function InterviewsPage() {
  return (
    <main>
      <h1>Log an interview</h1>
      <p className="muted">A few lines is plenty. Rough notes beat none.</p>
      <InterviewForm />
    </main>
  );
}
