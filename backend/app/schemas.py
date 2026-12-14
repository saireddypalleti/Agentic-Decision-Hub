from datetime import datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

GateStatus = Literal["PASS", "FAIL", "MISSING_DATA", "SKIPPED"]
ClauseResult = Literal["TRUE", "FALSE", "UNKNOWN"]
ExecutionMode = Literal["FULL_AUDIT", "SEQUENTIAL_PRUNING"]
PropensityMode = Literal["LLM_RUBRIC", "TELEMETRY_BAYESIAN_LLM", "EXTERNAL_ML_WEBHOOK"]
ChannelType = Literal["WEB", "MOBILE", "EMAIL", "SMS", "AGENT"]
RequestedChannel = Literal["ALL", "WEB", "MOBILE", "EMAIL", "SMS", "AGENT"]


class AtomicClause(BaseModel):
    clause_text: str = Field(
        description="The individual atomic condition extracted from the plain-English rule."
    )
    result: ClauseResult = Field(
        description="TRUE if satisfied, FALSE if violated, UNKNOWN if required entity data is null or missing."
    )
    cited_field: str = Field(
        description="Exact JSON field path inspected in the hydrated entity snapshot."
    )
    cited_value: str = Field(
        description="String representation of the observed value in the entity snapshot (use 'null' if null/absent)."
    )


class GateVerdict(BaseModel):
    gate: str  # Dynamic gate_id
    gate_label: str = ""
    status: GateStatus
    evaluated_rule: str
    atomic_clauses: list[AtomicClause] = Field(default_factory=list)
    reason: str


class SubAgentLLMResponse(BaseModel):
    """Strict structured output schema requested from Gemini sub-agents."""

    status: Literal["PASS", "FAIL", "MISSING_DATA"]
    atomic_clauses: list[AtomicClause]
    reason: str


class BatchedActionVerdict(BaseModel):
    action_id: str
    status: Literal["PASS", "FAIL", "MISSING_DATA"]
    atomic_clauses: list[AtomicClause]
    reason: str


class SubAgentBatchLLMResponse(BaseModel):
    """Batched structured output for evaluating all non-vacuous actions at a single gate in one LLM call."""

    verdicts: list[BatchedActionVerdict]


class GateMeta(BaseModel):
    gate_id: str
    label: str
    description: str = ""


# --- Phase 2: Treatments, Propensity & Arbitration Schemas ---


class TreatmentSchema(BaseModel):
    treatment_id: str
    channel: ChannelType
    headline: str
    cta_text: str
    enabled: bool = True


class PropensityDriver(BaseModel):
    label: str
    score_contribution: float
    max_weight: Optional[float] = None
    detail: str


class ArbitrationBreakdown(BaseModel):
    propensity_mode_used: PropensityMode
    fallback_triggered: bool = False
    base_prior: Optional[float] = None
    llm_delta: Optional[float] = None
    final_propensity: float
    business_value: float
    context_weight: float = 1.0
    issue_lever: float = 1.0
    group_lever: float = 1.0
    action_lever: float = 1.0
    effective_lever: float
    priority_score: float
    rank: int
    selected_treatment: Optional[TreatmentSchema] = None
    drivers: list[PropensityDriver] = Field(default_factory=list)
    rationale: str = ""


class ActionAuditRecord(BaseModel):
    action_id: str
    title: str
    issue_name: Optional[str] = None
    group_name: Optional[str] = None
    survived_funnel: bool
    primary_blocking_gate: Optional[str] = None
    gates: dict[str, GateVerdict]
    propensity_score: Optional[float] = None
    priority_score: Optional[float] = None
    rank: Optional[int] = None
    arbitration: Optional[ArbitrationBreakdown] = None


class StageCostItem(BaseModel):
    stage: str
    model: str
    llm_calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    estimated_cost_usd: float = 0.0


class RunCostSummary(BaseModel):
    llm_calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    estimated_cost_usd: float = 0.0
    breakdown: list[StageCostItem] = Field(default_factory=list)


