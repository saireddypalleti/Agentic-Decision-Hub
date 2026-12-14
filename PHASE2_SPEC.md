# PHASE2_SPEC.md — Action Taxonomy, Pluggable Propensity & NBA Arbitration

## 1. Phase 2 Scope & Non-Breaking Rules
Extend the existing Phase 1 Multi-Context Agentic Decisioning Harness with:
1. **4-Level Pega CDH Action Taxonomy:** `Issue` -> `Group` -> `Action` -> `Treatment` (channel-specific creatives), isolated per `template_id`.
2. **Pluggable Per-Context Propensity Engine (Option C):** End users select one of 3 scoring strategies per Context (`LLM_RUBRIC`, `TELEMETRY_BAYESIAN_LLM`, `EXTERNAL_ML_WEBHOOK`) to compute $P \in [0.00, 1.00]$ ONLY on actions that survive the N-Gate Policy Funnel.
3. **Deterministic Top-K NBA Arbitration:** Compute $\text{Priority} = \text{round}(P \times V \times C \times L_{\text{eff}}, 2)$ in Python, rank surviving actions, and resolve the winning Action + Channel Treatment.
4. **Phase 3 Boundary:** Keep `context_weight: float = 1.0` fixed across all runs and visible in the Glass-Box formula (`C: 1.00x [Phase 3]`). Do NOT dynamically compute AI Context Weight in Phase 2.
5. **Backward Compatibility:** All Phase 1 unit tests, dynamic N-gate rules, `FULL_AUDIT` vs `SEQUENTIAL_PRUNING` modes, vacuous rule shortcuts, and fail-closed `MISSING_DATA` guards must remain 100% intact.

---

## 2. Database & Model Extensions (`backend/app/models.py` & `db.py`)

### A. New Taxonomy Tables (Scoped by `template_id`)
1. **`TaxonomyIssue`:**
   - `issue_id` (PK, str), `template_id` (FK, indexed), `name` (str, e.g., `"Acquisition"`, `"Retention"`, `"Service"`), `description` (str), `issue_lever` (float, default `1.0`), `order_index` (int).
2. **`TaxonomyGroup`:**
   - `group_id` (PK, str), `template_id` (FK, indexed), `issue_id` (FK -> `TaxonomyIssue.issue_id`), `name` (str, e.g., `"Mortgages"`, `"Credit Cards"`, `"Deposits"`), `description` (str), `group_lever` (float, default `1.0`), `order_index` (int).

### B. Extensions to Existing `Template` Table
- `propensity_mode`: `str` — `"LLM_RUBRIC" | "TELEMETRY_BAYESIAN_LLM" | "EXTERNAL_ML_WEBHOOK"`
  - Seed default: `"LLM_RUBRIC"` for `tpl_generic`, `"TELEMETRY_BAYESIAN_LLM"` for `tpl_banking`.
- `propensity_config_json`: `dict` (SQLModel JSON column) storing mode-specific configuration:
  - `LLM_RUBRIC`: `{ "custom_instructions": str, "dimensions": [{ "id": "intent", "label": "Behavioral & Click Intent", "max_weight": 0.35 }, { "id": "fit", "label": "Profile & Eligibility Margin", "max_weight": 0.30 }, { "id": "complementarity", "label": "Portfolio Complementarity", "max_weight": 0.20 }, { "id": "urgency", "label": "Recency & Timing", "max_weight": 0.15 }] }`
  - `TELEMETRY_BAYESIAN_LLM`: `{ "prior_alpha": 1.0, "prior_beta": 9.0, "min_delta": -0.15, "max_delta": 0.25, "custom_instructions": str }`
  - `EXTERNAL_ML_WEBHOOK`: `{ "endpoint_url": "http://localhost:8000/api/mock-ml/score", "auth_header": "", "timeout_ms": 1500, "explain_with_llm": True, "fallback_mode": "LLM_RUBRIC" }`
- `default_top_k`: `int` (default `3`).

