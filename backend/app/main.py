import asyncio
import json
import logging
import math
import re
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, AsyncGenerator, Optional

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from sqlmodel import Session, delete, select
from sse_starlette.sse import EventSourceResponse

from app.config import settings
from app.db import (
    DEFAULT_BAYESIAN_CONFIG,
    DEFAULT_CDH_GATES,
    DEFAULT_LLM_RUBRIC_CONFIG,
    DEFAULT_WEBHOOK_CONFIG,
    engine,
    get_session,
    init_db,
    seed_db,
)
from app.models import (
    Action,
    Customer,
    DecisionRun,
    InteractionLog,
    PolicyGate,
    TaxonomyGroup,
    TaxonomyIssue,
    Template,
)
from app.schemas import (
    ActionCreateRequest,
    ActionResponse,
    ActionUpdateRequest,
    CustomerCreateRequest,
    CustomerHydratedResponse,
    CustomerListItem,
    CustomerUpdateRequest,
    DecisionHistoryItem,
    DecisionLedger,
    EvaluateRequest,
    InteractionSeedRequest,
    MockMLActionScore,
    MockMLScoreRequest,
    MockMLScoreResponse,
    PolicyGateCreateRequest,
    PolicyGateReorderRequest,
    PolicyGateResponse,
    PolicyGateUpdateRequest,
    PropensityDriver,
    PropensityMode,
    TaxonomyGroupCreateRequest,
    TaxonomyGroupResponse,
    TaxonomyGroupUpdateRequest,
    TaxonomyIssueCreateRequest,
    TaxonomyIssueResponse,
    TaxonomyIssueUpdateRequest,
    TemplateResponse,
    TemplateUpdateRequest,
    TemplateWizardCreateRequest,
)
from app.services.harness import get_action_treatments, run_decision_harness
from app.services.subagents import get_action_rules
from app.services.telemetry import build_hydrated_customer_snapshot


logger = logging.getLogger("uvicorn.error")


def format_user_friendly_error(exc: Exception) -> str:
    """Convert raw LLM / network exceptions into clean, actionable user-facing messages."""
    raw = str(exc)
    lower = raw.lower()

    if "429" in raw or "resource_exhausted" in lower or "quota" in lower:
        match = re.search(r"retry in (\d+(?:\.\d+)?)s", lower) or re.search(
            r"retrydelay['\"]?\s*[:=]\s*['\"]?(\d+)s", lower
        )
        if match:
            wait_secs = math.ceil(float(match.group(1)))
            return (
                f"The AI decision engine is temporarily busy (rate limit reached). "
                f"Please wait about {wait_secs} seconds and try again, or switch to "
                f"Sequential Funnel Pruning to use fewer requests."
            )
        return (
            "The AI decision engine has temporarily reached its request limit. "
            "Please wait a moment and try again, or switch to Sequential Funnel Pruning."
        )

    if "503" in raw or "unavailable" in lower or "high demand" in lower or "overloaded" in lower:
        return (
            "The AI model is experiencing temporary high demand. "
            "Please retry in a few seconds."
        )

    if (
        "gemini_api_key" in lower
        or "api_key_invalid" in lower
        or "401" in raw
        or "403" in raw
        or "permission_denied" in lower
    ):
        return (
            "AI engine authentication failed. Please verify that a valid "
            "GEMINI_API_KEY is configured in backend/.env."
        )

    if "404" in raw and ("model" in lower or "not_found" in lower):
        return (
            "The configured AI model is unavailable for this API key. "
            "Please check HARNESS_MODEL and SUBAGENT_MODEL in backend/.env."
        )

    if any(k in lower for k in ("timeout", "timed out", "connecterror", "connection")):
        return (
            "Could not reach the AI service due to a network timeout. "
            "Please check your connection and try again."
        )

    return (
        "Something went wrong while evaluating the policy funnel. "
        "Please try again in a moment."
    )


def _slugify_id(prefix: str, label: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "_", label.strip()).strip("_").upper()
    if not cleaned:
        return f"{prefix}_{uuid.uuid4().hex[:6].upper()}"
    return f"{prefix}_{cleaned[:24]}"


def _slugify_gate_id(label: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "_", label.strip()).strip("_")
    return cleaned or f"Gate_{uuid.uuid4().hex[:6]}"


def _default_config_for_mode(mode: str) -> dict[str, Any]:
    if mode == "TELEMETRY_BAYESIAN_LLM":
        return dict(DEFAULT_BAYESIAN_CONFIG)
    if mode == "EXTERNAL_ML_WEBHOOK":
        return dict(DEFAULT_WEBHOOK_CONFIG)
    return dict(DEFAULT_LLM_RUBRIC_CONFIG)


def _parse_propensity_config(tpl: Template) -> dict[str, Any]:
    try:
        parsed = json.loads(tpl.propensity_config_json or "{}")
        if isinstance(parsed, dict) and parsed:
            return parsed
    except json.JSONDecodeError:
        pass
    return _default_config_for_mode(tpl.propensity_mode)


def _require_template(session: Session, template_id: str) -> Template:
    tpl = session.get(Template, template_id)
    if tpl is None:
        raise HTTPException(status_code=404, detail=f"Template '{template_id}' not found.")
    return tpl


def _build_template_response(session: Session, tpl: Template) -> TemplateResponse:
    gates = list(
        session.exec(
            select(PolicyGate).where(PolicyGate.template_id == tpl.template_id)
        ).all()
    )
    issues = list(
        session.exec(
            select(TaxonomyIssue).where(TaxonomyIssue.template_id == tpl.template_id)
        ).all()
    )
    groups = list(
        session.exec(
            select(TaxonomyGroup).where(TaxonomyGroup.template_id == tpl.template_id)
        ).all()
    )
    actions = list(
        session.exec(select(Action).where(Action.template_id == tpl.template_id)).all()
    )
    customers = list(
        session.exec(
            select(Customer).where(Customer.template_id == tpl.template_id)
        ).all()
    )
    mode: PropensityMode = (
        tpl.propensity_mode  # type: ignore[assignment]
        if tpl.propensity_mode in ("LLM_RUBRIC", "TELEMETRY_BAYESIAN_LLM", "EXTERNAL_ML_WEBHOOK")
        else "LLM_RUBRIC"
    )
    return TemplateResponse(
        template_id=tpl.template_id,
        name=tpl.name,
        description=tpl.description,
        domain_glossary=tpl.domain_glossary,
        is_system_default=tpl.is_system_default,
        propensity_mode=mode,
        propensity_config=_parse_propensity_config(tpl),
        default_top_k=tpl.default_top_k,
        created_at_utc=tpl.created_at_utc,
        gate_count=len(gates),
        enabled_gate_count=sum(1 for g in gates if g.enabled),
        issue_count=len(issues),
        group_count=len(groups),
        action_count=len(actions),
        customer_count=len(customers),
    )


