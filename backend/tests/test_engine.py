import asyncio
import json
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine, select

from app.db import seed_db
from app.main import app, format_user_friendly_error
from app.models import (
    Action,
    Customer,
    InteractionLog,
    PolicyGate,
    TaxonomyGroup,
    TaxonomyIssue,
)
from app.schemas import AtomicClause, SubAgentLLMResponse
from app.services.harness import resolve_treatment_for_channel, run_decision_harness
from app.services.propensity import (
    BayesianDeltaActionLLMOutput,
    RubricActionLLMOutput,
    RubricCriterionScoreLLM,
    compute_bayesian_beta_prior,
    evaluate_propensity_batch,
)
from app.services.subagents import (
    _apply_fail_closed_guard,
    evaluate_action_gate,
    is_vacuous_rule,
    should_use_thinking_budget_zero,
)
from app.services.telemetry import (
    build_hydrated_customer_snapshot,
    compute_interaction_summary_30d,
)


@pytest.fixture()
def mem_session() -> Session:
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        seed_db(session)
        yield session


async def _deterministic_rubric_caller(
    actions: list[Action],
    _hydrated: dict[str, Any],
    criteria: list[dict[str, Any]],
    _glossary: str,
) -> dict[str, RubricActionLLMOutput]:
    out: dict[str, RubricActionLLMOutput] = {}
    for a in actions:
        out[a.action_id] = RubricActionLLMOutput(
            action_id=a.action_id,
            criteria_scores=[
                RubricCriterionScoreLLM(
                    key=str(c["key"]),
                    score=float(c["max_weight"]) * 0.6,
                    detail="Deterministic test rubric score.",
                )
                for c in criteria
            ],
            rationale="Deterministic test rubric rationale.",
        )
    return out


# =============================================================================
# PHASE 1 INVARIANT TESTS
# =============================================================================


def test_deterministic_telemetry_rollup_and_cold_start(mem_session: Session) -> None:
    now = datetime(2026, 12, 13, 12, 0, 0, tzinfo=timezone.utc)
    actions = list(
        mem_session.exec(select(Action).where(Action.template_id == "tpl_generic")).all()
    )
    action_ids = [a.action_id for a in actions]

    logs = [
        InteractionLog(
            template_id="tpl_generic",
            customer_id="ENT_001",
            action_id="ACT_PROMO_BUNDLE",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=3),
        ),
        InteractionLog(
            template_id="tpl_generic",
            customer_id="ENT_001",
            action_id="ACT_PROMO_BUNDLE",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=10),
        ),
        InteractionLog(
            template_id="tpl_generic",
            customer_id="ENT_001",
            action_id="ACT_PROMO_BUNDLE",
            event_type="CLICK",
            timestamp_utc=now - timedelta(days=3),
        ),
        # >30d stale log excluded
        InteractionLog(
            template_id="tpl_generic",
            customer_id="ENT_001",
            action_id="ACT_PROMO_BUNDLE",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=45),
        ),
    ]

    summary = compute_interaction_summary_30d("ENT_001", action_ids, logs, now_utc=now)
    assert summary["ACT_PROMO_BUNDLE"].impressions_30d == 2
    assert summary["ACT_PROMO_BUNDLE"].clicks_30d == 1
    assert summary["ACT_PROMO_BUNDLE"].days_since_last_impression == 3

    # Zero cold-start defaults
    assert summary["ACT_ONBOARD_GUIDE"].impressions_30d == 0
    assert summary["ACT_ONBOARD_GUIDE"].clicks_30d == 0
    assert summary["ACT_ONBOARD_GUIDE"].days_since_last_impression is None


def test_vacuous_rule_auto_pass_skips_llm(mem_session: Session) -> None:
    assert is_vacuous_rule("")
    assert is_vacuous_rule("N/A")
    assert is_vacuous_rule("None")
    assert not is_vacuous_rule("Entity must be Active.")

    action = mem_session.exec(
        select(Action).where(
            Action.template_id == "tpl_generic",
            Action.action_id == "ACT_ONBOARD_GUIDE",
        )
    ).first()
    gate = mem_session.exec(
        select(PolicyGate).where(
            PolicyGate.template_id == "tpl_generic",
            PolicyGate.gate_id == "Suitability",
        )
    ).first()
    assert action is not None and gate is not None

    async def should_not_be_called(*_args: Any) -> SubAgentLLMResponse:
        raise AssertionError("LLM should not be called for vacuous rules")

    verdict = asyncio.run(
        evaluate_action_gate(
            gate=gate,
            action=action,
            hydrated_customer={"customer_id": "ENT_001"},
            llm_caller=should_not_be_called,
        )
    )
    assert verdict.status == "PASS"
    assert verdict.reason == "No constraint defined for this gate (auto-pass)."


