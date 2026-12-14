import asyncio
import json
from typing import Any, Awaitable, Callable, Optional

import httpx
from google.genai import types
from pydantic import BaseModel, Field

from app.config import settings
from app.db import (
    DEFAULT_BAYESIAN_CONFIG,
    DEFAULT_LLM_RUBRIC_CONFIG,
    DEFAULT_WEBHOOK_CONFIG,
)
from app.models import Action
from app.schemas import PropensityDriver, PropensityMode
from app.services.cost_tracker import RunCostTracker
from app.services.subagents import get_genai_client, should_use_thinking_budget_zero


def _clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(value)))


class PropensityEvaluationResult(BaseModel):
    action_id: str
    propensity_mode_used: PropensityMode
    fallback_triggered: bool = False
    base_prior: Optional[float] = None
    llm_delta: Optional[float] = None
    final_propensity: float
    drivers: list[PropensityDriver] = Field(default_factory=list)
    rationale: str = ""


# --- LLM Structured Schemas ---


class RubricCriterionScoreLLM(BaseModel):
    key: str
    score: float
    detail: str


class RubricActionLLMOutput(BaseModel):
    action_id: str
    criteria_scores: list[RubricCriterionScoreLLM]
    rationale: str


class RubricBatchLLMResponse(BaseModel):
    results: list[RubricActionLLMOutput]


class BayesianDeltaActionLLMOutput(BaseModel):
    action_id: str
    delta: float
    detail: str
    rationale: str


class BayesianDeltaBatchLLMResponse(BaseModel):
    results: list[BayesianDeltaActionLLMOutput]


LLMRubricCaller = Callable[
    [list[Action], dict[str, Any], list[dict[str, Any]], str],
    Awaitable[dict[str, RubricActionLLMOutput]],
]

BayesianDeltaCaller = Callable[
    [list[Action], dict[str, Any], dict[str, float], float, str],
    Awaitable[dict[str, BayesianDeltaActionLLMOutput]],
]


async def _call_gemini_structured(
    system_prompt: str,
    user_prompt: str,
    response_schema: type[BaseModel],
    cost_tracker: RunCostTracker | None = None,
    stage_label: str = "Propensity",
) -> Any:
    client = get_genai_client()
    config_kwargs: dict[str, Any] = {
        "system_instruction": system_prompt,
        "temperature": 0.0,
        "response_mime_type": "application/json",
        "response_schema": response_schema,
    }
    if should_use_thinking_budget_zero(settings.SUBAGENT_MODEL):
        config_kwargs["thinking_config"] = types.ThinkingConfig(thinking_budget=0)

    last_exc: Exception | None = None
    for attempt in range(3):
        try:
            response = await client.aio.models.generate_content(
                model=settings.SUBAGENT_MODEL,
                contents=user_prompt,
                config=types.GenerateContentConfig(**config_kwargs),
            )
            if cost_tracker is not None:
                cost_tracker.record_usage(
                    stage_label, settings.SUBAGENT_MODEL, response.usage_metadata
                )
            if response.parsed is not None and isinstance(response.parsed, response_schema):
                return response.parsed
            return response_schema.model_validate_json(response.text or "{}")
        except Exception as exc:
            last_exc = exc
            err_str = str(exc)
            if any(
                k in err_str for k in ("429", "RESOURCE_EXHAUSTED", "503", "UNAVAILABLE")
            ):
                await asyncio.sleep(2.5 * (attempt + 1))
                continue
            raise
    assert last_exc is not None
    raise last_exc


# =============================================================================
# STRATEGY 1: LLM_RUBRIC
# =============================================================================

RUBRIC_SYSTEM_PROMPT = """You are a deterministic Glass-Box Propensity Rubric Scorer inside a Next-Best-Action Decision Engine.
All candidate actions provided to you have ALREADY passed all business policy rules.
Your job is to score each surviving action on the provided rubric criteria based ONLY on the hydrated Entity JSON snapshot.

STRICT RULES:
1. For EVERY candidate action_id, return a score for EVERY criterion key.
2. Each criterion `score` MUST be between 0.0 and that criterion's `max_weight`.
3. Do NOT sum the scores yourself — Python computes the final total deterministically.
4. Cite concrete observed values from the Entity JSON in each `detail` and `rationale`.
5. Output valid JSON matching the schema.
"""


