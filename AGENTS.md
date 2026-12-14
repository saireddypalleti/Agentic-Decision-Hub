# AGENTS.md — Agentic Glass-Box Decisioning Harness (Phase 1 + Phase 2)

## 1. Project Overview & Phase Boundaries
This repository implements a Pega CDH-inspired **Multi-Context Glass-Box AI Decision Engine** across two active phases:

- **Phase 1 (Implemented — Preserve 100%):**
  - **Generic Multi-Context Architecture (`Template`):** Isolated workspaces (`tpl_generic` system default + `tpl_banking` Retail Banking Reference + user-created Contexts via Guided Wizard).
  - **Configurable N-Gate Policy Funnel:** Defaults to Pega CDH's 4 gates (**Eligibility**, **Applicability**, **Suitability**, **Contact Policy**) stored dynamically in `PolicyGate` and `Action.rules_json`, with enable/disable, reorder, and custom gates.
  - **Glass-Box Verification:** Full Entity Context visibility, deterministic 30-day telemetry rollup, Zero Cold-Start defaults, Vacuous Truth (`N/A`) 0-token shortcuts, Fail-Closed `MISSING_DATA` guards, and `FULL_AUDIT` vs `SEQUENTIAL_PRUNING` SSE streaming.
- **Phase 2 (Active Build — Unlocked):**
  - **4-Level Action Taxonomy:** `Issue` -> `Group` -> `Action` -> `Treatment` (channel-specific creatives for `WEB`, `MOBILE`, `EMAIL`, `SMS`, `AGENT`), scoped by `template_id`, with hierarchical levers ($L_{\text{eff}} = L_{\text{issue}} \times L_{\text{group}} \times L_{\text{action}}$).
  - **Pluggable Per-Context Propensity Engine (`propensity.py`):** Each Context selects `LLM_RUBRIC`, `TELEMETRY_BAYESIAN_LLM`, or `EXTERNAL_ML_WEBHOOK` to compute $P \in [0.00, 1.00]$ **strictly on actions surviving the N-Gate Policy Funnel and Channel Treatment check**.
  - **Deterministic Top-K NBA Arbitration:** Python computes $\text{Priority} = \text{round}(P \times V \times C \times L_{\text{eff}}, 2)$, ranks Top-K surviving actions, and resolves the winning Action + Channel Treatment.

> **Phase 3 Boundary:** Keep `context_weight` ($C$) fixed at **`1.0`** across all Phase 2 runs (`C = 1.00x`). Do NOT dynamically compute AI Context Weight from live session signals until Phase 3.

---

## 2. Tech Stack & Runtime Conventions
- **Backend (`/backend`):** Python 3.12+ (compatible with 3.15+), FastAPI, Pydantic v2, SQLModel (SQLite), `sse-starlette`, `google-genai` SDK, `httpx`, `pytest`.
- **Frontend (`/frontend`):** Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS v4, Lucide Icons.
- **Launcher:** `.\start.ps1` runs FastAPI (`port 8000`) and Next.js (`port 3000`).
- **Models (via `backend/.env`):**
  - `GEMINI_API_KEY`: Required environment variable.
  - `HARNESS_MODEL`: Orchestrator LLM (e.g., `gemini-3.5-flash-lite` or `gemini-2.5-flash`).
  - `SUBAGENT_MODEL`: Batched gate & rubric evaluator (e.g., `gemini-3.5-flash-lite` or `gemini-2.5-flash-lite`).
- **LLM Determinism & Model Compatibility:**
  - Always use `temperature=0.0`, `response_mime_type="application/json"`, and strict Pydantic `response_schema`.
  - Apply `ThinkingConfig(thinking_budget=0)` **conditionally ONLY when the model name starts with `gemini-2.5`**; omit `thinking_config` for `gemini-3.5+` models.
  - Preserve automatic retry with backoff on `429 RESOURCE_EXHAUSTED` and `503 UNAVAILABLE`.

---