def test_fail_closed_missing_data_guard(mem_session: Session) -> None:
    action = mem_session.exec(
        select(Action).where(
            Action.template_id == "tpl_generic",
            Action.action_id == "ACT_PRO_UPGRADE",
        )
    ).first()
    entity = mem_session.exec(
        select(Customer).where(
            Customer.template_id == "tpl_generic",
            Customer.customer_id == "ENT_003",
        )
    ).first()
    gate = mem_session.exec(
        select(PolicyGate).where(
            PolicyGate.template_id == "tpl_generic",
            PolicyGate.gate_id == "Eligibility",
        )
    ).first()
    assert action is not None and entity is not None and gate is not None

    _, _, snapshot = build_hydrated_customer_snapshot(entity, [action], [])
    assert snapshot["tenure_months"] is None

    async def mock_llm(*_args: Any) -> SubAgentLLMResponse:
        return SubAgentLLMResponse(
            status="PASS",  # intentionally wrong; guard must coerce to MISSING_DATA
            atomic_clauses=[
                AtomicClause(
                    clause_text="tenure_months >= 6",
                    result="UNKNOWN",
                    cited_field="tenure_months",
                    cited_value="null",
                )
            ],
            reason="tenure_months is null.",
        )

    verdict = asyncio.run(
        evaluate_action_gate(
            gate=gate,
            action=action,
            hydrated_customer=snapshot,
            llm_caller=mock_llm,
        )
    )
    assert verdict.status == "MISSING_DATA"


def test_dynamic_custom_n_gate_harness_and_pruning(mem_session: Session) -> None:
    """Verify dynamic custom gates (including disabling a default gate and adding a custom gate)."""
    custom_gates = [
        PolicyGate(
            template_id="tpl_custom",
            gate_id="Eligibility",
            label="Eligibility",
            description="Check tier",
            enabled=True,
            order_index=0,
        ),
        PolicyGate(
            template_id="tpl_custom",
            gate_id="Inventory_Check",
            label="Inventory Check",
            description="Check SKU stock",
            enabled=True,
            order_index=1,
        ),
        PolicyGate(
            template_id="tpl_custom",
            gate_id="Margin_Guardrail",
            label="Margin Guardrail",
            description="Protect gross margin",
            enabled=True,
            order_index=2,
        ),
    ]
    entity = Customer(
        template_id="tpl_custom",
        customer_id="SHOP_01",
        full_name="Sam Shopper",
        profile_json=json.dumps({"loyalty_tier": "Gold", "cart_usd": 120, "in_stock": False}),
    )
    actions = [
        Action(
            template_id="tpl_custom",
            action_id="OFFER_A",
            title="Free Express Shipping",
            category="Shipping",
            is_active=True,
            rules_json=json.dumps(
                {
                    "Eligibility": "loyalty_tier must be Gold",
                    "Inventory_Check": "N/A",
                    "Margin_Guardrail": "cart_usd >= 100",
                }
            ),
        ),
        Action(
            template_id="tpl_custom",
            action_id="OFFER_B",
            title="Bundle Add-On",
            category="Upsell",
            is_active=True,
            rules_json=json.dumps(
                {
                    "Eligibility": "loyalty_tier must be Gold",
                    "Inventory_Check": "in_stock must be true",
                    "Margin_Guardrail": "cart_usd >= 50",
                }
            ),
        ),
    ]

    async def mock_caller(
        gate: PolicyGate, action: Action, _rule: str, cust: dict[str, Any]
    ) -> SubAgentLLMResponse:
        if gate.gate_id == "Inventory_Check" and not cust.get("in_stock"):
            return SubAgentLLMResponse(
                status="FAIL",
                atomic_clauses=[
                    AtomicClause(
                        clause_text="in_stock == true",
                        result="FALSE",
                        cited_field="in_stock",
                        cited_value="False",
                    )
                ],
                reason="Out of stock.",
            )
        return SubAgentLLMResponse(
            status="PASS",
            atomic_clauses=[
                AtomicClause(
                    clause_text="Rule satisfied",
                    result="TRUE",
                    cited_field="loyalty_tier",
                    cited_value="Gold",
                )
            ],
            reason="Passed.",
        )

    ledger = asyncio.run(
        run_decision_harness(
            template_id="tpl_custom",
            customer=entity,
            enabled_gates=custom_gates,
            actions=actions,
            logs=[],
            execution_mode="SEQUENTIAL_PRUNING",
            subagent_caller=mock_caller,
            use_llm_orchestrator=False,
            llm_rubric_caller=_deterministic_rubric_caller,
        )
    )

    assert [g.gate_id for g in ledger.active_gates] == [
        "Eligibility",
        "Inventory_Check",
        "Margin_Guardrail",
    ]
    assert ledger.surviving_action_ids == ["OFFER_A"]
    assert ledger.rejected_action_ids == ["OFFER_B"]
    assert ledger.checks_executed == 5
    assert ledger.checks_skipped == 1

    offer_b = next(r for r in ledger.audit_records if r.action_id == "OFFER_B")
    assert offer_b.gates["Margin_Guardrail"].status == "SKIPPED"
    assert "Inventory Check" in offer_b.gates["Margin_Guardrail"].reason
    assert offer_b.propensity_score is None
    assert offer_b.arbitration is None


