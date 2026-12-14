import asyncio
import json
import re
import time
import uuid
from datetime import datetime, timezone
from typing import Any

import httpx
from google.genai import types
from sqlmodel import Session

from app.config import settings
from app.models import (
    Action,
    Customer,
    DecisionRun,
    InteractionLog,
    PolicyGate,
    TaxonomyGroup,
    TaxonomyIssue,
)
from app.schemas import (
    ActionAuditRecord,
    ArbitrationBreakdown,
    DecisionLedger,
    ExecutionMode,
    GateMeta,
    GateVerdict,
    PropensityMode,
    RequestedChannel,
    RunCostSummary,
    TreatmentSchema,
)
from app.services.cost_tracker import RunCostTracker
from app.services.propensity import (
    BayesianDeltaCaller,
    LLMRubricCaller,
    PropensityEvaluationResult,
    evaluate_propensity_batch,
)
from app.services.subagents import (
    SubAgentCaller,
    evaluate_gate_batch,
    get_genai_client,
    get_rule_for_gate,
    should_use_thinking_budget_zero,
)
from app.services.telemetry import build_hydrated_customer_snapshot


def get_action_treatments(action: Action) -> list[TreatmentSchema]:
    try:
        raw = json.loads(action.treatments_json or "[]")
        if not isinstance(raw, list):
            return []
        return [TreatmentSchema.model_validate(item) for item in raw]
    except Exception:
        return []


CHANNEL_PREFERENCE_ORDER: dict[str, int] = {
    "WEB": 0,
    "MOBILE": 1,
    "EMAIL": 2,
    "SMS": 3,
    "AGENT": 4,
}


def resolve_treatment_for_channel(
    treatments: list[TreatmentSchema],
    requested_channel: str,
) -> TreatmentSchema | None:
    enabled = [t for t in treatments if t.enabled]
    if not enabled:
        return None
    if requested_channel == "ALL":
        return min(
            enabled,
            key=lambda t: CHANNEL_PREFERENCE_ORDER.get(t.channel, 99),
        )
    for t in enabled:
        if t.channel == requested_channel:
            return t
    return None


def _tool_name_for_gate(gate_id: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_]", "_", gate_id).lower().strip("_")
    return f"gate_{slug}_agent"


def _build_dynamic_harness_tools(
    enabled_gates: list[PolicyGate],
) -> tuple[list[types.Tool], dict[str, PolicyGate]]:
    action_ids_schema = types.Schema(
        type=types.Type.OBJECT,
        properties={
            "action_ids": types.Schema(
                type=types.Type.ARRAY,
                items=types.Schema(type=types.Type.STRING),
                description="List of candidate action_ids to evaluate at this policy gate.",
            )
        },
        required=["action_ids"],
    )

    declarations: list[types.FunctionDeclaration] = []
    tool_to_gate: dict[str, PolicyGate] = {}

    for idx, gate in enumerate(enabled_gates, start=1):
        tool_name = _tool_name_for_gate(gate.gate_id)
        tool_to_gate[tool_name] = gate
        declarations.append(
            types.FunctionDeclaration(
                name=tool_name,
                description=f"Gate {idx} ({gate.label}): {gate.description or 'Evaluate policy rules for this gate.'}",
                parameters=action_ids_schema,
            )
        )

    return [types.Tool(function_declarations=declarations)], tool_to_gate


def _build_harness_system_prompt(
    execution_mode: ExecutionMode,
    enabled_gates: list[PolicyGate],
) -> str:
    tool_names = [_tool_name_for_gate(g.gate_id) for g in enabled_gates]
    tool_list_str = ", ".join(f"`{t}`" for t in tool_names)

    if execution_mode == "FULL_AUDIT":
        return (
            "You are the Main Orchestrator Harness for a domain-agnostic Glass-Box Next-Best-Action Decision Engine.\n"
            "Execution Mode: FULL_AUDIT.\n"
            f"You MUST call all {len(enabled_gates)} enabled policy sub-agent tools ({tool_list_str}) "
            "on ALL provided candidate `action_ids` in pipeline order.\n"
            "Do NOT prune or drop any action_ids between gates in FULL_AUDIT mode.\n"
            "Once all tools have been called and returned their verdicts, reply with a brief confirmation."
        )

    steps = "\n".join(
        f"{i}. Call `{t}` with {'all candidate `action_ids`' if i == 1 else f'ONLY `passing_action_ids` from step {i - 1}'}."
        for i, t in enumerate(tool_names, start=1)
    )
    return (
        "You are the Main Orchestrator Harness for a domain-agnostic Glass-Box Next-Best-Action Decision Engine.\n"
        "Execution Mode: SEQUENTIAL_PRUNING.\n"
        "Evaluate policy gates strictly one at a time in pipeline order:\n"
        f"{steps}\n"
        "If `passing_action_ids` becomes empty at any gate, stop calling downstream tools immediately.\n"
        "Once complete, reply with a brief confirmation."
    )


