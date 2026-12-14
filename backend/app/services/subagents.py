import asyncio
import json
import os
import re
from typing import Any, Awaitable, Callable

from google import genai
from google.genai import types

from app.config import settings
from app.models import Action, PolicyGate
from app.schemas import (
    GateVerdict,
    SubAgentBatchLLMResponse,
    SubAgentLLMResponse,
)
from app.services.cost_tracker import RunCostTracker

VACUOUS_MARKERS = {"", "none", "n/a", "na"}


def is_vacuous_rule(rule_text: str | None) -> bool:
    """Return True if a rule has no constraint and should auto-pass without LLM tokens."""
    if rule_text is None:
        return True
    return rule_text.strip().lower() in VACUOUS_MARKERS


def get_action_rules(action: Action) -> dict[str, str]:
    try:
        parsed = json.loads(action.rules_json or "{}")
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


def get_rule_for_gate(action: Action, gate_id: str) -> str:
    return get_action_rules(action).get(gate_id, "") or ""


def should_use_thinking_budget_zero(model_name: str) -> bool:
    """Apply ThinkingConfig(thinking_budget=0) ONLY when the model starts with gemini-2.5."""
    return model_name.strip().lower().startswith("gemini-2.5")


def get_genai_client() -> genai.Client:
    api_key = settings.GEMINI_API_KEY or os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise RuntimeError(
            "GEMINI_API_KEY is not configured. Please add GEMINI_API_KEY to backend/.env."
        )
    return genai.Client(api_key=api_key)


SUBAGENT_SYSTEM_PROMPT = """You are a deterministic, domain-agnostic Glass-Box Policy Rule Evaluator inside a Next-Best-Action Decision Engine.

Your job is to evaluate plain-English business policy rules for candidate Actions against the COMPLETE hydrated Entity/Customer JSON snapshot.

STRICT EVALUATION RULES:
1. Full Entity Context Forgiveness: Inspect ANY relevant field in the Entity JSON snapshot regardless of which policy gate the rule was placed in.
2. Atomic Decomposition: Break each plain-English rule into individual `atomic_clauses`. For each clause provide:
   - `clause_text`: exact condition being tested.
   - `result`: `"TRUE"`, `"FALSE"`, or `"UNKNOWN"`.
   - `cited_field`: exact JSON path in the Entity JSON (e.g. `region`, `tenure_months`, `active_items`, or `interaction_summary_30d.<ACTION_ID>.impressions_30d`).
   - `cited_value`: exact observed value formatted as a string (use `"null"` if the field is null or absent).
3. Three-Valued Logic & Fail-Closed Missing Data:
   - If an entity attribute required by a clause is `null` or missing, that clause MUST have `result = "UNKNOWN"` and `cited_value = "null"`.
   - For AND rules: if ANY clause is `"FALSE"`, overall status is `"FAIL"`. Else if ANY clause is `"UNKNOWN"`, overall status MUST be `"MISSING_DATA"` (fail-closed). Only if ALL clauses are `"TRUE"` is status `"PASS"`.
   - For OR / suppression rules ("Do not offer if A or B" / "Suppress if X"):
     - If a disqualifying condition is `"TRUE"`, the action fails -> status is `"FAIL"`.
     - If a disqualifying condition cannot be verified because data is `null` (`"UNKNOWN"`), and no other disqualifying condition already triggered `"FAIL"`, status MUST be `"MISSING_DATA"`.
     - Only if all disqualifying conditions are definitively avoided is status `"PASS"`.
4. Contact / Interaction Telemetry: Always inspect `interaction_summary_30d.<ACTION_ID>` for the specific action being evaluated. Remember that `impressions_30d = 0, clicks_30d = 0, days_since_last_impression = null` means the entity has never seen this action (NOT missing data — they pass impression cap and recency suppression rules).
5. Be concise, factual, and strictly grounded in the provided JSON. Output valid JSON matching the schema.
"""


SubAgentCaller = Callable[
    [PolicyGate, Action, str, dict[str, Any]],
    Awaitable[SubAgentLLMResponse],
]


_NUMERIC_OR_PHRASE_RE = re.compile(
    r"\b\d+(?:\.\d+)?%?\s+or\s+(?:more|less|fewer|below|above|greater|higher|lower)\b",
    flags=re.IGNORECASE,
)
_NEGATIVE_SUPPRESSION_RE = re.compile(
    r"\b(?:suppress|do\s+not\s+offer|do\s+not\s+show|exclude|block)\b",
    flags=re.IGNORECASE,
)