def test_multi_template_rest_api_crud() -> None:
    with TestClient(app) as client:
        # 1. System boots with Generic Starter Template first
        tpls = client.get("/api/templates")
        assert tpls.status_code == 200
        tpl_list = tpls.json()
        assert len(tpl_list) >= 1
        assert tpl_list[0]["template_id"] == "tpl_generic"
        assert tpl_list[0]["is_system_default"] is True

        # 2. Guided wizard creation of a brand-new custom template
        created = client.post(
            "/api/templates",
            json={
                "name": "E-Commerce Test Pack",
                "description": "Custom retail decisioning workspace",
                "domain_glossary": "LTV = lifetime_value_usd",
                "propensity_mode": "LLM_RUBRIC",
                "default_top_k": 2,
                "gates": [
                    {
                        "gate_id": "Eligibility",
                        "label": "Eligibility",
                        "description": "Tier & region",
                        "enabled": True,
                        "is_default": True,
                    },
                    {
                        "label": "Margin Guardrail",
                        "description": "Minimum order value",
                        "enabled": True,
                        "is_default": False,
                    },
                ],
                "actions": [
                    {
                        "action_id": "ACT_VIP_SHIP",
                        "title": "VIP Free Shipping",
                        "category": "Shipping",
                        "rules": {
                            "Eligibility": "tier must be VIP",
                            "Margin_Guardrail": "order_usd >= 50",
                        },
                    }
                ],
                "customers": [
                    {
                        "customer_id": "USER_01",
                        "full_name": "Taylor Shop",
                        "profile": {"tier": "VIP", "order_usd": 75},
                    }
                ],
            },
        )
        assert created.status_code == 200
        new_tid = created.json()["template_id"]
        assert created.json()["enabled_gate_count"] == 2
        assert created.json()["action_count"] == 1
        assert created.json()["customer_count"] == 1
        assert created.json()["default_top_k"] == 2

        # 3. Verify custom gate toggle & add
        gates = client.get(f"/api/templates/{new_tid}/gates").json()
        assert len(gates) == 2

        toggled = client.put(
            f"/api/templates/{new_tid}/gates/Margin_Guardrail",
            json={"enabled": False},
        )
        assert toggled.status_code == 200
        assert toggled.json()["enabled"] is False

        # 4. Clean up created test template
        deleted = client.delete(f"/api/templates/{new_tid}")
        assert deleted.status_code == 200


def test_user_friendly_error_translation() -> None:
    raw_429 = RuntimeError(
        "429 RESOURCE_EXHAUSTED. {'error': {'code': 429, 'message': 'Quota exceeded. Please retry in 21.146s.'}}"
    )
    msg_429 = format_user_friendly_error(raw_429)
    assert "22 seconds" in msg_429
    assert "RESOURCE_EXHAUSTED" not in msg_429
    assert "{" not in msg_429

    msg_503 = format_user_friendly_error(RuntimeError("503 UNAVAILABLE high demand"))
    assert "high demand" in msg_503.lower()
    assert "503" not in msg_503

    msg_auth = format_user_friendly_error(RuntimeError("401 API_KEY_INVALID"))
    assert "GEMINI_API_KEY" in msg_auth
    assert "401" not in msg_auth

    msg_generic = format_user_friendly_error(ValueError("internal traceback xyz"))
    assert "Something went wrong" in msg_generic
    assert "xyz" not in msg_generic


# =============================================================================
# PHASE 2: TAXONOMY, CHANNEL AVAILABILITY, PLUGGABLE PROPENSITY & ARBITRATION
# =============================================================================