async def _default_llm_rubric_caller(
    actions: list[Action],
    hydrated_customer: dict[str, Any],
    criteria: list[dict[str, Any]],
    domain_glossary: str,
    cost_tracker: RunCostTracker | None = None,
) -> dict[str, RubricActionLLMOutput]:
    glossary_section = (
        f"Workspace Glossary: {domain_glossary}\n" if domain_glossary.strip() else ""
    )
    actions_payload = [
        {
            "action_id": a.action_id,
            "title": a.title,
            "category": a.category,
            "business_value": a.business_value,
        }
        for a in actions
    ]
    user_prompt = (
        f"{glossary_section}"
        f"Rubric Criteria (respect each criterion's max_weight):\n"
        f"{json.dumps(criteria, indent=2)}\n\n"
        f"Surviving Candidate Actions:\n"
        f"{json.dumps(actions_payload, indent=2)}\n\n"
        f"Hydrated Entity JSON Snapshot:\n"
        f"{json.dumps(hydrated_customer, indent=2)}\n"
    )
    parsed: RubricBatchLLMResponse = await _call_gemini_structured(
        system_prompt=RUBRIC_SYSTEM_PROMPT,
        user_prompt=user_prompt,
        response_schema=RubricBatchLLMResponse,
        cost_tracker=cost_tracker,
        stage_label="Propensity (LLM Rubric)",
    )
    return {item.action_id: item for item in parsed.results}


async def _evaluate_llm_rubric(
    actions: list[Action],
    hydrated_customer: dict[str, Any],
    config: dict[str, Any],
    domain_glossary: str,
    llm_rubric_caller: LLMRubricCaller | None = None,
    fallback_triggered: bool = False,
    fallback_reason: str | None = None,
    cost_tracker: RunCostTracker | None = None,
) -> dict[str, PropensityEvaluationResult]:
    raw_criteria = config.get("criteria")
    criteria: list[dict[str, Any]] = (
        raw_criteria
        if isinstance(raw_criteria, list) and len(raw_criteria) > 0
        else DEFAULT_LLM_RUBRIC_CONFIG["criteria"]
    )
    if llm_rubric_caller is not None:
        llm_map = await llm_rubric_caller(
            actions, hydrated_customer, criteria, domain_glossary
        )
    else:
        llm_map = await _default_llm_rubric_caller(
            actions,
            hydrated_customer,
            criteria,
            domain_glossary,
            cost_tracker=cost_tracker,
        )

    results: dict[str, PropensityEvaluationResult] = {}
    for action in actions:
        llm_out = llm_map.get(action.action_id)
        score_by_key = {
            cs.key: cs for cs in (llm_out.criteria_scores if llm_out else [])
        }
        drivers: list[PropensityDriver] = []
        if fallback_triggered and fallback_reason:
            drivers.append(
                PropensityDriver(
                    label="Webhook Fallback",
                    score_contribution=0.0,
                    max_weight=None,
                    detail=fallback_reason,
                )
            )
        total = 0.0
        for crit in criteria:
            key = str(crit.get("key", "criterion"))
            label = str(crit.get("label", key))
            max_w = max(0.0, float(crit.get("max_weight", 0.33)))
            cs = score_by_key.get(key)
            raw_score = cs.score if cs is not None else max_w * 0.5
            clamped = round(_clamp(raw_score, 0.0, max_w), 4)
            total += clamped
            drivers.append(
                PropensityDriver(
                    label=label,
                    score_contribution=clamped,
                    max_weight=round(max_w, 4),
                    detail=cs.detail if cs is not None else "Default neutral rubric midpoint.",
                )
            )

        final_p = round(_clamp(total, 0.0, 1.0), 4)
        results[action.action_id] = PropensityEvaluationResult(
            action_id=action.action_id,
            propensity_mode_used="LLM_RUBRIC",
            fallback_triggered=fallback_triggered,
            base_prior=None,
            llm_delta=None,
            final_propensity=final_p,
            drivers=drivers,
            rationale=(
                llm_out.rationale
                if llm_out and llm_out.rationale
                else "Computed deterministically from clamped rubric sub-scores."
            ),
        )
    return results


# =============================================================================
# STRATEGY 2: TELEMETRY_BAYESIAN_LLM
# =============================================================================

BAYESIAN_DELTA_SYSTEM_PROMPT = """You are a qualitative propensity adjustment analyst inside a Glass-Box Next-Best-Action Decision Engine.
Python has ALREADY computed a deterministic Bayesian Beta prior `base_prior` for each surviving action from 30-day impressions & clicks.
Your job is to suggest ONLY a bounded qualitative `delta` within [-max_delta, +max_delta] based on the Entity's profile fit and product synergy.

STRICT RULES:
1. Return one entry in `results` for EVERY candidate action_id.
2. Keep `delta` strictly within [-max_delta, +max_delta]. Positive values indicate strong profile fit; negative values indicate weak fit; 0.0 is neutral.
3. Do NOT add `delta` to `base_prior` yourself — Python performs all arithmetic deterministically.
4. Cite concrete observed values from the Entity JSON in `detail` and `rationale`.
"""


