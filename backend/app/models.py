from datetime import datetime, timezone
from typing import Optional

from sqlmodel import Field, SQLModel


class Template(SQLModel, table=True):
    template_id: str = Field(primary_key=True, index=True)
    name: str
    description: str = Field(default="")
    domain_glossary: str = Field(default="")
    is_system_default: bool = Field(default=False)
    propensity_mode: str = Field(default="LLM_RUBRIC")
    propensity_config_json: str = Field(default="{}")
    default_top_k: int = Field(default=3)
    created_at_utc: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class PolicyGate(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    template_id: str = Field(index=True)
    gate_id: str = Field(index=True)
    label: str
    description: str = Field(default="")
    enabled: bool = Field(default=True)
    order_index: int = Field(default=0)
    is_default: bool = Field(default=False)


class TaxonomyIssue(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    template_id: str = Field(index=True)
    issue_id: str = Field(index=True)
    name: str
    description: str = Field(default="")
    issue_lever: float = Field(default=1.0)
    is_active: bool = Field(default=True)


class TaxonomyGroup(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    template_id: str = Field(index=True)
    group_id: str = Field(index=True)
    issue_id: str = Field(index=True)
    name: str
    description: str = Field(default="")
    group_lever: float = Field(default=1.0)
    is_active: bool = Field(default=True)


class Customer(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    template_id: str = Field(index=True)
    customer_id: str = Field(index=True)
    full_name: str
    profile_json: str = Field(default="{}")


class Action(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    template_id: str = Field(index=True)
    action_id: str = Field(index=True)
    title: str
    category: str = Field(default="General")
    is_active: bool = Field(default=True)
    rules_json: str = Field(default="{}")  # JSON map: { gate_id -> plain-English rule }
    issue_id: Optional[str] = Field(default=None, index=True)
    group_id: Optional[str] = Field(default=None, index=True)
    business_value: float = Field(default=100.0)
    action_lever: float = Field(default=1.0)
    treatments_json: str = Field(default="[]")  # JSON list of TreatmentSchema dicts


class InteractionLog(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    template_id: str = Field(index=True)
    customer_id: str = Field(index=True)
    action_id: str = Field(index=True)
    event_type: str  # "IMPRESSION" | "CLICK"
    timestamp_utc: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class DecisionRun(SQLModel, table=True):
    decision_run_id: str = Field(primary_key=True, index=True)
    template_id: str = Field(index=True)
    customer_id: str = Field(index=True)
    execution_mode: str  # "FULL_AUDIT" | "SEQUENTIAL_PRUNING"
    created_at_utc: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    ledger_json: str
