import json
from datetime import datetime, timedelta, timezone
from typing import Any, Generator

from sqlalchemy import text
from sqlmodel import Session, SQLModel, create_engine, select

from app.config import settings
from app.models import (
    Action,
    Customer,
    InteractionLog,
    PolicyGate,
    TaxonomyGroup,
    TaxonomyIssue,
    Template,
)

connect_args = (
    {"check_same_thread": False} if settings.DATABASE_URL.startswith("sqlite") else {}
)
engine = create_engine(settings.DATABASE_URL, echo=False, connect_args=connect_args)

DEFAULT_CDH_GATES = [
    {
        "gate_id": "Eligibility",
        "label": "Eligibility",
        "description": "Core qualification criteria such as region, tenure, tier, age, or statutory constraints.",
        "enabled": True,
        "order_index": 0,
        "is_default": True,
    },
    {
        "gate_id": "Applicability",
        "label": "Applicability",
        "description": "Logical relevance, prerequisite items/subscriptions, and duplicate-holding exclusions.",
        "enabled": True,
        "order_index": 1,
        "is_default": True,
    },
    {
        "gate_id": "Suitability",
        "label": "Suitability",
        "description": "Risk, ethical, account-health, or guardrail constraints ensuring the action is appropriate.",
        "enabled": True,
        "order_index": 2,
        "is_default": True,
    },
    {
        "gate_id": "Contact_Policy",
        "label": "Contact Policy",
        "description": "30-day impression fatigue caps, click engagement thresholds, and cooldown suppression windows.",
        "enabled": True,
        "order_index": 3,
        "is_default": True,
    },
]

DEFAULT_LLM_RUBRIC_CONFIG: dict[str, Any] = {
    "criteria": [
        {
            "key": "profile_fit",
            "label": "Profile Fit",
            "max_weight": 0.45,
            "description": "How strongly the entity's demographics, tier, or financial attributes align with this action.",
        },
        {
            "key": "product_affinity",
            "label": "Product Affinity",
            "max_weight": 0.35,
            "description": "Natural cross-sell/upsell synergy with currently held items or products.",
        },
        {
            "key": "engagement_momentum",
            "label": "Engagement Momentum",
            "max_weight": 0.20,
            "description": "Positive 30-day interaction momentum or freshness for this action.",
        },
    ]
}

DEFAULT_BAYESIAN_CONFIG: dict[str, Any] = {
    "alpha": 1.0,
    "beta": 4.0,
    "max_llm_delta": 0.20,
}

DEFAULT_WEBHOOK_CONFIG: dict[str, Any] = {
    "webhook_url": "http://localhost:8000/api/mock-ml/score",
    "timeout_ms": 4000,
    "auth_header": "",
    "fallback_mode": "LLM_RUBRIC",
}