def compute_bayesian_beta_prior(
    clicks_30d: int,
    impressions_30d: int,
    alpha: float = 1.0,
    beta: float = 4.0,
) -> float:
    """Deterministic Beta-Binomial posterior mean: (clicks + alpha) / (impressions + alpha + beta)."""
    safe_alpha = max(0.01, float(alpha))
    safe_beta = max(0.01, float(beta))
    safe_clicks = max(0, int(clicks_30d))
    safe_impressions = max(safe_clicks, int(impressions_30d))
    prior = (safe_clicks + safe_alpha) / (safe_impressions + safe_alpha + safe_beta)
    return round(_clamp(prior, 0.01, 0.99), 4)


async def _default_bayesian_delta_caller(
    actions: list[Action],
    hydrated_customer: dict[str, Any],
    priors_by_action: dict[str, float],
    max_delta: float,
    domain_glossary: str,
    cost_tracker: RunCostTracker | None = None,
) -> dict[str, BayesianDeltaActionLLMOutput]:
    glossary_section = (
        f"Workspace Glossary: {domain_glossary}\n" if domain_glossary.strip() else ""
    )
    actions_payload = [
        {
            "action_id": a.action_id,
            "title": a.title,
            "category": a.category,
            "business_value": a.business_value,
            "base_prior": priors_by_action[a.action_id],
        }
        for a in actions
    ]
    user_prompt = (
        f"{glossary_section}"
        f"Allowed delta bounds: [{-max_delta:+.2f}, {+max_delta:+.2f}]\n\n"
        f"Surviving Candidate Actions with Deterministic Beta Priors:\n"
        f"{json.dumps(actions_payload, indent=2)}\n\n"
        f"Hydrated Entity JSON Snapshot:\n"
        f"{json.dumps(hydrated_customer, indent=2)}\n"
    )
    parsed: BayesianDeltaBatchLLMResponse = await _call_gemini_structured(
        system_prompt=BAYESIAN_DELTA_SYSTEM_PROMPT,
        user_prompt=user_prompt,
        response_schema=BayesianDeltaBatchLLMResponse,
        cost_tracker=cost_tracker,
        stage_label="Propensity (Bayesian + AI)",
    )
    return {item.action_id: item for item in parsed.results}


