import { CsvForm, MetricForm } from "../forms";

export default function MetricsPage() {
  return (
    <main>
      <h1>Metrics</h1>
      <div className="pair">
        <section>
          <h2>Log a metric</h2>
          <MetricForm />
        </section>
        <section>
          <h2>Or import a CSV</h2>
          <CsvForm />
        </section>
      </div>
    </main>
  );
}