def _migrate_sqlite_columns() -> None:
    """Safely add Phase 2 columns to existing SQLite tables without data loss."""
    if not settings.DATABASE_URL.startswith("sqlite"):
        return

    migrations: dict[str, list[tuple[str, str]]] = {
        "template": [
            ("propensity_mode", "TEXT NOT NULL DEFAULT 'LLM_RUBRIC'"),
            ("propensity_config_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("default_top_k", "INTEGER NOT NULL DEFAULT 3"),
        ],
        "action": [
            ("issue_id", "TEXT"),
            ("group_id", "TEXT"),
            ("business_value", "REAL NOT NULL DEFAULT 100.0"),
            ("action_lever", "REAL NOT NULL DEFAULT 1.0"),
            ("treatments_json", "TEXT NOT NULL DEFAULT '[]'"),
        ],
    }

    with engine.begin() as conn:
        for table_name, columns in migrations.items():
            res = conn.execute(text(f"PRAGMA table_info({table_name})")).fetchall()
            if not res:
                continue
            existing_cols = {row[1] for row in res}
            for col_name, col_def in columns:
                if col_name not in existing_cols:
                    conn.execute(
                        text(f"ALTER TABLE {table_name} ADD COLUMN {col_name} {col_def}")
                    )


def init_db() -> None:
    SQLModel.metadata.create_all(engine)
    _migrate_sqlite_columns()


def get_session() -> Generator[Session, None, None]:
    with Session(engine) as session:
        yield session


# --- Seed Data Helpers ---

GENERIC_ISSUES = [
    {
        "issue_id": "ISS_GROWTH",
        "name": "Growth & Expansion",
        "description": "Revenue-expanding upgrades and promotional bundles.",
        "issue_lever": 1.15,
    },
    {
        "issue_id": "ISS_RETENTION",
        "name": "Retention & Engagement",
        "description": "Digital activation, onboarding, and self-service nudges.",
        "issue_lever": 1.0,
    },
]

GENERIC_GROUPS = [
    {
        "group_id": "GRP_EXPANSION",
        "issue_id": "ISS_GROWTH",
        "name": "Plan Upgrades",
        "description": "Core-to-Pro tier migrations.",
        "group_lever": 1.1,
    },
    {
        "group_id": "GRP_PROMOS",
        "issue_id": "ISS_GROWTH",
        "name": "Loyalty Promotions",
        "description": "Seasonal offers and loyalty bundles.",
        "group_lever": 1.0,
    },
    {
        "group_id": "GRP_ONBOARDING",
        "issue_id": "ISS_RETENTION",
        "name": "Digital Adoption",
        "description": "Notification and engagement onboarding.",
        "group_lever": 0.95,
    },
]

GENERIC_ACTION_ENRICHMENTS: dict[str, dict[str, Any]] = {
    "ACT_PRO_UPGRADE": {
        "issue_id": "ISS_GROWTH",
        "group_id": "GRP_EXPANSION",
        "business_value": 240.0,
        "action_lever": 1.05,
        "treatments": [
            {
                "treatment_id": "TRT_PRO_WEB",
                "channel": "WEB",
                "headline": "Unlock Pro Analytics & Priority Support",
                "cta_text": "Upgrade to Pro",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_PRO_MOBILE",
                "channel": "MOBILE",
                "headline": "Go Pro in 1 Tap — First Month 20% Off",
                "cta_text": "Activate Pro",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_PRO_EMAIL",
                "channel": "EMAIL",
                "headline": "You're eligible for Pro Membership",
                "cta_text": "Compare Plans",
                "enabled": True,
            },
        ],
    },
    "ACT_PROMO_BUNDLE": {
        "issue_id": "ISS_GROWTH",
        "group_id": "GRP_PROMOS",
        "business_value": 180.0,
        "action_lever": 1.0,
        "treatments": [
            {
                "treatment_id": "TRT_PROMO_WEB",
                "channel": "WEB",
                "headline": "Claim Your Seasonal Loyalty Bundle",
                "cta_text": "Claim Bundle",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_PROMO_SMS",
                "channel": "SMS",
                "headline": "Limited-time Loyalty Bundle unlocked for your account.",
                "cta_text": "Reply YES",
                "enabled": True,
            },
        ],
    },
    "ACT_ONBOARD_GUIDE": {
        "issue_id": "ISS_RETENTION",
        "group_id": "GRP_ONBOARDING",
        "business_value": 90.0,
        "action_lever": 1.0,
        "treatments": [
            {
                "treatment_id": "TRT_ONBOARD_MOBILE",
                "channel": "MOBILE",
                "headline": "Never miss an update — Enable Smart Alerts",
                "cta_text": "Turn On Alerts",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_ONBOARD_WEB",
                "channel": "WEB",
                "headline": "Personalize Your Smart Notifications",
                "cta_text": "Configure Now",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_ONBOARD_EMAIL",
                "channel": "EMAIL",
                "headline": "Get real-time alerts tailored to your workspace",
                "cta_text": "Enable Notifications",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_ONBOARD_SMS",
                "channel": "SMS",
                "headline": "Enable Smart Notifications for instant account updates.",
                "cta_text": "Activate",
                "enabled": True,
            },
        ],
    },
}

BANKING_ISSUES = [
    {
        "issue_id": "ISS_ACQUISITION",
        "name": "Acquisition & Cross-Sell",
        "description": "High-value credit cards, personal loans, and mortgage origination.",
        "issue_lever": 1.15,
    },
    {
        "issue_id": "ISS_WEALTH",
        "name": "Wealth & Deposits",
        "description": "Fixed deposits, tax-savers, and term wealth instruments.",
        "issue_lever": 1.10,
    },
    {
        "issue_id": "ISS_ENGAGEMENT",
        "name": "Digital Engagement",
        "description": "Mobile banking adoption, AutoPay, and retention journeys.",
        "issue_lever": 1.00,
    },
]

BANKING_GROUPS = [
    {
        "group_id": "GRP_CARDS",
        "issue_id": "ISS_ACQUISITION",
        "name": "Credit Cards",
        "description": "Premium rewards and lifestyle credit cards.",
        "group_lever": 1.10,
    },
    {
        "group_id": "GRP_LENDING",
        "issue_id": "ISS_ACQUISITION",
        "name": "Lending & Mortgages",
        "description": "Personal loans and prime home loans.",
        "group_lever": 1.05,
    },
    {
        "group_id": "GRP_DEPOSITS",
        "issue_id": "ISS_WEALTH",
        "name": "Fixed Deposits",
        "description": "Guaranteed-return tax-saver deposits.",
        "group_lever": 1.00,
    },
    {
        "group_id": "GRP_SELF_SERVICE",
        "issue_id": "ISS_ENGAGEMENT",
        "name": "Digital Self-Service",
        "description": "Smart Bill AutoPay and mobile utilities.",
        "group_lever": 0.95,
    },
]

BANKING_ACTION_ENRICHMENTS: dict[str, dict[str, Any]] = {
    "ACT_CC_PLATINUM": {
        "issue_id": "ISS_ACQUISITION",
        "group_id": "GRP_CARDS",
        "business_value": 320.0,
        "action_lever": 1.0,
        "treatments": [
            {
                "treatment_id": "TRT_CC_WEB",
                "channel": "WEB",
                "headline": "Earn 5X Rewards & Lounge Access with Platinum",
                "cta_text": "Apply in 60s",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_CC_MOBILE",
                "channel": "MOBILE",
                "headline": "Pre-Approved: Platinum Rewards Card (Zero Joining Fee)",
                "cta_text": "Claim Card",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_CC_EMAIL",
                "channel": "EMAIL",
                "headline": "Your exclusive Platinum Rewards Credit Card invite",
                "cta_text": "View Benefits",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_CC_AGENT",
                "channel": "AGENT",
                "headline": "Pitch Platinum Rewards Card (waived first-year fee)",
                "cta_text": "Log Acceptance",
                "enabled": True,
            },
        ],
    },
    "ACT_PERSONAL_LOAN": {
        "issue_id": "ISS_ACQUISITION",
        "group_id": "GRP_LENDING",
        "business_value": 450.0,
        "action_lever": 1.0,
        "treatments": [
            {
                "treatment_id": "TRT_PL_WEB",
                "channel": "WEB",
                "headline": "Instant Express Personal Loan — Disbursal in 10 Mins",
                "cta_text": "Check Limit",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_PL_MOBILE",
                "channel": "MOBILE",
                "headline": "Need quick funds? Instant Loan at 16% APR",
                "cta_text": "Get Funds",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_PL_SMS",
                "channel": "SMS",
                "headline": "Pre-qualified Express Personal Loan up to 10L INR.",
                "cta_text": "Apply via Link",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_PL_AGENT",
                "channel": "AGENT",
                "headline": "Offer Express Personal Loan with flexible tenure",
                "cta_text": "Start Application",
                "enabled": True,
            },
        ],
    },
    "ACT_HOME_LOAN": {
        "issue_id": "ISS_ACQUISITION",
        "group_id": "GRP_LENDING",
        "business_value": 850.0,
        "action_lever": 1.0,
        "treatments": [
            {
                "treatment_id": "TRT_HL_WEB",
                "channel": "WEB",
                "headline": "Prime Home Loan at 8.45% APR — Zero Processing Fee",
                "cta_text": "Calculate EMI",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_HL_EMAIL",
                "channel": "EMAIL",
                "headline": "Lock in 8.45% APR on your Telangana Home Loan",
                "cta_text": "Request Callback",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_HL_AGENT",
                "channel": "AGENT",
                "headline": "Present Prime Home Loan 8.45% APR regional offer",
                "cta_text": "Schedule Specialist",
                "enabled": True,
            },
        ],
    },
    "ACT_WEALTH_FD": {
        "issue_id": "ISS_WEALTH",
        "group_id": "GRP_DEPOSITS",
        "business_value": 280.0,
        "action_lever": 1.0,
        "treatments": [
            {
                "treatment_id": "TRT_FD_WEB",
                "channel": "WEB",
                "headline": "Grow Wealth Safely: Tax-Saver FD at 7.6% p.a.",
                "cta_text": "Open FD Now",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_FD_MOBILE",
                "channel": "MOBILE",
                "headline": "Lock 7.6% Guaranteed Return + 80C Tax Savings",
                "cta_text": "Book Deposit",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_FD_EMAIL",
                "channel": "EMAIL",
                "headline": "Maximize Section 80C savings with 7.6% Fixed Deposit",
                "cta_text": "Invest Today",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_FD_SMS",
                "channel": "SMS",
                "headline": "Earn 7.6% p.a. with our 5-Yr Tax-Saver FD.",
                "cta_text": "Open in App",
                "enabled": True,
            },
        ],
    },
    "ACT_APP_AUTOPAY": {
        "issue_id": "ISS_ENGAGEMENT",
        "group_id": "GRP_SELF_SERVICE",
        "business_value": 120.0,
        "action_lever": 1.0,
        "treatments": [
            {
                "treatment_id": "TRT_AP_MOBILE",
                "channel": "MOBILE",
                "headline": "Set & Forget: Enable Smart Bill AutoPay in 15s",
                "cta_text": "Enable AutoPay",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_AP_WEB",
                "channel": "WEB",
                "headline": "Avoid Late Fees with Smart Bill AutoPay",
                "cta_text": "Set Up AutoPay",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_AP_SMS",
                "channel": "SMS",
                "headline": "Automate your utility & card bills with Smart AutoPay.",
                "cta_text": "Activate Now",
                "enabled": True,
            },
            {
                "treatment_id": "TRT_AP_EMAIL",
                "channel": "EMAIL",
                "headline": "Simplify monthly payments with Smart Bill AutoPay",
                "cta_text": "Turn On AutoPay",
                "enabled": True,
            },
        ],
    },
}


def _seed_generic_template(session: Session, now: datetime) -> None:
    tid = "tpl_generic"
    session.add(
        Template(
            template_id=tid,
            name="Generic Starter Template",
            description="Domain-agnostic starter workspace with the 4 standard CDH policy gates, customizable entities, and plain-English rules.",
            domain_glossary="Use exact attribute names from the Entity JSON snapshot. Any null attribute must fail-closed as MISSING_DATA.",
            is_system_default=True,
            propensity_mode="LLM_RUBRIC",
            propensity_config_json=json.dumps(DEFAULT_LLM_RUBRIC_CONFIG),
            default_top_k=3,
            created_at_utc=now,
        )
    )

    for g in DEFAULT_CDH_GATES:
        session.add(PolicyGate(template_id=tid, **g))

    for iss in GENERIC_ISSUES:
        session.add(TaxonomyIssue(template_id=tid, **iss))
    for grp in GENERIC_GROUPS:
        session.add(TaxonomyGroup(template_id=tid, **grp))

    entities = [
        Customer(
            template_id=tid,
            customer_id="ENT_001",
            full_name="Alex Rivera",
            profile_json=json.dumps(
                {
                    "region": "North_America",
                    "account_status": "Active",
                    "tenure_months": 18,
                    "engagement_score": 84,
                    "risk_flag": False,
                    "active_items": ["Core_Plan", "Email_Alerts"],
                }
            ),
        ),
        Customer(
            template_id=tid,
            customer_id="ENT_002",
            full_name="Priya Sharma",
            profile_json=json.dumps(
                {
                    "region": "APAC",
                    "account_status": "Active",
                    "tenure_months": 4,
                    "engagement_score": 42,
                    "risk_flag": True,
                    "active_items": ["Core_Plan"],
                }
            ),
        ),
        Customer(
            template_id=tid,
            customer_id="ENT_003",
            full_name="Jordan Lee",
            profile_json=json.dumps(
                {
                    "region": "North_America",
                    "account_status": "Active",
                    "tenure_months": None,
                    "engagement_score": None,
                    "risk_flag": False,
                    "active_items": ["Core_Plan"],
                }
            ),
        ),
    ]
    session.add_all(entities)

    actions = [
        Action(
            template_id=tid,
            action_id="ACT_PRO_UPGRADE",
            title="Upgrade to Pro Membership",
            category="Expansion",
            is_active=True,
            issue_id=GENERIC_ACTION_ENRICHMENTS["ACT_PRO_UPGRADE"]["issue_id"],
            group_id=GENERIC_ACTION_ENRICHMENTS["ACT_PRO_UPGRADE"]["group_id"],
            business_value=GENERIC_ACTION_ENRICHMENTS["ACT_PRO_UPGRADE"]["business_value"],
            action_lever=GENERIC_ACTION_ENRICHMENTS["ACT_PRO_UPGRADE"]["action_lever"],
            treatments_json=json.dumps(GENERIC_ACTION_ENRICHMENTS["ACT_PRO_UPGRADE"]["treatments"]),
            rules_json=json.dumps(
                {
                    "Eligibility": "Entity must have account_status equal to Active and tenure_months of at least 6.",
                    "Applicability": "Entity must have Core_Plan in active_items and must not already have Pro_Membership in active_items.",
                    "Suitability": "Entity must not have risk_flag set to true and engagement_score must be at least 60.",
                    "Contact_Policy": "Suppress if entity has received 3 or more impressions in the last 30 days with 0 clicks.",
                }
            ),
        ),
        Action(
            template_id=tid,
            action_id="ACT_PROMO_BUNDLE",
            title="Seasonal Loyalty Bundle",
            category="Promotions",
            is_active=True,
            issue_id=GENERIC_ACTION_ENRICHMENTS["ACT_PROMO_BUNDLE"]["issue_id"],
            group_id=GENERIC_ACTION_ENRICHMENTS["ACT_PROMO_BUNDLE"]["group_id"],
            business_value=GENERIC_ACTION_ENRICHMENTS["ACT_PROMO_BUNDLE"]["business_value"],
            action_lever=GENERIC_ACTION_ENRICHMENTS["ACT_PROMO_BUNDLE"]["action_lever"],
            treatments_json=json.dumps(GENERIC_ACTION_ENRICHMENTS["ACT_PROMO_BUNDLE"]["treatments"]),
            rules_json=json.dumps(
                {
                    "Eligibility": "Entity must reside in North_America and have engagement_score of at least 70.",
                    "Applicability": "Entity must have Core_Plan in active_items.",
                    "Suitability": "Do not offer if risk_flag is true.",
                    "Contact_Policy": "Suppress if entity has received 3 or more impressions in the last 30 days with 0 clicks.",
                }
            ),
        ),
        Action(
            template_id=tid,
            action_id="ACT_ONBOARD_GUIDE",
            title="Enable Smart Notifications",
            category="Engagement",
            is_active=True,
            issue_id=GENERIC_ACTION_ENRICHMENTS["ACT_ONBOARD_GUIDE"]["issue_id"],
            group_id=GENERIC_ACTION_ENRICHMENTS["ACT_ONBOARD_GUIDE"]["group_id"],
            business_value=GENERIC_ACTION_ENRICHMENTS["ACT_ONBOARD_GUIDE"]["business_value"],
            action_lever=GENERIC_ACTION_ENRICHMENTS["ACT_ONBOARD_GUIDE"]["action_lever"],
            treatments_json=json.dumps(GENERIC_ACTION_ENRICHMENTS["ACT_ONBOARD_GUIDE"]["treatments"]),
            rules_json=json.dumps(
                {
                    "Eligibility": "Entity must have account_status equal to Active.",
                    "Applicability": "Entity must have Core_Plan in active_items.",
                    "Suitability": "N/A",
                    "Contact_Policy": "Suppress if entity has received 5 or more impressions in the last 30 days with 0 clicks.",
                }
            ),
        ),
    ]
    session.add_all(actions)

    # Fatigue sample on ENT_001 for ACT_PROMO_BUNDLE (4 impressions, 0 clicks)
    logs = [
        InteractionLog(
            template_id=tid,
            customer_id="ENT_001",
            action_id="ACT_PROMO_BUNDLE",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=2),
        ),
        InteractionLog(
            template_id=tid,
            customer_id="ENT_001",
            action_id="ACT_PROMO_BUNDLE",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=6),
        ),
        InteractionLog(
            template_id=tid,
            customer_id="ENT_001",
            action_id="ACT_PROMO_BUNDLE",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=11),
        ),
        InteractionLog(
            template_id=tid,
            customer_id="ENT_001",
            action_id="ACT_PROMO_BUNDLE",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=18),
        ),
        InteractionLog(
            template_id=tid,
            customer_id="ENT_001",
            action_id="ACT_PRO_UPGRADE",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=4),
        ),
        InteractionLog(
            template_id=tid,
            customer_id="ENT_001",
            action_id="ACT_PRO_UPGRADE",
            event_type="CLICK",
            timestamp_utc=now - timedelta(days=4),
        ),
    ]
    session.add_all(logs)


