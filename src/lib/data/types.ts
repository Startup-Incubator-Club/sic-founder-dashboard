export type Role = "founder" | "staff" | "keshif" | "reviewer";
export type MetricStage = "acquisition" | "onboarding" | "use" | "repeat";
export type DecisionOutcome = "persist" | "pivot" | "stop";
export type AdviceFollowed = "followed" | "partly" | "ignored" | "none_shown";

export type IntakeSource = "chat" | "paste" | "granola" | "github" | "email";
export type DraftKind = "interview" | "experiment" | "metric" | "spend";

/**
 * Provenance on an evidence row (migration 0014). Optional because gate snapshots
 * frozen before 0014 lack these keys: treat a missing or null `import_source` as typed.
 * `import_ref` is an opaque source item id: never display it, never put it in a prompt.
 */
export type Provenance = {
  import_source?: IntakeSource | null;
  import_ref?: string | null;
  draft_id?: string | null;
  import_edited?: boolean | null;
  imported_at?: string | null;
  import_changed_at?: string | null;
};

export type Team = {
  id: string;
  name: string;
  tier: number;
  llc_formed: boolean;
  showcase_notes: string | null;
};

export type Interview = {
  id: string;
  team_id: string;
  held_on: string;
  person: string;
  notes: string | null;
  quotes: string | null;
  assumption: string | null;
} & Provenance;

export type Experiment = {
  id: string;
  team_id: string;
  hypothesis: string;
  test: string | null;
  success_bar: string | null;
  status: "open" | "done";
  result: string | null;
  data: string | null;
  created_at: string;
} & Provenance;

/** A metric_points row. (`MetricPoint` is reserved for the ingest shape.) */
export type MetricRow = {
  id: string;
  team_id: string;
  metric: string;
  stage: MetricStage;
  value: number;
  period_start: string;
  source: string;
} & Provenance;

export type Decision = {
  id: string;
  team_id: string;
  experiment_id: string | null;
  outcome: DecisionOutcome;
  reason: string | null;
  advice_followed: AdviceFollowed | null;
  created_at: string;
};

export type SpendEntry = {
  id: string;
  team_id: string;
  amount_cents: number;
  what: string;
  outcome_bought: string | null;
} & Provenance;

export type AuditEntry = {
  id: string;
  reader_id: string;
  team_id: string;
  at: string;
  what: string;
};

export type TeamData = {
  team: Team;
  interviews: Interview[];
  experiments: Experiment[];
  metrics: MetricRow[];
  decisions: Decision[];
  spend: SpendEntry[];
};

export type NudgeTrigger = "checklist_complete" | "stalled" | "gate_soon" | "meeting_requested";
export type NudgeState = "open" | "acknowledged" | "snoozed" | "booked" | "resolved";

/** A nudges row (migration 0013). `facts` holds numbers only (check constraint). */
export type NudgeRow = {
  id: string;
  team_id: string;
  trigger: NudgeTrigger;
  state: NudgeState;
  facts: Record<string, number | null>;
  snoozed_until: string | null;
  booking_released_at: string | null;
  requested_by: string | null;
  acted_by: string | null;
  acted_at: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  resolved_reason: "condition_cleared" | "booked" | null;
};

export type DraftStatus = "pending" | "confirmed" | "discarded";
export type DraftOutcome = "created" | "replaced_existing" | "kept_existing" | "discarded";

/**
 * An intake_drafts row (migration 0014). Field names in `proposed` follow the evidence
 * columns (period_start, amount_cents). `proposed` is null and `quotes` empty once resolved.
 * Only founders of the team can read drafts.
 */
export type DraftRow = {
  id: string;
  team_id: string;
  kind: DraftKind;
  source: IntakeSource;
  source_item_id: string;
  ordinal: number;
  source_hash: string | null;
  proposed: Record<string, unknown> | null;
  quotes: string[];
  /** Machine codes for what code changed (held_on_from_item_date, ...); empty once resolved. */
  flags: string[];
  status: DraftStatus;
  outcome: DraftOutcome | null;
  confirmed_row_id: string | null;
  replaced_value: number | null;
  created_by: string | null;
  created_at: string;
  resolved_by: string | null;
  resolved_at: string | null;
};

export type IntakeRunStatus = "running" | "ok" | "error" | "capped" | "skipped";

/** An intake_runs row: the sync log (D10). Counts and a short error code only. */
export type IntakeRunRow = {
  id: string;
  team_id: string;
  source: IntakeSource;
  started_at: string;
  finished_at: string | null;
  status: IntakeRunStatus;
  items_read: number;
  drafts_made: number;
  dropped: number;
  /** Calls reserved by intake_reserve() before any model call. */
  sort_reserved: number;
  extract_reserved: number;
  /** Calls actually made, reported by intake_finish_run(). */
  sort_calls: number;
  extract_calls: number;
  error_code: string | null;
};
