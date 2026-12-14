from typing import Any

from app.schemas import RunCostSummary, StageCostItem

# Estimated Gemini API pricing per 1,000,000 tokens (USD)
# Ordered from most specific substring to least specific.
MODEL_PRICING_PER_1M: list[tuple[str, tuple[float, float]]] = [
    ("flash-lite", (0.10, 0.40)),
    ("flash", (0.30, 2.50)),
    ("pro", (1.25, 10.00)),
]
DEFAULT_PRICING_PER_1M: tuple[float, float] = (0.15, 0.60)


def get_model_pricing_per_1m(model_name: str) -> tuple[float, float]:
    lower = (model_name or "").strip().lower()
    for pattern, prices in MODEL_PRICING_PER_1M:
        if pattern in lower:
            return prices
    return DEFAULT_PRICING_PER_1M


def estimate_cost_usd(model_name: str, input_tokens: int, output_tokens: int) -> float:
    in_rate, out_rate = get_model_pricing_per_1m(model_name)
    cost = (max(0, input_tokens) / 1_000_000.0) * in_rate + (
        max(0, output_tokens) / 1_000_000.0
    ) * out_rate
    return round(cost, 6)


class RunCostTracker:
    """Accumulates LLM token usage and estimated USD cost across stages of a single decision run."""

    def __init__(self) -> None:
        self._by_stage: dict[tuple[str, str], dict[str, int]] = {}

    def record_tokens(
        self, stage: str, model: str, input_tokens: int, output_tokens: int
    ) -> None:
        key = (stage, model)
        bucket = self._by_stage.setdefault(
            key, {"llm_calls": 0, "input_tokens": 0, "output_tokens": 0}
        )
        bucket["llm_calls"] += 1
        bucket["input_tokens"] += max(0, int(input_tokens or 0))
        bucket["output_tokens"] += max(0, int(output_tokens or 0))

    def record_usage(self, stage: str, model: str, usage_metadata: Any) -> None:
        if usage_metadata is None:
            self.record_tokens(stage, model, 0, 0)
            return
        in_tok = int(getattr(usage_metadata, "prompt_token_count", 0) or 0)
        cand_tok = int(getattr(usage_metadata, "candidates_token_count", 0) or 0)
        thought_tok = int(getattr(usage_metadata, "thoughts_token_count", 0) or 0)
        self.record_tokens(stage, model, in_tok, cand_tok + thought_tok)

    def to_summary(self) -> RunCostSummary:
        breakdown: list[StageCostItem] = []
        total_calls = 0
        total_in = 0
        total_out = 0
        total_cost = 0.0

        for (stage, model), stats in self._by_stage.items():
            calls = stats["llm_calls"]
            in_t = stats["input_tokens"]
            out_t = stats["output_tokens"]
            cost = estimate_cost_usd(model, in_t, out_t)
            total_calls += calls
            total_in += in_t
            total_out += out_t
            total_cost += cost
            breakdown.append(
                StageCostItem(
                    stage=stage,
                    model=model,
                    llm_calls=calls,
                    input_tokens=in_t,
                    output_tokens=out_t,
                    estimated_cost_usd=cost,
                )
            )

        return RunCostSummary(
            llm_calls=total_calls,
            input_tokens=total_in,
            output_tokens=total_out,
            total_tokens=total_in + total_out,
            estimated_cost_usd=round(total_cost, 6),
            breakdown=breakdown,
        )