def _seed_banking_template(session: Session, now: datetime) -> None:
    tid = "tpl_banking"
    session.add(
        Template(
            template_id=tid,
            name="Retail Banking Reference",
            description="Reference banking workspace with income, credit score, DTI, financial distress, and regional mortgage rules.",
            domain_glossary="DTI refers to dti_ratio_pct. Annual income is stored in annual_income_inr.",
            is_system_default=False,
            propensity_mode="TELEMETRY_BAYESIAN_LLM",
            propensity_config_json=json.dumps(DEFAULT_BAYESIAN_CONFIG),
            default_top_k=3,
            created_at_utc=now + timedelta(seconds=1),
        )
    )

    for g in DEFAULT_CDH_GATES:
        session.add(PolicyGate(template_id=tid, **g))

    for iss in BANKING_ISSUES:
        session.add(TaxonomyIssue(template_id=tid, **iss))
    for grp in BANKING_GROUPS:
        session.add(TaxonomyGroup(template_id=tid, **grp))

    customers = [
        Customer(
            template_id=tid,
            customer_id="CUST_101",
            full_name="Aarav Reddy",
            profile_json=json.dumps(
                {
                    "age": 29,
                    "city": "Hyderabad",
                    "state": "Telangana",
                    "annual_income_inr": 1650000,
                    "credit_score": 785,
                    "dti_ratio_pct": 18.0,
                    "financial_distress_flag": False,
                    "held_products": ["Savings_Account", "Platinum_Credit_Card"],
                }
            ),
        ),
        Customer(
            template_id=tid,
            customer_id="CUST_102",
            full_name="Sneha Rao",
            profile_json=json.dumps(
                {
                    "age": 34,
                    "city": "Warangal",
                    "state": "Telangana",
                    "annual_income_inr": 600000,
                    "credit_score": 590,
                    "dti_ratio_pct": 64.0,
                    "financial_distress_flag": True,
                    "held_products": ["Savings_Account"],
                }
            ),
        ),
        Customer(
            template_id=tid,
            customer_id="CUST_103",
            full_name="Vikram Nair",
            profile_json=json.dumps(
                {
                    "age": 26,
                    "city": "Bengaluru",
                    "state": "Karnataka",
                    "annual_income_inr": 1200000,
                    "credit_score": 760,
                    "dti_ratio_pct": 20.0,
                    "financial_distress_flag": False,
                    "held_products": ["Savings_Account"],
                }
            ),
        ),
        Customer(
            template_id=tid,
            customer_id="CUST_104",
            full_name="Meera Joshi",
            profile_json=json.dumps(
                {
                    "age": 31,
                    "city": "Hyderabad",
                    "state": "Telangana",
                    "annual_income_inr": None,
                    "credit_score": None,
                    "dti_ratio_pct": 15.0,
                    "financial_distress_flag": False,
                    "held_products": ["Savings_Account"],
                }
            ),
        ),
    ]
    session.add_all(customers)

    actions = [
        Action(
            template_id=tid,
            action_id="ACT_CC_PLATINUM",
            title="Platinum Rewards Credit Card",
            category="Credit Cards",
            is_active=True,
            issue_id=BANKING_ACTION_ENRICHMENTS["ACT_CC_PLATINUM"]["issue_id"],
            group_id=BANKING_ACTION_ENRICHMENTS["ACT_CC_PLATINUM"]["group_id"],
            business_value=BANKING_ACTION_ENRICHMENTS["ACT_CC_PLATINUM"]["business_value"],
            action_lever=BANKING_ACTION_ENRICHMENTS["ACT_CC_PLATINUM"]["action_lever"],
            treatments_json=json.dumps(BANKING_ACTION_ENRICHMENTS["ACT_CC_PLATINUM"]["treatments"]),
            rules_json=json.dumps(
                {
                    "Eligibility": "Customer must be at least 21 years old and have an annual income of at least 800,000 INR.",
                    "Applicability": "Customer must hold a Savings_Account and must not already hold a Platinum_Credit_Card.",
                    "Suitability": "Credit score must be at least 720, debt-to-income ratio must not exceed 45%, and customer must not be in financial distress.",
                    "Contact_Policy": "Suppress if customer has received 3 or more impressions in the last 30 days with 0 clicks.",
                }
            ),
        ),
        Action(
            template_id=tid,
            action_id="ACT_PERSONAL_LOAN",
            title="Instant Express Personal Loan 16% APR",
            category="Lending",
            is_active=True,
            issue_id=BANKING_ACTION_ENRICHMENTS["ACT_PERSONAL_LOAN"]["issue_id"],
            group_id=BANKING_ACTION_ENRICHMENTS["ACT_PERSONAL_LOAN"]["group_id"],
            business_value=BANKING_ACTION_ENRICHMENTS["ACT_PERSONAL_LOAN"]["business_value"],
            action_lever=BANKING_ACTION_ENRICHMENTS["ACT_PERSONAL_LOAN"]["action_lever"],
            treatments_json=json.dumps(BANKING_ACTION_ENRICHMENTS["ACT_PERSONAL_LOAN"]["treatments"]),
            rules_json=json.dumps(
                {
                    "Eligibility": "Customer must be between 23 and 60 years old and have an annual income of at least 400,000 INR.",
                    "Applicability": "Customer must hold a Savings_Account.",
                    "Suitability": "Do not offer if customer is in financial distress, or if debt-to-income ratio exceeds 50%, or if credit score is below 680.",
                    "Contact_Policy": "Suppress if customer has received 3 or more impressions in the last 30 days with 0 clicks.",
                }
            ),
        ),
        Action(
            template_id=tid,
            action_id="ACT_HOME_LOAN",
            title="Prime Home Loan 8.45% APR",
            category="Mortgages",
            is_active=True,
            issue_id=BANKING_ACTION_ENRICHMENTS["ACT_HOME_LOAN"]["issue_id"],
            group_id=BANKING_ACTION_ENRICHMENTS["ACT_HOME_LOAN"]["group_id"],
            business_value=BANKING_ACTION_ENRICHMENTS["ACT_HOME_LOAN"]["business_value"],
            action_lever=BANKING_ACTION_ENRICHMENTS["ACT_HOME_LOAN"]["action_lever"],
            treatments_json=json.dumps(BANKING_ACTION_ENRICHMENTS["ACT_HOME_LOAN"]["treatments"]),
            rules_json=json.dumps(
                {
                    "Eligibility": "Customer must reside in Telangana, be at least 25 years old, and have an annual income of at least 1,000,000 INR.",
                    "Applicability": "Customer must hold a Savings_Account and must not already hold a Home_Loan.",
                    "Suitability": "Credit score must be at least 730, debt-to-income ratio must be 40% or below, and customer must not be in financial distress.",
                    "Contact_Policy": "Suppress if customer has received 5 or more impressions in the last 30 days with 0 clicks.",
                }
            ),
        ),
        Action(
            template_id=tid,
            action_id="ACT_WEALTH_FD",
            title="Tax-Saver Fixed Deposit 7.6%",
            category="Wealth & Deposits",
            is_active=True,
            issue_id=BANKING_ACTION_ENRICHMENTS["ACT_WEALTH_FD"]["issue_id"],
            group_id=BANKING_ACTION_ENRICHMENTS["ACT_WEALTH_FD"]["group_id"],
            business_value=BANKING_ACTION_ENRICHMENTS["ACT_WEALTH_FD"]["business_value"],
            action_lever=BANKING_ACTION_ENRICHMENTS["ACT_WEALTH_FD"]["action_lever"],
            treatments_json=json.dumps(BANKING_ACTION_ENRICHMENTS["ACT_WEALTH_FD"]["treatments"]),
            rules_json=json.dumps(
                {
                    "Eligibility": "Customer must be at least 18 years old and Credit score must be at least 650.",
                    "Applicability": "Customer must hold a Savings_Account.",
                    "Suitability": "Do not offer lock-in deposits if customer is in financial distress.",
                    "Contact_Policy": "Do not show if customer has received 3 or more impressions in the last 30 days with 0 clicks.",
                }
            ),
        ),
        Action(
            template_id=tid,
            action_id="ACT_APP_AUTOPAY",
            title="Enable Smart Bill AutoPay",
            category="Digital Engagement",
            is_active=True,
            issue_id=BANKING_ACTION_ENRICHMENTS["ACT_APP_AUTOPAY"]["issue_id"],
            group_id=BANKING_ACTION_ENRICHMENTS["ACT_APP_AUTOPAY"]["group_id"],
            business_value=BANKING_ACTION_ENRICHMENTS["ACT_APP_AUTOPAY"]["business_value"],
            action_lever=BANKING_ACTION_ENRICHMENTS["ACT_APP_AUTOPAY"]["action_lever"],
            treatments_json=json.dumps(BANKING_ACTION_ENRICHMENTS["ACT_APP_AUTOPAY"]["treatments"]),
            rules_json=json.dumps(
                {
                    "Eligibility": "Customer must be at least 18 years old.",
                    "Applicability": "Customer must hold a Savings_Account.",
                    "Suitability": "N/A",
                    "Contact_Policy": "Suppress if customer has received 5 or more impressions in the last 30 days with 0 clicks.",
                }
            ),
        ),
    ]
    session.add_all(actions)

    logs = [
        InteractionLog(
            template_id=tid,
            customer_id="CUST_101",
            action_id="ACT_PERSONAL_LOAN",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=2),
        ),
        InteractionLog(
            template_id=tid,
            customer_id="CUST_101",
            action_id="ACT_PERSONAL_LOAN",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=6),
        ),
        InteractionLog(
            template_id=tid,
            customer_id="CUST_101",
            action_id="ACT_PERSONAL_LOAN",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=11),
        ),
        InteractionLog(
            template_id=tid,
            customer_id="CUST_101",
            action_id="ACT_PERSONAL_LOAN",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=18),
        ),
        InteractionLog(
            template_id=tid,
            customer_id="CUST_101",
            action_id="ACT_HOME_LOAN",
            event_type="IMPRESSION",
            timestamp_utc=now - timedelta(days=5),
        ),
        InteractionLog(
            template_id=tid,
            customer_id="CUST_101",
            action_id="ACT_HOME_LOAN",
            event_type="CLICK",
            timestamp_utc=now - timedelta(days=5),
        ),
    ]
    session.add_all(logs)


