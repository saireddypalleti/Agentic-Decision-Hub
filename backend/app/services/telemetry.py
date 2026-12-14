import json
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

from app.models import Action, Customer, InteractionLog
from app.schemas import ActionTelemetry30d


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def compute_interaction_summary_30d(
    customer_id: str,
    active_action_ids: Iterable[str],
    logs: Iterable[InteractionLog],
    now_utc: datetime | None = None,
) -> dict[str, ActionTelemetry30d]:
    """Deterministically pre-aggregate 30-day impressions, clicks, and recency per action.

    Enforces the Zero Cold-Start Rule: every active action_id receives an explicit
    entry with impressions_30d=0, clicks_30d=0, days_since_last_impression=None
    when no history exists, so Contact Policy never falsely flags MISSING_DATA.
    """
    now = _ensure_utc(now_utc) if now_utc is not None else datetime.now(timezone.utc)
    cutoff = now - timedelta(days=30)

    # Pre-seed all active actions with zero cold-start defaults
    buckets: dict[str, dict[str, Any]] = {
        action_id: {
            "impressions_30d": 0,
            "clicks_30d": 0,
            "last_impression_ts": None,
        }
        for action_id in active_action_ids
    }

    for log in logs:
        if log.customer_id != customer_id:
            continue
        ts = _ensure_utc(log.timestamp_utc)
        if ts < cutoff or ts > now + timedelta(minutes=5):
            continue

        if log.action_id not in buckets:
            buckets[log.action_id] = {
                "impressions_30d": 0,
                "clicks_30d": 0,
                "last_impression_ts": None,
            }

        event = log.event_type.upper()
        if event == "IMPRESSION":
            buckets[log.action_id]["impressions_30d"] += 1
            prev_ts = buckets[log.action_id]["last_impression_ts"]
            if prev_ts is None or ts > prev_ts:
                buckets[log.action_id]["last_impression_ts"] = ts
        elif event == "CLICK":
            buckets[log.action_id]["clicks_30d"] += 1

    summary: dict[str, ActionTelemetry30d] = {}
    for action_id, data in buckets.items():
        last_ts = data["last_impression_ts"]
        days_since = int((now - last_ts).total_seconds() // 86400) if last_ts is not None else None
        if days_since is not None and days_since < 0:
            days_since = 0
        summary[action_id] = ActionTelemetry30d(
            impressions_30d=data["impressions_30d"],
            clicks_30d=data["clicks_30d"],
            days_since_last_impression=days_since,
        )

    return summary


def build_hydrated_customer_snapshot(
    customer: Customer,
    actions: Iterable[Action],
    logs: Iterable[InteractionLog],
    now_utc: datetime | None = None,
) -> tuple[dict[str, Any], dict[str, ActionTelemetry30d], dict[str, Any]]:
    """Build the single immutable hydrated Customer JSON passed to every policy sub-agent.

    Returns: (profile_dict, interaction_summary_30d, full_hydrated_snapshot)
    """
    profile: dict[str, Any] = json.loads(customer.profile_json)
    active_action_ids = [a.action_id for a in actions]
    telemetry = compute_interaction_summary_30d(
        customer_id=customer.customer_id,
        active_action_ids=active_action_ids,
        logs=logs,
        now_utc=now_utc,
    )

    hydrated_snapshot: dict[str, Any] = {
        "customer_id": customer.customer_id,
        "full_name": customer.full_name,
        **profile,
        "interaction_summary_30d": {
            action_id: stats.model_dump() for action_id, stats in telemetry.items()
        },
    }
    return profile, telemetry, hydrated_snapshot