async def _evaluate_telemetry_bayesian_llm(
    actions: list[Action],
    hydrated_customer: dict[str, Any],
    config: dict[str, Any],
    domain_glossary: str,
    bayesian_delta_caller: BayesianDeltaCaller | None = None,
    fallback_triggered: bool = False,
    fallback_reason: str | None = None,
    cost_tracker: RunCostTracker | None = None,
) -> dict[str, PropensityEvaluationResult]:
    alpha = float(config.get("alpha", DEFAULT_BAYESIAN_CONFIG["alpha"]))
    beta = float(config.get("beta", DEFAULT_BAYESIAN_CONFIG["beta"]))
    max_delta = _clamp(
        float(config.get("max_llm_delta", DEFAULT_BAYESIAN_CONFIG["max_llm_delta"])),
        0.0,
        0.5,
    )

    telemetry_map = hydrated_customer.get("interaction_summary_30d") or {}
    priors_by_action: dict[str, float] = {}
    stats_by_action: dict[str, tuple[int, int]] = {}
    for action in actions:
        stats = telemetry_map.get(action.action_id) or {}
        impr = int(stats.get("impressions_30d", 0) or 0)
        clicks = int(stats.get("clicks_30d", 0) or 0)
        stats_by_action[action.action_id] = (clicks, impr)
        priors_by_action[action.action_id] = compute_bayesian_beta_prior(
            clicks_30d=clicks,
            impressions_30d=impr,
            alpha=alpha,
            beta=beta,
        )

    if bayesian_delta_caller is not None:
        delta_map = await bayesian_delta_caller(
            actions, hydrated_customer, priors_by_action, max_delta, domain_glossary
        )
    else:
        delta_map = await _default_bayesian_delta_caller(
            actions,
            hydrated_customer,
            priors_by_action,
            max_delta,
            domain_glossary,
            cost_tracker=cost_tracker,
        )

    results: dict[str, PropensityEvaluationResult] = {}
    for action in actions:
        prior = priors_by_action[action.action_id]
        clicks, impr = stats_by_action[action.action_id]
        llm_out = delta_map.get(action.action_id)
        raw_delta = llm_out.delta if llm_out is not None else 0.0
        clamped_delta = round(_clamp(raw_delta, -max_delta, max_delta), 4)
        final_p = round(_clamp(prior + clamped_delta, 0.01, 0.99), 4)

        drivers: list[PropensityDriver] = []
        if fallback_triggered and fallback_reason:
            drivers.append(
                PropensityDriver(
                    label="Webhook Fallback",
                    score_contribution=0.0,
                    max_weight=None,
                    detail=fallback_reason,
                )
            )
        drivers.extend(
            [
                PropensityDriver(
                    label="Bayesian 30d Telemetry Prior",
                    score_contribution=prior,
                    max_weight=1.0,
                    detail=f"Beta({alpha:.1f}, {beta:.1f}) with {clicks} clicks / {impr} impressions -> {prior:.4f}",
                ),
                PropensityDriver(
                    label="AI Qualitative Adjustment",
                    score_contribution=clamped_delta,
                    max_weight=max_delta,
                    detail=(
                        llm_out.detail
                        if llm_out and llm_out.detail
                        else "Bounded qualitative profile fit adjustment."
                    ),
                ),
            ]
        )
        results[action.action_id] = PropensityEvaluationResult(
            action_id=action.action_id,
            propensity_mode_used="TELEMETRY_BAYESIAN_LLM",
            fallback_triggered=fallback_triggered,
            base_prior=prior,
            llm_delta=clamped_delta,
            final_propensity=final_p,
            drivers=drivers,
            rationale=(
                llm_out.rationale
                if llm_out and llm_out.rationale
                else f"Bayesian prior {prior:.4f} adjusted by {clamped_delta:+.4f} -> {final_p:.4f}."
            ),
        )
    return results


# =============================================================================
# STRATEGY 3: EXTERNAL_ML_WEBHOOK
# =============================================================================


