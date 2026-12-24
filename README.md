# Rampart

**Rampart is a practice app that shows how a payment can be checked for fraud before it is approved.**

You pick a made-up bank account, enter a fake payment, see the exact reasons it gets a risk score from `0` to `100`, review paused payments in a case queue, and decide whether to approve, decline, or mark them as fraud.

> **Important — fictional demo only:**
> - **No real money moves.** Every account, person, email, phone number, and payment is fake.
> - **No real bank or payment connection.** Everything runs inside your own computer (or your own container).
> - **No AI or machine learning.** Risk scores come from simple, predictable point rules written in Python.
> - **No login, user accounts, or permissions.** Anyone who can open the app can use it.
> - **Live demo:** [https://rampart-production-bed0a908.up.railway.app](https://rampart-production-bed0a908.up.railway.app) (hosted on Railway with persistent SQLite storage at `/app/data/rampart.db`; idle free-tier containers sleep after inactivity and wake on the next visit).

---

## Who this is for

- **Beginners and students** who want to see how payment fraud checks and case reviews work without finance jargon.
- **Fraud or payment operations learners** practicing the real-world steps: spot a risky payment, check the clues, write notes, and make a decision.
- **Developers** studying a clean, small example of **FastAPI** (Python web server), **SQLite** (a single-file database), and plain **HTML/CSS/JavaScript** with no build step.

## What it demonstrates

1. **Transparent risk scoring:** Instead of a black box, every risky point is explained right away (for example, "First-time recipient `+25`").
2. **Database-level safety locks:** When an account is put on hold, a rule inside the database itself (called a **SQLite trigger**) stops outgoing money — even if app code tried to bypass it.
3. **Human case review:** Suspicious payments pause so a person can read the facts, add notes, and choose the final outcome.
4. **Complete history (audit trail):** Every check, hold, blocked attempt, note, and decision is saved in order and can be exported as a JSON file.

## What Rampart does NOT do

- Does **not** move real money, verify real banks, or connect to Stripe/UPI/cards.
- Does **not** use AI, LLMs, or probabilistic fraud models.
- Does **not** provide user logins, passwords, roles, or rate limiting.
- Does **not** guarantee production readiness — it is strictly a learning and demonstration app.

---

## 60-second quick start

1. Start Rampart locally (commands are in [Run on your computer](#run-on-your-computer) below) and open `http://127.0.0.1:8000/`.
2. Stay on **Review desk** and try the three **Quick examples** inside **Try a payment**:
   - **Safe (`$250`)** → low risk score (`0`, or `10` between `00:00–05:59 UTC`). Payment is sent immediately.
   - **Review (`$1,900`)** → medium risk score (`55`, or `65` overnight). Payment pauses and creates a case; the account stays open.
   - **Lock (`$3,200`)** → high risk score (`70`, or `80` overnight). Payment pauses **and** the account is locked so no outgoing payments can leave until someone lifts the hold.
3. Click the **Inspect case RM-XXXX** button (or go to **Case queue**). Read the reasons it was flagged, type a short note, and try **Approve & settle**, **Decline**, **Confirm fraud** (requires a 4+ character reason), or **Export JSON**.
4. Open **Accounts** to see each fake account's balance, trusted devices, and holds (and release a hold with a reason).
5. Open **Audit trail** to see every action recorded in order. Click any case number (`RM-XXXX`) to jump straight into it.

---

## What each screen does

| Screen | One-line summary | What you can do there |
|--------|------------------|-----------------------|
| **Review desk** | Overview & try a payment | Read the 5-step guide, check summary numbers, see priority **Needs attention** cases, fill out **Try a payment** with live scoring, and view **Recent cases**. |
| **Case queue** | Review flagged payments | Filter cases (`All`, `Open`, `Approved`, `Declined`, `Confirmed fraud`), open any case drawer, read facts & notes, export JSON, and decide the outcome. |
| **Accounts** | Balances, devices & holds | Inspect the three fake accounts (Maya, Omar, Priya), see saved recipients and known devices, check holds, and release a hold with a written reason. |
| **Audit trail** | Log of every action | Read the chronological record of scores, holds, blocked payment attempts, notes, and decisions, and click any case number to open it. |

---

## The three outcomes (Clear, Review, Lock)

Every practice payment starts at `0` points and adds points for any risky clues. The total stops at `100`.

| Score range | Outcome | What happens |
|-------------|---------|--------------|
| **0–39** | **Clear** (Safe) | Payment goes through right away and subtracts from the fake balance. No case is created. |
| **40–69** | **Review** (Paused) | Payment pauses and opens a case so a reviewer can check it. The account itself stays open for other payments. |
| **70–100** | **Lock** (Held) | Payment pauses, opens a case, **and locks the account inside SQLite**. Any other outgoing payment attempt is blocked (HTTP `423`) and saved on the case. |

### Exact point rules

| Clue | Points | When it triggers |
|------|--------|------------------|
| First-time recipient | `+25` | Recipient email/ID is not saved on that account |
| Unrecognized device | `+20` | Device ID has never been used on that account before |
| High-value payment | `+25` | Amount is `$2,500.00` or more (replaces the `$1,000` tier) |
| Elevated amount | `+10` | Amount is `$1,000.00` to `$2,499.99` |
| Balance drain | `+20` | Amount is `60%` or more of the account's remaining fake balance |
| Rapid activity | `+15` | `2` or more other non-declined outgoing payments in the past 24 hours |
| Overnight time | `+10` | Submitted between `00:00` and `05:59 UTC` (universal time) |

Same inputs always give the exact same score. You can read the exact rule code in [app/risk.py](app/risk.py).

---

## Fictional starting data & reset warning

The first time Rampart starts, it creates three fake accounts automatically:

| Account | Owner | Starting balance | Initial status |
|---------|-------|------------------|----------------|
| `acct_maya` | Maya Chen | `$8,420.00` | **On hold** (open high-risk case `RM-1043`, score `70`) |
| `acct_omar` | Omar Haddad | `$3,150.00` | **Active** with one open review case (`RM-1044`, score `55`) |
| `acct_priya` | Priya Nair | `$12,600.00` | **Active** with one already-approved past case (`RM-1042`, score `70`) |

> **Warning about Reset demo:** Clicking **Reset demo** in the bottom-left sidebar (or calling `POST /api/demo/reset`) **permanently deletes all current transfers, cases, notes, holds, blocked attempts, and audit logs** in your local database and brings back these three original accounts. There is no undo.

---

## Run on your computer

You need **Python 3.11 or newer**.

First, download the project and move into its folder:

```bash
git clone https://github.com/Gunjannnn30/rampart.git
cd rampart
python -m venv .venv
```

*(A virtual environment `.venv` keeps this app's packages separate from the rest of your computer.)*

### Windows (PowerShell)

```powershell
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:RAMPART_DB_PATH = "data/rampart.db"
python -m uvicorn app.main:app --reload
```

### macOS / Linux

```bash
source .venv/bin/activate
pip install -r requirements.txt
RAMPART_DB_PATH=data/rampart.db python -m uvicorn app.main:app --reload
```

Open `http://127.0.0.1:8000/` in your browser.
You can also explore the raw web endpoints at `http://127.0.0.1:8000/docs`.

*Note on `.env.example`:* Rampart reads environment variables directly from your shell or host — it does **not** automatically load a `.env` file. If you create a `.env` file, pass `--env-file .env` to `uvicorn`.

### Run with Docker (optional)

If you have Docker Desktop installed, you can run Rampart in one command:

```bash
docker compose up --build
```

Open `http://localhost:8000/`. Docker saves the SQLite database file in a named storage volume (`rampart-data` mounted at `/app/data`) so your data stays intact when the container restarts.

---

## Run the checks

```bash
pip install -r requirements.txt
pytest -q
python -m compileall -q app tests
node --check app/static/app.js   # optional, if Node.js is installed
```

- `pytest -q` runs automated tests for scoring, database holds, API endpoints, validation, and security headers.
- `compileall` confirms every Python file has valid syntax.
- `node --check` confirms the frontend JavaScript has valid syntax.

---

## API basics (for curious learners)

An **API** is the list of web URLs the frontend uses to talk to the Python server. All data is returned as JSON text:

| Method & URL | What it does |
|--------------|--------------|
| `GET /api/health` | Confirms the server is running and reports its version |
| `GET /api/overview` | Returns dashboard counts and risk thresholds |
| `GET /api/policy` | Lists the 7 scoring rules and point values |
| `GET /api/accounts` | Lists the fictional accounts and hold status |
| `GET /api/accounts/{id}` | Shows one account with recent transfers and ledger entries |
| `POST /api/accounts/{id}/release-hold` | Lifts the oldest active hold (requires a 4+ character note) |
| `GET /api/transfers?limit=` | Lists recent practice payments (`limit` `1–100`, default `25`) |
| `POST /api/transfers` | Scores and saves a payment (`$0.01–$50,000.00`). Returns `201`, `423` if held, or `422` if invalid/insufficient funds |
| `GET /api/cases?status=` | Lists cases filtered by `all`, `open`, `closed`, `cleared`, `declined`, or `fraud_confirmed` |
| `GET /api/cases/{id}` | Returns full details, clues, brief, holds, blocked attempts, notes, and timeline for one case |
| `POST /api/cases/{id}/notes` | Adds an analyst note (`1–1,000` characters) |
| `POST /api/cases/{id}/resolve` | Closes a case as `approve`, `decline`, or `fraud` (`note` required `4+` chars for `fraud`) |
| `GET /api/cases/{id}/export` | Downloads the case record as a JSON file |
| `GET /api/audit?limit=` | Returns the event log with case numbers (`limit` `1–100`, default `25`) |
| `POST /api/demo/reset` | **Destructive:** wipes all local data and restores the 3 fictional seed accounts |

---

## Security & technical stack

- **Skills / stack used:** Python 3.11, FastAPI (web API), Pydantic (input checking), SQLite (single-file database with foreign keys, `CHECK` constraints, **WAL mode** for safer concurrent reads/writes, and triggers), plain HTML, CSS, vanilla JavaScript, Docker, and GitHub Actions CI.
- **Built-in protections:** Safe parameterized SQL queries (prevents SQL injection), strict HTML escaping (prevents malicious text from running as code), a **Content Security Policy (CSP)** header blocking inline scripts/styles, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy`, `Cache-Control: no-store` on `/api/*`, and input control-character checks.
- **Project files:**
  - `app/risk.py` — the pure rule-based scoring function
  - `app/db.py` — SQLite schema and the two hold-blocking triggers
  - `app/service.py` — transfers, cases, holds, notes, audit trail, JSON export, and seed data
  - `app/schemas.py` — request input validation rules
  - `app/main.py` — FastAPI server, API URLs, and security headers
  - `app/static/` — `index.html`, `styles.css`, `app.js`, `favicon.svg`
  - `tests/test_rampart.py` — automated test suite
  - `Dockerfile`, `.dockerignore`, `docker-compose.yml` — container setup
  - `.github/workflows/ci.yml` — automatic checks run on every push to `main`

---

## Hosting & deployment

**Live demo URL:** [https://rampart-production-bed0a908.up.railway.app](https://rampart-production-bed0a908.up.railway.app)

- Hosted on **Railway** as a single Docker web service connected to `Gunjannnn30/rampart` (`main`).
- Persistent volume **`rampart-data` (500 MB)** is mounted at `/app/data` with `RAMPART_DB_PATH=/app/data/rampart.db` (plus `RAILWAY_RUN_UID=0` so the container can write to the root-mounted volume).
- Health check path is `GET /api/health`.
- Persistence across container restart was verified directly against the live volume.
- Note: Railway free-tier services sleep after 5–10 minutes of inactivity and wake automatically on the next request while keeping the SQLite file intact.

If you host your own copy elsewhere, use a **single container service** with a **persistent mounted volume** at `/app/data` (not an ephemeral or serverless filesystem without permanent disk), set `RAMPART_DB_PATH=/app/data/rampart.db`, and point the health check at `GET /api/health`.

---

## Attribution

Rampart is an original, from-scratch implementation inspired by
[dgexplores/vigil](https://github.com/dgexplores/vigil) (MIT-licensed), which
depends on the attributed `GoogleCloudPlatform/bank-of-anthos` submodule.
Rampart has no shared runtime dependencies or AI services. All demo accounts,
contacts, and payments are fictional.

## License

No license file is provided in this repository, and reuse rights are not granted.