async def _emit(
    queue: asyncio.Queue[dict[str, Any]] | None, event: str, data: dict[str, Any]
) -> None:
    if queue is not None:
        await queue.put({"event": event, "data": data})


def compile_decision_ledger(
    decision_run_id: str,
    template_id: str,
    customer_id: str,
    execution_mode: ExecutionMode,
    enabled_gates: list[PolicyGate],
    actions: list[Action],
    verdicts_by_gate: dict[str, dict[str, GateVerdict]],
    requested_channel: str = "ALL",
    propensity_mode: str = "LLM_RUBRIC",
    top_k: int = 3,
    channel_blocked_ids: set[str] | None = None,
    issues_by_id: dict[str, TaxonomyIssue] | None = None,
    groups_by_id: dict[str, TaxonomyGroup] | None = None,
    arbitration_by_action: dict[str, ArbitrationBreakdown] | None = None,
    cost_summary: RunCostSummary | None = None,
) -> DecisionLedger:
    """Deterministically compile the authoritative DecisionLedger from dynamic gate verdicts & arbitration."""
    blocked_set = channel_blocked_ids or set()
    issues_map = issues_by_id or {}
    groups_map = groups_by_id or {}
    arb_map = arbitration_by_action or {}

    audit_records: list[ActionAuditRecord] = []
    surviving_action_ids: list[str] = []
    rejected_action_ids: list[str] = []
    checks_executed = 0
    checks_skipped = 0

    for action in actions:
        action_gates: dict[str, GateVerdict] = {}
        primary_blocking_gate: str | None = None
        is_channel_blocked = action.action_id in blocked_set

        if is_channel_blocked:
            primary_blocking_gate = "Channel_Availability"

        for gate in enabled_gates:
            verdict = verdicts_by_gate.get(gate.gate_id, {}).get(action.action_id)
            if verdict is not None:
                action_gates[gate.gate_id] = verdict
                if verdict.status == "SKIPPED":
                    checks_skipped += 1
                else:
                    checks_executed += 1
                    if verdict.status != "PASS" and primary_blocking_gate is None:
                        primary_blocking_gate = gate.label
            else:
                if is_channel_blocked:
                    skip_reason = (
                        f"Skipped: No enabled treatment configured for channel '{requested_channel}'."
                    )
                else:
                    blocker = primary_blocking_gate or "Prior Gate"
                    skip_reason = f"Skipped due to prior failure at {blocker}"
                skipped_verdict = GateVerdict(
                    gate=gate.gate_id,
                    gate_label=gate.label,
                    status="SKIPPED",
                    evaluated_rule=get_rule_for_gate(action, gate.gate_id),
                    atomic_clauses=[],
                    reason=skip_reason,
                )
                action_gates[gate.gate_id] = skipped_verdict
                checks_skipped += 1

        survived = (not is_channel_blocked) and all(
            action_gates[g.gate_id].status == "PASS" for g in enabled_gates
        )
        if survived:
            surviving_action_ids.append(action.action_id)
        else:
            rejected_action_ids.append(action.action_id)

        issue = issues_map.get(action.issue_id) if action.issue_id else None
        group = groups_map.get(action.group_id) if action.group_id else None
        arb = arb_map.get(action.action_id) if survived else None

        audit_records.append(
            ActionAuditRecord(
                action_id=action.action_id,
                title=action.title,
                issue_name=issue.name if issue else None,
                group_name=group.name if group else None,
                survived_funnel=survived,
                primary_blocking_gate=None if survived else primary_blocking_gate,
                gates=action_gates,
                propensity_score=arb.final_propensity if arb else None,
                priority_score=arb.priority_score if arb else None,
                rank=arb.rank if arb else None,
                arbitration=arb,
            )
        )

    # Order surviving_action_ids by rank when arbitration ran
    ranked_survivors = sorted(
        [r for r in audit_records if r.survived_funnel],
        key=lambda r: (
            r.rank if r.rank is not None else 999999,
            r.action_id,
        ),
    )
    ordered_surviving_ids = [r.action_id for r in ranked_survivors]
    winning_action_id = ordered_surviving_ids[0] if ordered_surviving_ids else None
    winning_treatment = (
        ranked_survivors[0].arbitration.selected_treatment
        if ranked_survivors and ranked_survivors[0].arbitration
        else None
    )
    top_k_action_ids = ordered_surviving_ids[: max(1, top_k)]

    return DecisionLedger(
        decision_run_id=decision_run_id,
        template_id=template_id,
        customer_id=customer_id,
        requested_channel=requested_channel,
        execution_mode=execution_mode,
        propensity_mode=propensity_mode,
        top_k=top_k,
        active_gates=[
            GateMeta(gate_id=g.gate_id, label=g.label, description=g.description)
            for g in enabled_gates
        ],
        total_candidates=len(actions),
        surviving_action_ids=ordered_surviving_ids,
        rejected_action_ids=rejected_action_ids,
        winning_action_id=winning_action_id,
        winning_treatment=winning_treatment,
        top_k_action_ids=top_k_action_ids,
        checks_executed=checks_executed,
        checks_skipped=checks_skipped,
        cost_summary=cost_summary,
        audit_records=audit_records,
    )


