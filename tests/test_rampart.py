"""Tests for Rampart — scoring, service lifecycle, DB-enforced holds, and API contracts."""

from __future__ import annotations

from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app import __version__
from app.db import Database
from app.main import create_app
from app.risk import (
    LOCK_THRESHOLD,
    REVIEW_THRESHOLD,
    VERY_HIGH_VALUE_CENTS,
    HIGH_VALUE_CENTS,
    assess_transfer,
)
from app.service import DomainError, RampartService


# --------------------------------------------------------------------------- fixtures


@pytest.fixture
def db_path(tmp_path):
    return tmp_path / "rampart.db"


@pytest.fixture
def db(db_path):
    database = Database(db_path)
    database.init_schema()
    return database


@pytest.fixture
def service(db):
    return RampartService(db, clock=lambda: datetime(2025, 1, 15, 10, 30, 0, tzinfo=timezone.utc))


@pytest.fixture
def client(db_path):
    clock = lambda: datetime(2025, 1, 15, 10, 30, 0, tzinfo=timezone.utc)
    app = create_app(db_path=str(db_path), clock=clock)
    with TestClient(app) as c:
        yield c


# --------------------------------------------------------------------------- scoring


def test_score_zero_for_known_everything_small_amount(service):
    assessment = assess_transfer(
        amount_cents=5000,
        balance_cents=100000,
        recipient_known=True,
        device_known=True,
        recent_transfer_count=0,
        now=datetime(2025, 1, 15, 10, 30, 0, tzinfo=timezone.utc),
    )
    assert assessment.score == 0
    assert assessment.band == "low"
    assert assessment.decision == "allow"
    assert assessment.factors == []


def test_score_new_recipient_and_device():
    now = datetime(2025, 1, 15, 10, 30, 0, tzinfo=timezone.utc)
    assessment = assess_transfer(
        amount_cents=5000,
        balance_cents=50000,
        recipient_known=False,
        device_known=False,
        recent_transfer_count=0,
        now=now,
    )
    assert assessment.score == 45
    assert assessment.band == "elevated"
    assert assessment.decision == "review"
    assert [f.code for f in assessment.factors] == ["new_recipient", "new_device"]


def test_score_high_value_twenty_five():
    now = datetime(2025, 1, 15, 10, 30, 0, tzinfo=timezone.utc)
    assessment = assess_transfer(
        amount_cents=VERY_HIGH_VALUE_CENTS,
        balance_cents=1_000_000,
        recipient_known=True,
        device_known=True,
        recent_transfer_count=0,
        now=now,
    )
    assert assessment.score == 25
    assert assessment.factors[0].code == "high_value"


def test_score_elevated_amount_tier():
    now = datetime(2025, 1, 15, 10, 30, 0, tzinfo=timezone.utc)
    at_threshold = assess_transfer(
        amount_cents=HIGH_VALUE_CENTS,
        balance_cents=1_000_000,
        recipient_known=True,
        device_known=True,
        recent_transfer_count=0,
        now=now,
    )
    assert at_threshold.score == 10
    assert at_threshold.factors[0].code == "elevated_amount"

    just_below = assess_transfer(
        amount_cents=HIGH_VALUE_CENTS - 1,
        balance_cents=1_000_000,
        recipient_known=True,
        device_known=True,
        recent_transfer_count=0,
        now=now,
    )
    assert just_below.score == 0


def test_score_balance_drain_six_percent():
    now = datetime(2025, 1, 15, 10, 30, 0, tzinfo=timezone.utc)
    # 60% exactly: amount_cents * 100 >= balance_cents * 60 -> 600000 >= 600000 True
    assessment = assess_transfer(
        amount_cents=60000,
        balance_cents=100000,
        recipient_known=True,
        device_known=True,
        recent_transfer_count=0,
        now=now,
    )
    assert assessment.score == 20
    assert assessment.factors[0].code == "balance_drain"
    assert "60%" in assessment.factors[0].detail


