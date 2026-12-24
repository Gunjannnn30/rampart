"""Deterministic, explainable transfer risk scoring."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any


REVIEW_THRESHOLD = 40
LOCK_THRESHOLD = 70
HIGH_VALUE_CENTS = 100_000
VERY_HIGH_VALUE_CENTS = 250_000

BANDS: tuple[dict[str, Any], ...] = (
    {
        "band": "low",
        "label": "Clear",
        "range": "0-39",
        "decision": "allow",
        "description": "Settles immediately without a case.",
    },
    {
        "band": "elevated",
        "label": "Review",
        "range": "40-69",
        "decision": "review",
        "description": "Payment pauses for review; the account stays open.",
    },
    {
        "band": "high",
        "label": "Lock",
        "range": "70-100",
        "decision": "lock",
        "description": "Payment pauses and the account is locked at the database layer.",
    },
)


@dataclass(frozen=True)
class RiskFactor:
    code: str
    label: str
    detail: str
    points: int


@dataclass(frozen=True)
class RiskAssessment:
    score: int
    band: str
    decision: str
    factors: list[RiskFactor]

    def factor_dicts(self) -> list[dict[str, Any]]:
        return [asdict(factor) for factor in self.factors]


def _money(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def assess_transfer(
    *,
    amount_cents: int,
    balance_cents: int,
    recipient_known: bool,
    device_known: bool,
    recent_transfer_count: int,
    now: datetime,
) -> RiskAssessment:
    """Score one outgoing transfer from 0 to 100.

    The function is intentionally pure: the same inputs always produce the same
    score, factors and decision. Callers supply the clock and account context.
    """
    if amount_cents <= 0:
        raise ValueError("amount_cents must be positive")
    if balance_cents < 0:
        raise ValueError("balance_cents cannot be negative")
    if recent_transfer_count < 0:
        raise ValueError("recent_transfer_count cannot be negative")
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")

    observed = now.astimezone(timezone.utc)
    factors: list[RiskFactor] = []

    if not recipient_known:
        factors.append(
            RiskFactor(
                code="new_recipient",
                label="First-time recipient",
                detail="This recipient is not in the account's saved recipient list.",
                points=25,
            )
        )

    if not device_known:
        factors.append(
            RiskFactor(
                code="new_device",
                label="Unrecognized device",
                detail="This device has not been seen on the account before.",
                points=20,
            )
        )

    if amount_cents >= VERY_HIGH_VALUE_CENTS:
        factors.append(
            RiskFactor(
                code="high_value",
                label="High-value transfer",
                detail=f"{_money(amount_cents)} meets the $2,500 high-value tier.",
                points=25,
            )
        )
    elif amount_cents >= HIGH_VALUE_CENTS:
        factors.append(
            RiskFactor(
                code="elevated_amount",
                label="Elevated amount",
                detail=f"{_money(amount_cents)} meets the $1,000 review tier.",
                points=10,
            )
        )

    if balance_cents > 0 and amount_cents * 100 >= balance_cents * 60:
        share = round(amount_cents * 100 / balance_cents)
        factors.append(
            RiskFactor(
                code="balance_drain",
                label="Balance drain",
                detail=f"Uses {share}% of the available balance (60% threshold).",
                points=20,
            )
        )

    if recent_transfer_count >= 2:
        factors.append(
            RiskFactor(
                code="velocity_24h",
                label="Rapid outgoing activity",
                detail=f"{recent_transfer_count} other outgoing payments in the previous 24 hours.",
                points=15,
            )
        )

    if observed.hour < 6:
        factors.append(
            RiskFactor(
                code="overnight",
                label="Overnight authorization",
                detail=f"Submitted at {observed:%H:%M} UTC, inside the 00:00-05:59 window.",
                points=10,
            )
        )

    score = min(100, sum(factor.points for factor in factors))

    if score >= LOCK_THRESHOLD:
        band, decision = "high", "lock"
    elif score >= REVIEW_THRESHOLD:
        band, decision = "elevated", "review"
    else:
        band, decision = "low", "allow"

    return RiskAssessment(score=score, band=band, decision=decision, factors=factors)