### C. Extensions to Existing `Action` Table
- `issue_id`: `Optional[str]` (FK to `TaxonomyIssue`)
- `group_id`: `Optional[str]` (FK to `TaxonomyGroup`)
- `business_value`: `float` (default `100.0` — Action Value $V$)
- `action_lever`: `float` (default `1.0` — Action Business Lever $L_{\text{action}}$)
- `treatments_json`: `list[dict]` storing channel treatments on each Action:
  ```json
  [
    {
      "treatment_id": "TRT_HOME_WEB",
      "channel": "WEB",
      "headline": "Pre-Approved Prime Home Loan at 8.45% APR",
      "cta_text": "Calculate Instant Eligibility",
      "enabled": true
    }
  ]
  ```
  Supported standard channels: `"WEB"`, `"MOBILE"`, `"EMAIL"`, `"SMS"`, `"AGENT"`.

### D. Auto-Migration & Seed Enrichment (`db.py`)
- Add lightweight SQLite `ALTER TABLE` column checks on startup so existing `app.db` instances upgrade cleanly without crashing, and seed rich Issues (`Acquisition`, `Retention`, `Engagement`), Groups, Business Values ($V$), Levers, and multi-channel Treatments for both `tpl_generic` and `tpl_banking`.

---

## 3. Pluggable Propensity Engine (`backend/app/services/propensity.py`)

Create a dedicated `propensity.py` service invoked by `harness.py` **only on surviving actions** ($\vert{}S_{\text{final}}\vert{} > 0$):

1. **Strategy 1 — `LLM_RUBRIC`:**
   - Single batched structured Gemini call (`SUBAGENT_MODEL` or `HARNESS_MODEL`, `temperature=0.0`) evaluating all surviving actions against `dimensions` in `propensity_config_json` and the full hydrated Entity JSON.
   - Python clamps each dimension score to `[0.0, dim.max_weight]` and sums them deterministically to produce `final_propensity` $\in [0.00, 1.00]$.

2. **Strategy 2 — `TELEMETRY_BAYESIAN_LLM`:**
   - **Step 1 (Python Deterministic Prior):** From `interaction_summary_30d[action_id]`, compute:
     $$P_{\text{base}} = \frac{\text{clicks}_{30d} + \alpha}{\text{impressions}_{30d} + \alpha + \beta}$$
   - **Step 2 (Batched LLM Context Delta):** LLM inspects the hydrated Entity JSON + Action metadata + $P_{\text{base}}$, returning `llm_delta` bounded to `[min_delta, max_delta]` and citing exact entity attributes/signals.
   - **Step 3 (Python Clamp):** `final_propensity = round(min(max(p_base + clamped_delta, 0.01), 0.99), 4)`.

3. **Strategy 3 — `EXTERNAL_ML_WEBHOOK`:**
   - `httpx.AsyncClient` POSTs `{ "template_id", "channel", "entity": hydrated_snapshot, "action_ids": surviving_ids }` to `endpoint_url`.
   - Expected response: `{ "scores": { "<action_id>": { "propensity": 0.42, "top_features": [{"feature": "credit_score", "impact": "+0.14"}] } } }`.
   - If `explain_with_llm == True`, run one batched Gemini call turning `top_features` into a crisp Glass-Box rationale; otherwise format `top_features` deterministically. On HTTP failure/timeout, automatically fall back to `fallback_mode` and set `fallback_triggered = True` in the audit record.
   - Provide a built-in `POST /api/mock-ml/score` route in `main.py` using deterministic feature hashing/heuristics over entity attributes so end users can test `EXTERNAL_ML_WEBHOOK` immediately with zero external setup.

---

## 4. Channel Treatment Resolution & Arbitration (`harness.py` & `schemas.py`)

