# Rampart

Rampart is a deterministic suspicious-payment review desk. It scores outgoing
payments from account context, opens a case when risk rises, and lets the
database — not just the API — stop money from leaving a held account.

## What it does

- **Explainable risk scoring** (0–100): new recipient, new device, amount
  tiers, balance drain, 24h velocity, and overnight authorization.
- **Case queue**: every flagged payment opens a case with risk factors,
  investigation brief, and timeline.
- **Database-enforced holds**: outgoing payments on a held account are rejected
  at the SQLite trigger layer, not just in application code.
- **Customer confirmation/dispute flow**: approve, decline, or confirm fraud
  with full audit trail.
- **JSON case export** for case records.
- **Polished UI**: dashboard, live risk preview, payment composer, accounts,
  audit trail, and case drawer — static HTML/CSS/JS, no build step.

## Stack

- Python 3.11
- FastAPI
- SQLite (stdlib `sqlite3`, WAL mode)
- Static HTML/CSS/JS frontend
- No external AI dependency

## Risk scoring

| Factor | Points | Threshold |
|--------|--------|-----------|
| First-time recipient | +25 | recipient not in saved list |
| Unrecognized device | +20 | device never seen on account |
| High-value transfer | +25 | amount >= $2,500 |
| Elevated amount | +10 | amount >= $1,000 |
| Balance drain | +20 | payment uses >= 60% of balance |
| Rapid outgoing activity | +15 | 2+ transfers in previous 24h |
| Overnight authorization | +10 | 00:00–05:59 UTC |

Score is capped at 100. Bands:
- **0–39 Clear** → allow (settles immediately)
- **40–69 Review** → review (pauses for review, account stays open)
- **70–100 Lock** → lock (pauses payment + account hold at database layer)

## Run locally

```bash
# Create and activate a virtual environment
python -m venv .venv
# On Windows:
.venv\Scripts\activate
# On macOS/Linux:
source .venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Run the server
RAMPART_DB_PATH=data/rampart.db python -m app.main
# or:
python -m uvicorn app.main:app --reload
```

Open `http://127.0.0.1:8000/` in your browser.

## Run with Docker

```bash
docker compose up --build
```

Open `http://localhost:8000/`.

## Run tests

```bash
pip install -r requirements.txt
pytest
```

## API overview

- `GET /api/health` — service health
- `GET /api/overview` — metrics and policy
- `GET /api/policy` — risk factors and thresholds
- `GET /api/accounts` — account list with holds
- `GET /api/accounts/{id}` — account detail
- `POST /api/accounts/{id}/release-hold` — release an account hold
- `GET /api/transfers` — transfer list
- `POST /api/transfers` — create a transfer (scored, may open case/hold)
- `GET /api/cases?status=` — case queue (all/open/closed/cleared/declined/fraud_confirmed)
- `GET /api/cases/{id}` — case detail
- `POST /api/cases/{id}/notes` — add a case note
- `POST /api/cases/{id}/resolve` — approve/decline/fraud
- `GET /api/cases/{id}/export` — JSON case export
- `GET /api/audit` — audit trail
- `POST /api/demo/reset` — reset to fictional seed data

## Demo data

The system seeds three fictional accounts on first run:

| Account | Owner | Balance | State |
|---------|-------|---------|-------|
| acct_maya | Maya Chen | $8,420.00 | On hold (case RM-1043) |
| acct_omar | Omar Haddad | $3,150.00 | Open case (case RM-1044) |
| acct_priya | Priya Nair | $12,600.00 | Resolved cleared case (RM-1042) |

Try sending payments from the "Send a payment" composer to see the live risk
preview, then work the case queue to approve, decline, or confirm fraud.

## Project structure

```
rampart/
├── app/
│   ├── __init__.py
│   ├── __version__.py
│   ├── db.py            # SQLite schema, WAL/FK setup, hold-enforcement triggers
│   ├── risk.py          # Pure deterministic risk scoring engine
│   ├── service.py       # Domain service: holds, cases, lifecycle, export, seeding
│   ├── schemas.py       # Pydantic request/response contracts
│   ├── main.py          # FastAPI app, routes, error handlers, static files
│   └── static/
│       ├── index.html   # UI shell
│       ├── styles.css   # Stylesheet
│       ├── app.js       # Frontend behavior (live preview, API client)
│       └── favicon.svg  # App icon
├── tests/
│   └── test_rampart.py  # Pytest suite (scoring, service, API contracts)
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── .gitignore
├── requirements.txt
├── README.md
└── .github/
    └── workflows/
        └── ci.yml
```

## Attribution

Rampart is an original implementation inspired by
[dgexplores/vigil](https://github.com/dgexplores/vigil) (MIT-licensed), which
depends on the attributed `GoogleCloudPlatform/bank-of-anthos` submodule.
Rampart is a self-contained, from-scratch implementation — not a fork — with no
shared dependencies or AI services.

All demo data (accounts, customers, payments) is fictional.

## License

MIT