def _is_positive_disjunctive_or_rule(rule_text: str) -> bool:
    """Return True only for positive disjunctive OR rules (not suppression or '3 or more')."""
    if _NEGATIVE_SUPPRESSION_RE.search(rule_text):
        return False
    cleaned = _NUMERIC_OR_PHRASE_RE.sub("", rule_text).lower()
    return " or " in cleaned


def _apply_fail_closed_guard(
    gate: PolicyGate,
    rule_text: str,
    llm_result: SubAgentLLMResponse,
) -> GateVerdict:
    final_status = llm_result.status
    if final_status == "PASS" and any(
        c.result == "UNKNOWN" for c in llm_result.atomic_clauses
    ):
        has_true_clause = any(c.result == "TRUE" for c in llm_result.atomic_clauses)
        if not (_is_positive_disjunctive_or_rule(rule_text) and has_true_clause):
            final_status = "MISSING_DATA"

    return GateVerdict(
        gate=gate.gate_id,
        gate_label=gate.label,
        status=final_status,
        evaluated_rule=rule_text,
        atomic_clauses=llm_result.atomic_clauses,
        reason=llm_result.reason,
    )


async def _call_gemini_subagent(
    gate: PolicyGate,
    action: Action,
    rule_text: str,
    hydrated_customer: dict[str, Any],
    domain_glossary: str = "",
    cost_tracker: RunCostTracker | None = None,
) -> SubAgentLLMResponse:
    client = get_genai_client()
    glossary_section = (
        f"Workspace Glossary / Context: {domain_glossary}\n"
        if domain_glossary.strip()
        else ""
    )
    user_prompt = (
        f"Policy Gate: {gate.label} ({gate.gate_id})\n"
        f"Gate Intent: {gate.description or 'Evaluate the provided rule strictly against the entity snapshot.'}\n"
        f"{glossary_section}"
        f"Candidate Action ID: {action.action_id}\n"
        f"Candidate Action Title: {action.title}\n"
        f"Plain-English Rule to Evaluate: {rule_text}\n\n"
        f"Hydrated Entity JSON Snapshot:\n"
        f"{json.dumps(hydrated_customer, indent=2)}\n"
    )

    config_kwargs: dict[str, Any] = {
        "system_instruction": SUBAGENT_SYSTEM_PROMPT,
        "temperature": 0.0,
        "response_mime_type": "application/json",
        "response_schema": SubAgentLLMResponse,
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
                    f"Gate: {gate.label}", settings.SUBAGENT_MODEL, response.usage_metadata
                )
            if response.parsed is not None and isinstance(
                response.parsed, SubAgentLLMResponse
            ):
                return response.parsed
            return SubAgentLLMResponse.model_validate_json(response.text or "{}")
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


async def _call_gemini_gate_batch(
    gate: PolicyGate,
    actions: list[Action],
    hydrated_customer: dict[str, Any],
    domain_glossary: str = "",
    cost_tracker: RunCostTracker | None = None,
) -> dict[str, SubAgentLLMResponse]:
    """Evaluate all non-vacuous candidate actions for a single gate in one structured LLM call."""
    client = get_genai_client()
    actions_payload = [
        {
            "action_id": a.action_id,
            "title": a.title,
            "plain_english_rule": get_rule_for_gate(a, gate.gate_id),
        }
        for a in actions
    ]
    glossary_section = (
        f"Workspace Glossary / Context: {domain_glossary}\n"
        if domain_glossary.strip()
        else ""
    )
    user_prompt = (
        f"Policy Gate: {gate.label} ({gate.gate_id})\n"
        f"Gate Intent: {gate.description or 'Evaluate the provided rules strictly against the entity snapshot.'}\n"
        f"{glossary_section}"
        f"Evaluate EVERY candidate action listed below independently against the Hydrated Entity JSON Snapshot.\n"
        f"Return one verdict object in `verdicts` for EVERY `action_id` provided.\n\n"
        f"Candidate Actions & Plain-English Rules:\n"
        f"{json.dumps(actions_payload, indent=2)}\n\n"
        f"Hydrated Entity JSON Snapshot:\n"
        f"{json.dumps(hydrated_customer, indent=2)}\n"
    )

    config_kwargs: dict[str, Any] = {
        "system_instruction": SUBAGENT_SYSTEM_PROMPT,
        "temperature": 0.0,
        "response_mime_type": "application/json",
        "response_schema": SubAgentBatchLLMResponse,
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
                    f"Gate: {gate.label}", settings.SUBAGENT_MODEL, response.usage_metadata
                )
            if response.parsed is not None and isinstance(
                response.parsed, SubAgentBatchLLMResponse
            ):
                batch = response.parsed
            else:
                batch = SubAgentBatchLLMResponse.model_validate_json(
                    response.text or '{"verdicts": []}'
                )
            return {
                v.action_id: SubAgentLLMResponse(
                    status=v.status,
                    atomic_clauses=v.atomic_clauses,
                    reason=v.reason,
                )
                for v in batch.verdicts
            }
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


