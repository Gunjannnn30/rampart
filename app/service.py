"""Domain services for Rampart's payment review workflow."""

from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from .db import Database
from .risk import BANDS, LOCK_THRESHOLD, REVIEW_THRESHOLD, assess_transfer


class DomainError(Exception):
    """An expected business-rule failure that maps to a JSON API error."""

    def __init__(
        self,
        code: str,
        message: str,
        status_code: int = 400,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = details


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def _money(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def _parse_iso(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


CASE_SELECT = """
SELECT c.*,
       t.amount_cents, t.recipient_name, t.recipient_ref, t.device_id,
       t.note AS transfer_note, t.status AS transfer_status,
       t.risk_score, t.risk_band, t.risk_factors_json,
       t.created_at AS transfer_created_at, t.updated_at AS transfer_updated_at,
       a.owner_name, a.email, a.phone, a.balance_cents,
       EXISTS (
           SELECT 1 FROM account_holds ah
           WHERE ah.account_id = c.account_id AND ah.released_at IS NULL
       ) AS account_on_hold
FROM cases c
JOIN transfers t ON t.id = c.transfer_id
JOIN accounts a ON a.id = c.account_id
"""

RESOLVE_ACTIONS = {"approve", "decline", "fraud"}
CASE_STATUSES = {"open", "cleared", "declined", "fraud_confirmed"}


class RampartService:
    def __init__(
        self,
        db: Database,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self.db = db
        self._clock = clock or (lambda: datetime.now(timezone.utc))

    # ------------------------------------------------------------------ time
    def _now_dt(self) -> datetime:
        current = self._clock()
        if current.tzinfo is None:
            current = current.replace(tzinfo=timezone.utc)
        return current.astimezone(timezone.utc).replace(microsecond=0)

    def _stamp(self, moment: datetime | None = None) -> str:
        value = moment or self._now_dt()
        return value.astimezone(timezone.utc).replace(microsecond=0).isoformat()

    # --------------------------------------------------------------- helpers
    def ensure_seeded(self) -> None:
        with self.db.read() as conn:
            row = conn.execute("SELECT value FROM meta WHERE key = 'seeded'").fetchone()
        if row is None:
            self.reset_demo()

    def _audit(
        self,
        conn: sqlite3.Connection,
        at: str,
        actor: str,
        action: str,
        summary: str,
        entity_type: str,
        entity_id: str,
        case_id: str | None = None,
        detail: dict[str, Any] | None = None,
    ) -> None:
        conn.execute(
            """
            INSERT INTO audit_events
                (at, actor, action, summary, entity_type, entity_id, case_id, detail_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                at,
                actor,
                action,
                summary,
                entity_type,
                entity_id,
                case_id,
                json.dumps(detail or {}, separators=(",", ":")),
            ),
        )

    @staticmethod
    def _hold_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
        return dict(row) if row is not None else None

    @staticmethod
    def _transfer_dict(row: sqlite3.Row) -> dict[str, Any]:
        payload = {
            "id": row["id"],
            "account_id": row["account_id"],
            "recipient_name": row["recipient_name"],
            "recipient_ref": row["recipient_ref"],
            "amount_cents": row["amount_cents"],
            "device_id": row["device_id"],
            "note": row["note"],
            "status": row["status"],
            "risk_score": row["risk_score"],
            "risk_band": row["risk_band"],
            "risk_factors": json.loads(row["risk_factors_json"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
        if "owner_name" in row.keys():
            payload["account_owner"] = row["owner_name"]
        return payload

    @staticmethod
    def _case_dict(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "reference": row["reference"],
            "status": row["status"],
            "recommendation": row["recommendation"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "resolved_at": row["resolved_at"],
            "resolution": row["resolution"],
            "risk_score": row["risk_score"],
            "risk_band": row["risk_band"],
            "risk_factors": json.loads(row["risk_factors_json"]),
            "account": {
                "id": row["account_id"],
                "owner_name": row["owner_name"],
                "email": row["email"],
                "phone": row["phone"],
                "balance_cents": row["balance_cents"],
                "on_hold": bool(row["account_on_hold"]),
            },
            "transfer": {
                "id": row["transfer_id"],
                "account_id": row["account_id"],
                "recipient_name": row["recipient_name"],
                "recipient_ref": row["recipient_ref"],
                "amount_cents": row["amount_cents"],
                "device_id": row["device_id"],
                "note": row["transfer_note"],
                "status": row["transfer_status"],
                "created_at": row["transfer_created_at"],
                "updated_at": row["transfer_updated_at"],
            },
        }

    def _account_payload(self, conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
        active_holds = conn.execute(
            """
            SELECT * FROM account_holds
            WHERE account_id = ? AND released_at IS NULL
            ORDER BY placed_at DESC, rowid DESC
            """,
            (row["id"],),
        ).fetchall()
        hold = active_holds[0] if active_holds else None
        devices = conn.execute(
            "SELECT device_id, label, first_seen_at FROM known_devices WHERE account_id = ? ORDER BY first_seen_at, device_id",
            (row["id"],),
        ).fetchall()
        recipients = conn.execute(
            "SELECT recipient_ref, display_name, first_seen_at FROM known_recipients WHERE account_id = ? ORDER BY display_name",
            (row["id"],),
        ).fetchall()
        open_cases = conn.execute(
            "SELECT COUNT(*) AS n FROM cases WHERE account_id = ? AND status = 'open'",
            (row["id"],),
        ).fetchone()["n"]
        return {
            "id": row["id"],
            "owner_name": row["owner_name"],
            "email": row["email"],
            "phone": row["phone"],
            "balance_cents": row["balance_cents"],
            "opened_on": row["opened_on"],
            "on_hold": hold is not None,
            "active_hold": self._hold_dict(hold),
            "active_holds": [dict(item) for item in active_holds],
            "known_devices": [dict(device) for device in devices],
            "known_recipients": [dict(recipient) for recipient in recipients],
            "open_cases": open_cases,
        }

    # ------------------------------------------------------------- read models
    def list_accounts(self) -> list[dict[str, Any]]:
        with self.db.read() as conn:
            rows = conn.execute("SELECT * FROM accounts ORDER BY owner_name").fetchall()
            return [self._account_payload(conn, row) for row in rows]

    def get_account_detail(self, account_id: str) -> dict[str, Any]:
        with self.db.read() as conn:
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
            if row is None:
                raise DomainError("account_not_found", f"Account {account_id} does not exist.", 404)
            payload = self._account_payload(conn, row)
            transfers = conn.execute(
                """
                SELECT t.*, a.owner_name
                FROM transfers t JOIN accounts a ON a.id = t.account_id
                WHERE t.account_id = ?
                ORDER BY t.created_at DESC, t.id DESC
                LIMIT 10
                """,
                (account_id,),
            ).fetchall()
            ledger = conn.execute(
                """
                SELECT id, kind, amount_cents, description, transfer_id, created_at
                FROM ledger_entries
                WHERE account_id = ?
                ORDER BY created_at DESC, id DESC
                LIMIT 10
                """,
                (account_id,),
            ).fetchall()
            payload["recent_transfers"] = [self._transfer_dict(item) for item in transfers]
            payload["recent_ledger"] = [dict(item) for item in ledger]
            return payload

    def list_transfers(self, limit: int = 25) -> list[dict[str, Any]]:
        limit = max(1, min(int(limit), 100))
        with self.db.read() as conn:
            rows = conn.execute(
                """
                SELECT t.*, a.owner_name
                FROM transfers t JOIN accounts a ON a.id = t.account_id
                ORDER BY t.created_at DESC, t.id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
            return [self._transfer_dict(row) for row in rows]

    def get_overview(self) -> dict[str, Any]:
        today = self._stamp()[:10]
        with self.db.read() as conn:
            open_cases = conn.execute("SELECT COUNT(*) AS n FROM cases WHERE status = 'open'").fetchone()["n"]
            active_holds = conn.execute(
                "SELECT COUNT(*) AS n FROM account_holds WHERE released_at IS NULL"
            ).fetchone()["n"]
            paused_funds = conn.execute(
                "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM transfers WHERE status = 'in_review'"
            ).fetchone()["total"]
            settled_today = conn.execute(
                """
                SELECT COALESCE(SUM(amount_cents), 0) AS total
                FROM transfers
                WHERE status = 'settled' AND substr(updated_at, 1, 10) = ?
                """,
                (today,),
            ).fetchone()["total"]
            resolved_cases = conn.execute(
                "SELECT COUNT(*) AS n FROM cases WHERE status != 'open'"
            ).fetchone()["n"]
            accounts_total = conn.execute("SELECT COUNT(*) AS n FROM accounts").fetchone()["n"]
        return {
            "generated_at": self._stamp(),
            "metrics": {
                "open_cases": open_cases,
                "active_holds": active_holds,
                "paused_funds_cents": paused_funds,
                "settled_today_cents": settled_today,
                "resolved_cases": resolved_cases,
                "accounts_total": accounts_total,
            },
            "policy": {
                "review_threshold": REVIEW_THRESHOLD,
                "lock_threshold": LOCK_THRESHOLD,
                "bands": [dict(band) for band in BANDS],
            },
        }

    def list_audit(self, limit: int = 25) -> list[dict[str, Any]]:
        limit = max(1, min(int(limit), 100))
        with self.db.read() as conn:
            rows = conn.execute(
                """
                SELECT a.id, a.at, a.actor, a.action, a.summary, a.entity_type,
                       a.entity_id, a.case_id, a.detail_json,
                       c.reference AS case_reference
                FROM audit_events a
                LEFT JOIN cases c ON c.id = a.case_id
                ORDER BY a.at DESC, a.id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        events: list[dict[str, Any]] = []
        for row in rows:
            event = dict(row)
            event["detail"] = json.loads(event.pop("detail_json"))
            events.append(event)
        return events

    def list_cases(self, status: str = "all") -> list[dict[str, Any]]:
        status = (status or "all").lower()
        if status not in {"all", "open", "closed", "cleared", "declined", "fraud_confirmed"}:
            raise DomainError("invalid_status", f"Unknown case status filter: {status}", 422)
        clause = ""
        params: tuple[Any, ...] = ()
        if status == "open":
            clause = "WHERE c.status = 'open'"
        elif status == "closed":
            clause = "WHERE c.status != 'open'"
        elif status != "all":
            clause = "WHERE c.status = ?"
            params = (status,)
        query = (
            CASE_SELECT
            + clause
            + """
            ORDER BY CASE WHEN c.status = 'open' THEN 0 ELSE 1 END ASC,
                     CASE WHEN c.status = 'open' THEN -t.risk_score ELSE 0 END ASC,
                     c.updated_at DESC
            """
        )
        with self.db.read() as conn:
            rows = conn.execute(query, params).fetchall()
            return [self._case_dict(row) for row in rows]

    def _recent_transfer_count(
        self,
        conn: sqlite3.Connection,
        account_id: str,
        before_iso: str,
        exclude_transfer_id: str | None = None,
    ) -> int:
        cutoff = self._stamp(_parse_iso(before_iso) - timedelta(hours=24))
        query = """
            SELECT COUNT(*) AS n FROM transfers
            WHERE account_id = ? AND created_at >= ? AND created_at <= ? AND status != 'declined'
        """
        params: list[Any] = [account_id, cutoff, before_iso]
        if exclude_transfer_id is not None:
            query += " AND id != ?"
            params.append(exclude_transfer_id)
        return int(conn.execute(query, params).fetchone()["n"])

    def get_case(self, case_id: str) -> dict[str, Any]:
        with self.db.read() as conn:
            row = conn.execute(CASE_SELECT + " WHERE c.id = ?", (case_id,)).fetchone()
            if row is None:
                raise DomainError("case_not_found", f"Case {case_id} does not exist.", 404)
            case = self._case_dict(row)
            account_id = case["account"]["id"]
            transfer = case["transfer"]

            hold_history = conn.execute(
                """
                SELECT * FROM account_holds
                WHERE case_id = ?
                ORDER BY placed_at ASC, rowid ASC
                """,
                (case_id,),
            ).fetchall()
            active_hold_row = conn.execute(
                """
                SELECT * FROM account_holds
                WHERE account_id = ? AND released_at IS NULL
                ORDER BY CASE WHEN case_id = ? THEN 0 ELSE 1 END,
                         placed_at DESC, rowid DESC
                LIMIT 1
                """,
                (account_id, case_id),
            ).fetchone()
            active_hold = self._hold_dict(active_hold_row)
            blocked_attempts = conn.execute(
                """
                SELECT id, case_id, recipient_name, recipient_ref, amount_cents,
                       device_id, note, reason, blocked_at
                FROM blocked_attempts
                WHERE case_id = ?
                ORDER BY blocked_at DESC, id DESC
                """,
                (case_id,),
            ).fetchall()

            notes = conn.execute(
                "SELECT id, author, body, created_at FROM case_notes WHERE case_id = ? ORDER BY created_at ASC, rowid ASC",
                (case_id,),
            ).fetchall()
            timeline_rows = conn.execute(
                """
                SELECT id, at, actor, action, summary, detail_json
                FROM audit_events
                WHERE case_id = ?
                ORDER BY at ASC, id ASC
                """,
                (case_id,),
            ).fetchall()
            timeline: list[dict[str, Any]] = []
            for item in timeline_rows:
                event = dict(item)
                event["detail"] = json.loads(event.pop("detail_json"))
                timeline.append(event)

            recent_activity = conn.execute(
                """
                SELECT id, amount_cents, recipient_name, status, risk_score, created_at
                FROM transfers
                WHERE account_id = ? AND id != ?
                ORDER BY created_at DESC, id DESC
                LIMIT 6
                """,
                (account_id, transfer["id"]),
            ).fetchall()

            recipient_known = (
                conn.execute(
                    "SELECT 1 FROM known_recipients WHERE account_id = ? AND recipient_ref = ?",
                    (account_id, transfer["recipient_ref"]),
                ).fetchone()
                is not None
            )
            device_known = (
                conn.execute(
                    "SELECT 1 FROM known_devices WHERE account_id = ? AND device_id = ?",
                    (account_id, transfer["device_id"]),
                ).fetchone()
                is not None
            )
            recent_count = self._recent_transfer_count(
                conn, account_id, transfer["created_at"], exclude_transfer_id=transfer["id"]
            )

        case["hold"] = active_hold
        case["hold_history"] = [dict(item) for item in hold_history]
        case["blocked_attempts"] = [dict(item) for item in blocked_attempts]
        case["notes"] = [dict(note) for note in notes]
        case["timeline"] = timeline
        case["recent_activity"] = [dict(item) for item in recent_activity]
        case["recipient_known"] = recipient_known
        case["device_known"] = device_known
        case["brief"] = self._investigation_brief(
            case,
            active_hold=active_hold,
            recent_count=recent_count,
            recipient_known=recipient_known,
            device_known=device_known,
        )
        return case

    def _investigation_brief(
        self,
        case: dict[str, Any],
        *,
        active_hold: dict[str, Any] | None,
        recent_count: int,
        recipient_known: bool,
        device_known: bool,
    ) -> list[str]:
        account = case["account"]
        transfer = case["transfer"]
        owner = account["owner_name"]
        amount = transfer["amount_cents"]
        balance = account["balance_cents"]
        lines: list[str] = []

        if balance > 0:
            share = round(amount * 100 / balance)
            lines.append(
                f"{owner} has {_money(balance)} available; this {_money(amount)} payment is {share}% of that balance."
            )
        else:
            lines.append(f"{owner} has no available balance for this {_money(amount)} payment.")

        recipient_label = f"{transfer['recipient_name']} ({transfer['recipient_ref']})"
        if recipient_known:
            lines.append(f"{recipient_label} is a saved recipient on the account.")
        else:
            lines.append(f"{recipient_label} is not a saved recipient on the account.")

        if device_known:
            lines.append(f"Device {transfer['device_id']} has been seen on this account before.")
        else:
            lines.append(f"Device {transfer['device_id']} has never been seen on this account before.")

        if recent_count:
            noun = "payment" if recent_count == 1 else "payments"
            lines.append(f"The account made {recent_count} other outgoing {noun} in the 24 hours before submission.")
        else:
            lines.append("No other outgoing payments were submitted in the 24 hours before this one.")

        if active_hold is not None:
            lines.append(f"Outgoing funds are currently blocked by an active hold: {active_hold['reason']}")
        elif case["hold_history"]:
            lines.append("The hold placed for this case has been released.")
        else:
            lines.append("No account hold is active; only this payment is paused pending review.")

        blocked = case.get("blocked_attempts") or []
        if blocked:
            noun = "attempt was" if len(blocked) == 1 else "attempts were"
            lines.append(
                f"{len(blocked)} outgoing {noun} rejected by the ledger hold; no receipt was posted."
            )

        if case["status"] == "open":
            lines.append("Recommended next step: " + case["recommendation"])
        else:
            lines.append("Resolution: " + (case["resolution"] or case["status"].replace("_", " ")))

        return lines

    def export_case(self, case_id: str) -> tuple[dict[str, Any], str]:
        case = self.get_case(case_id)
        export = {
            "schema": "rampart.case.v1",
            "product": "Rampart payment review desk",
            "notice": "Demonstration system with fictional data only.",
            "generated_at": self._stamp(),
            "case": {
                "id": case["id"],
                "reference": case["reference"],
                "status": case["status"],
                "recommendation": case["recommendation"],
                "resolution": case["resolution"],
                "risk_score": case["risk_score"],
                "risk_band": case["risk_band"],
                "created_at": case["created_at"],
                "updated_at": case["updated_at"],
                "resolved_at": case["resolved_at"],
            },
            "account": case["account"],
            "transfer": case["transfer"],
            "risk_factors": case["risk_factors"],
            "investigation_brief": case["brief"],
            "active_hold": case["hold"],
            "hold_history": case["hold_history"],
            "blocked_attempts": case["blocked_attempts"],
            "notes": case["notes"],
            "timeline": case["timeline"],
            "recent_activity": case["recent_activity"],
        }
        filename = f"rampart-case-{case['reference'].lower()}.json"
        return export, filename

    # ------------------------------------------------------------ write helpers
    def _next_case_reference(self, conn: sqlite3.Connection) -> str:
        row = conn.execute("SELECT value FROM counters WHERE name = 'case_ref'").fetchone()
        if row is None:
            value = 1001
            conn.execute("INSERT INTO counters (name, value) VALUES ('case_ref', ?)", (value,))
        else:
            value = int(row["value"]) + 1
            conn.execute("UPDATE counters SET value = ? WHERE name = 'case_ref'", (value,))
        return f"RM-{value}"

    def _post_debit(
        self,
        conn: sqlite3.Connection,
        *,
        account_id: str,
        transfer_id: str,
        amount_cents: int,
        recipient_name: str,
        at: str,
    ) -> None:
        account = conn.execute(
            "SELECT owner_name, balance_cents FROM accounts WHERE id = ?", (account_id,)
        ).fetchone()
        if account is None:
            raise DomainError("account_not_found", f"Account {account_id} does not exist.", 404)
        if account["balance_cents"] < amount_cents:
            raise DomainError(
                "insufficient_funds",
                f"Available balance is {_money(account['balance_cents'])}; this payment needs {_money(amount_cents)}. Decline the payment instead.",
                422,
            )
        try:
            conn.execute(
                """
                INSERT INTO ledger_entries
                    (id, account_id, transfer_id, kind, amount_cents, description, created_at)
                VALUES (?, ?, ?, 'debit', ?, ?, ?)
                """,
                (
                    _new_id("led"),
                    account_id,
                    transfer_id,
                    amount_cents,
                    f"Outgoing payment to {recipient_name}",
                    at,
                ),
            )
            conn.execute(
                "UPDATE accounts SET balance_cents = balance_cents - ? WHERE id = ?",
                (amount_cents, account_id),
            )
        except sqlite3.IntegrityError as exc:
            if "rampart_hold" in str(exc):
                raise DomainError(
                    "account_on_hold",
                    f"Outgoing payments are blocked for {account['owner_name']} by an active account hold.",
                    423,
                ) from exc
            raise

    def _record_blocked_attempt(
        self,
        *,
        account_id: str,
        recipient_name: str,
        recipient_ref: str,
        amount_cents: int,
        device_id: str,
        note: str,
        hold: dict[str, Any],
        at: str,
    ) -> None:
        """Persist an outgoing payment rejected by an active hold for case review."""
        with self.db.transaction() as conn:
            account = conn.execute(
                "SELECT owner_name FROM accounts WHERE id = ?", (account_id,)
            ).fetchone()
            case_id = hold.get("case_id")
            if case_id is None:
                open_case = conn.execute(
                    """
                    SELECT id FROM cases
                    WHERE account_id = ? AND status = 'open'
                    ORDER BY created_at DESC LIMIT 1
                    """,
                    (account_id,),
                ).fetchone()
                case_id = open_case["id"] if open_case else None
            attempt_id = _new_id("blk")
            reason = "Blocked by active account hold; no ledger entry was posted."
            conn.execute(
                """
                INSERT INTO blocked_attempts
                    (id, account_id, case_id, recipient_name, recipient_ref, amount_cents,
                     device_id, note, reason, blocked_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    attempt_id,
                    account_id,
                    case_id,
                    recipient_name,
                    recipient_ref,
                    amount_cents,
                    device_id,
                    note,
                    reason,
                    at,
                ),
            )
            owner = account["owner_name"] if account else account_id
            self._audit(
                conn,
                at,
                "ledger-guard",
                "transfer.blocked",
                f"Outgoing {_money(amount_cents)} payment from {owner} to {recipient_name} rejected: account is on hold.",
                "blocked_attempt",
                attempt_id,
                case_id,
                {"amount_cents": amount_cents, "recipient": recipient_name, "hold_id": hold.get("id")},
            )

    def _place_hold(
        self,
        conn: sqlite3.Connection,
        *,
        account_id: str,
        case_id: str | None,
        reason: str,
        at: str,
        actor: str,
    ) -> dict[str, Any]:
        existing = conn.execute(
            "SELECT * FROM account_holds WHERE account_id = ? AND released_at IS NULL",
            (account_id,),
        ).fetchone()
        if existing is not None:
            return dict(existing)
        account = conn.execute(
            "SELECT owner_name FROM accounts WHERE id = ?", (account_id,)
        ).fetchone()
        hold_id = _new_id("hold")
        conn.execute(
            """
            INSERT INTO account_holds (id, account_id, case_id, reason, placed_by, placed_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (hold_id, account_id, case_id, reason, actor, at),
        )
        owner = account["owner_name"] if account else account_id
        self._audit(
            conn,
            at,
            actor,
            "hold.placed",
            f"Outgoing payments locked for {owner}: {reason}",
            "account",
            account_id,
            case_id,
            {"hold_id": hold_id, "reason": reason},
        )
        row = conn.execute("SELECT * FROM account_holds WHERE id = ?", (hold_id,)).fetchone()
        return dict(row)

    def _release_holds_for_case(
        self,
        conn: sqlite3.Connection,
        *,
        case_id: str,
        account_id: str,
        owner_name: str,
        actor: str,
        note: str,
        at: str,
    ) -> int:
        active = conn.execute(
            """
            SELECT id FROM account_holds
            WHERE case_id = ? AND account_id = ? AND released_at IS NULL
            """,
            (case_id, account_id),
        ).fetchall()
        for hold in active:
            conn.execute(
                """
                UPDATE account_holds
                SET released_at = ?, released_by = ?, release_note = ?
                WHERE id = ?
                """,
                (at, actor, note, hold["id"]),
            )
            self._audit(
                conn,
                at,
                actor,
                "hold.released",
                f"Account hold released for {owner_name} by {actor}.",
                "account",
                account_id,
                case_id,
                {"hold_id": hold["id"], "note": note},
            )
        return len(active)

    def _create_case(
        self,
        conn: sqlite3.Connection,
        *,
        transfer_id: str,
        account: sqlite3.Row,
        amount_cents: int,
        recipient_name: str,
        score: int,
        decision: str,
        at: str,
    ) -> tuple[str, str]:
        reference = self._next_case_reference(conn)
        case_id = _new_id("case")
        if decision == "lock":
            recommendation = (
                "Keep the account hold in place. Call the account holder at the number on file "
                "and verify the recipient, device, and purpose before releasing funds."
            )
        else:
            recommendation = (
                "Call the account holder to verify the recipient and device before settling. "
                "No account hold has been placed for this payment."
            )
        conn.execute(
            """
            INSERT INTO cases
                (id, reference, transfer_id, account_id, status, recommendation, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'open', ?, ?, ?)
            """,
            (case_id, reference, transfer_id, account["id"], recommendation, at, at),
        )
        self._audit(
            conn,
            at,
            "risk-engine",
            "case.opened",
            f"Case {reference} opened for {account['owner_name']} at {score}/100.",
            "case",
            case_id,
            case_id,
            {"score": score, "decision": decision, "amount_cents": amount_cents, "recipient": recipient_name},
        )
        return case_id, reference

    # --------------------------------------------------------------- commands
    def create_transfer(
        self,
        *,
        account_id: str,
        recipient_name: str,
        recipient_ref: str,
        amount_cents: int,
        device_id: str,
        note: str = "",
    ) -> dict[str, Any]:
        account_id = account_id.strip()
        recipient_name = recipient_name.strip()
        recipient_ref = recipient_ref.strip().lower()
        device_id = device_id.strip()
        note = note.strip()

        if not account_id or not recipient_name or len(recipient_ref) < 3 or not device_id:
            raise DomainError("invalid_transfer", "Account, recipient, and device details are required.", 422)
        if amount_cents <= 0 or amount_cents > 5_000_000:
            raise DomainError("invalid_amount", "Payment amount must be between $0.01 and $50,000.00.", 422)

        now_dt = self._now_dt()
        now = self._stamp(now_dt)

        # Record ordinary hold rejections on the blocking case, then fail fast.
        # The transaction below re-checks the hold so a concurrent placement is safe.
        with self.db.read() as conn:
            held = conn.execute(
                """
                SELECT h.*, a.owner_name FROM account_holds h
                JOIN accounts a ON a.id = h.account_id
                WHERE h.account_id = ? AND h.released_at IS NULL
                ORDER BY h.placed_at DESC, h.rowid DESC LIMIT 1
                """,
                (account_id,),
            ).fetchone()
        if held is not None:
            held_dict = dict(held)
            self._record_blocked_attempt(
                account_id=account_id,
                recipient_name=recipient_name,
                recipient_ref=recipient_ref,
                amount_cents=amount_cents,
                device_id=device_id,
                note=note,
                hold=held_dict,
                at=now,
            )
            raise DomainError(
                "account_on_hold",
                f"{held['owner_name']}'s account is on hold. Outgoing payments are blocked until an analyst lifts the hold.",
                423,
                details={
                    "hold_id": held["id"],
                    "case_id": held["case_id"],
                    "reason": held["reason"],
                },
            )

        with self.db.transaction() as conn:
            account = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
            if account is None:
                raise DomainError("account_not_found", f"Account {account_id} does not exist.", 404)

            active_hold = conn.execute(
                "SELECT * FROM account_holds WHERE account_id = ? AND released_at IS NULL",
                (account_id,),
            ).fetchone()
            if active_hold is not None:
                raise DomainError(
                    "account_on_hold",
                    f"{account['owner_name']}'s account is on hold. Outgoing payments are blocked until an analyst lifts the hold.",
                    423,
                    details={
                        "hold_id": active_hold["id"],
                        "case_id": active_hold["case_id"],
                        "reason": active_hold["reason"],
                    },
                )

            if amount_cents > account["balance_cents"]:
                raise DomainError(
                    "insufficient_funds",
                    f"Available balance is {_money(account['balance_cents'])}; this payment is {_money(amount_cents)}.",
                    422,
                )

            recipient_known = (
                conn.execute(
                    "SELECT 1 FROM known_recipients WHERE account_id = ? AND recipient_ref = ?",
                    (account_id, recipient_ref),
                ).fetchone()
                is not None
            )
            device_known = (
                conn.execute(
                    "SELECT 1 FROM known_devices WHERE account_id = ? AND device_id = ?",
                    (account_id, device_id),
                ).fetchone()
                is not None
            )
            recent_count = self._recent_transfer_count(conn, account_id, now)

            assessment = assess_transfer(
                amount_cents=amount_cents,
                balance_cents=account["balance_cents"],
                recipient_known=recipient_known,
                device_known=device_known,
                recent_transfer_count=recent_count,
                now=now_dt,
            )
            factors = assessment.factor_dicts()
            factors_json = json.dumps(factors, separators=(",", ":"))

            transfer_id = _new_id("trf")
            case_id: str | None = None
            case_reference: str | None = None
            hold: dict[str, Any] | None = None

            if assessment.decision == "allow":
                conn.execute(
                    """
                    INSERT INTO transfers
                        (id, account_id, recipient_name, recipient_ref, amount_cents, device_id,
                         note, status, risk_score, risk_band, risk_factors_json, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'settled', ?, ?, ?, ?, ?)
                    """,
                    (
                        transfer_id,
                        account_id,
                        recipient_name,
                        recipient_ref,
                        amount_cents,
                        device_id,
                        note,
                        assessment.score,
                        assessment.band,
                        factors_json,
                        now,
                        now,
                    ),
                )
                self._post_debit(
                    conn,
                    account_id=account_id,
                    transfer_id=transfer_id,
                    amount_cents=amount_cents,
                    recipient_name=recipient_name,
                    at=now,
                )
                self._audit(
                    conn,
                    now,
                    "risk-engine",
                    "transfer.settled",
                    f"{_money(amount_cents)} payment from {account['owner_name']} to {recipient_name} settled automatically (risk {assessment.score}/100).",
                    "transfer",
                    transfer_id,
                    detail={"risk_score": assessment.score, "amount_cents": amount_cents},
                )
            else:
                conn.execute(
                    """
                    INSERT INTO transfers
                        (id, account_id, recipient_name, recipient_ref, amount_cents, device_id,
                         note, status, risk_score, risk_band, risk_factors_json, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'in_review', ?, ?, ?, ?, ?)
                    """,
                    (
                        transfer_id,
                        account_id,
                        recipient_name,
                        recipient_ref,
                        amount_cents,
                        device_id,
                        note,
                        assessment.score,
                        assessment.band,
                        factors_json,
                        now,
                        now,
                    ),
                )
                case_id, case_reference = self._create_case(
                    conn,
                    transfer_id=transfer_id,
                    account=account,
                    amount_cents=amount_cents,
                    recipient_name=recipient_name,
                    score=assessment.score,
                    decision=assessment.decision,
                    at=now,
                )
                if assessment.decision == "lock":
                    reason = (
                        f"Automatic hold: {_money(amount_cents)} payment to {recipient_name} "
                        f"scored {assessment.score}/100."
                    )
                    hold = self._place_hold(
                        conn,
                        account_id=account_id,
                        case_id=case_id,
                        reason=reason,
                        at=now,
                        actor="risk-engine",
                    )

            transfer_row = conn.execute(
                "SELECT t.*, a.owner_name FROM transfers t JOIN accounts a ON a.id = t.account_id WHERE t.id = ?",
                (transfer_id,),
            ).fetchone()
            transfer_payload = self._transfer_dict(transfer_row)

        return {
            "outcome": assessment.decision,
            "score": assessment.score,
            "band": assessment.band,
            "factors": factors,
            "transfer": transfer_payload,
            "case_id": case_id,
            "case_reference": case_reference,
            "hold": hold,
            "account": self.get_account_detail(account_id),
        }

    def add_note(self, case_id: str, *, author: str = "Analyst", body: str) -> dict[str, Any]:
        author = (author or "Analyst").strip()[:80] or "Analyst"
        body = (body or "").strip()
        if not body:
            raise DomainError("note_required", "Write a note before saving.", 422)
        if len(body) > 1000:
            raise DomainError("note_too_long", "Notes are limited to 1,000 characters.", 422)
        now = self._stamp()
        with self.db.transaction() as conn:
            row = conn.execute("SELECT id, reference FROM cases WHERE id = ?", (case_id,)).fetchone()
            if row is None:
                raise DomainError("case_not_found", f"Case {case_id} does not exist.", 404)
            conn.execute(
                "INSERT INTO case_notes (id, case_id, author, body, created_at) VALUES (?, ?, ?, ?, ?)",
                (_new_id("note"), case_id, author, body, now),
            )
            conn.execute("UPDATE cases SET updated_at = ? WHERE id = ?", (now, case_id))
            self._audit(
                conn,
                now,
                author,
                "note.added",
                f"Note added by {author} to {row['reference']}.",
                "case",
                case_id,
                case_id,
            )
        return self.get_case(case_id)

    def resolve_case(
        self,
        case_id: str,
        *,
        action: str,
        reviewer: str = "Analyst",
        note: str = "",
    ) -> dict[str, Any]:
        action = (action or "").strip().lower()
        if action not in RESOLVE_ACTIONS:
            raise DomainError("invalid_action", "Action must be approve, decline, or fraud.", 422)
        reviewer = (reviewer or "Analyst").strip()[:80] or "Analyst"
        note = (note or "").strip()
        if len(note) > 1000:
            raise DomainError("note_too_long", "Resolution notes are limited to 1,000 characters.", 422)
        if action == "fraud" and len(note) < 4:
            raise DomainError(
                "note_required",
                "Add a short note explaining why this payment is confirmed fraud.",
                422,
            )

        now = self._stamp()
        with self.db.transaction() as conn:
            row = conn.execute(CASE_SELECT + " WHERE c.id = ?", (case_id,)).fetchone()
            if row is None:
                raise DomainError("case_not_found", f"Case {case_id} does not exist.", 404)
            case = self._case_dict(row)
            if case["status"] != "open":
                raise DomainError(
                    "case_closed",
                    f"Case {case['reference']} is already closed ({case['status'].replace('_', ' ')}).",
                    409,
                )

            transfer_id = case["transfer"]["id"]
            account_id = case["account"]["id"]
            owner = case["account"]["owner_name"]
            recipient = case["transfer"]["recipient_name"]
            amount = case["transfer"]["amount_cents"]
            reference = case["reference"]

            if action == "approve":
                self._release_holds_for_case(
                    conn,
                    case_id=case_id,
                    account_id=account_id,
                    owner_name=owner,
                    actor=reviewer,
                    note=note or "Payment verified during review.",
                    at=now,
                )
                self._post_debit(
                    conn,
                    account_id=account_id,
                    transfer_id=transfer_id,
                    amount_cents=amount,
                    recipient_name=recipient,
                    at=now,
                )
                conn.execute(
                    "UPDATE transfers SET status = 'settled', updated_at = ? WHERE id = ?",
                    (now, transfer_id),
                )
                resolution = note or "Payment verified and settled; any hold placed by this case was released."
                conn.execute(
                    """
                    UPDATE cases
                    SET status = 'cleared', updated_at = ?, resolved_at = ?, resolution = ?
                    WHERE id = ?
                    """,
                    (now, now, resolution, case_id),
                )
                self._audit(
                    conn,
                    now,
                    reviewer,
                    "transfer.settled",
                    f"{_money(amount)} payment from {owner} to {recipient} settled after review of {reference}.",
                    "transfer",
                    transfer_id,
                    case_id,
                    {"reviewer": reviewer, "amount_cents": amount},
                )
                self._audit(
                    conn,
                    now,
                    reviewer,
                    "case.cleared",
                    f"Case {reference} cleared by {reviewer}; payment settled.",
                    "case",
                    case_id,
                    case_id,
                    {"note": resolution},
                )

            elif action == "decline":
                self._release_holds_for_case(
                    conn,
                    case_id=case_id,
                    account_id=account_id,
                    owner_name=owner,
                    actor=reviewer,
                    note=note or "Payment declined during review.",
                    at=now,
                )
                conn.execute(
                    "UPDATE transfers SET status = 'declined', updated_at = ? WHERE id = ?",
                    (now, transfer_id),
                )
                resolution = note or "Payment declined; any hold placed by this case was released."
                conn.execute(
                    """
                    UPDATE cases
                    SET status = 'declined', updated_at = ?, resolved_at = ?, resolution = ?
                    WHERE id = ?
                    """,
                    (now, now, resolution, case_id),
                )
                self._audit(
                    conn,
                    now,
                    reviewer,
                    "case.declined",
                    f"Case {reference} declined by {reviewer}; payment cancelled.",
                    "case",
                    case_id,
                    case_id,
                    {"note": resolution},
                )

            else:  # fraud
                active_hold = conn.execute(
                    "SELECT id FROM account_holds WHERE account_id = ? AND released_at IS NULL",
                    (account_id,),
                ).fetchone()
                if active_hold is None:
                    self._place_hold(
                        conn,
                        account_id=account_id,
                        case_id=case_id,
                        reason=f"Account holder disputed {_money(amount)} payment to {recipient} ({reference}).",
                        at=now,
                        actor=reviewer,
                    )
                conn.execute(
                    "UPDATE transfers SET status = 'declined', updated_at = ? WHERE id = ?",
                    (now, transfer_id),
                )
                conn.execute(
                    """
                    UPDATE cases
                    SET status = 'fraud_confirmed', updated_at = ?, resolved_at = ?, resolution = ?
                    WHERE id = ?
                    """,
                    (now, now, note, case_id),
                )
                self._audit(
                    conn,
                    now,
                    reviewer,
                    "case.fraud_confirmed",
                    f"Case {reference} marked as confirmed fraud by {reviewer}; payment cancelled and account hold remains active.",
                    "case",
                    case_id,
                    case_id,
                    {"note": note},
                )

        return self.get_case(case_id)

    def release_hold(self, account_id: str, *, actor: str = "Analyst", note: str = "") -> dict[str, Any]:
        actor = (actor or "Analyst").strip()[:80] or "Analyst"
        note = (note or "").strip()
        if len(note) < 4:
            raise DomainError("note_required", "Add a short note explaining why the hold is being lifted.", 422)
        if len(note) > 500:
            raise DomainError("note_too_long", "Hold release notes are limited to 500 characters.", 422)
        now = self._stamp()
        with self.db.transaction() as conn:
            account = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
            if account is None:
                raise DomainError("account_not_found", f"Account {account_id} does not exist.", 404)
            hold = conn.execute(
                """
                SELECT * FROM account_holds
                WHERE account_id = ? AND released_at IS NULL
                ORDER BY placed_at ASC, rowid ASC
                LIMIT 1
                """,
                (account_id,),
            ).fetchone()
            if hold is None:
                raise DomainError(
                    "no_active_hold",
                    f"{account['owner_name']}'s account does not have an active hold.",
                    409,
                )
            conn.execute(
                """
                UPDATE account_holds
                SET released_at = ?, released_by = ?, release_note = ?
                WHERE id = ?
                """,
                (now, actor, note, hold["id"]),
            )
            self._audit(
                conn,
                now,
                actor,
                "hold.released",
                f"Account hold released for {account['owner_name']} by {actor}.",
                "account",
                account_id,
                hold["case_id"],
                {"hold_id": hold["id"], "note": note, "manual": True},
            )
        return self.get_account_detail(account_id)

    # --------------------------------------------------------------- demo data
    def reset_demo(self) -> dict[str, Any]:
        """Reset the database to a deterministic, fictional demonstration state."""
        now_dt = self._now_dt()

        def ago(minutes: int) -> str:
            return self._stamp(now_dt - timedelta(minutes=minutes))

        day = 24 * 60
        opened_on = (now_dt - timedelta(days=420)).date().isoformat()

        accounts = [
            {
                "id": "acct_maya",
                "owner_name": "Maya Chen",
                "email": "maya.chen@example.test",
                "phone": "+1 (415) 555-0148",
                "balance_cents": 842_000,
                "final_balance_cents": 842_000,
                "devices": [
                    ("dev_maya_iphone", "Maya's iPhone 15", ago(210 * day)),
                ],
                "recipients": [
                    ("jordan.lee@example.test", "Jordan Lee", ago(180 * day)),
                    ("metro.storage@example.test", "Metro Storage", ago(95 * day)),
                ],
            },
            {
                "id": "acct_omar",
                "owner_name": "Omar Haddad",
                "email": "omar.haddad@example.test",
                "phone": "+1 (312) 555-0192",
                "balance_cents": 315_000,
                "final_balance_cents": 315_000,
                "devices": [
                    ("dev_omar_pixel", "Omar's Pixel 9", ago(160 * day)),
                ],
                "recipients": [
                    ("lina.h@example.test", "Lina Haddad", ago(150 * day)),
                ],
            },
            {
                "id": "acct_priya",
                "owner_name": "Priya Nair",
                "email": "priya.nair@example.test",
                "phone": "+1 (646) 555-0175",
                "balance_cents": 1_260_000,
                "final_balance_cents": 1_260_000,
                "devices": [
                    ("dev_priya_mac", "Priya's MacBook Air", ago(240 * day)),
                ],
                "recipients": [
                    ("billing@saffron.example.test", "Saffron Supply Co.", ago(220 * day)),
                ],
            },
        ]

        regular_settled = [
            {
                "id": "trf_seed_maya_1",
                "account_id": "acct_maya",
                "recipient_name": "Jordan Lee",
                "recipient_ref": "jordan.lee@example.test",
                "amount_cents": 18_000,
                "device_id": "dev_maya_iphone",
                "note": "Rent split",
                "created_at": ago(12 * day),
            },
            {
                "id": "trf_seed_maya_2",
                "account_id": "acct_maya",
                "recipient_name": "Metro Storage",
                "recipient_ref": "metro.storage@example.test",
                "amount_cents": 24_000,
                "device_id": "dev_maya_iphone",
                "note": "Unit 4B",
                "created_at": ago(5 * day),
            },
            {
                "id": "trf_seed_omar_1",
                "account_id": "acct_omar",
                "recipient_name": "Lina Haddad",
                "recipient_ref": "lina.h@example.test",
                "amount_cents": 30_000,
                "device_id": "dev_omar_pixel",
                "note": "Family support",
                "created_at": ago(15 * day),
            },
            {
                "id": "trf_seed_omar_2",
                "account_id": "acct_omar",
                "recipient_name": "Lina Haddad",
                "recipient_ref": "lina.h@example.test",
                "amount_cents": 15_000,
                "device_id": "dev_omar_pixel",
                "note": "Family support",
                "created_at": ago(8 * day),
            },
            {
                "id": "trf_seed_priya_1",
                "account_id": "acct_priya",
                "recipient_name": "Saffron Supply Co.",
                "recipient_ref": "billing@saffron.example.test",
                "amount_cents": 64_000,
                "device_id": "dev_priya_mac",
                "note": "Inventory restock",
                "created_at": ago(20 * day),
            },
            {
                "id": "trf_seed_priya_2",
                "account_id": "acct_priya",
                "recipient_name": "Saffron Supply Co.",
                "recipient_ref": "billing@saffron.example.test",
                "amount_cents": 42_000,
                "device_id": "dev_priya_mac",
                "note": "Spring packaging",
                "created_at": ago(9 * day),
            },
        ]

        priya_created = ago(3 * day + 120)
        priya_resolved = ago(3 * day + 105)

        outgoing: dict[str, int] = {account["id"]: 0 for account in accounts}
        for item in regular_settled:
            outgoing[item["account_id"]] += item["amount_cents"]
        outgoing["acct_priya"] += 400_000

        with self.db.transaction() as conn:
            # blocked_attempts and cases reference accounts, so clear them first.
            for table in (
                "audit_events",
                "case_notes",
                "blocked_attempts",
                "account_holds",
                "cases",
                "ledger_entries",
                "transfers",
                "known_recipients",
                "known_devices",
                "accounts",
                "counters",
                "meta",
            ):
                conn.execute(f"DELETE FROM {table}")

            owners = {account["id"]: account["owner_name"] for account in accounts}
            for account in accounts:
                opening = account["final_balance_cents"] + outgoing[account["id"]]
                conn.execute(
                    """
                    INSERT INTO accounts
                        (id, owner_name, email, phone, balance_cents, opened_on, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        account["id"],
                        account["owner_name"],
                        account["email"],
                        account["phone"],
                        opening,
                        opened_on,
                        ago(420 * day),
                    ),
                )
                conn.execute(
                    """
                    INSERT INTO ledger_entries
                        (id, account_id, kind, amount_cents, description, created_at)
                    VALUES (?, ?, 'opening', ?, 'Opening balance', ?)
                    """,
                    (_new_id("led"), account["id"], opening, ago(45 * day)),
                )
                for device_id, label, first_seen in account["devices"]:
                    conn.execute(
                        "INSERT INTO known_devices (account_id, device_id, label, first_seen_at) VALUES (?, ?, ?, ?)",
                        (account["id"], device_id, label, first_seen),
                    )
                for recipient_ref, display_name, first_seen in account["recipients"]:
                    conn.execute(
                        "INSERT INTO known_recipients (account_id, recipient_ref, display_name, first_seen_at) VALUES (?, ?, ?, ?)",
                        (account["id"], recipient_ref, display_name, first_seen),
                    )

            def insert_settled(
                *,
                transfer_id: str,
                account_id: str,
                recipient_name: str,
                recipient_ref: str,
                amount_cents: int,
                device_id: str,
                note: str,
                created_at: str,
                settled_at: str | None = None,
                score: int = 0,
                band: str = "low",
                factors: list[dict[str, Any]] | None = None,
                audit: bool = True,
            ) -> None:
                settled_at = settled_at or created_at
                factors = factors or []
                conn.execute(
                    """
                    INSERT INTO transfers
                        (id, account_id, recipient_name, recipient_ref, amount_cents, device_id,
                         note, status, risk_score, risk_band, risk_factors_json, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'settled', ?, ?, ?, ?, ?)
                    """,
                    (
                        transfer_id,
                        account_id,
                        recipient_name,
                        recipient_ref,
                        amount_cents,
                        device_id,
                        note,
                        score,
                        band,
                        json.dumps(factors, separators=(",", ":")),
                        created_at,
                        settled_at,
                    ),
                )
                conn.execute(
                    """
                    INSERT INTO ledger_entries
                        (id, account_id, transfer_id, kind, amount_cents, description, created_at)
                    VALUES (?, ?, ?, 'debit', ?, ?, ?)
                    """,
                    (
                        _new_id("led"),
                        account_id,
                        transfer_id,
                        amount_cents,
                        f"Outgoing payment to {recipient_name}",
                        settled_at,
                    ),
                )
                conn.execute(
                    "UPDATE accounts SET balance_cents = balance_cents - ? WHERE id = ?",
                    (amount_cents, account_id),
                )
                if audit:
                    self._audit(
                        conn,
                        settled_at,
                        "risk-engine",
                        "transfer.settled",
                        f"{_money(amount_cents)} payment from {owners[account_id]} to {recipient_name} settled automatically (risk {score}/100).",
                        "transfer",
                        transfer_id,
                        detail={"risk_score": score, "amount_cents": amount_cents, "seed": True},
                    )

            for item in regular_settled:
                values = dict(item)
                transfer_id = values.pop("id")
                insert_settled(transfer_id=transfer_id, **values)

            # Closed case: a flagged payment that the customer confirmed after a callback.
            priya_factors = [
                {
                    "code": "new_recipient",
                    "label": "First-time recipient",
                    "detail": "This recipient is not in the account's saved recipient list.",
                    "points": 25,
                },
                {
                    "code": "new_device",
                    "label": "Unrecognized device",
                    "detail": "This device has not been seen on the account before.",
                    "points": 20,
                },
                {
                    "code": "high_value",
                    "label": "High-value transfer",
                    "detail": "$4,000.00 meets the $2,500 high-value tier.",
                    "points": 25,
                },
            ]
            insert_settled(
                transfer_id="trf_seed_priya_review",
                account_id="acct_priya",
                recipient_name="Andes Textiles",
                recipient_ref="orders@andes-textiles.example",
                amount_cents=400_000,
                device_id="dev_priya_ipad",
                note="Wholesale linen order",
                created_at=priya_created,
                settled_at=priya_resolved,
                score=70,
                band="high",
                factors=priya_factors,
                audit=False,
            )
            priya_rec = (
                "Keep the account hold in place. Call the account holder at the number on file "
                "and verify the recipient, device, and purpose before releasing funds."
            )
            conn.execute(
                """
                INSERT INTO cases
                    (id, reference, transfer_id, account_id, status, recommendation,
                     created_at, updated_at, resolved_at, resolution)
                VALUES (?, 'RM-1042', 'trf_seed_priya_review', 'acct_priya', 'cleared', ?, ?, ?, ?, ?)
                """,
                (
                    "case_1042",
                    priya_rec,
                    priya_created,
                    priya_resolved,
                    priya_resolved,
                    "Customer confirmed the wholesale order and new tablet during callback; payment settled.",
                ),
            )
            conn.execute(
                """
                INSERT INTO account_holds
                    (id, account_id, case_id, reason, placed_by, placed_at, released_at, released_by, release_note)
                VALUES (?, 'acct_priya', 'case_1042', ?, 'risk-engine', ?, ?, ?, ?)
                """,
                (
                    "hold_1042",
                    "Automatic hold: $4,000.00 payment to Andes Textiles scored 70/100.",
                    priya_created,
                    priya_resolved,
                    "Priya Nair",
                    "Customer confirmed the order and device by phone.",
                ),
            )
            self._audit(
                conn,
                priya_created,
                "risk-engine",
                "case.opened",
                "Case RM-1042 opened for Priya Nair at 70/100.",
                "case",
                "case_1042",
                "case_1042",
                {"score": 70, "decision": "lock", "amount_cents": 400_000, "recipient": "Andes Textiles"},
            )
            self._audit(
                conn,
                priya_created,
                "risk-engine",
                "hold.placed",
                "Outgoing payments locked for Priya Nair: automatic hold on $4,000.00 payment to Andes Textiles (score 70/100).",
                "account",
                "acct_priya",
                "case_1042",
                {"hold_id": "hold_1042"},
            )
            self._audit(
                conn,
                priya_resolved,
                "Priya Nair",
                "hold.released",
                "Account hold released for Priya Nair after customer confirmation.",
                "account",
                "acct_priya",
                "case_1042",
                {"hold_id": "hold_1042"},
            )
            self._audit(
                conn,
                priya_resolved,
                "Priya Nair",
                "transfer.settled",
                "$4,000.00 payment from Priya Nair to Andes Textiles settled after review of RM-1042.",
                "transfer",
                "trf_seed_priya_review",
                "case_1042",
                {"reviewer": "Priya Nair", "amount_cents": 400_000},
            )
            self._audit(
                conn,
                priya_resolved,
                "Priya Nair",
                "case.cleared",
                "Case RM-1042 cleared after the customer confirmed the order; payment settled.",
                "case",
                "case_1042",
                "case_1042",
                {"note": "Customer confirmed the wholesale order and new tablet during callback; payment settled."},
            )

            # Open high-risk case: payment paused and Maya's account locked at the database layer.
            maya_created = ago(120)
            maya_factors = [
                {
                    "code": "new_recipient",
                    "label": "First-time recipient",
                    "detail": "This recipient is not in the account's saved recipient list.",
                    "points": 25,
                },
                {
                    "code": "new_device",
                    "label": "Unrecognized device",
                    "detail": "This device has not been seen on the account before.",
                    "points": 20,
                },
                {
                    "code": "high_value",
                    "label": "High-value transfer",
                    "detail": "$3,200.00 meets the $2,500 high-value tier.",
                    "points": 25,
                },
            ]
            conn.execute(
                """
                INSERT INTO transfers
                    (id, account_id, recipient_name, recipient_ref, amount_cents, device_id,
                     note, status, risk_score, risk_band, risk_factors_json, created_at, updated_at)
                VALUES ('trf_seed_maya_review', 'acct_maya', 'Northstar Crypto Exchange',
                        'funding@northstar.example', 320000, 'dev_unknown_4417', 'USDC purchase',
                        'in_review', 70, 'high', ?, ?, ?)
                """,
                (json.dumps(maya_factors, separators=(",", ":")), maya_created, maya_created),
            )
            conn.execute(
                """
                INSERT INTO cases
                    (id, reference, transfer_id, account_id, status, recommendation, created_at, updated_at)
                VALUES ('case_1043', 'RM-1043', 'trf_seed_maya_review', 'acct_maya', 'open', ?, ?, ?)
                """,
                (
                    "Keep the account hold in place. Call the account holder at the number on file "
                    "and verify the recipient, device, and purpose before releasing funds.",
                    maya_created,
                    maya_created,
                ),
            )
            self._audit(
                conn,
                maya_created,
                "risk-engine",
                "case.opened",
                "Case RM-1043 opened for Maya Chen at 70/100.",
                "case",
                "case_1043",
                "case_1043",
                {"score": 70, "decision": "lock", "amount_cents": 320_000, "recipient": "Northstar Crypto Exchange"},
            )
            conn.execute(
                """
                INSERT INTO account_holds (id, account_id, case_id, reason, placed_by, placed_at)
                VALUES ('hold_1043', 'acct_maya', 'case_1043', ?, 'risk-engine', ?)
                """,
                ("Automatic hold: $3,200.00 payment to Northstar Crypto Exchange scored 70/100.", maya_created),
            )
            self._audit(
                conn,
                maya_created,
                "risk-engine",
                "hold.placed",
                "Outgoing payments locked for Maya Chen: automatic hold on $3,200.00 payment to Northstar Crypto Exchange (score 70/100).",
                "account",
                "acct_maya",
                "case_1043",
                {"hold_id": "hold_1043"},
            )

            # Open review-only case: Omar's payment is paused, but his account is not held.
            omar_created = ago(45)
            omar_factors = [
                {
                    "code": "new_recipient",
                    "label": "First-time recipient",
                    "detail": "This recipient is not in the account's saved recipient list.",
                    "points": 25,
                },
                {
                    "code": "elevated_amount",
                    "label": "Elevated amount",
                    "detail": "$1,900.00 meets the $1,000 review tier.",
                    "points": 10,
                },
                {
                    "code": "balance_drain",
                    "label": "Balance drain",
                    "detail": "Uses 60% of the available balance (60% threshold).",
                    "points": 20,
                },
            ]
            conn.execute(
                """
                INSERT INTO transfers
                    (id, account_id, recipient_name, recipient_ref, amount_cents, device_id,
                     note, status, risk_score, risk_band, risk_factors_json, created_at, updated_at)
                VALUES ('trf_seed_omar_review', 'acct_omar', 'QuickShip Freight',
                        'pay@quickship.example', 190000, 'dev_omar_pixel', 'Expedited pallet shipping',
                        'in_review', 55, 'elevated', ?, ?, ?)
                """,
                (json.dumps(omar_factors, separators=(",", ":")), omar_created, omar_created),
            )
            conn.execute(
                """
                INSERT INTO cases
                    (id, reference, transfer_id, account_id, status, recommendation, created_at, updated_at)
                VALUES ('case_1044', 'RM-1044', 'trf_seed_omar_review', 'acct_omar', 'open', ?, ?, ?)
                """,
                (
                    "Call the account holder to verify the recipient and device before settling. "
                    "No account hold has been placed for this payment.",
                    omar_created,
                    omar_created,
                ),
            )
            self._audit(
                conn,
                omar_created,
                "risk-engine",
                "case.opened",
                "Case RM-1044 opened for Omar Haddad at 55/100.",
                "case",
                "case_1044",
                "case_1044",
                {"score": 55, "decision": "review", "amount_cents": 190_000, "recipient": "QuickShip Freight"},
            )

            conn.execute("INSERT INTO counters (name, value) VALUES ('case_ref', 1044)")
            conn.execute("INSERT INTO meta (key, value) VALUES ('seeded', ?)", (self._stamp(now_dt),))

        return self.get_overview()