## 3. Monorepo Directory Structure
```text
Customer Decisining Harness/
├── AGENTS.md
├── PHASE2_SPEC.md                # Detailed Phase 2 Taxonomy, Propensity & Arbitration spec
├── start.ps1                     # Single-command launcher (FastAPI :8000 + Next.js :3000)
├── backend/
│   ├── requirements.txt
│   ├── app/
│   │   ├── main.py               # Multi-Context REST CRUD, /api/mock-ml/score, & SSE evaluate
│   │   ├── config.py             # Env settings (GEMINI_API_KEY, HARNESS_MODEL, SUBAGENT_MODEL)
│   │   ├── db.py                 # SQLite engine, safe column migrations, & idempotent seed_db()
│   │   ├── models.py             # Template, PolicyGate, TaxonomyIssue, TaxonomyGroup, Action, Customer, InteractionLog, DecisionRun
│   │   ├── schemas.py            # Pydantic v2 contracts for Gates, Taxonomy, Propensity, Arbitration & DecisionLedger
│   │   └── services/
│   │       ├── telemetry.py      # Deterministic 30d impression/click rollup + cold-start zero seeding
│   │       ├── subagents.py      # Batched structured N-gate evaluators + vacuous & fail-closed guards
│   │       ├── propensity.py     # Pluggable scorers: LLM_RUBRIC, TELEMETRY_BAYESIAN_LLM, EXTERNAL_ML_WEBHOOK
│   │       └── harness.py        # Dynamic N-Gate LLM Harness + Channel filter + Top-K Python Arbitrator
│   └── tests/
│       └── test_engine.py        # Automated tests for Phase 1 invariants + Phase 2 taxonomy, propensity & arbitration
└── frontend/
    ├── package.json
    └── src/
        ├── app/
        │   ├── layout.tsx
        │   ├── page.tsx          # Workbench (/): Channel selector, SSE stepper, Top-K Leaderboard, Matrix, EvidenceDrawer
        │   ├── taxonomy/page.tsx # Taxonomy (/taxonomy): Visual Issue -> Group hierarchy & hierarchical lever sliders
        │   ├── gates/page.tsx    # Policy Gates (/gates): Enable/disable, reorder, custom gates, Domain Glossary
        │   ├── actions/page.tsx  # Actions & Rules (/actions): Taxonomy links, Value (V), Lever (L), Treatments & Gate rules
        │   └── customers/page.tsx# Entities (/customers): AttributeBuilder, Raw JSON & 30d Telemetry Simulator
        ├── components/
        │   ├── AppShell.tsx
        │   ├── TopControlBar.tsx
        │   ├── Customer360.tsx
        │   ├── ExecutionTimeline.tsx
        │   ├── ArbitrationLeaderboard.tsx
        │   ├── FunnelMatrix.tsx
        │   ├── EvidenceDrawer.tsx
        │   ├── TemplateWizardModal.tsx
        │   └── TemplateSettingsModal.tsx
        └── lib/
            ├── types.ts          # Mirrors backend Pydantic schemas
            └── api.ts            # Multi-context REST helpers + POST SSE stream consumer
```

---

## 4. Core Domain Rules & Edge-Case Semantics

1. **Strict Multi-Context (`template_id`) Isolation:**
   - Every query and write across `PolicyGate`, `TaxonomyIssue`, `TaxonomyGroup`, `Action`, `Customer`, `InteractionLog`, and `DecisionRun` MUST filter by `template_id`. System default Context (`tpl_generic`) cannot be deleted.

2. **Full Entity Context Visibility (Forgiving Column Placement):**
   - `build_hydrated_customer_snapshot()` merges `customer_id`, `full_name`, `profile_json`, and `interaction_summary_30d` into one immutable JSON snapshot.
   - Pass the **entire hydrated Entity JSON** to EVERY enabled gate sub-agent so misplaced rules (e.g., a credit-score condition placed inside Eligibility) evaluate accurately.

3. **Deterministic 30-Day Telemetry Rollup & Zero Cold-Start (`telemetry.py`):**
   - Never let an LLM count raw timestamp rows or compute date diffs.
   - Pre-seed every active `action_id` with `{ "impressions_30d": 0, "clicks_30d": 0, "days_since_last_impression": null }` before scanning 30-day `InteractionLog` events so cold-start actions never trigger `MISSING_DATA`.

4. **Three-Valued Atomic Logic & Fail-Closed `MISSING_DATA`:**
   - Decompose rules into `atomic_clauses` (`clause_text`, `result`: `"TRUE" | "FALSE" | "UNKNOWN"`, `cited_field`, `cited_value`).
   - `_apply_fail_closed_guard()` deterministically coerces any `PASS` verdict containing an unresolved `UNKNOWN` clause on non-`OR` rules to `"MISSING_DATA"`.
   - **Survivorship Rule:** An action survives the funnel ONLY if it has an enabled Treatment for the requested `channel` (when `channel != "ALL"`) AND all enabled Policy Gates return `"PASS"`.

5. **Vacuous Truth Shortcut on Empty Rules:**
   - If a gate's rule string is empty, whitespace, `"None"`, `"N/A"`, or `"NA"`, deterministically return `status = "PASS"` with `"No constraint defined for this gate (auto-pass)."` using **0 LLM calls**.

6. **Dual Execution Modes (`FULL_AUDIT` vs `SEQUENTIAL_PRUNING`):**
   - `FULL_AUDIT`: Evaluates all active candidate actions across all enabled gates.
   - `SEQUENTIAL_PRUNING`: Forwards only `PASS` actions to downstream gates, marking remaining gates `"SKIPPED"` (`"Skipped due to prior failure at <Gate>"`) and tracking `checks_executed` vs `checks_skipped`.

