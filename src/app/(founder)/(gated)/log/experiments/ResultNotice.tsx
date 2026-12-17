export const RESULT_NOTICE = "Result recorded. Thanks, that is what this is for.";

/** Shown above the open-experiments list after a result is saved (the answered card disappears). */
export function ResultNotice({ show }: { show: boolean }) {
  return show ? (
    <p role="status" className="success">
      {RESULT_NOTICE}
    </p>
  ) : null;
}
