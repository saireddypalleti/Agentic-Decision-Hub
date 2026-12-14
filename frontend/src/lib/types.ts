export type GateStatus = "PASS" | "FAIL" | "MISSING_DATA" | "SKIPPED";
export type ClauseResult = "TRUE" | "FALSE" | "UNKNOWN";
export type ExecutionMode = "FULL_AUDIT" | "SEQUENTIAL_PRUNING";
export type PropensityMode =
  | "LLM_RUBRIC"
  | "TELEMETRY_BAYESIAN_LLM"
  | "EXTERNAL_ML_WEBHOOK";
export type ChannelType = "WEB" | "MOBILE" | "EMAIL" | "SMS" | "AGENT";
export type RequestedChannel = "ALL" | ChannelType;

export const ALL_CHANNELS: ChannelType[] = [
  "WEB",
  "MOBILE",
  "EMAIL",
  "SMS",
  "AGENT",
];

export interface PolicyGate {
  gate_id: string;
  label: string;
  description: string;
  enabled: boolean;
  order_index: number;
  is_default: boolean;
}

export interface GateMeta {
  gate_id: string;
  label: string;
  description?: string;
}

export interface TaxonomyIssue {
  issue_id: string;
  name: string;
  description: string;
  issue_lever: number;
  is_active: boolean;
  group_count: number;
  action_count: number;
}

export interface TaxonomyGroup {
  group_id: string;
  issue_id: string;
  name: string;
  description: string;
  group_lever: number;
  is_active: boolean;
  action_count: number;
}

export interface TreatmentSchema {
  treatment_id: string;
  channel: ChannelType;
  headline: string;
  cta_text: string;
  enabled: boolean;
}

export interface PropensityDriver {
  label: string;
  score_contribution: number;
  max_weight?: number | null;
  detail: string;
}

export interface ArbitrationBreakdown {
  propensity_mode_used: PropensityMode;
  fallback_triggered: boolean;
  base_prior: number | null;
  llm_delta: number | null;
  final_propensity: number;
  business_value: number;
  context_weight: number;
  issue_lever: number;
  group_lever: number;
  action_lever: number;
  effective_lever: number;
  priority_score: number;
  rank: number;
  selected_treatment: TreatmentSchema | null;
  drivers: PropensityDriver[];
  rationale: string;
}

export interface TemplateSummary {
  template_id: string;
  name: string;
  description: string;
  domain_glossary: string;
  is_system_default: boolean;
  propensity_mode: PropensityMode;
  propensity_config: Record<string, unknown>;
  default_top_k: number;
  created_at_utc: string;
  gate_count: number;
  enabled_gate_count: number;
  issue_count: number;
  group_count: number;
  action_count: number;
  customer_count: number;
}

export interface AtomicClause {
  clause_text: string;
  result: ClauseResult;
  cited_field: string;
  cited_value: string;
}

export interface GateVerdict {
  gate: string;
  gate_label: string;
  status: GateStatus;
  evaluated_rule: string;
  atomic_clauses: AtomicClause[];
  reason: string;
}

export interface ActionAuditRecord {
  action_id: string;
  title: string;
  issue_name?: string | null;
  group_name?: string | null;
  survived_funnel: boolean;
  primary_blocking_gate: string | null;
  gates: Record<string, GateVerdict>;
  propensity_score: number | null;
  priority_score: number | null;
  rank: number | null;
  arbitration: ArbitrationBreakdown | null;
}

export interface StageCostItem {
  stage: string;
  model: string;
  llm_calls: number;
  input_tokens: number;
  output_tokens: number;
  estimated_cost_usd: number;
}

export interface RunCostSummary {
  llm_calls: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  breakdown: StageCostItem[];
}