def test_score_balance_drain_below_threshold_not_flagged():
    now = datetime(2025, 1, 15, 10, 30, 0, tzinfo=timezone.utc)
    # 59%: 590000 < 600000 -> not flagged
    assessment = assess_transfer(
        amount_cents=59000,
        balance_cents=100000,
        recipient_known=True,
        device_known=True,
        recent_transfer_count=0,
        now=now,
    )
    assert assessment.score == 0


def test_score_balance_drain_zero_balance_not_flagged():
    now = datetime(2025, 1, 15, 10, 30, 0, tzinfo=timezone.utc)
    assessment = assess_transfer(
        amount_cents=50000,
        balance_cents=0,
        recipient_known=True,
        device_known=True,
        recent_transfer_count=0,
        now=now,
    )
    assert assessment.score == 0


def test_score_velocity_two_or_more():
    now = datetime(2025, 1, 15, 10, 30, 0, tzinfo=timezone.utc)
    two = assess_transfer(
        amount_cents=1000,
        balance_cents=100000,
        recipient_known=True,
        device_known=True,
        recent_transfer_count=2,
        now=now,
    )
    assert two.score == 15
    assert two.factors[0].code == "velocity_24h"

    one = assess_transfer(
        amount_cents=1000,
        balance_cents=100000,
        recipient_known=True,
        device_known=True,
        recent_transfer_count=1,
        now=now,
    )
    assert one.score == 0


def test_score_overnight_utc():
    early = assess_transfer(
        amount_cents=1000,
        balance_cents=100000,
        recipient_known=True,
        device_known=True,
        recent_transfer_count=0,
        now=datetime(2025, 1, 15, 5, 59, 0, tzinfo=timezone.utc),
    )
    assert early.score == 10
    assert early.factors[0].code == "overnight"

    late = assess_transfer(
        amount_cents=1000,
        balance_cents=100000,
        recipient_known=True,
        device_known=True,
        recent_transfer_count=0,
        now=datetime(2025, 1, 15, 6, 0, 0, tzinfo=timezone.utc),
    )
    assert late.score == 0


def test_score_capped_at_100():
    now = datetime(2025, 1, 15, 5, 0, 0, tzinfo=timezone.utc)
    assessment = assess_transfer(
        amount_cents=VERY_HIGH_VALUE_CENTS,
        balance_cents=100000,
        recipient_known=False,
        device_known=False,
        recent_transfer_count=10,
        now=now,
    )
    assert assessment.score == 100


def test_score_validation():
    with pytest.raises(ValueError):
        assess_transfer(amount_cents=0, balance_cents=100, recipient_known=True, device_known=True, recent_transfer_count=0, now=datetime.now(timezone.utc))
    with pytest.raises(ValueError):
        assess_transfer(amount_cents=100, balance_cents=-1, recipient_known=True, device_known=True, recent_transfer_count=0, now=datetime.now(timezone.utc))
    with pytest.raises(ValueError):
        assess_transfer(amount_cents=100, balance_cents=100, recipient_known=True, device_known=True, recent_transfer_count=-1, now=datetime.now(timezone.utc))
    with pytest.raises(ValueError):
        assess_transfer(amount_cents=100, balance_cents=100, recipient_known=True, device_known=True, recent_transfer_count=0, now=datetime(2025, 1, 1))


def test_threshold_bands():
    assert REVIEW_THRESHOLD == 40
    assert LOCK_THRESHOLD == 70
    # score 39 -> low, 40 -> elevated, 69 -> elevated, 70 -> high
    now = datetime(2025, 1, 15, 10, 30, 0, tzinfo=timezone.utc)
    assert assess_transfer(amount_cents=1000, balance_cents=1000000, recipient_known=True, device_known=True, recent_transfer_count=0, now=now).decision == "allow"
    # Elevated amount alone (+10) stays below review threshold; combine factors to reach review.
    elevated = assess_transfer(
        amount_cents=HIGH_VALUE_CENTS,
        balance_cents=1000000,
        recipient_known=False,
        device_known=False,
        recent_transfer_count=0,
        now=now,
    )
    assert elevated.score == 55
    assert elevated.decision == "review"
    high = assess_transfer(
        amount_cents=VERY_HIGH_VALUE_CENTS,
        balance_cents=1000000,
        recipient_known=False,
        device_known=False,
        recent_transfer_count=2,
        now=now,
    )
    assert high.decision == "lock"