def _backfill_phase2_for_existing_seed(session: Session) -> None:
    """Idempotently backfill Phase 2 taxonomy, propensity config, values & treatments on upgraded Phase 1 DBs."""
    changed = False

    def _backfill_one(
        tid: str,
        propensity_mode: str,
        propensity_config: dict[str, Any],
        issues: list[dict[str, Any]],
        groups: list[dict[str, Any]],
        enrichments: dict[str, dict[str, Any]],
    ) -> None:
        nonlocal changed
        tpl = session.get(Template, tid)
        if tpl is None:
            return

        if not tpl.propensity_config_json or tpl.propensity_config_json == "{}":
            tpl.propensity_mode = propensity_mode
            tpl.propensity_config_json = json.dumps(propensity_config)
            session.add(tpl)
            changed = True

        existing_issues = session.exec(
            select(TaxonomyIssue).where(TaxonomyIssue.template_id == tid)
        ).all()
        if not existing_issues:
            for iss in issues:
                session.add(TaxonomyIssue(template_id=tid, **iss))
            changed = True

        existing_groups = session.exec(
            select(TaxonomyGroup).where(TaxonomyGroup.template_id == tid)
        ).all()
        if not existing_groups:
            for grp in groups:
                session.add(TaxonomyGroup(template_id=tid, **grp))
            changed = True

        actions = session.exec(select(Action).where(Action.template_id == tid)).all()
        for act in actions:
            enr = enrichments.get(act.action_id)
            if enr is None:
                continue
            updated = False
            if act.issue_id is None:
                act.issue_id = enr["issue_id"]
                updated = True
            if act.group_id is None:
                act.group_id = enr["group_id"]
                updated = True
            if act.business_value == 100.0 and enr["business_value"] != 100.0:
                act.business_value = enr["business_value"]
                updated = True
            if not act.treatments_json or act.treatments_json == "[]":
                act.treatments_json = json.dumps(enr["treatments"])
                updated = True
            if updated:
                session.add(act)
                changed = True

    _backfill_one(
        "tpl_generic",
        "LLM_RUBRIC",
        DEFAULT_LLM_RUBRIC_CONFIG,
        GENERIC_ISSUES,
        GENERIC_GROUPS,
        GENERIC_ACTION_ENRICHMENTS,
    )
    _backfill_one(
        "tpl_banking",
        "TELEMETRY_BAYESIAN_LLM",
        DEFAULT_BAYESIAN_CONFIG,
        BANKING_ISSUES,
        BANKING_GROUPS,
        BANKING_ACTION_ENRICHMENTS,
    )

    if changed:
        session.commit()


def seed_db(session: Session | None = None) -> None:
    """Idempotently populate the Generic Starter Template (default) and Retail Banking Reference."""
    owns_session = session is None
    if session is None:
        session = Session(engine)

    try:
        existing_template = session.exec(select(Template)).first()
        if existing_template is None:
            now = datetime.now(timezone.utc)
            _seed_generic_template(session, now)
            _seed_banking_template(session, now)
            session.commit()
        else:
            _backfill_phase2_for_existing_seed(session)
    finally:
        if owns_session:
            session.close()