def test_taxonomy_crud_and_hierarchical_lever_multiplication() -> None:
    with TestClient(app) as client:
        # Create isolated workspace
        created = client.post(
            "/api/templates",
            json={"name": "Taxonomy Lever Test", "description": "Test levers"},
        )
        assert created.status_code == 200
        tid = created.json()["template_id"]

        try:
            # Create Issue with lever 1.5
            iss = client.post(
                f"/api/templates/{tid}/issues",
                json={
                    "issue_id": "ISS_TEST",
                    "name": "Acquisition",
                    "issue_lever": 1.5,
                },
            )
            assert iss.status_code == 200
            assert iss.json()["issue_lever"] == 1.5

            # Create Group under Issue with lever 1.2
            grp = client.post(
                f"/api/templates/{tid}/groups",
                json={
                    "group_id": "GRP_TEST",
                    "issue_id": "ISS_TEST",
                    "name": "Cards",
                    "group_lever": 1.2,
                },
            )
            assert grp.status_code == 200
            assert grp.json()["group_lever"] == 1.2

            # Create Action linked to Issue & Group with action_lever 0.8
            act = client.post(
                f"/api/templates/{tid}/actions",
                json={
                    "action_id": "ACT_LEVER_TEST",
                    "title": "Test Card",
                    "issue_id": "ISS_TEST",
                    "group_id": "GRP_TEST",
                    "business_value": 200.0,
                    "action_lever": 0.8,
                    "treatments": [
                        {
                            "treatment_id": "TRT_1",
                            "channel": "WEB",
                            "headline": "Apply Today",
                            "cta_text": "Apply",
                            "enabled": True,
                        }
                    ],
                },
            )
            assert act.status_code == 200
            body = act.json()
            # 1.5 * 1.2 * 0.8 = 1.44
            assert body["issue_lever"] == 1.5
            assert body["group_lever"] == 1.2
            assert body["action_lever"] == 0.8
            assert body["effective_lever"] == pytest.approx(1.44, rel=1e-4)
            assert body["issue_name"] == "Acquisition"
            assert body["group_name"] == "Cards"

            # Update Group lever -> 2.0 and verify effective_lever updates to 1.5 * 2.0 * 0.8 = 2.4
            upd_grp = client.put(
                f"/api/templates/{tid}/groups/GRP_TEST",
                json={"group_lever": 2.0},
            )
            assert upd_grp.status_code == 200
            actions = client.get(f"/api/templates/{tid}/actions").json()
            assert actions[0]["effective_lever"] == pytest.approx(2.4, rel=1e-4)
        finally:
            client.delete(f"/api/templates/{tid}")


def test_channel_treatment_filtering_web_vs_sms_vs_all(mem_session: Session) -> None:
    """ACT_HOME_LOAN in tpl_banking has WEB/EMAIL/AGENT treatments but NO SMS treatment."""
    customer = mem_session.exec(
        select(Customer).where(
            Customer.template_id == "tpl_banking", Customer.customer_id == "CUST_101"
        )
    ).first()
    gates = list(
        mem_session.exec(
            select(PolicyGate)
            .where(PolicyGate.template_id == "tpl_banking", PolicyGate.enabled == True)  # noqa: E712
            .order_by(PolicyGate.order_index)
        ).all()
    )
    actions = list(
        mem_session.exec(
            select(Action).where(Action.template_id == "tpl_banking")
        ).all()
    )
    assert customer is not None

    async def always_pass(*_args: Any) -> SubAgentLLMResponse:
        return SubAgentLLMResponse(status="PASS", atomic_clauses=[], reason="Pass")

    # 1. SMS channel: ACT_HOME_LOAN & ACT_CC_PLATINUM have no SMS treatment -> Channel_Availability block
    ledger_sms = asyncio.run(
        run_decision_harness(
            template_id="tpl_banking",
            customer=customer,
            enabled_gates=gates,
            actions=actions,
            logs=[],
            execution_mode="SEQUENTIAL_PRUNING",
            subagent_caller=always_pass,
            use_llm_orchestrator=False,
            requested_channel="SMS",
            propensity_mode="LLM_RUBRIC",
            llm_rubric_caller=_deterministic_rubric_caller,
        )
    )
    home_sms = next(r for r in ledger_sms.audit_records if r.action_id == "ACT_HOME_LOAN")
    assert home_sms.survived_funnel is False
    assert home_sms.primary_blocking_gate == "Channel_Availability"
    assert home_sms.propensity_score is None
    assert all(v.status == "SKIPPED" for v in home_sms.gates.values())

    # ACT_WEALTH_FD has an SMS treatment -> survives and resolves SMS treatment
    fd_sms = next(r for r in ledger_sms.audit_records if r.action_id == "ACT_WEALTH_FD")
    assert fd_sms.survived_funnel is True
    assert fd_sms.arbitration is not None
    assert fd_sms.arbitration.selected_treatment is not None
    assert fd_sms.arbitration.selected_treatment.channel == "SMS"

    # 2. WEB channel: ACT_HOME_LOAN has a WEB treatment -> survives
    ledger_web = asyncio.run(
        run_decision_harness(
            template_id="tpl_banking",
            customer=customer,
            enabled_gates=gates,
            actions=actions,
            logs=[],
            execution_mode="SEQUENTIAL_PRUNING",
            subagent_caller=always_pass,
            use_llm_orchestrator=False,
            requested_channel="WEB",
            propensity_mode="LLM_RUBRIC",
            llm_rubric_caller=_deterministic_rubric_caller,
        )
    )
    home_web = next(r for r in ledger_web.audit_records if r.action_id == "ACT_HOME_LOAN")
    assert home_web.survived_funnel is True
    assert home_web.arbitration is not None
    assert home_web.arbitration.selected_treatment is not None
    assert home_web.arbitration.selected_treatment.channel == "WEB"

    # 3. ALL channel: all 5 actions survive
    ledger_all = asyncio.run(
        run_decision_harness(
            template_id="tpl_banking",
            customer=customer,
            enabled_gates=gates,
            actions=actions,
            logs=[],
            execution_mode="SEQUENTIAL_PRUNING",
            subagent_caller=always_pass,
            use_llm_orchestrator=False,
            requested_channel="ALL",
            propensity_mode="LLM_RUBRIC",
            llm_rubric_caller=_deterministic_rubric_caller,
        )
    )
    assert len(ledger_all.surviving_action_ids) == 5


