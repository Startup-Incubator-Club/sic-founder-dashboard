import { CsvForm, MetricForm } from "../forms";

export default function MetricsPage() {
  return (
    <main>
      <h1>Log a metric</h1>
      <MetricForm />
      <h2>Or import a CSV</h2>
      <CsvForm />
    </main>
  );
}
