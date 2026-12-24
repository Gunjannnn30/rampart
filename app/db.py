"""SQLite connection management, schema and database-level hold guards."""

from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator


SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    owner_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL,
    balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0),
    opened_on TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS known_devices (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    label TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    PRIMARY KEY (account_id, device_id)
);

CREATE TABLE IF NOT EXISTS known_recipients (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    recipient_ref TEXT NOT NULL,
    display_name TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    PRIMARY KEY (account_id, recipient_ref)
);

CREATE TABLE IF NOT EXISTS transfers (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    recipient_name TEXT NOT NULL,
    recipient_ref TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    device_id TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('settled', 'in_review', 'declined')),
    risk_score INTEGER NOT NULL CHECK (risk_score BETWEEN 0 AND 100),
    risk_band TEXT NOT NULL CHECK (risk_band IN ('low', 'elevated', 'high')),
    risk_factors_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_transfers_account_created
    ON transfers(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_status
    ON transfers(status);

CREATE TABLE IF NOT EXISTS cases (
    id TEXT PRIMARY KEY,
    reference TEXT NOT NULL UNIQUE,
    transfer_id TEXT NOT NULL UNIQUE REFERENCES transfers(id),
    account_id TEXT NOT NULL REFERENCES accounts(id),
    status TEXT NOT NULL CHECK (status IN ('open', 'cleared', 'declined', 'fraud_confirmed')),
    recommendation TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT,
    resolution TEXT
);

CREATE INDEX IF NOT EXISTS idx_cases_status ON cases(status);

CREATE TABLE IF NOT EXISTS account_holds (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    case_id TEXT REFERENCES cases(id),
    reason TEXT NOT NULL,
    placed_by TEXT NOT NULL,
    placed_at TEXT NOT NULL,
    released_at TEXT,
    released_by TEXT,
    release_note TEXT
);

CREATE INDEX IF NOT EXISTS idx_active_holds_account
    ON account_holds(account_id)
    WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_holds_case ON account_holds(case_id);

CREATE TABLE IF NOT EXISTS blocked_attempts (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    case_id TEXT REFERENCES cases(id),
    recipient_name TEXT NOT NULL,
    recipient_ref TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    device_id TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL,
    blocked_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_blocked_case
    ON blocked_attempts(case_id, blocked_at DESC);
CREATE INDEX IF NOT EXISTS idx_blocked_account
    ON blocked_attempts(account_id, blocked_at DESC);

CREATE TABLE IF NOT EXISTS case_notes (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ledger_entries (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    transfer_id TEXT REFERENCES transfers(id),
    kind TEXT NOT NULL CHECK (kind IN ('opening', 'debit', 'credit', 'adjustment')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    description TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ledger_account_created
    ON ledger_entries(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    summary TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    case_id TEXT,
    detail_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_audit_case ON audit_events(case_id, at, id);

CREATE TABLE IF NOT EXISTS counters (
    name TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- An active hold blocks outgoing money at the ledger boundary, not only in the API.
CREATE TRIGGER IF NOT EXISTS block_debit_on_hold_ledger
BEFORE INSERT ON ledger_entries
WHEN NEW.kind = 'debit'
 AND EXISTS (
     SELECT 1 FROM account_holds
     WHERE account_id = NEW.account_id AND released_at IS NULL
 )
BEGIN
    SELECT RAISE(ABORT, 'rampart_hold: outgoing payments are blocked for this account');
END;

-- A second guard prevents a direct balance decrement from bypassing the ledger guard.
CREATE TRIGGER IF NOT EXISTS block_outgoing_on_hold_balance
BEFORE UPDATE OF balance_cents ON accounts
WHEN NEW.balance_cents < OLD.balance_cents
 AND EXISTS (
     SELECT 1 FROM account_holds
     WHERE account_id = OLD.id AND released_at IS NULL
 )
BEGIN
    SELECT RAISE(ABORT, 'rampart_hold: outgoing payments are blocked for this account');
END;
"""


class Database:
    """Small connection factory with explicit transactions and migrations."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)

    def connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.path), timeout=10, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 5000")
        conn.execute("PRAGMA journal_mode = WAL")
        return conn

    def init_schema(self) -> None:
        conn = self.connect()
        try:
            conn.executescript(SCHEMA)
        finally:
            conn.close()

    @contextmanager
    def read(self) -> Iterator[sqlite3.Connection]:
        conn = self.connect()
        try:
            yield conn
        finally:
            conn.close()

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        conn = self.connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            conn.execute("COMMIT")
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()
