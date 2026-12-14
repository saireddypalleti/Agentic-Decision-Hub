# Agentic Glass-Box Decisioning Harness

A Pega CDH-inspired **Multi-Context Glass-Box AI Next-Best-Action (NBA) Decision Engine** built with **FastAPI**, **SQLModel (SQLite)**, **Google Gemini (`google-genai`)**, and **Next.js 15**.

Every decision is transparent, auditable clause-by-clause, and combines plain-English AI policy evaluation with deterministic Python arithmetic for telemetry rollups, Bayesian propensity priors, hierarchical business levers, and Top-K arbitration.

---

## Key Capabilities

### Phase 1: Multi-Context Glass-Box Policy Funnel
- **Isolated Decision Contexts (`Template`):** Ships with a domain-agnostic **Generic Starter Template** (`tpl_generic`), a **Retail Banking Reference** (`tpl_banking`), and a 4-step **Guided Context Wizard** for creating custom domain workspaces.
- **Configurable N-Gate Policy Funnel:** Defaults to Pega CDH's 4 gates (**Eligibility**, **Applicability**, **Suitability**, **Contact Policy**), with full support for enabling/disabling, reordering, and authoring custom gates.
- **Glass-Box Verification & Safety Invariants:**
  - **Full Entity Context Visibility:** Every enabled gate sub-agent inspects the complete hydrated Entity JSON snapshot so misplaced rules evaluate accurately.
  - **Deterministic 30-Day Telemetry Rollup & Zero Cold-Start:** Impressions, clicks, and recency are aggregated deterministically in Python with explicit zero defaults for unexposed actions.
  - **Vacuous Truth Shortcut:** Empty or `N/A` rules auto-pass with **0 LLM tokens**.
  - **Three-Valued Logic & Fail-Closed `MISSING_DATA`:** Null/missing required attributes evaluate to `UNKNOWN` and fail-closed as `MISSING_DATA`.
  - **Dual Execution Modes:** Switch between `SEQUENTIAL_PRUNING` (token-saving early pruning) and `FULL_AUDIT` (complete matrix evaluation) with live SSE streaming.

### Phase 2: 4-Level Action Taxonomy, Pluggable Propensity & Deterministic NBA Arbitration
- **4-Level Action Taxonomy (`Issue ▸ Group ▸ Action ▸ Treatment`):**
  - Organize propositions under Business Issues and Taxonomy Groups scoped per Context.
  - Configure hierarchical business levers multiplied deterministically in Python:
    $$L_{\text{eff}} = L_{\text{issue}} \times L_{\text{group}} \times L_{\text{action}}$$
  - Author channel-specific **Treatments** (`WEB`, `MOBILE`, `EMAIL`, `SMS`, `AGENT`) with custom headlines and CTAs. Requests for a specific channel automatically pre-filter actions lacking an enabled treatment (`Channel_Availability`).
- **Pluggable Per-Context Propensity Engine (`propensity.py`):** Runs **strictly on actions surviving the Channel & Policy Funnel** (0 propensity calls when 0 actions survive):
  1. **`LLM_RUBRIC`:** Structured Gemini rubric sub-scores clamped and summed deterministically in Python.
  2. **`TELEMETRY_BAYESIAN_LLM`:** Deterministic Beta-Binomial prior $P_{\text{base}} = \frac{\text{clicks}_{30d} + \alpha}{\text{impressions}_{30d} + \alpha + \beta}$ plus a bounded AI qualitative adjustment $\Delta \in [-\Delta_{\max}, +\Delta_{\max}]$.
  3. **`EXTERNAL_ML_WEBHOOK`:** Live HTTP ML scoring endpoint returning propensity scores + SHAP feature drivers, with automatic fallback to `LLM_RUBRIC` on timeout or error. Includes a built-in local Mock ML endpoint (`POST /api/mock-ml/score`) for out-of-the-box testing.
- **Deterministic Top-K NBA Arbitration:**
  $$\text{Priority} = \text{round}(P \times V \times C \times L_{\text{eff}},\ 2)$$
  *(Context Weight $C$ is fixed at `1.0x` across Phase 2; dynamic session context weighting is reserved for Phase 3.)*
- **Interactive Studio UI:**
  - **Workbench (`/`):** Entity & Inbound Channel selectors, live SSE Funnel Drop-Off stepper, `#1 Next-Best-Action` Winner Card & Top-K Leaderboard with 1-click `+ Log Impression` / `+ Log Click` feedback buttons, Policy Funnel & Arbitration Matrix, and a slide-over Glass-Box `EvidenceDrawer`.
  - **Taxonomy (`/taxonomy`):** Visual `Issue ▸ Group` hierarchy editor with live lever sliders.
  - **Policy Gates (`/gates`):** Toggle, reorder, create custom gates, and edit Domain Glossary.
  - **Actions & Rules (`/actions`):** Taxonomy assignment, Business Value (`V`), Action Lever (`L_eff` preview), multi-channel Treatments editor, and plain-English gate rules.
  - **Customers / Entities (`/customers`):** Attribute builder, raw JSON editor, and 30-day telemetry simulator.

---

## Architecture & Directory Structure