def test_llm_rubric_deterministic_clamping() -> None:
    """Over-weight or negative LLM sub-scores MUST be clamped deterministically in Python."""
    act = Action(
        template_id="tpl_test",
        action_id="ACT_CLAMP",
        title="Clamp Offer",
        business_value=100.0,
    )

    async def wild_llm_rubric(
        _actions: list[Action],
        _hydrated: dict[str, Any],
        _criteria: list[dict[str, Any]],
        _glossary: str,
    ) -> dict[str, RubricActionLLMOutput]:
        return {
            "ACT_CLAMP": RubricActionLLMOutput(
                action_id="ACT_CLAMP",
                criteria_scores=[
                    RubricCriterionScoreLLM(key="c1", score=9.99, detail="Way too high"),
                    RubricCriterionScoreLLM(key="c2", score=-2.5, detail="Negative"),
                ],
                rationale="Out of bounds test.",
            )
        }

    res = asyncio.run(
        evaluate_propensity_batch(
            propensity_mode="LLM_RUBRIC",
            propensity_config={
                "criteria": [
                    {"key": "c1", "label": "Crit 1", "max_weight": 0.60},
                    {"key": "c2", "label": "Crit 2", "max_weight": 0.40},
                ]
            },
            template_id="tpl_test",
            customer_id="C1",
            requested_channel="WEB",
            actions=[act],
            hydrated_customer={"customer_id": "C1"},
            llm_rubric_caller=wild_llm_rubric,
        )
    )
    # c1 clamped to 0.60, c2 clamped to 0.0 -> total 0.60
    assert res["ACT_CLAMP"].final_propensity == pytest.approx(0.60, abs=1e-4)
    assert res["ACT_CLAMP"].drivers[0].score_contribution == pytest.approx(0.60, abs=1e-4)
    assert res["ACT_CLAMP"].drivers[1].score_contribution == pytest.approx(0.0, abs=1e-4)


def test_telemetry_bayesian_beta_prior_shifts_with_clicks() -> None:
    """Logging clicks/impressions deterministically shifts Beta prior and final propensity."""
    # Cold start: alpha=1, beta=4 -> (0+1)/(0+5) = 0.20
    assert compute_bayesian_beta_prior(0, 0, alpha=1.0, beta=4.0) == pytest.approx(0.20)
    # 3 clicks / 4 impressions -> (3+1)/(4+5) = 4/9 = 0.4444
    assert compute_bayesian_beta_prior(3, 4, alpha=1.0, beta=4.0) == pytest.approx(0.4444, abs=1e-4)

    act = Action(template_id="tpl_b", action_id="ACT_FD", title="FD", business_value=200.0)

    async def fixed_delta(
        _actions: list[Action],
        _hydrated: dict[str, Any],
        _priors: dict[str, float],
        _max_delta: float,
        _glossary: str,
    ) -> dict[str, BayesianDeltaActionLLMOutput]:
        return {
            "ACT_FD": BayesianDeltaActionLLMOutput(
                action_id="ACT_FD",
                delta=0.99,  # exceeds max_llm_delta=0.15; must clamp to +0.15
                detail="Strong profile fit",
                rationale="Clamped delta test",
            )
        }

    before = asyncio.run(
        evaluate_propensity_batch(
            propensity_mode="TELEMETRY_BAYESIAN_LLM",
            propensity_config={"alpha": 1.0, "beta": 4.0, "max_llm_delta": 0.15},
            template_id="tpl_b",
            customer_id="C1",
            requested_channel="WEB",
            actions=[act],
            hydrated_customer={
                "interaction_summary_30d": {
                    "ACT_FD": {"impressions_30d": 0, "clicks_30d": 0}
                }
            },
            bayesian_delta_caller=fixed_delta,
        )
    )["ACT_FD"]

    after = asyncio.run(
        evaluate_propensity_batch(
            propensity_mode="TELEMETRY_BAYESIAN_LLM",
            propensity_config={"alpha": 1.0, "beta": 4.0, "max_llm_delta": 0.15},
            template_id="tpl_b",
            customer_id="C1",
            requested_channel="WEB",
            actions=[act],
            hydrated_customer={
                "interaction_summary_30d": {
                    "ACT_FD": {"impressions_30d": 3, "clicks_30d": 3}
                }
            },
            bayesian_delta_caller=fixed_delta,
        )
    )["ACT_FD"]

    assert before.base_prior == pytest.approx(0.20, abs=1e-4)
    assert before.llm_delta == pytest.approx(0.15, abs=1e-4)
    assert before.final_propensity == pytest.approx(0.35, abs=1e-4)

    # After 3 clicks / 3 impr: prior = (3+1)/(3+5) = 0.50 -> +0.15 = 0.65
    assert after.base_prior == pytest.approx(0.50, abs=1e-4)
    assert after.final_propensity == pytest.approx(0.65, abs=1e-4)
    assert after.final_propensity > before.final_propensity