class DecisionLedger(BaseModel):
    decision_run_id: str
    template_id: str
    customer_id: str
    requested_channel: str = "ALL"
    execution_mode: ExecutionMode
    propensity_mode: str = "LLM_RUBRIC"
    top_k: int = 3
    active_gates: list[GateMeta] = Field(default_factory=list)
    total_candidates: int
    surviving_action_ids: list[str]
    rejected_action_ids: list[str]
    winning_action_id: Optional[str] = None
    winning_treatment: Optional[TreatmentSchema] = None
    top_k_action_ids: list[str] = Field(default_factory=list)
    checks_executed: int
    checks_skipped: int
    cost_summary: Optional[RunCostSummary] = None
    audit_records: list[ActionAuditRecord]


# --- Taxonomy Issue & Group Schemas ---


class TaxonomyIssueResponse(BaseModel):
    issue_id: str
    name: str
    description: str
    issue_lever: float
    is_active: bool
    group_count: int = 0
    action_count: int = 0


class TaxonomyIssueCreateRequest(BaseModel):
    issue_id: Optional[str] = None
    name: str
    description: str = ""
    issue_lever: float = Field(default=1.0, ge=0.1, le=5.0)
    is_active: bool = True


class TaxonomyIssueUpdateRequest(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    issue_lever: Optional[float] = Field(default=None, ge=0.1, le=5.0)
    is_active: Optional[bool] = None


class TaxonomyGroupResponse(BaseModel):
    group_id: str
    issue_id: str
    name: str
    description: str
    group_lever: float
    is_active: bool
    action_count: int = 0


class TaxonomyGroupCreateRequest(BaseModel):
    group_id: Optional[str] = None
    issue_id: str
    name: str
    description: str = ""
    group_lever: float = Field(default=1.0, ge=0.1, le=5.0)
    is_active: bool = True


class TaxonomyGroupUpdateRequest(BaseModel):
    issue_id: Optional[str] = None
    name: Optional[str] = None
    description: Optional[str] = None
    group_lever: Optional[float] = Field(default=None, ge=0.1, le=5.0)
    is_active: Optional[bool] = None


# --- Template & Gate Schemas ---


class PolicyGateResponse(BaseModel):
    gate_id: str
    label: str
    description: str
    enabled: bool
    order_index: int
    is_default: bool


class PolicyGateCreateRequest(BaseModel):
    gate_id: Optional[str] = None
    label: str
    description: str = ""
    enabled: bool = True


class PolicyGateUpdateRequest(BaseModel):
    label: Optional[str] = None
    description: Optional[str] = None
    enabled: Optional[bool] = None
    order_index: Optional[int] = None


class PolicyGateReorderRequest(BaseModel):
    gate_ids: list[str]


class TemplateResponse(BaseModel):
    template_id: str
    name: str
    description: str
    domain_glossary: str
    is_system_default: bool
    propensity_mode: PropensityMode = "LLM_RUBRIC"
    propensity_config: dict[str, Any] = Field(default_factory=dict)
    default_top_k: int = 3
    created_at_utc: datetime
    gate_count: int = 0
    enabled_gate_count: int = 0
    issue_count: int = 0
    group_count: int = 0
    action_count: int = 0
    customer_count: int = 0


class TemplateUpdateRequest(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    domain_glossary: Optional[str] = None
    propensity_mode: Optional[PropensityMode] = None
    propensity_config: Optional[dict[str, Any]] = None
    default_top_k: Optional[int] = Field(default=None, ge=1, le=20)


# --- Action & Customer Schemas ---


class ActionTelemetry30d(BaseModel):
    impressions_30d: int
    clicks_30d: int
    days_since_last_impression: Optional[int] = None


class CustomerListItem(BaseModel):
    customer_id: str
    full_name: str
    profile: dict[str, Any] = Field(default_factory=dict)


class CustomerHydratedResponse(BaseModel):
    template_id: str
    customer_id: str
    full_name: str
    profile: dict[str, Any]
    interaction_summary_30d: dict[str, ActionTelemetry30d]
    hydrated_snapshot: dict[str, Any]


class CustomerCreateRequest(BaseModel):
    customer_id: str
    full_name: str
    profile: dict[str, Any] = Field(default_factory=dict)


class CustomerUpdateRequest(BaseModel):
    full_name: Optional[str] = None
    profile: Optional[dict[str, Any]] = None


class InteractionSeedRequest(BaseModel):
    action_id: str
    impressions: int = 0
    clicks: int = 0
    days_ago: int = 2


class ActionResponse(BaseModel):
    action_id: str
    title: str
    category: str
    is_active: bool
    rules: dict[str, str]
    issue_id: Optional[str] = None
    group_id: Optional[str] = None
    issue_name: Optional[str] = None
    group_name: Optional[str] = None
    issue_lever: float = 1.0
    group_lever: float = 1.0
    business_value: float = 100.0
    action_lever: float = 1.0
    effective_lever: float = 1.0
    treatments: list[TreatmentSchema] = Field(default_factory=list)


class ActionCreateRequest(BaseModel):
    action_id: str
    title: str
    category: str = "General"
    is_active: bool = True
    rules: dict[str, str] = Field(default_factory=dict)
    issue_id: Optional[str] = None
    group_id: Optional[str] = None
    business_value: float = Field(default=100.0, ge=0.0)
    action_lever: float = Field(default=1.0, ge=0.1, le=5.0)
    treatments: list[TreatmentSchema] = Field(default_factory=list)


class ActionUpdateRequest(BaseModel):
    title: Optional[str] = None
    category: Optional[str] = None
    is_active: Optional[bool] = None
    rules: Optional[dict[str, str]] = None
    issue_id: Optional[str] = None
    group_id: Optional[str] = None
    business_value: Optional[float] = Field(default=None, ge=0.0)
    action_lever: Optional[float] = Field(default=None, ge=0.1, le=5.0)
    treatments: Optional[list[TreatmentSchema]] = None


# --- Guided Template Creation Wizard Schema ---


class WizardGateInput(BaseModel):
    gate_id: Optional[str] = None
    label: str
    description: str = ""
    enabled: bool = True
    is_default: bool = False


class WizardInteractionInput(BaseModel):
    action_id: str
    impressions: int = 0
    clicks: int = 0
    days_ago: int = 2


class TemplateWizardCreateRequest(BaseModel):
    name: str
    description: str = ""
    domain_glossary: str = ""
    propensity_mode: PropensityMode = "LLM_RUBRIC"
    propensity_config: dict[str, Any] = Field(default_factory=dict)
    default_top_k: int = Field(default=3, ge=1, le=20)
    gates: list[WizardGateInput] = Field(default_factory=list)
    actions: list[ActionCreateRequest] = Field(default_factory=list)
    customers: list[CustomerCreateRequest] = Field(default_factory=list)
    initial_interactions: dict[str, list[WizardInteractionInput]] = Field(
        default_factory=dict
    )


class EvaluateRequest(BaseModel):
    customer_id: str
    execution_mode: ExecutionMode = "SEQUENTIAL_PRUNING"
    channel: RequestedChannel = "ALL"
    top_k: Optional[int] = Field(default=None, ge=1, le=20)


class DecisionHistoryItem(BaseModel):
    decision_run_id: str
    template_id: str
    customer_id: str
    execution_mode: ExecutionMode
    created_at_utc: datetime
    ledger: DecisionLedger


# --- Mock ML Webhook Schemas ---


class MockMLActionInput(BaseModel):
    action_id: str
    title: str
    category: str = ""
    issue_id: Optional[str] = None
    group_id: Optional[str] = None
    business_value: float = 100.0


class MockMLScoreRequest(BaseModel):
    template_id: str = "tpl_banking"
    customer_id: str
    requested_channel: str = "ALL"
    hydrated_customer: dict[str, Any] = Field(default_factory=dict)
    candidate_actions: list[MockMLActionInput] = Field(default_factory=list)


class MockMLActionScore(BaseModel):
    action_id: str
    propensity: float
    drivers: list[PropensityDriver] = Field(default_factory=list)
    rationale: str = ""


class MockMLScoreResponse(BaseModel):
    model_name: str = "local_mock_gbdt_v1"
    scores: list[MockMLActionScore]