# --------------------------------------------------------------------------- service lifecycle


def test_reset_demo_seeds_deterministic_state(service):
    overview = service.reset_demo()
    assert overview["metrics"]["accounts_total"] == 3
    assert overview["metrics"]["open_cases"] == 2
    assert overview["metrics"]["active_holds"] == 1
    assert overview["metrics"]["resolved_cases"] == 1

    repeat = service.reset_demo()
    assert repeat == overview


def test_priya_small_known_payment_settles(service):
    service.reset_demo()
    result = service.create_transfer(
        account_id="acct_priya",
        recipient_name="Saffron Supply Co.",
        recipient_ref="billing@saffron.example.test",
        amount_cents=5000,
        device_id="dev_priya_mac",
    )
    assert result["outcome"] == "allow"
    assert result["score"] == 0
    assert result["transfer"]["status"] == "settled"


def test_omar_1900_new_recipient_review_only(service):
    service.reset_demo()
    result = service.create_transfer(
        account_id="acct_omar",
        recipient_name="New Vendor",
        recipient_ref="new.vendor@example.test",
        amount_cents=190000,
        device_id="dev_omar_pixel",
    )
    assert result["outcome"] == "review"
    assert result["score"] == 55
    assert result["transfer"]["status"] == "in_review"
    assert result["case_id"] is not None
    assert result["hold"] is None


def test_omar_three_thousand_locks_with_hold(service):
    service.reset_demo()
    result = service.create_transfer(
        account_id="acct_omar",
        recipient_name="New Vendor",
        recipient_ref="new.vendor@example.test",
        amount_cents=300000,
        device_id="dev_omar_pixel",
    )
    assert result["outcome"] == "lock"
    assert result["score"] >= 70
    assert result["hold"] is not None
    assert result["transfer"]["status"] == "in_review"


def test_held_account_outgoing_blocked_423(service):
    service.reset_demo()
    # Omar lock case places a hold on acct_omar
    service.create_transfer(
        account_id="acct_omar",
        recipient_name="New Vendor",
        recipient_ref="new.vendor@example.test",
        amount_cents=300000,
        device_id="dev_omar_pixel",
    )
    with pytest.raises(DomainError) as exc:
        service.create_transfer(
            account_id="acct_omar",
            recipient_name="Another",
            recipient_ref="another@example.test",
            amount_cents=10000,
            device_id="dev_omar_pixel",
        )
    assert exc.value.status_code == 423
    assert exc.value.code == "account_on_hold"
    assert "hold_id" in exc.value.details
    assert "case_id" in exc.value.details