def _action_to_response(
    action: Action,
    issues_by_id: dict[str, TaxonomyIssue] | None = None,
    groups_by_id: dict[str, TaxonomyGroup] | None = None,
) -> ActionResponse:
    issue = (issues_by_id or {}).get(action.issue_id) if action.issue_id else None
    group = (groups_by_id or {}).get(action.group_id) if action.group_id else None
    issue_lever = float(issue.issue_lever) if issue else 1.0
    group_lever = float(group.group_lever) if group else 1.0
    action_lever = float(action.action_lever)
    effective_lever = round(issue_lever * group_lever * action_lever, 4)

    return ActionResponse(
        action_id=action.action_id,
        title=action.title,
        category=action.category,
        is_active=action.is_active,
        rules=get_action_rules(action),
        issue_id=action.issue_id,
        group_id=action.group_id,
        issue_name=issue.name if issue else None,
        group_name=group.name if group else None,
        issue_lever=issue_lever,
        group_lever=group_lever,
        business_value=float(action.business_value),
        action_lever=action_lever,
        effective_lever=effective_lever,
        treatments=get_action_treatments(action),
    )


def _load_taxonomy_maps(
    session: Session, template_id: str
) -> tuple[dict[str, TaxonomyIssue], dict[str, TaxonomyGroup]]:
    issues = session.exec(
        select(TaxonomyIssue).where(TaxonomyIssue.template_id == template_id)
    ).all()
    groups = session.exec(
        select(TaxonomyGroup).where(TaxonomyGroup.template_id == template_id)
    ).all()
    return {i.issue_id: i for i in issues}, {g.group_id: g for g in groups}


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncGenerator[None, None]:
    init_db()
    seed_db()
    yield


