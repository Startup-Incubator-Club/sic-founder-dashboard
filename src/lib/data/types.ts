export type Role = "founder" | "staff" | "keshif" | "reviewer";
export type MetricStage = "acquisition" | "onboarding" | "use" | "repeat";
export type DecisionOutcome = "persist" | "pivot" | "stop";
export type AdviceFollowed = "followed" | "partly" | "ignored" | "none_shown";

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
};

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
};

/** A metric_points row. (`MetricPoint` is reserved for the ingest shape.) */
export type MetricRow = {
  id: string;
  team_id: string;
  metric: string;
  stage: MetricStage;
  value: number;
  period_start: string;
  source: string;
};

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
};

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

export type IntakeRunStatus = "running" | "ok" | "error" | "capped" | "skipped";

/** An intake_runs row: the GitHub sync log. Counts and a short error code only. */
export type IntakeRunRow = {
  id: string;
  team_id: string;
  source: "github";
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