def test_external_ml_webhook_scoring_and_timeout_fallback() -> None:
    """Verify live Mock ML endpoint scoring AND automatic fallback on webhook timeout."""
    act = Action(
        template_id="tpl_banking",
        action_id="ACT_HOME_LOAN",
        title="Prime Home Loan",
        category="Mortgages",
        business_value=850.0,
    )

    # 1. Successful scoring via ASGI transport against /api/mock-ml/score
    async def run_success() -> Any:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await evaluate_propensity_batch(
                propensity_mode="EXTERNAL_ML_WEBHOOK",
                propensity_config={
                    "webhook_url": "http://test/api/mock-ml/score",
                    "timeout_ms": 3000,
                },
                template_id="tpl_banking",
                customer_id="CUST_101",
                requested_channel="WEB",
                actions=[act],
                hydrated_customer={
                    "credit_score": 785,
                    "annual_income_inr": 1650000,
                    "dti_ratio_pct": 18.0,
                    "interaction_summary_30d": {
                        "ACT_HOME_LOAN": {"impressions_30d": 1, "clicks_30d": 1}
                    },
                },
                http_client=client,
            )

    ok_res = asyncio.run(run_success())["ACT_HOME_LOAN"]
    assert ok_res.propensity_mode_used == "EXTERNAL_ML_WEBHOOK"
    assert ok_res.fallback_triggered is False
    assert 0.05 <= ok_res.final_propensity <= 0.95
    assert len(ok_res.drivers) >= 3

    # 2. Timeout / failure -> automatic fallback to LLM_RUBRIC with fallback_triggered=True
    async def timeout_handler(_request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("Simulated ML timeout")

    async def run_fallback() -> Any:
        transport = httpx.MockTransport(timeout_handler)
        async with httpx.AsyncClient(transport=transport) as client:
            return await evaluate_propensity_batch(
                propensity_mode="EXTERNAL_ML_WEBHOOK",
                propensity_config={
                    "webhook_url": "http://unreachable.local/score",
                    "timeout_ms": 500,
                },
                template_id="tpl_banking",
                customer_id="CUST_101",
                requested_channel="WEB",
                actions=[act],
                hydrated_customer={"credit_score": 785},
                http_client=client,
                llm_rubric_caller=_deterministic_rubric_caller,
            )

    fb_res = asyncio.run(run_fallback())["ACT_HOME_LOAN"]
    assert fb_res.fallback_triggered is True
    assert fb_res.propensity_mode_used == "LLM_RUBRIC"
    assert any(d.label == "Webhook Fallback" for d in fb_res.drivers)


def test_deterministic_top_k_ranking_and_zero_survivor_skips_propensity() -> None:
    """Verify Priority = round(P * V * 1.0 * L_eff, 2), C=1.0, and 0 propensity calls when 0 survive."""
    gate = PolicyGate(
        template_id="tpl_arb",
        gate_id="Eligibility",
        label="Eligibility",
        enabled=True,
        order_index=0,
    )
    customer = Customer(
        template_id="tpl_arb",
        customer_id="C_ARB",
        full_name="Arb Customer",
        profile_json="{}",
    )
    issues = {
        "ISS_1": TaxonomyIssue(
            template_id="tpl_arb", issue_id="ISS_1", name="Growth", issue_lever=1.5
        ),
        "ISS_2": TaxonomyIssue(
            template_id="tpl_arb", issue_id="ISS_2", name="Service", issue_lever=1.0
        ),
    }
    groups = {
        "GRP_1": TaxonomyGroup(
            template_id="tpl_arb",
            group_id="GRP_1",
            issue_id="ISS_1",
            name="Cards",
            group_lever=1.2,
        ),
        "GRP_2": TaxonomyGroup(
            template_id="tpl_arb",
            group_id="GRP_2",
            issue_id="ISS_2",
            name="Alerts",
            group_lever=1.0,
        ),
    }
    actions = [
        Action(
            template_id="tpl_arb",
            action_id="ACT_LOW_VAL",
            title="Low Value Offer",
            issue_id="ISS_2",
            group_id="GRP_2",
            business_value=100.0,
            action_lever=1.0,
            rules_json=json.dumps({"Eligibility": "N/A"}),
        ),
        Action(
            template_id="tpl_arb",
            action_id="ACT_HIGH_VAL",
            title="High Value Offer",
            issue_id="ISS_1",
            group_id="GRP_1",
            business_value=300.0,
            action_lever=1.0,
            rules_json=json.dumps({"Eligibility": "N/A"}),
        ),
    ]

    # Case A: Both survive -> verify deterministic P * V * 1.0 * L_eff and rank ordering
    # _deterministic_rubric_caller gives P = 0.60
    # ACT_HIGH_VAL: 0.60 * 300 * 1.0 * (1.5 * 1.2 * 1.0 = 1.8) = 324.0
    # ACT_LOW_VAL:  0.60 * 100 * 1.0 * (1.0 * 1.0 * 1.0 = 1.0) = 60.0
    ledger = asyncio.run(
        run_decision_harness(
            template_id="tpl_arb",
            customer=customer,
            enabled_gates=[gate],
            actions=actions,
            logs=[],
            execution_mode="SEQUENTIAL_PRUNING",
            use_llm_orchestrator=False,
            top_k=1,
            issues_by_id=issues,
            groups_by_id=groups,
            llm_rubric_caller=_deterministic_rubric_caller,
        )
    )
    assert ledger.winning_action_id == "ACT_HIGH_VAL"
    assert ledger.top_k_action_ids == ["ACT_HIGH_VAL"]
    high = next(r for r in ledger.audit_records if r.action_id == "ACT_HIGH_VAL")
    low = next(r for r in ledger.audit_records if r.action_id == "ACT_LOW_VAL")
    assert high.arbitration is not None and low.arbitration is not None
    assert high.arbitration.context_weight == 1.0
    assert high.arbitration.effective_lever == pytest.approx(1.8)
    assert high.priority_score == pytest.approx(324.0)
    assert high.rank == 1
    assert low.priority_score == pytest.approx(60.0)
    assert low.rank == 2

    # Case B: 0 survivors -> propensity engine MUST NOT be called
    actions_fail = [
        Action(
            template_id="tpl_arb",
            action_id="ACT_FAIL",
            title="Blocked Offer",
            rules_json=json.dumps({"Eligibility": "must be VIP"}),
        )
    ]

    async def always_fail(*_args: Any) -> SubAgentLLMResponse:
        return SubAgentLLMResponse(status="FAIL", atomic_clauses=[], reason="Not VIP")

    async def must_not_call_propensity(*_args: Any) -> dict[str, RubricActionLLMOutput]:
        raise AssertionError("Propensity engine must not be called when 0 actions survive!")

    ledger_zero = asyncio.run(
        run_decision_harness(
            template_id="tpl_arb",
            customer=customer,
            enabled_gates=[gate],
            actions=actions_fail,
            logs=[],
            execution_mode="SEQUENTIAL_PRUNING",
            subagent_caller=always_fail,
            use_llm_orchestrator=False,
            llm_rubric_caller=must_not_call_propensity,
        )
    )
    assert ledger_zero.surviving_action_ids == []
    assert ledger_zero.winning_action_id is None
    assert ledger_zero.top_k_action_ids == []
    assert ledger_zero.cost_summary is not None
    assert ledger_zero.cost_summary.llm_calls == 0


def test_run_cost_tracker_estimation() -> None:
    from app.services.cost_tracker import RunCostTracker

    tracker = RunCostTracker()
    tracker.record_tokens("Orchestrator Harness", "gemini-2.5-flash", 2000, 300)
    tracker.record_tokens("Gate: Eligibility", "gemini-2.5-flash-lite", 1500, 400)
    tracker.record_tokens("Propensity (LLM Rubric)", "gemini-2.5-flash-lite", 1000, 250)

    summary = tracker.to_summary()
    assert summary.llm_calls == 3
    assert summary.input_tokens == 4500
    assert summary.output_tokens == 950
    assert summary.total_tokens == 5450
    assert summary.estimated_cost_usd > 0
    assert len(summary.breakdown) == 3



def test_channel_all_prefers_web_over_mobile_regardless_of_array_order(
    mem_session: Session,
) -> None:
    """ACT_APP_AUTOPAY lists MOBILE before WEB in seed data; channel='ALL' MUST prefer WEB."""
    from app.services.harness import get_action_treatments

    autopay = mem_session.exec(
        select(Action).where(
            Action.template_id == "tpl_banking", Action.action_id == "ACT_APP_AUTOPAY"
        )
    ).first()
    assert autopay is not None
    treatments = get_action_treatments(autopay)
    assert treatments[0].channel == "MOBILE"
    resolved = resolve_treatment_for_channel(treatments, "ALL")
    assert resolved is not None
    assert resolved.channel == "WEB"


def test_thinking_budget_helper_and_fail_closed_suppression_guard() -> None:
    assert should_use_thinking_budget_zero("gemini-2.5-flash") is True
    assert should_use_thinking_budget_zero("gemini-2.5-flash-lite") is True
    assert should_use_thinking_budget_zero("gemini-3.5-flash-lite") is False
    assert should_use_thinking_budget_zero("custom-model-2.5") is False

    gate = PolicyGate(
        template_id="tpl_banking",
        gate_id="Suitability",
        label="Suitability",
        enabled=True,
        order_index=2,
    )
    # Negative suppression rule containing "or" MUST still fail closed on UNKNOWN
    suppression_rule = (
        "Do not offer if customer is in financial distress, or if credit score is below 680."
    )
    v_supp = _apply_fail_closed_guard(
        gate=gate,
        rule_text=suppression_rule,
        llm_result=SubAgentLLMResponse(
            status="PASS",
            atomic_clauses=[
                AtomicClause(
                    clause_text="credit_score < 680",
                    result="UNKNOWN",
                    cited_field="credit_score",
                    cited_value="null",
                )
            ],
            reason="credit_score is null",
        ),
    )
    assert v_supp.status == "MISSING_DATA"

    # Numeric "3 or more" phrase MUST still fail closed on UNKNOWN
    v_num = _apply_fail_closed_guard(
        gate=gate,
        rule_text="Suppress if received 3 or more impressions in 30 days.",
        llm_result=SubAgentLLMResponse(
            status="PASS",
            atomic_clauses=[
                AtomicClause(
                    clause_text="impressions_30d >= 3",
                    result="UNKNOWN",
                    cited_field="impressions_30d",
                    cited_value="null",
                )
            ],
            reason="missing impressions",
        ),
    )
    assert v_num.status == "MISSING_DATA"

    # Positive disjunctive OR with a TRUE branch remains PASS
    v_pos_or = _apply_fail_closed_guard(
        gate=gate,
        rule_text="Customer must reside in Telangana or have credit_score >= 700.",
        llm_result=SubAgentLLMResponse(
            status="PASS",
            atomic_clauses=[
                AtomicClause(
                    clause_text="state == Telangana",
                    result="TRUE",
                    cited_field="state",
                    cited_value="Telangana",
                ),
                AtomicClause(
                    clause_text="credit_score >= 700",
                    result="UNKNOWN",
                    cited_field="credit_score",
                    cited_value="null",
                ),
            ],
            reason="Satisfied via Telangana branch.",
        ),
    )
    assert v_pos_or.status == "PASS"


def test_webhook_respects_configured_bayesian_fallback_mode() -> None:
    act = Action(
        template_id="tpl_banking",
        action_id="ACT_HOME_LOAN",
        title="Prime Home Loan",
        business_value=850.0,
    )

    async def timeout_handler(_request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("Simulated ML timeout")

    async def fixed_delta(
        _actions: list[Action],
        _hydrated: dict[str, Any],
        _priors: dict[str, float],
        _max_delta: float,
        _glossary: str,
    ) -> dict[str, BayesianDeltaActionLLMOutput]:
        return {
            "ACT_HOME_LOAN": BayesianDeltaActionLLMOutput(
                action_id="ACT_HOME_LOAN",
                delta=0.10,
                detail="Strong profile fit",
                rationale="Bayesian fallback rationale",
            )
        }

    async def run_fb() -> Any:
        transport = httpx.MockTransport(timeout_handler)
        async with httpx.AsyncClient(transport=transport) as client:
            return await evaluate_propensity_batch(
                propensity_mode="EXTERNAL_ML_WEBHOOK",
                propensity_config={
                    "webhook_url": "http://unreachable.local/score",
                    "timeout_ms": 500,
                    "fallback_mode": "TELEMETRY_BAYESIAN_LLM",
                },
                template_id="tpl_banking",
                customer_id="CUST_101",
                requested_channel="WEB",
                actions=[act],
                hydrated_customer={
                    "interaction_summary_30d": {
                        "ACT_HOME_LOAN": {"impressions_30d": 0, "clicks_30d": 0}
                    }
                },
                http_client=client,
                bayesian_delta_caller=fixed_delta,
            )

    res = asyncio.run(run_fb())["ACT_HOME_LOAN"]
    assert res.fallback_triggered is True
    assert res.propensity_mode_used == "TELEMETRY_BAYESIAN_LLM"
    assert res.base_prior == pytest.approx(0.20, abs=1e-4)
    assert res.final_propensity == pytest.approx(0.30, abs=1e-4)
    assert any(d.label == "Webhook Fallback" for d in res.drivers)