async def run_decision_harness(
    template_id: str,
    customer: Customer,
    enabled_gates: list[PolicyGate],
    actions: list[Action],
    logs: list[InteractionLog],
    execution_mode: ExecutionMode,
    domain_glossary: str = "",
    session: Session | None = None,
    event_queue: asyncio.Queue[dict[str, Any]] | None = None,
    subagent_caller: SubAgentCaller | None = None,
    use_llm_orchestrator: bool = True,
    requested_channel: RequestedChannel = "ALL",
    propensity_mode: PropensityMode = "LLM_RUBRIC",
    propensity_config: dict[str, Any] | None = None,
    top_k: int = 3,
    issues_by_id: dict[str, TaxonomyIssue] | None = None,
    groups_by_id: dict[str, TaxonomyGroup] | None = None,
    llm_rubric_caller: LLMRubricCaller | None = None,
    bayesian_delta_caller: BayesianDeltaCaller | None = None,
    propensity_http_client: httpx.AsyncClient | None = None,
) -> DecisionLedger:
    """Execute Channel filter -> Dynamic N-Gate Policy Funnel -> Propensity -> Top-K Arbitration."""
    if not enabled_gates:
        raise ValueError("At least one Policy Gate must be enabled to run the funnel.")

    ordered_gates = sorted(enabled_gates, key=lambda g: g.order_index)
    decision_run_id = f"run_{uuid.uuid4().hex[:12]}"
    issues_map = issues_by_id or {}
    groups_map = groups_by_id or {}
    cost_tracker = RunCostTracker()

    # 1. Deterministic Channel Treatment Availability pre-filter
    channel_blocked_ids: set[str] = set()
    channel_eligible_actions: list[Action] = []
    for action in actions:
        if requested_channel == "ALL":
            channel_eligible_actions.append(action)
        else:
            trt = resolve_treatment_for_channel(
                get_action_treatments(action), requested_channel
            )
            if trt is None:
                channel_blocked_ids.add(action.action_id)
            else:
                channel_eligible_actions.append(action)

    eligible_action_ids = [a.action_id for a in channel_eligible_actions]

    _, _, hydrated_snapshot = build_hydrated_customer_snapshot(
        customer=customer,
        actions=actions,
        logs=logs,
    )

    await _emit(
        event_queue,
        "snapshot_ready",
        {
            "decision_run_id": decision_run_id,
            "template_id": template_id,
            "customer_id": customer.customer_id,
            "full_name": customer.full_name,
            "requested_channel": requested_channel,
            "execution_mode": execution_mode,
            "propensity_mode": propensity_mode,
            "top_k": top_k,
            "active_gates": [
                {"gate_id": g.gate_id, "label": g.label, "description": g.description}
                for g in ordered_gates
            ],
            "total_candidates": len(actions),
            "channel_blocked_action_ids": sorted(channel_blocked_ids),
            "candidate_actions": [
                {
                    "action_id": a.action_id,
                    "title": a.title,
                    "category": a.category,
                    "issue_name": (
                        issues_map[a.issue_id].name
                        if a.issue_id and a.issue_id in issues_map
                        else None
                    ),
                    "group_name": (
                        groups_map[a.group_id].name
                        if a.group_id and a.group_id in groups_map
                        else None
                    ),
                }
                for a in actions
            ],
            "hydrated_snapshot": hydrated_snapshot,
        },
    )

    verdicts_by_gate: dict[str, dict[str, GateVerdict]] = {
        g.gate_id: {} for g in ordered_gates
    }

    async def execute_gate_tool(
        gate: PolicyGate, requested_ids: list[str]
    ) -> dict[str, Any]:
        requested_set = set(requested_ids) - channel_blocked_ids
        target_actions = [a for a in channel_eligible_actions if a.action_id in requested_set]
        target_ids = [a.action_id for a in target_actions]

        await _emit(
            event_queue,
            "gate_started",
            {"gate": gate.gate_id, "gate_label": gate.label, "action_ids": target_ids},
        )
        t0 = time.perf_counter()

        gate_verdicts = await evaluate_gate_batch(
            gate=gate,
            actions=target_actions,
            hydrated_customer=hydrated_snapshot,
            domain_glossary=domain_glossary,
            llm_caller=subagent_caller,
            cost_tracker=cost_tracker,
        )
        verdicts_by_gate[gate.gate_id].update(gate_verdicts)

        passing_ids = [
            aid for aid in target_ids if gate_verdicts[aid].status == "PASS"
        ]
        duration_ms = int((time.perf_counter() - t0) * 1000)

        await _emit(
            event_queue,
            "gate_completed",
            {
                "gate": gate.gate_id,
                "gate_label": gate.label,
                "verdicts": {aid: v.model_dump() for aid, v in gate_verdicts.items()},
                "passing_action_ids": passing_ids,
                "duration_ms": duration_ms,
            },
        )
        return {
            "gate": gate.gate_id,
            "evaluated_action_ids": target_ids,
            "passing_action_ids": passing_ids,
            "statuses": {aid: v.status for aid, v in gate_verdicts.items()},
        }

    # 2. Run N-Gate Policy Funnel on channel-eligible candidates
    if eligible_action_ids:
        if use_llm_orchestrator:
            client = get_genai_client()
            tools, tool_to_gate = _build_dynamic_harness_tools(ordered_gates)
            system_prompt = _build_harness_system_prompt(execution_mode, ordered_gates)

            contents: list[types.Content] = [
                types.Content(
                    role="user",
                    parts=[
                        types.Part.from_text(
                            text=(
                                f"Evaluate entity `{customer.customer_id}` ({customer.full_name}) "
                                f"in `{execution_mode}` mode across candidate action_ids: "
                                f"{json.dumps(eligible_action_ids)}."
                            )
                        )
                    ],
                )
            ]

            harness_config_kwargs: dict[str, Any] = {
                "system_instruction": system_prompt,
                "tools": tools,
                "temperature": 0.0,
            }
            if should_use_thinking_budget_zero(settings.HARNESS_MODEL):
                harness_config_kwargs["thinking_config"] = types.ThinkingConfig(
                    thinking_budget=0
                )

            max_turns = max(8, len(ordered_gates) + 4)
            for _ in range(max_turns):
                response = None
                for attempt in range(3):
                    try:
                        response = await client.aio.models.generate_content(
                            model=settings.HARNESS_MODEL,
                            contents=contents,
                            config=types.GenerateContentConfig(**harness_config_kwargs),
                        )
                        cost_tracker.record_usage(
                            "Orchestrator Harness",
                            settings.HARNESS_MODEL,
                            response.usage_metadata,
                        )
                        break
                    except Exception as exc:
                        err_str = str(exc)
                        if (
                            any(
                                k in err_str
                                for k in ("429", "RESOURCE_EXHAUSTED", "503", "UNAVAILABLE")
                            )
                            and attempt < 2
                        ):
                            await asyncio.sleep(3.0 * (attempt + 1))
                            continue
                        raise
                assert response is not None

                function_calls = response.function_calls or []
                if not function_calls:
                    break

                if response.candidates and response.candidates[0].content:
                    contents.append(response.candidates[0].content)

                tool_response_parts: list[types.Part] = []
                for fc in function_calls:
                    tool_name = fc.name
                    gate = tool_to_gate.get(tool_name)
                    raw_args = dict(fc.args) if fc.args else {}
                    req_ids = list(raw_args.get("action_ids") or [])

                    if gate is None:
                        result_payload = {"error": f"Unknown tool: {tool_name}"}
                    else:
                        if execution_mode == "FULL_AUDIT":
                            req_ids = eligible_action_ids
                        result_payload = await execute_gate_tool(gate, req_ids)

                    tool_response_parts.append(
                        types.Part.from_function_response(
                            name=tool_name,
                            response=result_payload,
                        )
                    )

                contents.append(types.Content(role="user", parts=tool_response_parts))

            # Safety net: complete any unevaluated required gates deterministically
            if execution_mode == "FULL_AUDIT":
                for gate in ordered_gates:
                    missing_ids = [
                        aid
                        for aid in eligible_action_ids
                        if aid not in verdicts_by_gate[gate.gate_id]
                    ]
                    if missing_ids:
                        await execute_gate_tool(gate, missing_ids)
            else:
                surviving = list(eligible_action_ids)
                for gate in ordered_gates:
                    if not surviving:
                        break
                    missing_ids = [
                        aid for aid in surviving if aid not in verdicts_by_gate[gate.gate_id]
                    ]
                    if missing_ids:
                        await execute_gate_tool(gate, missing_ids)
                    surviving = [
                        aid
                        for aid in surviving
                        if verdicts_by_gate[gate.gate_id].get(aid)
                        and verdicts_by_gate[gate.gate_id][aid].status == "PASS"
                    ]
        else:
            if execution_mode == "FULL_AUDIT":
                for gate in ordered_gates:
                    await execute_gate_tool(gate, eligible_action_ids)
            else:
                surviving = list(eligible_action_ids)
                for gate in ordered_gates:
                    if not surviving:
                        break
                    res = await execute_gate_tool(gate, surviving)
                    surviving = res["passing_action_ids"]

    # 3. Identify Funnel Survivors
    surviving_actions: list[Action] = [
        a
        for a in channel_eligible_actions
        if all(
            verdicts_by_gate[g.gate_id].get(a.action_id) is not None
            and verdicts_by_gate[g.gate_id][a.action_id].status == "PASS"
            for g in ordered_gates
        )
    ]

    # 4. Pluggable Propensity & Deterministic Python Arbitration (strictly on survivors)
    arbitration_by_action: dict[str, ArbitrationBreakdown] = {}
    if surviving_actions:
        await _emit(
            event_queue,
            "propensity_started",
            {
                "propensity_mode": propensity_mode,
                "requested_channel": requested_channel,
                "surviving_action_ids": [a.action_id for a in surviving_actions],
            },
        )
        t_prop = time.perf_counter()

        prop_results: dict[str, PropensityEvaluationResult] = (
            await evaluate_propensity_batch(
                propensity_mode=propensity_mode,
                propensity_config=propensity_config,
                template_id=template_id,
                customer_id=customer.customer_id,
                requested_channel=requested_channel,
                actions=surviving_actions,
                hydrated_customer=hydrated_snapshot,
                domain_glossary=domain_glossary,
                llm_rubric_caller=llm_rubric_caller,
                bayesian_delta_caller=bayesian_delta_caller,
                http_client=propensity_http_client,
                cost_tracker=cost_tracker,
            )
        )

        # Deterministic P * V * C(1.0) * L_eff computation in Python
        scored_rows: list[tuple[Action, PropensityEvaluationResult, float, float, float, float, float]] = []
        for action in surviving_actions:
            pres = prop_results[action.action_id]
            issue = issues_map.get(action.issue_id) if action.issue_id else None
            group = groups_map.get(action.group_id) if action.group_id else None
            issue_lever = float(issue.issue_lever) if issue else 1.0
            group_lever = float(group.group_lever) if group else 1.0
            action_lever = float(action.action_lever)
            effective_lever = round(issue_lever * group_lever * action_lever, 4)
            context_weight = 1.0  # Fixed at 1.0x across all Phase 2 runs (Phase 3 boundary)
            business_value = float(action.business_value)
            priority_score = round(
                pres.final_propensity * business_value * context_weight * effective_lever,
                2,
            )
            scored_rows.append(
                (
                    action,
                    pres,
                    issue_lever,
                    group_lever,
                    action_lever,
                    effective_lever,
                    priority_score,
                )
            )

        scored_rows.sort(
            key=lambda row: (-row[6], -row[1].final_propensity, row[0].action_id)
        )

        for rank_idx, (
            action,
            pres,
            issue_lever,
            group_lever,
            action_lever,
            effective_lever,
            priority_score,
        ) in enumerate(scored_rows, start=1):
            selected_trt = resolve_treatment_for_channel(
                get_action_treatments(action), requested_channel
            )
            arbitration_by_action[action.action_id] = ArbitrationBreakdown(
                propensity_mode_used=pres.propensity_mode_used,
                fallback_triggered=pres.fallback_triggered,
                base_prior=pres.base_prior,
                llm_delta=pres.llm_delta,
                final_propensity=pres.final_propensity,
                business_value=float(action.business_value),
                context_weight=1.0,
                issue_lever=issue_lever,
                group_lever=group_lever,
                action_lever=action_lever,
                effective_lever=effective_lever,
                priority_score=priority_score,
                rank=rank_idx,
                selected_treatment=selected_trt,
                drivers=pres.drivers,
                rationale=pres.rationale,
            )

        prop_duration_ms = int((time.perf_counter() - t_prop) * 1000)
        await _emit(
            event_queue,
            "propensity_completed",
            {
                "propensity_mode": propensity_mode,
                "duration_ms": prop_duration_ms,
                "winning_action_id": scored_rows[0][0].action_id,
                "top_k_action_ids": [r[0].action_id for r in scored_rows[: max(1, top_k)]],
                "ranked_scores": [
                    {
                        "action_id": r[0].action_id,
                        "rank": arbitration_by_action[r[0].action_id].rank,
                        "propensity": r[1].final_propensity,
                        "priority_score": r[6],
                    }
                    for r in scored_rows
                ],
            },
        )
    else:
        await _emit(
            event_queue,
            "propensity_skipped",
            {
                "propensity_mode": propensity_mode,
                "reason": "0 actions survived the channel & policy funnel; propensity scoring skipped.",
            },
        )

    ledger = compile_decision_ledger(
        decision_run_id=decision_run_id,
        template_id=template_id,
        customer_id=customer.customer_id,
        execution_mode=execution_mode,
        enabled_gates=ordered_gates,
        actions=actions,
        verdicts_by_gate=verdicts_by_gate,
        requested_channel=requested_channel,
        propensity_mode=propensity_mode,
        top_k=top_k,
        channel_blocked_ids=channel_blocked_ids,
        issues_by_id=issues_map,
        groups_by_id=groups_map,
        arbitration_by_action=arbitration_by_action,
        cost_summary=cost_tracker.to_summary(),
    )

    if session is not None:
        run_record = DecisionRun(
            decision_run_id=decision_run_id,
            template_id=template_id,
            customer_id=customer.customer_id,
            execution_mode=execution_mode,
            created_at_utc=datetime.now(timezone.utc),
            ledger_json=ledger.model_dump_json(),
        )
        session.add(run_record)
        session.commit()

    await _emit(event_queue, "decision_finalized", ledger.model_dump())
    return ledger