export interface DecisionLedger {
  decision_run_id: string;
  template_id: string;
  customer_id: string;
  requested_channel: string;
  execution_mode: ExecutionMode;
  propensity_mode: string;
  top_k: number;
  active_gates: GateMeta[];
  total_candidates: number;
  surviving_action_ids: string[];
  rejected_action_ids: string[];
  winning_action_id: string | null;
  winning_treatment: TreatmentSchema | null;
  top_k_action_ids: string[];
  checks_executed: number;
  checks_skipped: number;
  cost_summary?: RunCostSummary | null;
  audit_records: ActionAuditRecord[];
}

export interface ActionTelemetry30d {
  impressions_30d: number;
  clicks_30d: number;
  days_since_last_impression: number | null;
}

export interface CustomerListItem {
  customer_id: string;
  full_name: string;
  profile: Record<string, unknown>;
}

export interface CustomerHydratedResponse {
  template_id: string;
  customer_id: string;
  full_name: string;
  profile: Record<string, unknown>;
  interaction_summary_30d: Record<string, ActionTelemetry30d>;
  hydrated_snapshot: Record<string, unknown>;
}

export interface ActionItem {
  action_id: string;
  title: string;
  category: string;
  is_active: boolean;
  rules: Record<string, string>;
  issue_id: string | null;
  group_id: string | null;
  issue_name: string | null;
  group_name: string | null;
  issue_lever: number;
  group_lever: number;
  business_value: number;
  action_lever: number;
  effective_lever: number;
  treatments: TreatmentSchema[];
}

export interface SnapshotReadyEvent {
  decision_run_id: string;
  template_id: string;
  customer_id: string;
  full_name: string;
  requested_channel: string;
  execution_mode: ExecutionMode;
  propensity_mode: string;
  top_k: number;
  active_gates: GateMeta[];
  total_candidates: number;
  channel_blocked_action_ids?: string[];
  candidate_actions: Array<{
    action_id: string;
    title: string;
    category: string;
    issue_name?: string | null;
    group_name?: string | null;
  }>;
  hydrated_snapshot: Record<string, unknown>;
}

export interface GateStartedEvent {
  gate: string;
  gate_label: string;
  action_ids: string[];
}

export interface GateCompletedEvent {
  gate: string;
  gate_label: string;
  verdicts: Record<string, GateVerdict>;
  passing_action_ids: string[];
  duration_ms: number;
}

export interface PropensityStartedEvent {
  propensity_mode: string;
  requested_channel: string;
  surviving_action_ids: string[];
}

export interface PropensityCompletedEvent {
  propensity_mode: string;
  duration_ms: number;
  winning_action_id: string;
  top_k_action_ids: string[];
  ranked_scores: Array<{
    action_id: string;
    rank: number;
    propensity: number;
    priority_score: number;
  }>;
}

export interface PropensitySkippedEvent {
  propensity_mode: string;
  reason: string;
}

export type TimelineStepStatus = "idle" | "running" | "completed" | "skipped";

export interface TemplateWizardPayload {
  name: string;
  description: string;
  domain_glossary: string;
  propensity_mode?: PropensityMode;
  propensity_config?: Record<string, unknown>;
  default_top_k?: number;
  gates: Array<{
    gate_id?: string;
    label: string;
    description: string;
    enabled: boolean;
    is_default: boolean;
  }>;
  actions: Array<{
    action_id: string;
    title: string;
    category: string;
    is_active: boolean;
    rules: Record<string, string>;
    issue_id?: string | null;
    group_id?: string | null;
    business_value?: number;
    action_lever?: number;
    treatments?: TreatmentSchema[];
  }>;
  customers: Array<{
    customer_id: string;
    full_name: string;
    profile: Record<string, unknown>;
  }>;
  initial_interactions: Record<
    string,
    Array<{
      action_id: string;
      impressions: number;
      clicks: number;
      days_ago: number;
    }>
  >;
}

export interface MockMLScoreResponse {
  model_name: string;
  scores: Array<{
    action_id: string;
    propensity: number;
    drivers: PropensityDriver[];
    rationale: string;
  }>;
}