```text
Customer Decisining Harness/
├── README.md
├── AGENTS.md                     # Architectural invariants & domain contracts
├── .env.example                  # Environment variable template
├── start.ps1                     # Single-command launcher (FastAPI :8000 + Next.js :3000)
├── backend/
│   ├── requirements.txt
│   ├── app/
│   │   ├── main.py               # Multi-Context REST CRUD, /api/mock-ml/score & SSE evaluate
│   │   ├── config.py             # Settings (GEMINI_API_KEY, HARNESS_MODEL, SUBAGENT_MODEL)
│   │   ├── db.py                 # SQLite engine, safe column migrations & idempotent seed_db()
│   │   ├── models.py             # SQLModel tables (Template, PolicyGate, TaxonomyIssue/Group, Action, Customer, InteractionLog, DecisionRun)
│   │   ├── schemas.py            # Pydantic v2 contracts for Gates, Taxonomy, Propensity & DecisionLedger
│   │   └── services/
│   │       ├── telemetry.py      # Deterministic 30d rollup + zero cold-start defaults
│   │       ├── subagents.py      # Batched structured N-gate evaluators + fail-closed guards
│   │       ├── propensity.py     # LLM_RUBRIC, TELEMETRY_BAYESIAN_LLM & EXTERNAL_ML_WEBHOOK
│   │       └── harness.py        # Channel pre-filter, Dynamic N-Gate Harness & Top-K Arbitrator
│   └── tests/
│       └── test_engine.py        # Automated Phase 1 + Phase 2 unit & API tests
└── frontend/
    └── src/
        ├── app/
        │   ├── page.tsx          # Workbench (/)
        │   ├── taxonomy/page.tsx # Taxonomy & Hierarchical Levers (/taxonomy)
        │   ├── gates/page.tsx    # Policy Gates (/gates)
        │   ├── actions/page.tsx  # Actions, Treatments & Rules (/actions)
        │   └── customers/page.tsx# Entities & 30d Telemetry Simulator (/customers)
        ├── components/           # AppShell, Customer360, ExecutionTimeline, ArbitrationLeaderboard, FunnelMatrix, EvidenceDrawer, Modals
        └── lib/                  # types.ts, api.ts, workspace-context.tsx
```

---

## Quick Start

### Prerequisites
- **Python 3.12+**
- **Node.js 20+** and **npm**
- A **Google Gemini API Key** (`GEMINI_API_KEY`)

### 1. Configure Environment
Copy `.env.example` to `backend/.env` (or workspace root `.env`) and set your API key:

```env
GEMINI_API_KEY=your_gemini_api_key_here
HARNESS_MODEL=gemini-2.5-flash
SUBAGENT_MODEL=gemini-2.5-flash-lite
DATABASE_URL=sqlite:///./nba_engine.db
NEXT_PUBLIC_API_BASE_URL=http://localhost:8000
```

### 2. Install Dependencies

**Backend:**
```powershell
cd backend
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
```

**Frontend:**
```powershell
cd frontend
npm install
```

### 3. Run Both Servers
From the workspace root on Windows PowerShell:

```powershell
.\start.ps1
```

Or start each server manually in separate terminals:
```powershell
# Terminal 1 — Backend (http://localhost:8000, Swagger docs at /docs)
cd backend
.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload

# Terminal 2 — Frontend (http://localhost:3000)
cd frontend
npm run dev
```

---

## Testing & Verification

**Backend unit & REST API suite (`pytest`):**
```powershell
cd backend
.venv\Scripts\pytest -v
```
Covers deterministic 30-day telemetry & zero cold-start, vacuous-pass 0-token shortcuts, fail-closed `MISSING_DATA` guards, dynamic N-gate pruning, Taxonomy CRUD & hierarchical lever multiplication, channel treatment filtering (`WEB` vs `SMS` vs `ALL`), `LLM_RUBRIC` clamping, `TELEMETRY_BAYESIAN_LLM` Beta prior shifts, `EXTERNAL_ML_WEBHOOK` scoring + timeout fallback, and Top-K deterministic ranking.

**Frontend TypeScript check:**
```powershell
cd frontend
npx tsc --noEmit
```

---

## Core API Endpoints

| Endpoint | Description |
| :--- | :--- |
| `GET/POST/PUT/DELETE /api/templates` | Manage isolated Decision Contexts & Propensity Strategy configs |
| `GET/POST/PUT/DELETE /api/templates/{tid}/issues` | Manage Level-1 Business Issues & `issue_lever` multipliers |
| `GET/POST/PUT/DELETE /api/templates/{tid}/groups` | Manage Level-2 Taxonomy Groups & `group_lever` multipliers |
| `GET/POST/PUT/DELETE /api/templates/{tid}/gates` | Configure & reorder N-Gate Policy Funnel |
| `GET/POST/PUT/DELETE /api/templates/{tid}/actions` | Manage Actions, Business Value (`V`), Levers, Treatments & Rules |
| `GET/POST/PUT/DELETE /api/templates/{tid}/customers` | Manage Entities & 30-day interaction telemetry |
| `POST /api/templates/{tid}/decisions/evaluate` | Stream live SSE Funnel + Propensity + Top-K Arbitration Ledger |
| `POST /api/mock-ml/score` | Local deterministic GBDT Mock ML scoring webhook with SHAP drivers |

---

## Roadmap
- **Phase 3 (Planned):** Dynamic AI Context Weight ($C$) derived from live inbound session signals, real-time intent detection, and multi-armed bandit exploration.
