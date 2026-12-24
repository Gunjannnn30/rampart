# Rampart

Rampart is a **fictional, deterministic payment review desk** built with FastAPI, SQLite, and vanilla HTML/CSS/JS. It shows how outgoing transfers are scored with transparent rules, paused for human review when risk rises, and blocked **inside SQLite** when an account is put on hold.

> **Demo limits — read first:** Everything in Rampart uses **fictional seed data only** (Maya Chen, Omar Haddad, and Priya Nair). **No real money moves**, there is **no AI/ML model**, **no bank or payment-rail connection**, **no login or multi-user roles**, and **no live hosted deployment** is configured yet. Do not connect this demo directly to real customer funds or sensitive personal data.

## Who this is for

- **Fraud and payment operations analysts** practicing how to review flagged outgoing payments, verify with account holders, record notes, and resolve cases.
- **Developers** learning deterministic risk scoring, SQLite trigger-enforced account holds, append-only audit trails, and strict CSP-safe vanilla frontends without a build step.
- **Beginners** who want a self-contained, readable example of a payment review workflow.

## Try the main flow in 60 seconds

1. Start the app locally (see [Run locally](#run-locally)) and open `http://127.0.0.1:8000/`.
2. On **Review desk**, click the three **Quick scenarios** inside **Send a payment**:
   - **Clear (`$250`)** → scores `0/100` (or `10/100` during `00:00–05:59 UTC`) and settles immediately.
   - **Review (`$1,900`)** → scores `55/100` (or `65/100` overnight), pauses the payment, and opens a review case while leaving the account open.
   - **Lock (`$3,200`)** → scores `70/100` (or `80/100` overnight), pauses the payment, and places an active SQLite hold blocking all outgoing money from Priya's account. Submitting again triggers a `423` hold rejection and logs a blocked attempt.
3. Click **Inspect case RM-XXXX** (or open **Case queue**), read the risk drivers and brief, add an analyst note, and try **Approve & settle**, **Decline**, **Confirm fraud** (requires a 4+ character note), or **Export JSON**.
4. Visit **Accounts** to inspect active holds (and release them with a note) and **Audit trail** to follow the full chronological log.

## The payment review flow

Every outgoing payment follows three steps:

1. **Score (0–100):** Starting at `0`, Rampart adds points for known risk signals in the account's context (recipient familiarity, device familiarity, amount tier, balance drain, 24-hour velocity, and overnight UTC window). The total is capped at `100`.
2. **Decide (band action):**
   - **0–39 · Clear (`allow`):** Settles immediately and debits the ledger without opening a case.
   - **40–69 · Review (`review`):** Pauses the payment and opens a case. The account stays open for other payments.
   - **70–100 · Lock (`lock`):** Pauses the payment, opens a case, and places an active hold. Two SQLite triggers (`block_debit_on_hold_ledger` and `block_outgoing_on_hold_balance`) reject outgoing debits or balance reductions at the database layer — not just in Python code.
3. **Investigate & resolve:** An analyst opens the case, reviews the risk drivers and investigation brief, optionally adds notes, and resolves it as:
   - **Approve & settle** (`cleared`) — settles the payment and releases any hold placed by that case.
   - **Decline** (`declined`) — cancels the payment without debiting funds and releases any hold placed by that case.
   - **Confirm fraud** (`fraud_confirmed`) — requires a reason note (4+ chars), cancels the payment, and keeps (or places) an account hold until lifted manually.

Every scoring decision, hold placement/release, blocked payment attempt, note, and resolution is recorded in the audit trail.

## What each screen does

| Screen | Purpose |
|--------|---------|
| **Review desk** | Starting dashboard showing summary metrics (open cases, paused funds, active holds, resolved cases, settled today), a "How Rampart works" guide, the priority **Needs attention** queue, the **Send a payment** simulator with **live risk preview** and 3 one-click demo scenarios (`Clear`, `Review`, `Lock`), and a **Recent cases** table. |
| **Case queue** | Filter all flagged payments by status (`All`, `Open`, `Cleared`, `Declined`, `Confirmed fraud`) and open any case in the investigation drawer to view risk drivers, account facts, blocked attempts, notes, timeline, resolution controls, and JSON export. |
| **Accounts** | Inspect the three fictional accounts (`acct_maya`, `acct_omar`, `acct_priya`), available balances, recognized devices, saved recipients, and active SQLite holds — including releasing a hold with a documented reason. |
| **Audit trail** | Append-only chronological log of risk engine decisions, holds, analyst notes, case resolutions, and blocked payment attempts, with clickable links straight to each related case. |

## Risk scoring rules

| Factor | Points | Condition |
|--------|--------|-----------|
| First-time recipient | `+25` | Recipient email/ID is not in the account's saved list |
| Unrecognized device | `+20` | Device ID has not been seen on the account before |
| High-value transfer | `+25` | Amount is `$2,500.00` or more (replaces elevated tier) |
| Elevated amount | `+10` | Amount is `$1,000.00` to `$2,499.99` |
| Balance drain | `+20` | Payment uses `60%` or more of the available balance |
| Rapid outgoing activity | `+15` | `2` or more other non-declined outgoing payments in the previous 24 hours |
| Overnight authorization | `+10` | Submitted between `00:00` and `05:59` UTC |

The same inputs always produce the exact same score and decision. See [app/risk.py](app/risk.py) for the pure scoring function.

## Seeded demo data

On first run, Rampart seeds three fictional accounts:

| Account ID | Owner | Balance | Initial state |
|------------|-------|---------|---------------|
| `acct_maya` | Maya Chen | `$8,420.00` | On hold (open case `RM-1043`, score `70`) |
| `acct_omar` | Omar Haddad | `$3,150.00` | Open review-only case (`RM-1044`, score `55`) |
| `acct_priya` | Priya Nair | `$12,600.00` | Active with cleared historical case (`RM-1042`, score `70`) |

> **Reset warning:** Clicking **Reset demo** in the bottom-left sidebar (or calling `POST /api/demo/reset`) **permanently deletes all current transfers, cases, notes, holds, blocked attempts, and audit events** in the local SQLite database and restores the three original fictional seed accounts. There is no undo.

## Run locally

Requirements: **Python 3.11+**.

```bash
# Create and activate a virtual environment
python -m venv .venv
```

**Windows (PowerShell):**
```powershell
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:RAMPART_DB_PATH = "data/rampart.db"
python -m uvicorn app.main:app --reload
```

**macOS / Linux:**
```bash
source .venv/bin/activate
pip install -r requirements.txt
RAMPART_DB_PATH=data/rampart.db python -m uvicorn app.main:app --reload
```

Open `http://127.0.0.1:8000/` in your browser. Interactive OpenAPI docs are available at `http://127.0.0.1:8000/docs`.

## Run with Docker

```bash
docker compose up --build
```

Open `http://localhost:8000/`. The container runs as a non-root user, persists SQLite data in the `rampart-data` volume, and honors the `PORT` environment variable (default `8000`).

## Deployment requirement (persistent SQLite storage)

No live deployment is configured in this repository yet. Because Rampart stores all state in a local SQLite database (`WAL` mode, configured via `RAMPART_DB_PATH`, default `data/rampart.db`):

- **Do not** deploy Rampart to serverless platforms or ephemeral container filesystems without persistent disk — restarts and redeploys will wipe all cases, notes, holds, and audit logs.
- **Do** deploy as a **single container instance** with a **persistent volume** mounted at `/app/data`, set `RAMPART_DB_PATH=/app/data/rampart.db`, and use `GET /api/health` for health checks.
- Multiple concurrent replicas will not share a local SQLite file safely. Before ever handling real data, you would also need a client-server database, authentication, RBAC, rate limiting, and real payment-rail integrations.

## Run tests & checks

```bash
pip install -r requirements.txt
pytest -q
python -m compileall -q app tests
node --check app/static/app.js   # optional, if Node.js is installed
```

## API overview

- `GET /api/health` — service status and version
- `GET /api/overview` — dashboard metrics and threshold policy
- `GET /api/policy` — risk factors, point values, and score bands
- `GET /api/accounts` — list fictional accounts with hold status
- `GET /api/accounts/{id}` — account detail, recent transfers, and ledger entries
- `POST /api/accounts/{id}/release-hold` — lift the oldest active hold (requires 4+ char note)
- `GET /api/transfers?limit=` — list recent transfers (`limit` `1–100`, default `25`)
- `POST /api/transfers` — score and submit an outgoing demo payment (`$0.01–$50,000.00`; returns `201`, `423` if account is on hold, or `422` for validation / insufficient funds)
- `GET /api/cases?status=` — filter cases (`all`, `open`, `closed`, `cleared`, `declined`, `fraud_confirmed`)
- `GET /api/cases/{id}` — full case detail, brief, hold history, blocked attempts, notes, timeline
- `POST /api/cases/{id}/notes` — add an analyst note (`1–1,000` chars)
- `POST /api/cases/{id}/resolve` — resolve as `approve`, `decline`, or `fraud` (`note` optional for approve/decline; required `4+` chars for `fraud`)
- `GET /api/cases/{id}/export` — download JSON case record (`rampart.case.v1`)
- `GET /api/audit?limit=` — append-only audit events with `case_reference` (`limit` `1–100`, default `25`)
- `POST /api/demo/reset` — **destructive:** clears the database and restores fictional seed data

## Security notes (and demo boundaries)

- All SQL uses parameterized queries; foreign keys, `CHECK` constraints, and hold-blocking triggers run inside SQLite (`WAL` mode).
- Input schemas reject ASCII control characters on single-line and note fields.
- Responses include `Content-Security-Policy` (no inline scripts or event handlers), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy`, and `Cache-Control: no-store` on `/api/*`.
- All dynamic HTML in `app/static/app.js` is escaped (including quotes) before rendering.
- **Not included in this demo:** authentication, user sessions, role-based access control, rate limiting, external banking integrations, or CSRF tokens for cross-origin cookie sessions.

## Project structure

```text
rampart/
├── app/
│   ├── __init__.py          # Package metadata and __version__
│   ├── db.py                # SQLite schema, WAL/FK setup, hold-enforcement triggers
│   ├── risk.py              # Pure deterministic risk scoring engine
│   ├── service.py           # Domain service: holds, cases, audit, export, seeding
│   ├── schemas.py           # Pydantic v2 request schemas and validation
│   ├── main.py              # FastAPI app, routes, security headers, static serving
│   └── static/
│       ├── index.html       # Semantic HTML shell and beginner guide
│       ├── styles.css       # Editorial responsive stylesheet
│       ├── app.js           # CSP-safe frontend behavior and live risk preview
│       └── favicon.svg      # App icon
├── tests/
│   └── test_rampart.py      # Pytest suite (scoring, service, holds, API, security)
├── .github/workflows/ci.yml # CI: pytest, Python compile check, JS syntax check
├── pyproject.toml           # Pytest pythonpath configuration
├── Dockerfile               # Non-root container image with health check
├── .dockerignore            # Keeps git history, venv, and local DBs out of builds
├── docker-compose.yml       # Local container setup with persistent volume
├── .env.example             # Environment variable template (not auto-loaded)
├── requirements.txt         # Python dependencies
└── README.md
```

## Tech stack

- Python 3.11 + FastAPI + Pydantic v2
- SQLite (stdlib `sqlite3`, WAL mode, foreign keys, triggers)
- Static HTML, CSS, and vanilla JavaScript (zero frontend build step)
- Zero external AI/LLM dependencies

## Attribution

Rampart is an original, from-scratch implementation inspired by
[dgexplores/vigil](https://github.com/dgexplores/vigil) (MIT-licensed), which
depends on the attributed `GoogleCloudPlatform/bank-of-anthos` submodule.
Rampart has no shared runtime dependencies or AI services. All demo accounts,
contacts, and payments are fictional.

## License

No license file is provided in this repository, and reuse rights are not granted.