7. **Zero LLM Arithmetic in Propensity & Arbitration (`propensity.py` & `harness.py`):**
   - Run Propensity **only on surviving actions** ($\vert{}S_{\text{final}}\vert{} > 0$). Rejected actions keep `propensity_score = None` and `arbitration = None`.
   - Clamp rubric sub-scores, compute Bayesian Beta priors ($P_{\text{base}} = \frac{\text{clicks}_{30d} + \alpha}{\text{impressions}_{30d} + \alpha + \beta}$), compute $L_{\text{eff}} = L_{\text{issue}} \times L_{\text{group}} \times L_{\text{action}}$, calculate $\text{Priority} = \text{round}(P \times V \times 1.0 \times L_{\text{eff}}, 2)$, and sort Top-K rankings deterministically in Python.

8. **Live SSE Streaming:**
   - Stream `snapshot_ready`, `gate_started`, `gate_completed`, `propensity_started`, `propensity_completed` (or `propensity_skipped`), and `decision_finalized` over `asyncio.Queue`.

---

## 5. Core Pydantic Schema Contracts (`schemas.py`)

- `AtomicClause`: `clause_text: str`, `result: Literal["TRUE", "FALSE", "UNKNOWN"]`, `cited_field: str`, `cited_value: str`
- `GateVerdict`: `gate: str`, `gate_label: Optional[str]`, `status: Literal["PASS", "FAIL", "MISSING_DATA", "SKIPPED"]`, `evaluated_rule: str`, `atomic_clauses: list[AtomicClause]`, `reason: str`
- `TreatmentSchema`: `treatment_id: str`, `channel: Literal["WEB", "MOBILE", "EMAIL", "SMS", "AGENT"]`, `headline: str`, `cta_text: str`, `enabled: bool = True`
- `PropensityDriver`: `label: str`, `score_contribution: float`, `max_weight: Optional[float] = None`, `detail: str`
- `ArbitrationBreakdown`:
  - `propensity_mode_used: Literal["LLM_RUBRIC", "TELEMETRY_BAYESIAN_LLM", "EXTERNAL_ML_WEBHOOK"]`
  - `fallback_triggered: bool = False`
  - `base_prior: Optional[float] = None`
  - `llm_delta: Optional[float] = None`
  - `final_propensity: float`
  - `business_value: float`
  - `context_weight: float = 1.0`
  - `issue_lever: float = 1.0`
  - `group_lever: float = 1.0`
  - `action_lever: float = 1.0`
  - `effective_lever: float`
  - `priority_score: float`
  - `rank: int`
  - `selected_treatment: Optional[TreatmentSchema] = None`
  - `drivers: list[PropensityDriver]`
  - `rationale: str`
- `ActionAuditRecord`:
  - `action_id: str`, `title: str`, `issue_name: Optional[str] = None`, `group_name: Optional[str] = None`
  - `survived_funnel: bool`, `primary_blocking_gate: Optional[str]`
  - `gates: dict[str, GateVerdict]`
  - `propensity_score: Optional[float] = None`
  - `priority_score: Optional[float] = None`
  - `rank: Optional[int] = None`
  - `arbitration: Optional[ArbitrationBreakdown] = None`
- `DecisionLedger`:
  - `decision_run_id: str`, `template_id: str`, `customer_id: str`, `requested_channel: str = "ALL"`
  - `execution_mode: Literal["FULL_AUDIT", "SEQUENTIAL_PRUNING"]`
  - `propensity_mode: str`, `top_k: int`
  - `total_candidates: int`, `surviving_action_ids: list[str]`, `rejected_action_ids: list[str]`
  - `winning_action_id: Optional[str] = None`, `winning_treatment: Optional[TreatmentSchema] = None`, `top_k_action_ids: list[str] = []`
  - `checks_executed: int`, `checks_skipped: int`
  - `audit_records: list[ActionAuditRecord]`

---

## 6. Reference Seed Data Invariants (`db.py`)
Maintain idempotent seeding for both **`tpl_generic`** (System Default, `propensity_mode="LLM_RUBRIC"`) and **`tpl_banking`** (Retail Banking Reference, `propensity_mode="TELEMETRY_BAYESIAN_LLM"`), preserving all 4 `tpl_banking` customers (`CUST_101` Aarav Reddy, `CUST_102` Sneha Rao, `CUST_103` Vikram Nair, `CUST_104` Meera Joshi with `null` income/credit score) and all 5 actions (`ACT_CC_PLATINUM`, `ACT_PERSONAL_LOAN`, `ACT_HOME_LOAN`, `ACT_WEALTH_FD` with misplaced credit-score rule in Eligibility, and `ACT_APP_AUTOPAY` with vacuous `"N/A"` Suitability) enriched with Issues, Groups, Business Values ($V$), Levers ($L$), and Channel Treatments.