app = FastAPI(
    title="Glass-Box NBA Decision Engine — Multi-Template Studio",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health_check() -> dict[str, Any]:
    return {
        "status": "ok",
        "harness_model": settings.HARNESS_MODEL,
        "subagent_model": settings.SUBAGENT_MODEL,
        "gemini_key_configured": bool(settings.GEMINI_API_KEY),
    }


# =============================================================================
# LOCAL MOCK ML WEBHOOK (for EXTERNAL_ML_WEBHOOK strategy)
# =============================================================================


@app.post("/api/mock-ml/score", response_model=MockMLScoreResponse)
def mock_ml_score(payload: MockMLScoreRequest) -> MockMLScoreResponse:
    """Deterministic local ML scoring service returning propensity + feature drivers."""
    cust = payload.hydrated_customer or {}
    telemetry_map = cust.get("interaction_summary_30d") or {}

    credit_score = cust.get("credit_score")
    income = cust.get("annual_income_inr")
    engagement = cust.get("engagement_score")
    dti = cust.get("dti_ratio_pct")
    tenure = cust.get("tenure_months")

    scores: list[MockMLActionScore] = []
    for act in payload.candidate_actions:
        base = 0.25
        drivers: list[PropensityDriver] = [
            PropensityDriver(
                label="Model Baseline Intercept",
                score_contribution=base,
                max_weight=1.0,
                detail="GBDT population prior intercept (0.2500).",
            )
        ]

        # Feature 1: Credit / Engagement signal
        if isinstance(credit_score, (int, float)):
            feat_c = round(max(-0.15, min(0.28, (float(credit_score) - 650.0) / 500.0)), 4)
            drivers.append(
                PropensityDriver(
                    label="credit_score (SHAP)",
                    score_contribution=feat_c,
                    detail=f"Observed credit_score={credit_score} contributes {feat_c:+.4f}.",
                )
            )
            base += feat_c
        elif isinstance(engagement, (int, float)):
            feat_e = round(max(-0.12, min(0.28, (float(engagement) - 50.0) / 140.0)), 4)
            drivers.append(
                PropensityDriver(
                    label="engagement_score (SHAP)",
                    score_contribution=feat_e,
                    detail=f"Observed engagement_score={engagement} contributes {feat_e:+.4f}.",
                )
            )
            base += feat_e

        # Feature 2: Income or Tenure signal
        if isinstance(income, (int, float)):
            feat_inc = round(max(0.0, min(0.18, float(income) / 9_000_000.0)), 4)
            drivers.append(
                PropensityDriver(
                    label="annual_income_inr (SHAP)",
                    score_contribution=feat_inc,
                    detail=f"Observed annual_income_inr={income:,} contributes {feat_inc:+.4f}.",
                )
            )
            base += feat_inc
        elif isinstance(tenure, (int, float)):
            feat_ten = round(max(0.0, min(0.15, float(tenure) / 120.0)), 4)
            drivers.append(
                PropensityDriver(
                    label="tenure_months (SHAP)",
                    score_contribution=feat_ten,
                    detail=f"Observed tenure_months={tenure} contributes {feat_ten:+.4f}.",
                )
            )
            base += feat_ten

        # Feature 3: DTI penalty if present
        if isinstance(dti, (int, float)):
            feat_dti = round(max(-0.15, min(0.08, (30.0 - float(dti)) / 250.0)), 4)
            drivers.append(
                PropensityDriver(
                    label="dti_ratio_pct (SHAP)",
                    score_contribution=feat_dti,
                    detail=f"Observed dti_ratio_pct={dti}% contributes {feat_dti:+.4f}.",
                )
            )
            base += feat_dti

        # Feature 4: 30d Telemetry velocity for this action
        stats = telemetry_map.get(act.action_id) if isinstance(telemetry_map, dict) else None
        clicks = int((stats or {}).get("clicks_30d", 0) or 0)
        impr = int((stats or {}).get("impressions_30d", 0) or 0)
        if clicks > 0:
            feat_tel = round(min(0.22, 0.12 + 0.04 * clicks), 4)
            tel_detail = f"{clicks} click(s) across {impr} impression(s) in 30d boosts conversion likelihood."
        elif impr > 0:
            feat_tel = round(max(-0.12, -0.03 * impr), 4)
            tel_detail = f"{impr} impression(s) with 0 clicks in 30d slightly dampens propensity."
        else:
            feat_tel = 0.03
            tel_detail = "Fresh unexposed offer (0 impressions in 30d) gets mild novelty lift."
        drivers.append(
            PropensityDriver(
                label="30d Telemetry Velocity (SHAP)",
                score_contribution=feat_tel,
                detail=tel_detail,
            )
        )
        base += feat_tel

        # Feature 5: Deterministic product-affinity nudge by action_id hash so actions differentiate cleanly
        action_hash = sum(ord(ch) for ch in act.action_id) % 11
        feat_aff = round((action_hash - 5) * 0.012, 4)
        drivers.append(
            PropensityDriver(
                label="Offer Segment Affinity (SHAP)",
                score_contribution=feat_aff,
                detail=f"Category '{act.category or 'General'}' historical response weight for {payload.requested_channel}.",
            )
        )
        base += feat_aff

        final_p = round(max(0.05, min(0.95, base)), 4)
        scores.append(
            MockMLActionScore(
                action_id=act.action_id,
                propensity=final_p,
                drivers=drivers,
                rationale=f"Local Mock GBDT scored {act.action_id} at P={final_p:.4f} using {len(drivers)} SHAP feature drivers.",
            )
        )

    return MockMLScoreResponse(model_name="local_mock_gbdt_v1", scores=scores)


# =============================================================================
# TEMPLATES
# =============================================================================


@app.get("/api/templates", response_model=list[TemplateResponse])
def list_templates(session: Session = Depends(get_session)) -> list[TemplateResponse]:
    templates = session.exec(
        select(Template).order_by(Template.is_system_default.desc(), Template.created_at_utc)  # type: ignore[union-attr]
    ).all()
    return [_build_template_response(session, t) for t in templates]


@app.post("/api/templates", response_model=TemplateResponse)
def create_template(
    payload: TemplateWizardCreateRequest,
    session: Session = Depends(get_session),
) -> TemplateResponse:
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Template name is required.")

    slug = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")[:24] or "custom"
    template_id = f"tpl_{slug}_{uuid.uuid4().hex[:6]}"
    now = datetime.now(timezone.utc)

    prop_cfg = (
        payload.propensity_config
        if payload.propensity_config
        else _default_config_for_mode(payload.propensity_mode)
    )

    tpl = Template(
        template_id=template_id,
        name=name,
        description=payload.description.strip(),
        domain_glossary=payload.domain_glossary.strip(),
        is_system_default=False,
        propensity_mode=payload.propensity_mode,
        propensity_config_json=json.dumps(prop_cfg),
        default_top_k=payload.default_top_k,
        created_at_utc=now,
    )
    session.add(tpl)

    # Gates: use provided wizard gates, or fall back to the 4 default CDH gates
    gate_inputs = payload.gates if payload.gates else None
    if gate_inputs:
        seen_gate_ids: set[str] = set()
        for idx, g in enumerate(gate_inputs):
            gid = (g.gate_id or "").strip() or _slugify_gate_id(g.label)
            if gid in seen_gate_ids:
                gid = f"{gid}_{idx}"
            seen_gate_ids.add(gid)
            session.add(
                PolicyGate(
                    template_id=template_id,
                    gate_id=gid,
                    label=g.label.strip() or gid,
                    description=g.description.strip(),
                    enabled=g.enabled,
                    order_index=idx,
                    is_default=g.is_default,
                )
            )
    else:
        for g in DEFAULT_CDH_GATES:
            session.add(PolicyGate(template_id=template_id, **g))

    # Actions
    for act in payload.actions:
        session.add(
            Action(
                template_id=template_id,
                action_id=act.action_id.strip(),
                title=act.title.strip(),
                category=act.category.strip() or "General",
                is_active=act.is_active,
                rules_json=json.dumps(act.rules),
                issue_id=act.issue_id,
                group_id=act.group_id,
                business_value=act.business_value,
                action_lever=act.action_lever,
                treatments_json=json.dumps([t.model_dump() for t in act.treatments]),
            )
        )

    # Customers / Entities
    for cust in payload.customers:
        session.add(
            Customer(
                template_id=template_id,
                customer_id=cust.customer_id.strip(),
                full_name=cust.full_name.strip(),
                profile_json=json.dumps(cust.profile),
            )
        )

    # Optional initial interaction telemetry
    for cust_id, items in payload.initial_interactions.items():
        for item in items:
            ts = now - timedelta(days=max(0, item.days_ago))
            for _ in range(max(0, item.impressions)):
                session.add(
                    InteractionLog(
                        template_id=template_id,
                        customer_id=cust_id,
                        action_id=item.action_id,
                        event_type="IMPRESSION",
                        timestamp_utc=ts,
                    )
                )
            for _ in range(max(0, item.clicks)):
                session.add(
                    InteractionLog(
                        template_id=template_id,
                        customer_id=cust_id,
                        action_id=item.action_id,
                        event_type="CLICK",
                        timestamp_utc=ts,
                    )
                )

    session.commit()
    return _build_template_response(session, tpl)


@app.put("/api/templates/{template_id}", response_model=TemplateResponse)
def update_template(
    template_id: str,
    payload: TemplateUpdateRequest,
    session: Session = Depends(get_session),
) -> TemplateResponse:
    tpl = _require_template(session, template_id)
    data = payload.model_dump(exclude_unset=True)
    if "propensity_config" in data:
        cfg = data.pop("propensity_config")
        tpl.propensity_config_json = json.dumps(cfg or {})
    for k, v in data.items():
        setattr(tpl, k, v)
    session.add(tpl)
    session.commit()
    session.refresh(tpl)
    return _build_template_response(session, tpl)


@app.delete("/api/templates/{template_id}")
def delete_template(
    template_id: str, session: Session = Depends(get_session)
) -> dict[str, str]:
    tpl = _require_template(session, template_id)
    if tpl.is_system_default:
        raise HTTPException(
            status_code=400, detail="Cannot delete the system default Generic Starter Template."
        )
    session.exec(delete(PolicyGate).where(PolicyGate.template_id == template_id))
    session.exec(delete(TaxonomyIssue).where(TaxonomyIssue.template_id == template_id))
    session.exec(delete(TaxonomyGroup).where(TaxonomyGroup.template_id == template_id))
    session.exec(delete(Action).where(Action.template_id == template_id))
    session.exec(delete(Customer).where(Customer.template_id == template_id))
    session.exec(delete(InteractionLog).where(InteractionLog.template_id == template_id))
    session.exec(delete(DecisionRun).where(DecisionRun.template_id == template_id))
    session.delete(tpl)
    session.commit()
    return {"status": "deleted", "template_id": template_id}


# =============================================================================
# TAXONOMY: ISSUES & GROUPS
# =============================================================================


@app.get("/api/templates/{template_id}/issues", response_model=list[TaxonomyIssueResponse])
def list_issues(
    template_id: str, session: Session = Depends(get_session)
) -> list[TaxonomyIssueResponse]:
    _require_template(session, template_id)
    issues = session.exec(
        select(TaxonomyIssue)
        .where(TaxonomyIssue.template_id == template_id)
        .order_by(TaxonomyIssue.issue_id)
    ).all()
    groups = session.exec(
        select(TaxonomyGroup).where(TaxonomyGroup.template_id == template_id)
    ).all()
    actions = session.exec(
        select(Action).where(Action.template_id == template_id)
    ).all()
    return [
        TaxonomyIssueResponse(
            issue_id=iss.issue_id,
            name=iss.name,
            description=iss.description,
            issue_lever=iss.issue_lever,
            is_active=iss.is_active,
            group_count=sum(1 for g in groups if g.issue_id == iss.issue_id),
            action_count=sum(1 for a in actions if a.issue_id == iss.issue_id),
        )
        for iss in issues
    ]


@app.post("/api/templates/{template_id}/issues", response_model=TaxonomyIssueResponse)
def create_issue(
    template_id: str,
    payload: TaxonomyIssueCreateRequest,
    session: Session = Depends(get_session),
) -> TaxonomyIssueResponse:
    _require_template(session, template_id)
    issue_id = (payload.issue_id or "").strip() or _slugify_id("ISS", payload.name)
    existing = session.exec(
        select(TaxonomyIssue).where(
            TaxonomyIssue.template_id == template_id,
            TaxonomyIssue.issue_id == issue_id,
        )
    ).first()
    if existing is not None:
        raise HTTPException(
            status_code=409, detail=f"Issue '{issue_id}' already exists in this template."
        )
    issue = TaxonomyIssue(
        template_id=template_id,
        issue_id=issue_id,
        name=payload.name.strip() or issue_id,
        description=payload.description.strip(),
        issue_lever=round(float(payload.issue_lever), 2),
        is_active=payload.is_active,
    )
    session.add(issue)
    session.commit()
    session.refresh(issue)
    return TaxonomyIssueResponse(
        issue_id=issue.issue_id,
        name=issue.name,
        description=issue.description,
        issue_lever=issue.issue_lever,
        is_active=issue.is_active,
        group_count=0,
        action_count=0,
    )


@app.put(
    "/api/templates/{template_id}/issues/{issue_id}",
    response_model=TaxonomyIssueResponse,
)
def update_issue(
    template_id: str,
    issue_id: str,
    payload: TaxonomyIssueUpdateRequest,
    session: Session = Depends(get_session),
) -> TaxonomyIssueResponse:
    _require_template(session, template_id)
    issue = session.exec(
        select(TaxonomyIssue).where(
            TaxonomyIssue.template_id == template_id,
            TaxonomyIssue.issue_id == issue_id,
        )
    ).first()
    if issue is None:
        raise HTTPException(status_code=404, detail=f"Issue '{issue_id}' not found.")

    data = payload.model_dump(exclude_unset=True)
    if "issue_lever" in data and data["issue_lever"] is not None:
        data["issue_lever"] = round(float(data["issue_lever"]), 2)
    for k, v in data.items():
        setattr(issue, k, v)
    session.add(issue)
    session.commit()
    session.refresh(issue)

    groups = session.exec(
        select(TaxonomyGroup).where(
            TaxonomyGroup.template_id == template_id,
            TaxonomyGroup.issue_id == issue_id,
        )
    ).all()
    actions = session.exec(
        select(Action).where(
            Action.template_id == template_id,
            Action.issue_id == issue_id,
        )
    ).all()
    return TaxonomyIssueResponse(
        issue_id=issue.issue_id,
        name=issue.name,
        description=issue.description,
        issue_lever=issue.issue_lever,
        is_active=issue.is_active,
        group_count=len(groups),
        action_count=len(actions),
    )


@app.delete("/api/templates/{template_id}/issues/{issue_id}")
def delete_issue(
    template_id: str,
    issue_id: str,
    session: Session = Depends(get_session),
) -> dict[str, str]:
    _require_template(session, template_id)
    issue = session.exec(
        select(TaxonomyIssue).where(
            TaxonomyIssue.template_id == template_id,
            TaxonomyIssue.issue_id == issue_id,
        )
    ).first()
    if issue is None:
        raise HTTPException(status_code=404, detail=f"Issue '{issue_id}' not found.")

    # Unlink affected actions and delete child groups
    affected_actions = session.exec(
        select(Action).where(
            Action.template_id == template_id, Action.issue_id == issue_id
        )
    ).all()
    for act in affected_actions:
        act.issue_id = None
        act.group_id = None
        session.add(act)

    session.exec(
        delete(TaxonomyGroup).where(
            TaxonomyGroup.template_id == template_id,
            TaxonomyGroup.issue_id == issue_id,
        )
    )
    session.delete(issue)
    session.commit()
    return {"status": "deleted", "issue_id": issue_id}


@app.get("/api/templates/{template_id}/groups", response_model=list[TaxonomyGroupResponse])
def list_groups(
    template_id: str,
    issue_id: Optional[str] = None,
    session: Session = Depends(get_session),
) -> list[TaxonomyGroupResponse]:
    _require_template(session, template_id)
    stmt = select(TaxonomyGroup).where(TaxonomyGroup.template_id == template_id)
    if issue_id:
        stmt = stmt.where(TaxonomyGroup.issue_id == issue_id)
    groups = session.exec(stmt.order_by(TaxonomyGroup.group_id)).all()
    actions = session.exec(
        select(Action).where(Action.template_id == template_id)
    ).all()
    return [
        TaxonomyGroupResponse(
            group_id=g.group_id,
            issue_id=g.issue_id,
            name=g.name,
            description=g.description,
            group_lever=g.group_lever,
            is_active=g.is_active,
            action_count=sum(1 for a in actions if a.group_id == g.group_id),
        )
        for g in groups
    ]


@app.post("/api/templates/{template_id}/groups", response_model=TaxonomyGroupResponse)
def create_group(
    template_id: str,
    payload: TaxonomyGroupCreateRequest,
    session: Session = Depends(get_session),
) -> TaxonomyGroupResponse:
    _require_template(session, template_id)
    parent_issue = session.exec(
        select(TaxonomyIssue).where(
            TaxonomyIssue.template_id == template_id,
            TaxonomyIssue.issue_id == payload.issue_id,
        )
    ).first()
    if parent_issue is None:
        raise HTTPException(
            status_code=404, detail=f"Parent Issue '{payload.issue_id}' not found."
        )

    group_id = (payload.group_id or "").strip() or _slugify_id("GRP", payload.name)
    existing = session.exec(
        select(TaxonomyGroup).where(
            TaxonomyGroup.template_id == template_id,
            TaxonomyGroup.group_id == group_id,
        )
    ).first()
    if existing is not None:
        raise HTTPException(
            status_code=409, detail=f"Group '{group_id}' already exists in this template."
        )

    group = TaxonomyGroup(
        template_id=template_id,
        group_id=group_id,
        issue_id=payload.issue_id,
        name=payload.name.strip() or group_id,
        description=payload.description.strip(),
        group_lever=round(float(payload.group_lever), 2),
        is_active=payload.is_active,
    )
    session.add(group)
    session.commit()
    session.refresh(group)
    return TaxonomyGroupResponse(
        group_id=group.group_id,
        issue_id=group.issue_id,
        name=group.name,
        description=group.description,
        group_lever=group.group_lever,
        is_active=group.is_active,
        action_count=0,
    )


@app.put(
    "/api/templates/{template_id}/groups/{group_id}",
    response_model=TaxonomyGroupResponse,
)
def update_group(
    template_id: str,
    group_id: str,
    payload: TaxonomyGroupUpdateRequest,
    session: Session = Depends(get_session),
) -> TaxonomyGroupResponse:
    _require_template(session, template_id)
    group = session.exec(
        select(TaxonomyGroup).where(
            TaxonomyGroup.template_id == template_id,
            TaxonomyGroup.group_id == group_id,
        )
    ).first()
    if group is None:
        raise HTTPException(status_code=404, detail=f"Group '{group_id}' not found.")

    data = payload.model_dump(exclude_unset=True)
    if "group_lever" in data and data["group_lever"] is not None:
        data["group_lever"] = round(float(data["group_lever"]), 2)
    for k, v in data.items():
        setattr(group, k, v)
    session.add(group)
    session.commit()
    session.refresh(group)

    actions = session.exec(
        select(Action).where(
            Action.template_id == template_id, Action.group_id == group_id
        )
    ).all()
    return TaxonomyGroupResponse(
        group_id=group.group_id,
        issue_id=group.issue_id,
        name=group.name,
        description=group.description,
        group_lever=group.group_lever,
        is_active=group.is_active,
        action_count=len(actions),
    )


@app.delete("/api/templates/{template_id}/groups/{group_id}")
def delete_group(
    template_id: str,
    group_id: str,
    session: Session = Depends(get_session),
) -> dict[str, str]:
    _require_template(session, template_id)
    group = session.exec(
        select(TaxonomyGroup).where(
            TaxonomyGroup.template_id == template_id,
            TaxonomyGroup.group_id == group_id,
        )
    ).first()
    if group is None:
        raise HTTPException(status_code=404, detail=f"Group '{group_id}' not found.")

    affected_actions = session.exec(
        select(Action).where(
            Action.template_id == template_id, Action.group_id == group_id
        )
    ).all()
    for act in affected_actions:
        act.group_id = None
        session.add(act)

    session.delete(group)
    session.commit()
    return {"status": "deleted", "group_id": group_id}


# =============================================================================
# POLICY GATES
# =============================================================================


@app.get("/api/templates/{template_id}/gates", response_model=list[PolicyGateResponse])
def list_gates(
    template_id: str, session: Session = Depends(get_session)
) -> list[PolicyGateResponse]:
    _require_template(session, template_id)
    gates = session.exec(
        select(PolicyGate)
        .where(PolicyGate.template_id == template_id)
        .order_by(PolicyGate.order_index)
    ).all()
    return [
        PolicyGateResponse(
            gate_id=g.gate_id,
            label=g.label,
            description=g.description,
            enabled=g.enabled,
            order_index=g.order_index,
            is_default=g.is_default,
        )
        for g in gates
    ]


@app.post("/api/templates/{template_id}/gates", response_model=PolicyGateResponse)
def create_gate(
    template_id: str,
    payload: PolicyGateCreateRequest,
    session: Session = Depends(get_session),
) -> PolicyGateResponse:
    _require_template(session, template_id)
    existing = list(
        session.exec(
            select(PolicyGate).where(PolicyGate.template_id == template_id)
        ).all()
    )
    gate_id = (payload.gate_id or "").strip() or _slugify_gate_id(payload.label)
    if any(g.gate_id == gate_id for g in existing):
        raise HTTPException(
            status_code=409, detail=f"Gate '{gate_id}' already exists in this template."
        )
    next_order = max((g.order_index for g in existing), default=-1) + 1
    gate = PolicyGate(
        template_id=template_id,
        gate_id=gate_id,
        label=payload.label.strip() or gate_id,
        description=payload.description.strip(),
        enabled=payload.enabled,
        order_index=next_order,
        is_default=False,
    )
    session.add(gate)
    session.commit()
    session.refresh(gate)
    return PolicyGateResponse(
        gate_id=gate.gate_id,
        label=gate.label,
        description=gate.description,
        enabled=gate.enabled,
        order_index=gate.order_index,
        is_default=gate.is_default,
    )


@app.put("/api/templates/{template_id}/gates/reorder", response_model=list[PolicyGateResponse])
def reorder_gates(
    template_id: str,
    payload: PolicyGateReorderRequest,
    session: Session = Depends(get_session),
) -> list[PolicyGateResponse]:
    _require_template(session, template_id)
    gates = list(
        session.exec(
            select(PolicyGate).where(PolicyGate.template_id == template_id)
        ).all()
    )
    by_id = {g.gate_id: g for g in gates}
    order_pos = 0
    for gid in payload.gate_ids:
        if gid in by_id:
            by_id[gid].order_index = order_pos
            session.add(by_id[gid])
            order_pos += 1
    for g in gates:
        if g.gate_id not in payload.gate_ids:
            g.order_index = order_pos
            session.add(g)
            order_pos += 1
    session.commit()
    return list_gates(template_id, session)


@app.put("/api/templates/{template_id}/gates/{gate_id}", response_model=PolicyGateResponse)
def update_gate(
    template_id: str,
    gate_id: str,
    payload: PolicyGateUpdateRequest,
    session: Session = Depends(get_session),
) -> PolicyGateResponse:
    _require_template(session, template_id)
    gate = session.exec(
        select(PolicyGate).where(
            PolicyGate.template_id == template_id, PolicyGate.gate_id == gate_id
        )
    ).first()
    if gate is None:
        raise HTTPException(status_code=404, detail=f"Gate '{gate_id}' not found.")

    data = payload.model_dump(exclude_unset=True)
    for k, v in data.items():
        setattr(gate, k, v)
    session.add(gate)
    session.commit()
    session.refresh(gate)
    return PolicyGateResponse(
        gate_id=gate.gate_id,
        label=gate.label,
        description=gate.description,
        enabled=gate.enabled,
        order_index=gate.order_index,
        is_default=gate.is_default,
    )


@app.delete("/api/templates/{template_id}/gates/{gate_id}")
def delete_gate(
    template_id: str,
    gate_id: str,
    session: Session = Depends(get_session),
) -> dict[str, str]:
    _require_template(session, template_id)
    gate = session.exec(
        select(PolicyGate).where(
            PolicyGate.template_id == template_id, PolicyGate.gate_id == gate_id
        )
    ).first()
    if gate is None:
        raise HTTPException(status_code=404, detail=f"Gate '{gate_id}' not found.")
    session.delete(gate)
    session.commit()
    return {"status": "deleted", "gate_id": gate_id}


# =============================================================================
# ACTIONS & RULES
# =============================================================================


@app.get("/api/templates/{template_id}/actions", response_model=list[ActionResponse])
def list_actions(
    template_id: str, session: Session = Depends(get_session)
) -> list[ActionResponse]:
    _require_template(session, template_id)
    issues_by_id, groups_by_id = _load_taxonomy_maps(session, template_id)
    actions = session.exec(
        select(Action)
        .where(Action.template_id == template_id)
        .order_by(Action.action_id)
    ).all()
    return [_action_to_response(a, issues_by_id, groups_by_id) for a in actions]


@app.post("/api/templates/{template_id}/actions", response_model=ActionResponse)
def create_action(
    template_id: str,
    payload: ActionCreateRequest,
    session: Session = Depends(get_session),
) -> ActionResponse:
    _require_template(session, template_id)
    action_id = payload.action_id.strip()
    existing = session.exec(
        select(Action).where(
            Action.template_id == template_id, Action.action_id == action_id
        )
    ).first()
    if existing is not None:
        raise HTTPException(
            status_code=409, detail=f"Action '{action_id}' already exists in this template."
        )
    action = Action(
        template_id=template_id,
        action_id=action_id,
        title=payload.title.strip(),
        category=payload.category.strip() or "General",
        is_active=payload.is_active,
        rules_json=json.dumps(payload.rules),
        issue_id=payload.issue_id,
        group_id=payload.group_id,
        business_value=round(float(payload.business_value), 2),
        action_lever=round(float(payload.action_lever), 2),
        treatments_json=json.dumps([t.model_dump() for t in payload.treatments]),
    )
    session.add(action)
    session.commit()
    session.refresh(action)
    issues_by_id, groups_by_id = _load_taxonomy_maps(session, template_id)
    return _action_to_response(action, issues_by_id, groups_by_id)


@app.put("/api/templates/{template_id}/actions/{action_id}", response_model=ActionResponse)
def update_action(
    template_id: str,
    action_id: str,
    payload: ActionUpdateRequest,
    session: Session = Depends(get_session),
) -> ActionResponse:
    _require_template(session, template_id)
    action = session.exec(
        select(Action).where(
            Action.template_id == template_id, Action.action_id == action_id
        )
    ).first()
    if action is None:
        raise HTTPException(status_code=404, detail=f"Action '{action_id}' not found.")

    data = payload.model_dump(exclude_unset=True)
    if "rules" in data:
        action.rules_json = json.dumps(data.pop("rules") or {})
    if "treatments" in data:
        trts = data.pop("treatments")
        action.treatments_json = json.dumps(trts or [])
    if "business_value" in data and data["business_value"] is not None:
        data["business_value"] = round(float(data["business_value"]), 2)
    if "action_lever" in data and data["action_lever"] is not None:
        data["action_lever"] = round(float(data["action_lever"]), 2)
    for k, v in data.items():
        setattr(action, k, v)
    session.add(action)
    session.commit()
    session.refresh(action)
    issues_by_id, groups_by_id = _load_taxonomy_maps(session, template_id)
    return _action_to_response(action, issues_by_id, groups_by_id)


@app.delete("/api/templates/{template_id}/actions/{action_id}")
def delete_action(
    template_id: str,
    action_id: str,
    session: Session = Depends(get_session),
) -> dict[str, str]:
    _require_template(session, template_id)
    action = session.exec(
        select(Action).where(
            Action.template_id == template_id, Action.action_id == action_id
        )
    ).first()
    if action is None:
        raise HTTPException(status_code=404, detail=f"Action '{action_id}' not found.")
    session.delete(action)
    session.commit()
    return {"status": "deleted", "action_id": action_id}


# =============================================================================
# CUSTOMERS / ENTITIES & TELEMETRY
# =============================================================================


@app.get("/api/templates/{template_id}/customers", response_model=list[CustomerListItem])
def list_customers(
    template_id: str, session: Session = Depends(get_session)
) -> list[CustomerListItem]:
    _require_template(session, template_id)
    customers = session.exec(
        select(Customer)
        .where(Customer.template_id == template_id)
        .order_by(Customer.customer_id)
    ).all()
    return [
        CustomerListItem(
            customer_id=c.customer_id,
            full_name=c.full_name,
            profile=json.loads(c.profile_json or "{}"),
        )
        for c in customers
    ]


@app.get(
    "/api/templates/{template_id}/customers/{customer_id}",
    response_model=CustomerHydratedResponse,
)
def get_customer_hydrated(
    template_id: str,
    customer_id: str,
    session: Session = Depends(get_session),
) -> CustomerHydratedResponse:
    _require_template(session, template_id)
    customer = session.exec(
        select(Customer).where(
            Customer.template_id == template_id, Customer.customer_id == customer_id
        )
    ).first()
    if customer is None:
        raise HTTPException(status_code=404, detail=f"Entity '{customer_id}' not found.")

    actions = list(
        session.exec(
            select(Action)
            .where(Action.template_id == template_id, Action.is_active == True)  # noqa: E712
            .order_by(Action.action_id)
        ).all()
    )
    logs = list(
        session.exec(
            select(InteractionLog).where(
                InteractionLog.template_id == template_id,
                InteractionLog.customer_id == customer_id,
            )
        ).all()
    )

    profile, telemetry, hydrated_snapshot = build_hydrated_customer_snapshot(
        customer=customer,
        actions=actions,
        logs=logs,
    )
    return CustomerHydratedResponse(
        template_id=template_id,
        customer_id=customer.customer_id,
        full_name=customer.full_name,
        profile=profile,
        interaction_summary_30d=telemetry,
        hydrated_snapshot=hydrated_snapshot,
    )


@app.post("/api/templates/{template_id}/customers", response_model=CustomerListItem)
def create_customer(
    template_id: str,
    payload: CustomerCreateRequest,
    session: Session = Depends(get_session),
) -> CustomerListItem:
    _require_template(session, template_id)
    cid = payload.customer_id.strip()
    existing = session.exec(
        select(Customer).where(
            Customer.template_id == template_id, Customer.customer_id == cid
        )
    ).first()
    if existing is not None:
        raise HTTPException(
            status_code=409, detail=f"Entity '{cid}' already exists in this template."
        )
    cust = Customer(
        template_id=template_id,
        customer_id=cid,
        full_name=payload.full_name.strip(),
        profile_json=json.dumps(payload.profile),
    )
    session.add(cust)
    session.commit()
    session.refresh(cust)
    return CustomerListItem(
        customer_id=cust.customer_id,
        full_name=cust.full_name,
        profile=json.loads(cust.profile_json),
    )


@app.put(
    "/api/templates/{template_id}/customers/{customer_id}",
    response_model=CustomerListItem,
)
def update_customer(
    template_id: str,
    customer_id: str,
    payload: CustomerUpdateRequest,
    session: Session = Depends(get_session),
) -> CustomerListItem:
    _require_template(session, template_id)
    cust = session.exec(
        select(Customer).where(
            Customer.template_id == template_id, Customer.customer_id == customer_id
        )
    ).first()
    if cust is None:
        raise HTTPException(status_code=404, detail=f"Entity '{customer_id}' not found.")

    if payload.full_name is not None:
        cust.full_name = payload.full_name.strip()
    if payload.profile is not None:
        cust.profile_json = json.dumps(payload.profile)
    session.add(cust)
    session.commit()
    session.refresh(cust)
    return CustomerListItem(
        customer_id=cust.customer_id,
        full_name=cust.full_name,
        profile=json.loads(cust.profile_json),
    )


@app.delete("/api/templates/{template_id}/customers/{customer_id}")
def delete_customer(
    template_id: str,
    customer_id: str,
    session: Session = Depends(get_session),
) -> dict[str, str]:
    _require_template(session, template_id)
    cust = session.exec(
        select(Customer).where(
            Customer.template_id == template_id, Customer.customer_id == customer_id
        )
    ).first()
    if cust is None:
        raise HTTPException(status_code=404, detail=f"Entity '{customer_id}' not found.")
    session.exec(
        delete(InteractionLog).where(
            InteractionLog.template_id == template_id,
            InteractionLog.customer_id == customer_id,
        )
    )
    session.delete(cust)
    session.commit()
    return {"status": "deleted", "customer_id": customer_id}


@app.post(
    "/api/templates/{template_id}/customers/{customer_id}/interactions",
    response_model=CustomerHydratedResponse,
)
def seed_customer_interactions(
    template_id: str,
    customer_id: str,
    payload: InteractionSeedRequest,
    session: Session = Depends(get_session),
) -> CustomerHydratedResponse:
    _require_template(session, template_id)
    now = datetime.now(timezone.utc)
    ts = now - timedelta(days=max(0, payload.days_ago))
    for _ in range(max(0, payload.impressions)):
        session.add(
            InteractionLog(
                template_id=template_id,
                customer_id=customer_id,
                action_id=payload.action_id,
                event_type="IMPRESSION",
                timestamp_utc=ts,
            )
        )
    for _ in range(max(0, payload.clicks)):
        session.add(
            InteractionLog(
                template_id=template_id,
                customer_id=customer_id,
                action_id=payload.action_id,
                event_type="CLICK",
                timestamp_utc=ts,
            )
        )
    session.commit()
    return get_customer_hydrated(template_id, customer_id, session)


@app.delete(
    "/api/templates/{template_id}/customers/{customer_id}/interactions",
    response_model=CustomerHydratedResponse,
)
def clear_customer_interactions(
    template_id: str,
    customer_id: str,
    session: Session = Depends(get_session),
) -> CustomerHydratedResponse:
    _require_template(session, template_id)
    session.exec(
        delete(InteractionLog).where(
            InteractionLog.template_id == template_id,
            InteractionLog.customer_id == customer_id,
        )
    )
    session.commit()
    return get_customer_hydrated(template_id, customer_id, session)


# =============================================================================
# DECISION EVALUATION (SSE) & HISTORY
# =============================================================================


@app.post("/api/templates/{template_id}/decisions/evaluate")
async def evaluate_decision(
    template_id: str, payload: EvaluateRequest
) -> EventSourceResponse:
    with Session(engine) as check_session:
        _require_template(check_session, template_id)
        customer = check_session.exec(
            select(Customer).where(
                Customer.template_id == template_id,
                Customer.customer_id == payload.customer_id,
            )
        ).first()
        if customer is None:
            raise HTTPException(
                status_code=404, detail=f"Entity '{payload.customer_id}' not found."
            )
        enabled_gates = list(
            check_session.exec(
                select(PolicyGate).where(
                    PolicyGate.template_id == template_id, PolicyGate.enabled == True  # noqa: E712
                )
            ).all()
        )
        if not enabled_gates:
            raise HTTPException(
                status_code=400,
                detail="No Policy Gates are enabled for this template. Enable at least one gate on the Policy Gates page.",
            )

    event_queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

    async def runner() -> None:
        try:
            with Session(engine) as run_session:
                tpl = run_session.get(Template, template_id)
                assert tpl is not None
                cust = run_session.exec(
                    select(Customer).where(
                        Customer.template_id == template_id,
                        Customer.customer_id == payload.customer_id,
                    )
                ).first()
                assert cust is not None
                gates = list(
                    run_session.exec(
                        select(PolicyGate)
                        .where(
                            PolicyGate.template_id == template_id,
                            PolicyGate.enabled == True,  # noqa: E712
                        )
                        .order_by(PolicyGate.order_index)
                    ).all()
                )
                actions = list(
                    run_session.exec(
                        select(Action)
                        .where(
                            Action.template_id == template_id,
                            Action.is_active == True,  # noqa: E712
                        )
                        .order_by(Action.action_id)
                    ).all()
                )
                logs = list(
                    run_session.exec(
                        select(InteractionLog).where(
                            InteractionLog.template_id == template_id,
                            InteractionLog.customer_id == payload.customer_id,
                        )
                    ).all()
                )
                issues_by_id, groups_by_id = _load_taxonomy_maps(run_session, template_id)
                prop_mode: PropensityMode = (
                    tpl.propensity_mode  # type: ignore[assignment]
                    if tpl.propensity_mode
                    in ("LLM_RUBRIC", "TELEMETRY_BAYESIAN_LLM", "EXTERNAL_ML_WEBHOOK")
                    else "LLM_RUBRIC"
                )
                effective_top_k = payload.top_k if payload.top_k is not None else tpl.default_top_k

                await run_decision_harness(
                    template_id=template_id,
                    customer=cust,
                    enabled_gates=gates,
                    actions=actions,
                    logs=logs,
                    execution_mode=payload.execution_mode,
                    domain_glossary=tpl.domain_glossary,
                    session=run_session,
                    event_queue=event_queue,
                    use_llm_orchestrator=True,
                    requested_channel=payload.channel,
                    propensity_mode=prop_mode,
                    propensity_config=_parse_propensity_config(tpl),
                    top_k=effective_top_k,
                    issues_by_id=issues_by_id,
                    groups_by_id=groups_by_id,
                )
        except Exception as exc:
            logger.exception("Decision funnel evaluation failed: %s", exc)
            await event_queue.put(
                {"event": "error", "data": {"message": format_user_friendly_error(exc)}}
            )
        finally:
            await event_queue.put(None)

    async def event_generator() -> AsyncGenerator[dict[str, str], None]:
        task = asyncio.create_task(runner())
        try:
            while True:
                item = await event_queue.get()
                if item is None:
                    break
                yield {
                    "event": item["event"],
                    "data": json.dumps(item["data"]),
                }
        finally:
            if not task.done():
                task.cancel()

    return EventSourceResponse(event_generator())


@app.get(
    "/api/templates/{template_id}/decisions/history/{customer_id}",
    response_model=list[DecisionHistoryItem],
)
def get_decision_history(
    template_id: str,
    customer_id: str,
    session: Session = Depends(get_session),
) -> list[DecisionHistoryItem]:
    _require_template(session, template_id)
    runs = session.exec(
        select(DecisionRun)
        .where(
            DecisionRun.template_id == template_id,
            DecisionRun.customer_id == customer_id,
        )
        .order_by(DecisionRun.created_at_utc.desc())  # type: ignore[union-attr]
    ).all()
    return [
        DecisionHistoryItem(
            decision_run_id=r.decision_run_id,
            template_id=r.template_id,
            customer_id=r.customer_id,
            execution_mode=r.execution_mode,  # type: ignore[arg-type]
            created_at_utc=r.created_at_utc,
            ledger=DecisionLedger.model_validate_json(r.ledger_json),
        )
        for r in runs
    ]
