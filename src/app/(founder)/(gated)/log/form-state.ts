export type FormState = {
  ok?: boolean;
  message?: string;
  /** field name -> message */
  fieldErrors?: Record<string, string>;
  /** CSV / import problems, one per data row (row 0 = file-level) */
  rowErrors?: { row: number; message: string }[];
};
