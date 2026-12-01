"""Cost model: every call is converted to integer paise (contracts §0, A02).

Default list prices are indicative and are overridable per provider/model through
``ai_provider_configs.price`` (USD per 1M tokens, or INR per unit for Sarvam). Costs are rounded
*up* so budget accounting is conservative.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from ai_brain.router.types import Usage


@dataclass(frozen=True)
class Price:
    usd_in_per_m: float = 0.0
    usd_out_per_m: float = 0.0
    usd_cached_in_per_m: float | None = None
    usd_cache_write_per_m: float | None = None
    inr_per_audio_second: float = 0.0
    inr_per_1k_chars: float = 0.0


DEFAULT_PRICES: dict[str, Price] = {
    # Google Vertex AI
    "gemini-2.5-flash": Price(0.30, 2.50, 0.075),
    "gemini-2.5-flash-lite": Price(0.10, 0.40, 0.025),
    "gemini-2.5-pro": Price(1.25, 10.0, 0.31),
    "text-multilingual-embedding-002": Price(0.025, 0.0),
    "text-embedding-005": Price(0.025, 0.0),
    # Anthropic (first-party list prices; Vertex/Bedrock partner pricing may differ - override)
    "claude-opus-5-5": Price(4.0, 20.0, 0.20, 5.0),
    "claude-sonnet-5-5": Price(2.0, 10.0, 0.10, 2.5),
    "claude-haiku-5-5": Price(0.10, 0.50, 0.01, 0.125),
    # OpenAI / Azure
    "gpt-4.1-mini": Price(0.40, 1.60, 0.10),
    "gpt-4.1": Price(2.0, 8.0, 0.50),
    "text-embedding-3-small": Price(0.02, 0.0),
    "text-embedding-3-large": Price(0.13, 0.0),
    # Sarvam (INR list prices)
    "saarika:v2.5": Price(inr_per_audio_second=30.0 / 3600),
    "bulbul:v2": Price(inr_per_1k_chars=1.5),
    "mayura:v1": Price(inr_per_1k_chars=2.0),
}

SELF_HOSTED = Price()  # in-cluster GPU, marginal cost accounted elsewhere


def price_for(provider: str, model: str, overrides: dict[str, Price] | None = None) -> Price:
    if overrides and model in overrides:
        return overrides[model]
    if provider in ("selfhosted", "fake", "rules"):
        return SELF_HOSTED
    if model in DEFAULT_PRICES:
        return DEFAULT_PRICES[model]
    # Bedrock ids look like "anthropic.claude-opus-5-5" / "global.anthropic.claude-..."
    for key, p in DEFAULT_PRICES.items():
        if model.endswith(key):
            return p
    # Unknown model: assume an expensive tier so budgets stay safe.
    return Price(5.0, 25.0)


def cost_paise(price: Price, usage: Usage, usd_inr: float) -> int:
    cached_rate = price.usd_cached_in_per_m if price.usd_cached_in_per_m is not None else price.usd_in_per_m
    write_rate = (
        price.usd_cache_write_per_m if price.usd_cache_write_per_m is not None else price.usd_in_per_m
    )
    # input_tokens is treated as uncached input (Anthropic reports it that way; for others we
    # subtract the cached share).
    uncached = max(0, usage.input_tokens - usage.cached_input_tokens)
    usd = (
        uncached * price.usd_in_per_m
        + usage.cached_input_tokens * cached_rate
        + usage.cache_write_tokens * write_rate
        + usage.output_tokens * price.usd_out_per_m
    ) / 1e6
    inr = usd * usd_inr
    inr += usage.audio_seconds * price.inr_per_audio_second
    inr += usage.characters / 1000 * price.inr_per_1k_chars if price.inr_per_1k_chars else 0.0
    return math.ceil(round(inr * 100, 6))