def test_multiple_active_holds_and_release_one(service):
    service.reset_demo()
    # Place first hold via Omar $3,000 lock
    service.create_transfer(
        account_id="acct_omar",
        recipient_name="Vendor A",
        recipient_ref="vendor.a@example.test",
        amount_cents=300000,
        device_id="dev_omar_pixel",
    )
    detail = service.get_account_detail("acct_omar")
    assert detail["on_hold"] is True
    assert len(detail["active_holds"]) == 1

    # Insert a second active hold row directly to simulate multiple holds.
    now = service._now_dt()
    stamp = service._stamp(now)
    with service.db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO account_holds (id, account_id, case_id, reason, placed_by, placed_at)
            VALUES (?, ?, NULL, ?, ?, ?)
            """,
            ("hold_manual_2", "acct_omar", "Manual second hold for multi-hold test", "Analyst", stamp),
        )
        conn.execute(
            """
            INSERT INTO audit_events (at, actor, action, summary, entity_type, entity_id, case_id, detail_json)
            VALUES (?, ?, 'hold.placed', ?, 'account', ?, NULL, ?)
            """,
            (stamp, "Analyst", "Manual second hold placed for acct_omar.", "acct_omar", "{}"),
        )

    detail = service.get_account_detail("acct_omar")
    assert len(detail["active_holds"]) == 2

    # Release only the oldest active hold (the automatic one).
    released = service.release_hold("acct_omar", actor="Analyst", note="Manual review complete.")
    assert released["on_hold"] is True  # second hold still active
    detail = service.get_account_detail("acct_omar")
    assert len(detail["active_holds"]) == 1

    # Release the remaining hold.
    service.release_hold("acct_omar", actor="Analyst", note="All clear.")
    detail = service.get_account_detail("acct_omar")
    assert detail["on_hold"] is False
    assert len(detail["active_holds"]) == 0


def test_double_hold_release_409(service):
    service.reset_demo()
    with pytest.raises(DomainError) as exc:
        service.release_hold("acct_priya", actor="Analyst", note="No hold here.")
    assert exc.value.status_code == 409
    assert exc.value.code == "no_active_hold"


def test_fraud_resolution_requires_note(service):
    service.reset_demo()
    # Omar review case RM-1044 exists from seed
    open_cases = service.list_cases("open")
    omar_case = next(c for c in open_cases if c["account"]["id"] == "acct_omar")
    with pytest.raises(DomainError) as exc:
        service.resolve_case(omar_case["id"], action="fraud", reviewer="Analyst", note="")
    assert exc.value.status_code == 422
    assert exc.value.code == "note_required"


def test_fraud_confirmation_keeps_hold_and_declines(service):
    service.reset_demo()
    # Omar $3,000 lock -> hold active
    service.create_transfer(
        account_id="acct_omar",
        recipient_name="Vendor A",
        recipient_ref="vendor.a@example.test",
        amount_cents=300000,
        device_id="dev_omar_pixel",
    )
    open_cases = service.list_cases("open")
    omar_case = next(c for c in open_cases if c["account"]["id"] == "acct_omar")
    resolved = service.resolve_case(omar_case["id"], action="fraud", reviewer="Analyst", note="Confirmed unauthorized.")
    assert resolved["status"] == "fraud_confirmed"
    assert resolved["transfer"]["status"] == "declined"
    detail = service.get_account_detail("acct_omar")
    assert detail["on_hold"] is True


def test_approve_settles_and_releases_hold(service):
    service.reset_demo()
    service.create_transfer(
        account_id="acct_omar",
        recipient_name="Vendor A",
        recipient_ref="vendor.a@example.test",
        amount_cents=300000,
        device_id="dev_omar_pixel",
    )
    open_cases = service.list_cases("open")
    omar_case = next(c for c in open_cases if c["account"]["id"] == "acct_omar")
    resolved = service.resolve_case(omar_case["id"], action="approve", reviewer="Analyst", note="Verified with customer.")
    assert resolved["status"] == "cleared"
    assert resolved["transfer"]["status"] == "settled"
    detail = service.get_account_detail("acct_omar")
    assert detail["on_hold"] is False


def test_decline_releases_hold(service):
    service.reset_demo()
    service.create_transfer(
        account_id="acct_omar",
        recipient_name="Vendor A",
        recipient_ref="vendor.a@example.test",
        amount_cents=300000,
        device_id="dev_omar_pixel",
    )
    open_cases = service.list_cases("open")
    omar_case = next(c for c in open_cases if c["account"]["id"] == "acct_omar")
    resolved = service.resolve_case(omar_case["id"], action="decline", reviewer="Analyst", note="Customer denied payment.")
    assert resolved["status"] == "declined"
    assert resolved["transfer"]["status"] == "declined"
    detail = service.get_account_detail("acct_omar")
    assert detail["on_hold"] is False


def test_re_resolve_closed_case_409(service):
    service.reset_demo()
    open_cases = service.list_cases("open")
    case = open_cases[0]
    service.resolve_case(case["id"], action="decline", reviewer="Analyst", note="No.")
    with pytest.raises(DomainError) as exc:
        service.resolve_case(case["id"], action="approve", reviewer="Analyst", note="Yes.")
    assert exc.value.status_code == 409
    assert exc.value.code == "case_closed"


def test_add_note_and_too_long(service):
    service.reset_demo()
    open_cases = service.list_cases("open")
    case = open_cases[0]
    updated = service.add_note(case["id"], author="Analyst", body="Verified recipient by phone.")
    assert len(updated["notes"]) >= 1
    assert updated["notes"][0]["body"] == "Verified recipient by phone."

    with pytest.raises(DomainError) as exc:
        service.add_note(case["id"], author="Analyst", body="x" * 1001)
    assert exc.value.status_code == 422
    assert exc.value.code == "note_too_long"

    with pytest.raises(DomainError) as exc:
        service.add_note(case["id"], author="Analyst", body="")
    assert exc.value.code == "note_required"


def test_export_case_shape(service):
    service.reset_demo()
    open_cases = service.list_cases("open")
    case = open_cases[0]
    export, filename = service.export_case(case["id"])
    assert export["schema"] == "rampart.case.v1"
    assert export["product"] == "Rampart payment review desk"
    assert export["case"]["reference"] == case["reference"]
    assert export["account"]["id"] == case["account"]["id"]
    assert export["transfer"]["id"] == case["transfer"]["id"]
    assert isinstance(export["risk_factors"], list)
    assert filename == "rampart-case-" + case["reference"].lower() + ".json"


def test_audit_listing(service):
    service.reset_demo()
    events = service.list_audit()
    assert isinstance(events, list)
    assert len(events) > 0
    assert events[0]["at"]
    assert events[0]["actor"]
    assert events[0]["action"]
    assert isinstance(events[0]["detail"], dict)


def test_case_filter_counts(service):
    service.reset_demo()
    all_cases = service.list_cases("all")
    open_cases = service.list_cases("open")
    closed = service.list_cases("closed")
    assert len(all_cases) == len(open_cases) + len(closed)
    assert len(open_cases) == 2


def test_invalid_status_filter(service):
    with pytest.raises(DomainError) as exc:
        service.list_cases(status="weird")
    assert exc.value.code == "invalid_status"


# --------------------------------------------------------------------------- API contracts


def test_health(client):
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "service": "rampart", "version": __version__}


def test_overview_shape(client):
    res = client.get("/api/overview")
    assert res.status_code == 200
    data = res.json()
    assert data["metrics"]["accounts_total"] == 3
    assert data["metrics"]["open_cases"] == 2
    assert data["metrics"]["active_holds"] == 1
    assert data["policy"]["review_threshold"] == 40
    assert data["policy"]["lock_threshold"] == 70
    assert len(data["policy"]["bands"]) == 3


def test_policy_factors(client):
    res = client.get("/api/policy")
    assert res.status_code == 200
    codes = [f["code"] for f in res.json()["factors"]]
    assert codes == ["new_recipient", "new_device", "elevated_amount", "high_value", "balance_drain", "velocity_24h", "overnight"]


def test_accounts_list(client):
    res = client.get("/api/accounts")
    assert res.status_code == 200
    accounts = res.json()["accounts"]
    assert len(accounts) == 3
    maya = next(a for a in accounts if a["id"] == "acct_maya")
    assert maya["on_hold"] is True
    assert maya["balance_cents"] == 842000


def test_account_detail(client):
    res = client.get("/api/accounts/acct_maya")
    assert res.status_code == 200
    acc = res.json()["account"]
    assert acc["owner_name"] == "Maya Chen"
    assert acc["on_hold"] is True
    assert len(acc["known_devices"]) == 1
    assert len(acc["known_recipients"]) == 2


def test_create_transfer_allowed_201(client):
    res = client.post(
        "/api/transfers",
        json={
            "account_id": "acct_priya",
            "recipient_name": "Saffron Supply Co.",
            "recipient_ref": "billing@saffron.example.test",
            "amount_cents": 5000,
            "device_id": "dev_priya_mac",
        },
    )
    assert res.status_code == 201
    body = res.json()
    assert body["outcome"] == "allow"
    assert body["score"] == 0


def test_create_transfer_held_423(client):
    client.post(
        "/api/transfers",
        json={
            "account_id": "acct_omar",
            "recipient_name": "Vendor A",
            "recipient_ref": "vendor.a@example.test",
            "amount_cents": 300000,
            "device_id": "dev_omar_pixel",
        },
    )
    res = client.post(
        "/api/transfers",
        json={
            "account_id": "acct_omar",
            "recipient_name": "Another",
            "recipient_ref": "another@example.test",
            "amount_cents": 10000,
            "device_id": "dev_omar_pixel",
        },
    )
    assert res.status_code == 423
    body = res.json()
    assert body["error"]["code"] == "account_on_hold"
    assert body["error"]["details"]["hold_id"]
    assert body["error"]["details"]["case_id"]


def test_create_transfer_invalid_amount_422(client):
    res = client.post(
        "/api/transfers",
        json={
            "account_id": "acct_priya",
            "recipient_name": "X",
            "recipient_ref": "x@example.test",
            "amount_cents": 0,
            "device_id": "dev_priya_mac",
        },
    )
    assert res.status_code == 422
    assert res.json()["error"]["code"] in ("invalid_amount", "validation_error")


def test_cases_list_and_detail(client):
    res = client.get("/api/cases?status=open")
    assert res.status_code == 200
    cases = res.json()["cases"]
    assert len(cases) == 2
    case_id = cases[0]["id"]
    detail = client.get(f"/api/cases/{case_id}")
    assert detail.status_code == 200
    assert detail.json()["case"]["id"] == case_id


def test_case_not_found_404(client):
    res = client.get("/api/cases/does-not-exist")
    assert res.status_code == 404
    assert res.json()["error"]["code"] == "case_not_found"


def test_add_note_api(client):
    res = client.get("/api/cases?status=open")
    case_id = res.json()["cases"][0]["id"]
    res = client.post(f"/api/cases/{case_id}/notes", json={"author": "Analyst", "body": "Verified by phone."})
    assert res.status_code == 201
    assert res.json()["case"]["notes"][0]["body"] == "Verified by phone."


def test_resolve_case_api(client):
    res = client.get("/api/cases?status=open")
    case_id = res.json()["cases"][0]["id"]
    res = client.post(
        f"/api/cases/{case_id}/resolve",
        json={"action": "decline", "reviewer": "Analyst", "note": "Customer denied."},
    )
    assert res.status_code == 200
    assert res.json()["case"]["status"] == "declined"


def test_release_hold_api(client):
    res = client.post("/api/accounts/acct_maya/release-hold", json={"actor": "Analyst", "note": "Manual release."})
    assert res.status_code == 200
    assert res.json()["account"]["on_hold"] is False


def test_export_case_api(client):
    res = client.get("/api/cases?status=open")
    case_id = res.json()["cases"][0]["id"]
    res = client.get(f"/api/cases/{case_id}/export")
    assert res.status_code == 200
    assert res.headers["content-disposition"].startswith("attachment")
    data = res.json()
    assert data["schema"] == "rampart.case.v1"


def test_audit_api(client):
    res = client.get("/api/audit?limit=10")
    assert res.status_code == 200
    assert "events" in res.json()


def test_demo_reset_api(client):
    res = client.post("/api/demo/reset")
    assert res.status_code == 200
    overview = res.json()["overview"]
    assert overview["metrics"]["accounts_total"] == 3


def test_security_headers(client):
    res = client.get("/api/health")
    assert res.headers["X-Content-Type-Options"] == "nosniff"
    assert res.headers["X-Frame-Options"] == "DENY"
    assert res.headers["Referrer-Policy"] == "no-referrer"
    assert res.headers["Cache-Control"] == "no-store"


def test_favicon_served(client):
    res = client.get("/favicon.ico")
    assert res.status_code == 200
    assert res.headers["content-type"] == "image/svg+xml"


def test_index_served(client):
    res = client.get("/")
    assert res.status_code == 200
    assert "text/html" in res.headers["content-type"]
    assert "Content-Security-Policy" in res.headers
    assert "script-src 'self'" in res.headers["Content-Security-Policy"]
    assert "Permissions-Policy" in res.headers
    assert res.headers["Cross-Origin-Opener-Policy"] == "same-origin"
    assert "practice app that shows how a payment can be checked for fraud" in res.text
    assert "no real money moves" in res.text.lower()


def test_audit_includes_case_reference(client):
    res = client.get("/api/audit?limit=25")
    assert res.status_code == 200
    events = res.json()["events"]
    case_events = [ev for ev in events if ev["case_id"]]
    assert case_events
    assert all(ev["case_reference"].startswith("RM-") for ev in case_events)


def test_control_characters_rejected(client):
    res = client.post(
        "/api/transfers",
        json={
            "account_id": "acct_priya",
            "recipient_name": "Safe Name",
            "recipient_ref": "safe@example.test",
            "amount_cents": 1000,
            "device_id": "dev_priya_mac",
            "note": "bad\x00note",
        },
    )
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "validation_error"

    open_case_id = client.get("/api/cases?status=open").json()["cases"][0]["id"]
    note_res = client.post(
        f"/api/cases/{open_case_id}/notes",
        json={"author": "Analyst\x07", "body": "Checking callback"},
    )
    assert note_res.status_code == 422
    assert note_res.json()["error"]["code"] == "validation_error"


def test_frontend_has_no_inline_event_handlers_or_styles():
    from pathlib import Path

    static_dir = Path(__file__).resolve().parent.parent / "app" / "static"
    for filename in ("index.html", "app.js"):
        content = (static_dir / filename).read_text(encoding="utf-8")
        assert "onclick=" not in content
        assert "onchange=" not in content
        assert "onsubmit=" not in content
        assert 'style="' not in content


def test_negative_amount_and_insufficient_funds_rejected(client):
    neg = client.post(
        "/api/transfers",
        json={
            "account_id": "acct_priya",
            "recipient_name": "Test",
            "recipient_ref": "test@example.test",
            "amount_cents": -500,
            "device_id": "dev_priya_mac",
        },
    )
    assert neg.status_code == 422
    assert neg.json()["error"]["code"] == "validation_error"

    over = client.post(
        "/api/transfers",
        json={
            "account_id": "acct_omar",
            "recipient_name": "Test",
            "recipient_ref": "test@example.test",
            "amount_cents": 999_900,
            "device_id": "dev_omar_pixel",
        },
    )
    assert over.status_code == 422
    assert over.json()["error"]["code"] == "insufficient_funds"


def test_demo_reset_wipes_custom_notes_and_transfers(client):
    case_id = client.get("/api/cases?status=open").json()["cases"][0]["id"]
    client.post(f"/api/cases/{case_id}/notes", json={"author": "Analyst", "body": "Temporary note"})
    assert len(client.get(f"/api/cases/{case_id}").json()["case"]["notes"]) == 1

    reset = client.post("/api/demo/reset")
    assert reset.status_code == 200
    assert len(client.get(f"/api/cases/{case_id}").json()["case"]["notes"]) == 0


def test_empty_db_path_env_falls_back_to_default(tmp_path, monkeypatch):
    import app.main as main_mod

    fallback = tmp_path / "fallback.db"
    monkeypatch.setattr(main_mod, "DEFAULT_DB_PATH", fallback)
    monkeypatch.setenv("RAMPART_DB_PATH", "")
    test_app = create_app()
    with TestClient(test_app) as c:
        res = c.get("/api/health")
        assert res.status_code == 200
    assert fallback.exists()