async def _evaluate_external_ml_webhook(
    template_id: str,
    customer_id: str,
    requested_channel: str,
    actions: list[Action],
    hydrated_customer: dict[str, Any],
    config: dict[str, Any],
    domain_glossary: str,
    http_client: httpx.AsyncClient | None = None,
    llm_rubric_caller: LLMRubricCaller | None = None,
    bayesian_delta_caller: BayesianDeltaCaller | None = None,
    cost_tracker: RunCostTracker | None = None,
) -> dict[str, PropensityEvaluationResult]:
    webhook_url = str(
        config.get("webhook_url") or DEFAULT_WEBHOOK_CONFIG["webhook_url"]
    ).strip()
    timeout_ms = max(
        200,
        int(config.get("timeout_ms") or DEFAULT_WEBHOOK_CONFIG["timeout_ms"]),
    )
    auth_header = str(config.get("auth_header") or "").strip()

    payload = {
        "template_id": template_id,
        "customer_id": customer_id,
        "requested_channel": requested_channel,
        "hydrated_customer": hydrated_customer,
        "candidate_actions": [
            {
                "action_id": a.action_id,
                "title": a.title,
                "category": a.category,
                "issue_id": a.issue_id,
                "group_id": a.group_id,
                "business_value": a.business_value,
            }
            for a in actions
        ],
    }
    headers: dict[str, str] = {"Content-Type": "application/json"}
    if auth_header:
        headers["Authorization"] = auth_header

    try:
        owns_client = http_client is None
        client = http_client or httpx.AsyncClient(timeout=timeout_ms / 1000.0)
        try:
            resp = await client.post(
                webhook_url,
                json=payload,
                headers=headers,
                timeout=timeout_ms / 1000.0,
            )
            resp.raise_for_status()
            data = resp.json()
        finally:
            if owns_client:
                await client.aclose()

        raw_scores = data.get("scores")
        if not isinstance(raw_scores, list):
            raise ValueError("Webhook response missing 'scores' list.")

        by_id = {
            str(item["action_id"]): item
            for item in raw_scores
            if isinstance(item, dict) and "action_id" in item
        }
        model_name = str(data.get("model_name") or "external_ml_model")

        results: dict[str, PropensityEvaluationResult] = {}
        for action in actions:
            item = by_id.get(action.action_id)
            if item is None:
                raise ValueError(
                    f"Webhook response missing score for action_id '{action.action_id}'."
                )
            p = round(_clamp(float(item["propensity"]), 0.0, 1.0), 4)
            raw_drivers = item.get("drivers") or []
            drivers: list[PropensityDriver] = []
            for d in raw_drivers:
                if isinstance(d, dict):
                    drivers.append(
                        PropensityDriver(
                            label=str(d.get("label", "ML Feature")),
                            score_contribution=round(
                                float(d.get("score_contribution", 0.0)), 4
                            ),
                            max_weight=(
                                float(d["max_weight"])
                                if d.get("max_weight") is not None
                                else None
                            ),
                            detail=str(d.get("detail", "")),
                        )
                    )
            results[action.action_id] = PropensityEvaluationResult(
                action_id=action.action_id,
                propensity_mode_used="EXTERNAL_ML_WEBHOOK",
                fallback_triggered=False,
                base_prior=None,
                llm_delta=None,
                final_propensity=p,
                drivers=drivers,
                rationale=str(
                    item.get("rationale")
                    or f"Scored by external ML endpoint ({model_name})."
                ),
            )
        return results
    except Exception as exc:
        fallback_mode = str(
            config.get("fallback_mode") or DEFAULT_WEBHOOK_CONFIG["fallback_mode"]
        ).strip().upper()
        if fallback_mode == "TELEMETRY_BAYESIAN_LLM":
            fallback_reason = (
                f"External ML webhook ({webhook_url}) failed ({type(exc).__name__}: {exc}); "
                f"automatically fell back to TELEMETRY_BAYESIAN_LLM."
            )
            return await _evaluate_telemetry_bayesian_llm(
                actions=actions,
                hydrated_customer=hydrated_customer,
                config=DEFAULT_BAYESIAN_CONFIG,
                domain_glossary=domain_glossary,
                bayesian_delta_caller=bayesian_delta_caller,
                fallback_triggered=True,
                fallback_reason=fallback_reason,
                cost_tracker=cost_tracker,
            )

        fallback_reason = (
            f"External ML webhook ({webhook_url}) failed ({type(exc).__name__}: {exc}); "
            f"automatically fell back to LLM_RUBRIC."
        )
        return await _evaluate_llm_rubric(
            actions=actions,
            hydrated_customer=hydrated_customer,
            config=DEFAULT_LLM_RUBRIC_CONFIG,
            domain_glossary=domain_glossary,
            llm_rubric_caller=llm_rubric_caller,
            fallback_triggered=True,
            fallback_reason=fallback_reason,
            cost_tracker=cost_tracker,
        )


# =============================================================================
# UNIFIED ENTRY POINT
# =============================================================================


async def evaluate_propensity_batch(
    propensity_mode: PropensityMode,
    propensity_config: dict[str, Any] | None,
    template_id: str,
    customer_id: str,
    requested_channel: str,
    actions: list[Action],
    hydrated_customer: dict[str, Any],
    domain_glossary: str = "",
    llm_rubric_caller: LLMRubricCaller | None = None,
    bayesian_delta_caller: BayesianDeltaCaller | None = None,
    http_client: httpx.AsyncClient | None = None,
    cost_tracker: RunCostTracker | None = None,
) -> dict[str, PropensityEvaluationResult]:
    """Compute normalized propensity scores P in [0.00, 1.00] strictly on funnel survivors."""
    if not actions:
        return {}

    cfg = propensity_config if isinstance(propensity_config, dict) else {}

    if propensity_mode == "TELEMETRY_BAYESIAN_LLM":
        return await _evaluate_telemetry_bayesian_llm(
            actions=actions,
            hydrated_customer=hydrated_customer,
            config=cfg,
            domain_glossary=domain_glossary,
            bayesian_delta_caller=bayesian_delta_caller,
            cost_tracker=cost_tracker,
        )

    if propensity_mode == "EXTERNAL_ML_WEBHOOK":
        return await _evaluate_external_ml_webhook(
            template_id=template_id,
            customer_id=customer_id,
            requested_channel=requested_channel,
            actions=actions,
            hydrated_customer=hydrated_customer,
            config=cfg,
            domain_glossary=domain_glossary,
            http_client=http_client,
            llm_rubric_caller=llm_rubric_caller,
            bayesian_delta_caller=bayesian_delta_caller,
            cost_tracker=cost_tracker,
        )

    return await _evaluate_llm_rubric(
        actions=actions,
        hydrated_customer=hydrated_customer,
        config=cfg,
        domain_glossary=domain_glossary,
        llm_rubric_caller=llm_rubric_caller,
        cost_tracker=cost_tracker,
    )