### Channel Filter (`requested_channel` in `EvaluateDecisionRequest`)
- `EvaluateDecisionRequest` accepts `channel: str = "ALL"` (`"ALL" | "WEB" | "MOBILE" | "EMAIL" | "SMS" | "AGENT"`) and `top_k: Optional[int] = None`.
- When `channel != "ALL"`, check if the Action has an enabled treatment for `channel`. If none exists, mark the action rejected before/after funnel compilation with `primary_blocking_gate = "Channel_Availability"` (zero propensity tokens spent). If `channel == "ALL"`, select the first enabled treatment (preferring `WEB` -> `MOBILE` -> `EMAIL` -> `SMS` -> `AGENT`).

### Deterministic Arbitration Math (`compile_decision_ledger`)
For every surviving action:
- `effective_lever = round(issue_lever * group_lever * action_lever, 4)`
- `context_weight = 1.0` (Fixed for Phase 2)
- `priority_score = round(final_propensity * business_value * context_weight * effective_lever, 2)`
- Sort surviving actions by `(-priority_score, -final_propensity, action_id)`, assign `rank` (`1..K`), populate `winning_action_id`, `winning_treatment`, and `top_k_action_ids`.
- Emit live SSE events: `propensity_started` and `propensity_completed` before `decision_finalized` (or mark `propensity_skipped` if 0 actions survive the funnel).

---

## 5. Studio UI Expansion (`/frontend`)

1. **New Command Rail Page — `Taxonomy` (`/taxonomy`):**
   - Visual 2-column hierarchy manager for **Issues** and **Groups** per Context: create/edit/delete Issues & Groups, adjust `Issue Lever` (`0.1x – 3.0x`) and `Group Lever` (`0.1x – 3.0x`) sliders live, and display action counts per group.
2. **Upgraded `Actions & Rules` (`/actions`):**
   - Taxonomy assignment selectors (`Issue` dropdown -> filtered `Group` dropdown).
   - Commercial inputs: `Business Value (V)` numeric input and `Action Lever (L)` slider (`0.1x – 3.0x`) showing live computed `Effective Lever = L_issue × L_group × L_action`.
   - **Channel Treatments Editor:** Add/toggle/edit Treatments (`WEB`, `MOBILE`, `EMAIL`, `SMS`, `AGENT`) with headline and CTA text.
3. **Upgraded Context Settings & Wizard (`TemplateSettingsModal.tsx` & `TemplateWizardModal.tsx`):**
   - Add **Propensity Strategy** selector (`LLM Rubric`, `Telemetry Bayesian + AI`, `External ML Webhook`) with dynamic parameter controls (editable rubric weights summing to `1.0`, Beta $\alpha/\beta$ baseline preview, or Webhook URL + `"Test Mock ML"` button) and `Default Top-K`.
4. **Upgraded Workbench (`/`):**
   - **Top Control Bar:** Add **Inbound Channel Selector** (`All Channels`, `Web`, `Mobile`, `Email`, `SMS`, `Agent`) alongside Entity, Execution Mode, and `Run Decision Engine`.
   - **ExecutionTimeline:** Append the **Propensity & Arbitration** stage node at the right end of the live SSE funnel stepper.
   - **NBA Winner & Top-K Arbitration Leaderboard:** Card strip above `FunnelMatrix` showcasing `#1 Next-Best-Action` (and `#2..#K` runners-up) with Taxonomy Breadcrumb (`Issue ▸ Group`), resolved Channel Treatment preview card, exact math pill (`P × V × C(1.0x) × L_eff = Priority`), and **1-Click Closed-Loop Feedback buttons (`+ Log Impression`, `+ Log Click`)** that post to `/interactions` and let users immediately re-run to watch Bayesian Propensity and Contact Policy adapt live.
   - **`FunnelMatrix` & `EvidenceDrawer`:** Display Taxonomy badge, `Propensity`, `Priority`, and `Rank` columns; upgrade the `EvidenceDrawer` footer into a full **Glass-Box Propensity & Lever Breakdown** (Rubric progress bars, Bayesian Prior + AI Delta waterfall, or ML SHAP feature pills + Lever hierarchy math).