async def evaluate_action_gate(
    gate: PolicyGate,
    action: Action,
    hydrated_customer: dict[str, Any],
    domain_glossary: str = "",
    llm_caller: SubAgentCaller | None = None,
    cost_tracker: RunCostTracker | None = None,
) -> GateVerdict:
    """Evaluate a single (action, gate) pair with vacuous-pass shortcut and fail-closed logic."""
    rule_text = get_rule_for_gate(action, gate.gate_id)

    if is_vacuous_rule(rule_text):
        return GateVerdict(
            gate=gate.gate_id,
            gate_label=gate.label,
            status="PASS",
            evaluated_rule=rule_text or "N/A",
            atomic_clauses=[],
            reason="No constraint defined for this gate (auto-pass).",
        )

    if llm_caller is not None:
        llm_result = await llm_caller(gate, action, rule_text, hydrated_customer)
    else:
        llm_result = await _call_gemini_subagent(
            gate,
            action,
            rule_text,
            hydrated_customer,
            domain_glossary=domain_glossary,
            cost_tracker=cost_tracker,
        )

    return _apply_fail_closed_guard(gate=gate, rule_text=rule_text, llm_result=llm_result)


async def evaluate_gate_batch(
    gate: PolicyGate,
    actions: list[Action],
    hydrated_customer: dict[str, Any],
    domain_glossary: str = "",
    llm_caller: SubAgentCaller | None = None,
    cost_tracker: RunCostTracker | None = None,
) -> dict[str, GateVerdict]:
    """Evaluate a single policy gate across all requested candidate actions."""
    if not actions:
        return {}

    if llm_caller is not None:
        verdicts = await asyncio.gather(
            *[
                evaluate_action_gate(
                    gate=gate,
                    action=action,
                    hydrated_customer=hydrated_customer,
                    domain_glossary=domain_glossary,
                    llm_caller=llm_caller,
                )
                for action in actions
            ]
        )
        return {action.action_id: verdict for action, verdict in zip(actions, verdicts)}

    results: dict[str, GateVerdict] = {}
    non_vacuous: list[Action] = []

    for action in actions:
        rule_text = get_rule_for_gate(action, gate.gate_id)
        if is_vacuous_rule(rule_text):
            results[action.action_id] = GateVerdict(
                gate=gate.gate_id,
                gate_label=gate.label,
                status="PASS",
                evaluated_rule=rule_text or "N/A",
                atomic_clauses=[],
                reason="No constraint defined for this gate (auto-pass).",
            )
        else:
            non_vacuous.append(action)

    if non_vacuous:
        batched = await _call_gemini_gate_batch(
            gate=gate,
            actions=non_vacuous,
            hydrated_customer=hydrated_customer,
            domain_glossary=domain_glossary,
            cost_tracker=cost_tracker,
        )
        for action in non_vacuous:
            rule_text = get_rule_for_gate(action, gate.gate_id)
            llm_res = batched.get(action.action_id)
            if llm_res is None:
                results[action.action_id] = await evaluate_action_gate(
                    gate=gate,
                    action=action,
                    hydrated_customer=hydrated_customer,
                    domain_glossary=domain_glossary,
                    cost_tracker=cost_tracker,
                )
            else:
                results[action.action_id] = _apply_fail_closed_guard(
                    gate=gate,
                    rule_text=rule_text,
                    llm_result=llm_res,
                )

    return results
