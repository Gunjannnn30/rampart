# Rampart

**Rampart is a practice app that shows how a payment can be checked for fraud before it is approved.**

You pick a made-up bank account, enter a fake payment, see the exact reasons it gets a **risk score** from `0` to `100`, review paused payments in a **case queue**, and decide whether to approve, decline, or mark them as fraud.

- **Try the live demo:** [https://rampart-production-bed0a908.up.railway.app](https://rampart-production-bed0a908.up.railway.app) *(hosted on Railway; idle free-tier containers sleep after 5–10 minutes and wake on the next visit)*
- **Interactive API docs (when running locally or live):** append `/docs` to the app URL (for example, `http://127.0.0.1:8000/docs`)

> **Important — fictional demo only:**
> - **No real money moves.** Every account, person, email, phone number, and payment is fake.
> - **No real bank or payment connection.** Nothing connects to banks, cards, Stripe, or UPI.
> - **No AI or machine learning.** Risk scores come from simple, predictable point rules written in Python.
> - **No login, passwords, or user roles.** Anyone who can open the URL can use the app and reset the shared demo data.
> - **No license file is provided.** Reuse rights are not granted (see [License](#license)).

---

## Table of contents

1. [Why I Made Rampart](#why-i-made-rampart)
2. [Who this is for](#who-this-is-for)
3. [60-second quick start](#60-second-quick-start)
4. [What each screen does](#what-each-screen-does)
5. [How a payment moves through Rampart](#how-a-payment-moves-through-rampart)
6. [How the implementation works](#how-the-implementation-works)
   - [Risk scoring rules & outcomes](#risk-scoring-rules--outcomes)
   - [Account holds & database triggers](#account-holds--database-triggers)
   - [Case decisions & the audit trail](#case-decisions--the-audit-trail)
   - [Seeded demo data & Reset demo](#seeded-demo-data--reset-demo)
   - [Local vs deployed storage (Railway volume)](#local-vs-deployed-storage-railway-volume)
   - [Health check behavior](#health-check-behavior)
   - [Security protections & honest limitations](#security-protections--honest-limitations)
7. [Technology stack (explained for beginners)](#technology-stack-explained-for-beginners)
8. [API guide with verified examples](#api-guide-with-verified-examples)
9. [Run on your computer](#run-on-your-computer)
10. [Run the automated checks](#run-the-automated-checks)
11. [Project structure](#project-structure)
12. [Glossary (plain-English definitions)](#glossary-plain-english-definitions)
13. [FAQ](#faq)
14. [Attribution](#attribution)
15. [License](#license)

---

## Why I Made Rampart

**Project goal:** Most real-world payment fraud systems are closed, complex, or wrapped in "AI" terminology that makes them hard for beginners to understand. Rampart was built as a small, transparent practice project to show the core mechanics of payment review without external banking systems or black-box models.

Specifically, it focuses on three ideas you can inspect line by line in the code:

1. **Explainable checks:** Every point added to a transfer's risk score has a plain-English reason right next to it (for example, `"First-time recipient +25"`).
2. **Real safety boundaries:** Checking a rule in web code is good; also backing it up with a **database trigger** inside SQLite makes it much harder for outgoing money to slip past an active account hold.
3. **Human review and recordkeeping:** Suspicious payments pause so a reviewer can inspect facts, write notes, make a decision, and leave a complete **audit trail**.

*Note: Rampart is an original, from-scratch implementation inspired by [dgexplores/vigil](https://github.com/dgexplores/vigil) (MIT-licensed), rebuilt to be self-contained with zero AI dependencies or external banking submodules.*

---

## Who this is for

- **Beginners and students** who want to see how payment fraud checks and case reviews work without finance or cloud jargon.
- **People learning fraud/payment operations** who want to practice the basic loop: inspect a risky payment, read the clues, add notes, and approve, decline, or confirm fraud.
- **Developers** looking for a compact example of Python, FastAPI (a Python web **API** — Application Programming Interface), SQLite (a single-file **database**), Docker, and plain HTML/CSS/JavaScript with no frontend build step.

**What Rampart does NOT do:** It does not process real payments, connect to real banks, run AI/ML models, handle user logins/roles, enforce rate limits, or replace a production banking ledger.

---

## 60-second quick start

You can try Rampart right away at [https://rampart-production-bed0a908.up.railway.app](https://rampart-production-bed0a908.up.railway.app) or on your own computer (see [Run on your computer](#run-on-your-computer)).

1. Stay on **Review desk** and look inside the **Try a payment** form.
2. Click one of the three **Quick examples**:
   - **Safe (`$250`)** → low risk score (`0`, or `10` between `00:00–05:59 UTC`). The payment is sent right away.
   - **Review (`$1,900`)** → medium risk score (`55`, or `65` overnight). The payment pauses and opens a **case**; the account itself stays open.
   - **Lock (`$3,200`)** → high risk score (`70`, or `80` overnight). The payment pauses **and** puts a **hold** on the account so no outgoing money can leave.
3. Click **Inspect case RM-XXXX** (or open **Case queue**). Read the flagged clues, type a short note, and try **Approve & settle**, **Decline**, **Confirm fraud** (requires at least 4 characters), or **Export JSON**.
4. Open **Accounts** to inspect each fake account's balance, recognized devices, saved recipients, and active holds.
5. Open **Audit trail** to see the chronological log of every score, hold, note, decision, and blocked payment attempt. Click any `RM-XXXX` number to jump straight into that case.

> **Tip:** If you are trying the **live** demo, remember it is shared across visitors. Avoid clicking **Reset demo** on the live site if someone else may be testing it — use your own local copy when experimenting freely.

---

## What each screen does

Every technical term here is defined in the [Glossary](#glossary-plain-english-definitions).

- **Review desk** (*Overview & try a payment*): Shows the fictional-demo warning banner, the 5-step walkthrough, summary counts (open cases, paused funds, active holds, resolved cases, settled today, demo accounts), the **Needs attention** priority list, the **Try a payment** practice form with live scoring, and the **Recent cases** table.
- **Case queue** (*Review flagged payments*): Lets you filter cases by status (`All`, `Open`, `Approved`, `Declined`, `Confirmed fraud`). Clicking a case opens a side drawer with the risk breakdown, investigation brief, hold history, blocked payment attempts, analyst notes, timeline, JSON export, and resolution buttons.
- **Accounts** (*Balances, devices & holds*): Shows the three fictional accounts (`acct_maya`, `acct_omar`, `acct_priya`), their available fake balances, trusted devices, saved recipients, and whether a database hold is active. You can also lift a hold manually with a written reason (`4+` characters).
- **Audit trail** (*Log of every action*): Shows the most recent events in chronological order (newest first), including automatic risk decisions, hold placements/releases, analyst notes, case resolutions, and blocked payment attempts.

---

## How a payment moves through Rampart

When you click **Submit practice payment**, data flows through four layers — from your browser (**frontend**) to the Python server (**backend**) and into **SQLite** (the database):

```mermaid
flowchart LR
    UI["Browser UI (Frontend)\nHTML, CSS, JavaScript"] -->|"HTTP POST /api/transfers (JSON)"| API["FastAPI Server (app/main.py)\nSecurity headers + routing"]
    API --> VAL["Input Validation (app/schemas.py)\nPydantic checks limits & text"]
    VAL --> SVC["Workflow Logic (app/service.py)\nChecks holds & account context"]
    SVC --> RISK["Risk Rules (app/risk.py)\nPure 0-100 deterministic scorer"]
    RISK --> DB["SQLite Database (app/db.py)\n12 tables + 2 hold triggers"]
    DB -->|"JSON response (201 / 422 / 423)"| UI
```

Step by step:

1. **Browser (Frontend):** `app/static/app.js` collects your form values, runs a live preview calculation that mirrors `app/risk.py`, and sends an **HTTP** (`Hypertext Transfer Protocol`) `POST` **request** containing **JSON** (`JavaScript Object Notation`) to `/api/transfers`.
2. **Web Server & API (`app/main.py`):** **FastAPI** receives the request, attaches security headers, and passes the JSON body to `TransferCreate` in `app/schemas.py`.
3. **Validation (`app/schemas.py`):** **Pydantic** strips extra whitespace, checks lengths, checks that `amount_cents` is between `1` (`$0.01`) and `5000000` (`$50,000.00`), and rejects hidden control characters. If invalid, FastAPI returns **status code** `422`.
4. **Business Rules (`app/service.py`):**
   - If the account already has an active hold, Rampart logs the attempt in `blocked_attempts` and `audit_events` and returns `423` (`account_on_hold`).
   - Otherwise, inside a SQLite transaction, it checks that the account exists (`404` if not) and has enough fake balance (`422` if not), checks whether the recipient and device are known, and counts non-declined transfers from the last 24 hours.
5. **Risk Scoring (`app/risk.py`):** `assess_transfer()` adds up the triggered point rules and returns a score (`0–100`), band (`low`, `elevated`, `high`), decision (`allow`, `review`, `lock`), and list of factors.
6. **Database Storage & Triggers (`app/db.py`):**
   - `allow` (`0–39`): inserts the transfer as `settled`, adds a `debit` row to `ledger_entries`, lowers `accounts.balance_cents`, and writes an `audit_events` row.
   - `review` (`40–69`): inserts the transfer as `in_review`, opens a row in `cases`, and logs `case.opened`. Account stays open.
   - `lock` (`70–100`): same as `review`, **plus** inserts an active row in `account_holds` and logs `hold.placed`. From that moment on, SQLite's two triggers block any debit or balance drop on that account until all its holds are released.
7. **Response:** The server sends a JSON **response** back to the browser, which updates the popup result dialog, metrics, queue, and composer.

---

## How the implementation works

### Risk scoring rules & outcomes

Every outgoing payment starts at `0` points. Rampart calls `assess_transfer()` in [app/risk.py](app/risk.py), which is a **pure function** (same inputs always produce the exact same result, with no randomness or hidden state). The total is capped at `100`: `score = min(100, sum(points))`.

| Clue (`code`) | Points | Exact condition in `app/risk.py` |
|---------------|--------|----------------------------------|
| First-time recipient (`new_recipient`) | `+25` | `recipient_ref` (lowercased) is not in `known_recipients` for that account |
| Unrecognized device (`new_device`) | `+20` | `device_id` is not in `known_devices` for that account |
| High-value transfer (`high_value`) | `+25` | `amount_cents >= 250000` (`$2,500.00+`; replaces elevated tier) |
| Elevated amount (`elevated_amount`) | `+10` | `100000 <= amount_cents < 250000` (`$1,000.00–$2,499.99`) |
| Balance drain (`balance_drain`) | `+20` | `balance_cents > 0` and `amount_cents * 100 >= balance_cents * 60` (`60%+` of balance) |
| Rapid outgoing activity (`velocity_24h`) | `+15` | `2` or more other non-declined transfers on the account in the previous 24 hours |
| Overnight authorization (`overnight`) | `+10` | Current server clock hour in **UTC** (`Coordinated Universal Time`) is `< 6` (`00:00–05:59 UTC`) |

The score maps to three outcomes using exact **thresholds** (`REVIEW_THRESHOLD = 40`, `LOCK_THRESHOLD = 70`):

- **`0–39` · Clear (`low` / `allow`):** Sent right away. Balance decreases, no case opens.
- **`40–69` · Review (`elevated` / `review`):** Payment pauses (`in_review`) and opens a case. Balance does **not** change and the account stays open.
- **`70–100` · Lock (`high` / `lock`):** Payment pauses (`in_review`), opens a case, **and** places an active hold in `account_holds`.

### Account holds & database triggers

Rampart enforces account holds in two places:

1. **Application check (`app/service.py`):** Before scoring a transfer, it checks `account_holds` for any row where `released_at IS NULL`. If found, it records the blocked attempt in `blocked_attempts`, writes a `transfer.blocked` event to `audit_events`, and returns **HTTP `423` (Locked)**.
2. **Database triggers (`app/db.py`):** Even if code bypassed the API check, two SQLite triggers reject outgoing money directly inside the database:
   - `block_debit_on_hold_ledger` — runs `BEFORE INSERT ON ledger_entries` when `NEW.kind = 'debit'` and an active hold exists on the account.
   - `block_outgoing_on_hold_balance` — runs `BEFORE UPDATE OF balance_cents ON accounts` when `NEW.balance_cents < OLD.balance_cents` and an active hold exists on the account.

Both abort with `'rampart_hold: outgoing payments are blocked for this account'`.

Note: When an account has multiple active holds, `POST /api/accounts/{id}/release-hold` releases the **oldest** active hold (`ORDER BY placed_at ASC, rowid ASC LIMIT 1`). An account stays on hold until **every** active hold has `released_at` filled in.

### Case decisions & the audit trail

Open cases can be resolved once via `POST /api/cases/{id}/resolve` (trying again returns `409 case_closed`). Notice that approving or declining a case only releases holds **placed by that same case** (`case_id = ?`); holds from other fraud cases stay active.

- **`approve` (`cleared`):** Releases holds for that case, posts the debit to `ledger_entries`, lowers the balance (returning `422 insufficient_funds` if balance is too low, or `423 account_on_hold` if another case's hold is still active), marks the transfer `settled`, and logs `hold.released` / `transfer.settled` / `case.cleared`.
- **`decline` (`declined`):** Releases holds for that case, marks the transfer `declined` (no money leaves), and logs `case.declined`.
- **`fraud` (`fraud_confirmed`):** Requires a note of **at least 4 characters**. Keeps the account's active hold (or places a new one if none existed), marks the transfer `declined`, and logs `case.fraud_confirmed`.

Every major event is appended to `audit_events` (`id`, `at`, `actor`, `action`, `summary`, `entity_type`, `entity_id`, `case_id`, `detail_json`). When the API returns audit events via `GET /api/audit`, it joins `cases.reference` so the UI shows friendly case numbers like `RM-1043`.

### Seeded demo data & Reset demo

On startup (`lifespan` in `app/main.py`), Rampart creates the schema (`database.init_schema()`) and checks the `meta` table for `'seeded'`. If missing, it runs `reset_demo()` to populate three fictional accounts:

| Account ID | Owner | Starting balance | Initial state |
|------------|-------|------------------|---------------|
| `acct_maya` | Maya Chen | `$8,420.00` | **On hold** (open case `RM-1043`, `$3,200.00` to Northstar Crypto Exchange, score `70`) |
| `acct_omar` | Omar Haddad | `$3,150.00` | **Active** with open review-only case `RM-1044` (`$1,900.00` to QuickShip Freight, score `55`) |
| `acct_priya` | Priya Nair | `$12,600.00` | **Active** with already-approved historical case `RM-1042` (`$4,000.00` to Andes Textiles, score `70`) |

It also seeds 6 historical settled transfers, opening ledger entries, known devices, saved recipients, and audit events, and sets the case counter to `1044` (so the next new case is `RM-1045`).

> **What Reset demo changes:** Clicking **Reset demo** (or calling `POST /api/demo/reset`) executes `DELETE FROM` across all 12 tables in a single transaction (`audit_events`, `case_notes`, `blocked_attempts`, `account_holds`, `cases`, `ledger_entries`, `transfers`, `known_recipients`, `known_devices`, `accounts`, `counters`, `meta`) and re-inserts the exact fictional starting state above. **There is no undo.**

### Local vs deployed storage (Railway volume)

Rampart saves all data in **one SQLite file** chosen by `RAMPART_DB_PATH`:

| Environment | Where SQLite lives | Survives restart? |
|-------------|--------------------|-------------------|
| **Local Python** | `data/rampart.db` (default next to `app/`, or whatever `RAMPART_DB_PATH` you set) | Yes — stored on your computer's hard drive (`data/` is ignored by Git) |
| **Local Docker Compose** | `/app/data/rampart.db` inside named volume `rampart-data` | Yes — Docker keeps the named volume across restarts |
| **Live Railway deployment** | `/app/data/rampart.db` inside persistent volume `rampart-data` (`500 MB`, region `ams`) | Yes — verified directly by saving a note on `RM-1044`, restarting the container in place, and confirming the note remained |

On **Railway**, the service uses these exact settings:

- `RAMPART_DB_PATH=/app/data/rampart.db`
- `HOST=0.0.0.0`
- `PORT=8000`
- `RAILWAY_RUN_UID=0` *(Railway mounts attached Docker volumes as `root`, so this allows the container — whose `Dockerfile` otherwise switches to non-root user `rampart` — to create and write the SQLite database files inside `/app/data`.)*
- **Health check path:** `/api/health`

*(Because SQLite is a local file, Rampart must run as a single instance with a persistent volume. Do not deploy it to serverless platforms or ephemeral container filesystems without permanent storage, or every restart will wipe the database.)*

### Health check behavior

Both the `Dockerfile` (`HEALTHCHECK` every 30s) and Railway's service configuration check `GET /api/health`. In `app/main.py`, that endpoint returns:

```json
{"status": "ok", "service": "rampart", "version": "1.0.0"}
```

**Important honest detail:** `/api/health` only confirms that the Python/FastAPI web server is running and able to reply over HTTP. It does **not** currently open or query the SQLite database file.

### Security protections & honest limitations

What the code **actually enforces**:

- **Parameterized SQL queries** (`?` placeholders) everywhere in `app/service.py` to prevent SQL injection (user text is never pasted into SQL syntax).
- **SQLite integrity rules:** `PRAGMA foreign_keys = ON`, `CHECK` constraints (e.g., `balance_cents >= 0`, `amount_cents > 0`, `risk_score BETWEEN 0 AND 100`), `WAL` mode, and the two hold-blocking triggers.
- **Input validation (`app/schemas.py`):** Length caps, whitespace stripping, numeric bounds, allowed `Literal` values, and ASCII control-character rejection (newlines/tabs allowed only inside note/body fields).
- **HTML escaping (`esc()` in `app/static/app.js`):** Escapes `&`, `<`, `>`, `"`, and `'` before rendering any text into the DOM to prevent cross-site scripting (XSS).
- **HTTP security headers (`app/main.py`):**
  - `Content-Security-Policy` on `/` and `/static/*`: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'` (zero inline scripts, zero inline event handlers, zero inline `style="..."` attributes).
  - On all responses: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
  - On `/api/*`: `Cache-Control: no-store`.
- **Docker container hygiene:** `.dockerignore` excludes `.git`, `.venv`, `data/`, `tests/`, and caches; `Dockerfile` creates a non-root user `rampart` and copies only `app/`.

What Rampart **does NOT include** (important limits):

- **No authentication or authorization:** No login, passwords, API keys, sessions, or user roles. Anyone with access to the server URL can read accounts, submit payments, resolve cases, release holds, and reset the demo.
- **No rate limiting or abuse protection:** Fine for local study and a fictional demo; not hardened for high-traffic or sensitive public systems.
- **No real bank/payment rails or identity verification.**
- **No automated database backups** configured inside the repository.
- **No TLS/HTTPS inside Uvicorn itself** — locally it runs plain HTTP; in production, Railway terminates HTTPS in front of the container.

---

## Technology stack (explained for beginners)

Every version below is read directly from `requirements.txt`, `Dockerfile`, `app/__init__.py`, and `.github/workflows/ci.yml`.

### Python (`3.11`)
- **What it is:** A widely used, beginner-readable programming language.
- **Where used:** All backend code (`app/*.py`) and tests (`tests/test_rampart.py`). `Dockerfile` uses `python:3.11-slim` and CI uses `python-version: "3.11"`.
- **What job it does:** Runs the web server, evaluates risk rules, enforces workflow logic, and talks to SQLite.
- **How data flows through it:** Receives parsed JSON requests → calls scoring and service functions → returns Python dictionaries serialized to JSON.
- **Why it fits:** Standard library already includes `sqlite3`, `datetime`, `json`, `uuid`, and `dataclasses`, keeping the dependency list down to just 5 packages.
- **What it does NOT do here:** No AI/ML frameworks, data-science libraries, or background worker queues.

### FastAPI (`0.141.1`)
- **What it is:** A Python web framework for building JSON APIs and serving web pages.
- **Where used:** [app/main.py](app/main.py).
- **What job it does:** Defines every URL route (`/`, `/api/health`, `/api/transfers`, `/api/cases`, etc.), attaches security headers, formats consistent JSON error replies, serves `/static/*`, and auto-generates `/docs` (**OpenAPI** interactive docs).
- **How data flows through it:** Matches incoming HTTP method + path → validates body with Pydantic → injects `RampartService` → sends HTTP response.
- **Why it fits:** Clear route definitions, automatic request validation, and built-in `/docs` make API exploration easy for beginners.
- **What it does NOT do here:** Does not handle logins, OAuth, cookies, websockets, or server-side HTML templating.

### Uvicorn (`0.53.0`)
- **What it is:** The **ASGI** (Asynchronous Server Gateway Interface) web server that actually listens on a network port and runs FastAPI.
- **Where used:** `Dockerfile` `CMD`, `app/main.py` `__main__` block, and local run commands.
- **What job it does:** Accepts HTTP connections on `HOST:PORT` (default `127.0.0.1:8000` locally, `0.0.0.0:${PORT:-8000}` in Docker) and hands them to FastAPI.
- **How data flows through it:** Network socket → HTTP parsing → FastAPI app → HTTP bytes back to browser.
- **Why it fits:** Lightweight, standard runner for FastAPI in both local dev (`--reload`) and containers.
- **What it does NOT do here:** Does not provide TLS certificates, load balancing, or horizontal scaling.

### Pydantic (`2.13.5`)
- **What it is:** A Python data-validation library.
- **Where used:** [app/schemas.py](app/schemas.py) (`TransferCreate`, `NoteCreate`, `ResolveRequest`, `ReleaseHoldRequest`).
- **What job it does:** Strips whitespace, checks field types, enforces min/max lengths and money limits, restricts `action` to `approve`/`decline`/`fraud`, and rejects ASCII control characters.
- **How data flows through it:** Raw JSON body → Pydantic model checks → validated object passed to `RampartService` (or `422 validation_error` returned before service code runs).
- **Why it fits:** Centralizes input safety rules in one small file instead of scattering `if` checks across routes.
- **What it does NOT do here:** Does not validate business rules that need the database (like whether an account exists or has enough balance — `app/service.py` handles those).

### SQLite (Python stdlib `sqlite3`) & SQL
- **What it is:** **SQLite** is a relational database stored in a single file on disk (no separate database server to install). **SQL** (*Structured Query Language*) is the language used to create tables, insert/read rows, and enforce rules.
- **Where used:** [app/db.py](app/db.py) (12 tables + 2 triggers) and [app/service.py](app/service.py) (queries and explicit `BEGIN IMMEDIATE` transactions).
- **What job it does:** Stores accounts, devices, recipients, transfers, cases, holds, blocked attempts, notes, ledger entries, audit events, counters, and seed metadata. Enforces holds at the database boundary via triggers.
- **How data flows through it:** Service opens a connection (`PRAGMA foreign_keys = ON`, `busy_timeout = 5000`, `journal_mode = WAL`) → executes parameterized SQL → commits or rolls back atomically.
- **Why it fits:** Zero setup for beginners locally, supports real transactions and triggers, and persists cleanly on one container volume.
- **What it does NOT do here:** Not suited for multi-instance horizontal scaling across separate machines sharing one file.

### HTML, CSS, & vanilla JavaScript (no build step)
- **What they are:**
  - **HTML** (*HyperText Markup Language*): The structure and text of the page (`app/static/index.html`).
  - **CSS** (*Cascading Style Sheets*): Colors, fonts, spacing, donut score rings, and mobile responsive layout (`app/static/styles.css`).
  - **JavaScript**: Browser code that handles button clicks, live risk preview, dialogs, keyboard `Escape`/arrow navigation, and `fetch()` calls to `/api/*` (`app/static/app.js`).
- **What job they do:** Turn the JSON API into a beginner-friendly 4-screen app with zero inline event handlers and zero inline styles (matching the strict CSP header).
- **How data flows through them:** User interacts → JS sends `fetch("/api/...")` → receives JSON → escapes strings with `esc()` → updates HTML DOM.
- **Why it fits:** No `node_modules`, no bundler, no React/Vite compile step — you can open `app/static/` and read the exact code your browser runs.
- **What they do NOT do here:** No client-side framework, no TypeScript, no npm dependencies, and no offline service worker.

### Docker & Docker Compose
- **What they are:** **Docker** packages an app and its exact Python version/dependencies into a portable **image** that runs inside an isolated **container**. **Docker Compose** runs containers locally with a simple YAML file.
- **Where used:** [Dockerfile](Dockerfile), [.dockerignore](.dockerignore), and [docker-compose.yml](docker-compose.yml).
- **What job they do:** Build a reproducible `python:3.11-slim` image containing only `app/` and `requirements.txt`, run Uvicorn on `${PORT:-8000}`, check `/api/health`, and mount a persistent **volume** (`rampart-data`) at `/app/data`.
- **How data flows through them:** Build copies code → installs pip packages → container starts → mounts `/app/data` → SQLite writes inside the persistent volume.
- **Why it fits:** Makes local container testing and Railway deployment use the exact same image.
- **What it does NOT do here:** Not required for normal local Python development, and not Kubernetes/orchestration.

### pytest (`9.1.1`) & httpx (`0.28.1`)
- **What they are:** **pytest** is Python's test runner. **httpx** is an HTTP client library used internally by FastAPI's `TestClient` to send fake requests to the app during tests without starting a public port.
- **Where used:** [tests/test_rampart.py](tests/test_rampart.py) (`54` tests) and [pyproject.toml](pyproject.toml) (`pythonpath = ["."]`).
- **What job they do:** Automatically test scoring thresholds, hold triggers, multi-hold release ordering, note/resolve rules, API error codes, security headers, control-character rejection, empty `RAMPART_DB_PATH` fallback, and demo reset behavior using isolated temporary SQLite databases.
- **Why they fit:** Fast, zero side effects on real/local `data/rampart.db`.
- **What they do NOT do here:** Do not run browser end-to-end tests (Playwright/Cypress) or load tests.

### GitHub Actions (CI) & Railway (hosting)
- **GitHub Actions** ([.github/workflows/ci.yml](.github/workflows/ci.yml)): Runs automatically on every push and pull request to `main` using `actions/checkout@v7` and `actions/setup-python@v7` (Python `3.11`, Node 24 runner). Executes `python -m pytest -q`, `python -m compileall -q app tests`, and `node --check app/static/app.js`.
- **Railway**: Cloud platform currently hosting Rampart at `https://rampart-production-bed0a908.up.railway.app` as a single container built from `Dockerfile` with a `500 MB` persistent volume at `/app/data`.

*Note: Rampart does **not** use React, Next.js, Node.js runtime servers, PostgreSQL, Redis, Tailwind, or any AI/LLM SDK.*

---

## API guide with verified examples

All API endpoints return **JSON** and include `Cache-Control: no-store`. Amounts use **integer cents** (`amount_cents`: `$19.00` = `1900`, `$1,900.00` = `190000`) to avoid decimal rounding errors.

### Endpoints at a glance

| Method & path | Purpose | Success status |
|---------------|---------|----------------|
| `GET /api/health` | Server liveness check (does not query SQLite) | `200` |
| `GET /api/overview` | Dashboard metrics + threshold bands | `200` |
| `GET /api/policy` | Thresholds (`40`, `70`), bands, and 7 factor point values | `200` |
| `GET /api/accounts` | All fictional accounts, holds, devices, saved recipients | `200` |
| `GET /api/accounts/{account_id}` | One account + up to 10 recent transfers & ledger rows | `200` (`404` if missing) |
| `POST /api/accounts/{account_id}/release-hold` | Lift oldest active hold (`note`: `4–500` chars) | `200` (`404` / `409` / `422`) |
| `GET /api/transfers?limit=` | Recent transfers (`limit` `1–100`, default `25`) | `200` |
| `POST /api/transfers` | Score and submit a payment (`$0.01–$50,000.00`) | `201` (`404` / `422` / `423`) |
| `GET /api/cases?status=` | Cases filtered by `all`, `open`, `closed`, `cleared`, `declined`, `fraud_confirmed` | `200` (`422` if invalid) |
| `GET /api/cases/{case_id}` | Full case detail, brief, holds, blocked attempts, notes, timeline | `200` (`404` if missing) |
| `POST /api/cases/{case_id}/notes` | Add an analyst note (`body`: `1–1,000` chars) | `201` (`404` / `422`) |
| `POST /api/cases/{case_id}/resolve` | Resolve as `approve`, `decline`, or `fraud` | `200` (`404` / `409` / `422` / `423`) |
| `GET /api/cases/{case_id}/export` | Download case JSON (`rampart.case.v1`, `Content-Disposition: attachment`) | `200` (`404` if missing) |
| `GET /api/audit?limit=` | Recent audit events with `case_reference` (`limit` `1–100`, default `25`) | `200` |
| `POST /api/demo/reset` | **Destructive:** wipe DB and re-seed 3 fictional accounts | `200` |

### Example 1: Check server health (`GET /api/health`)

**Response (`200 OK`):**
```json
{
  "status": "ok",
  "service": "rampart",
  "version": "1.0.0"
}
```

### Example 2: Submit a payment (`POST /api/transfers`)

**Request body:**
```json
{
  "account_id": "acct_omar",
  "recipient_name": "Harbor Logistics",
  "recipient_ref": "pay@harbor-logistics.example",
  "amount_cents": 190000,
  "device_id": "dev_omar_pixel",
  "note": "Practice invoice"
}
```

**Response (`201 Created`, daytime UTC — score `55`, `review`):**
```json
{
  "outcome": "review",
  "score": 55,
  "band": "elevated",
  "factors": [
    {
      "code": "new_recipient",
      "label": "First-time recipient",
      "detail": "This recipient is not in the account's saved recipient list.",
      "points": 25
    },
    {
      "code": "elevated_amount",
      "label": "Elevated amount",
      "detail": "$1,900.00 meets the $1,000 review tier.",
      "points": 10
    },
    {
      "code": "balance_drain",
      "label": "Balance drain",
      "detail": "Uses 60% of the available balance (60% threshold).",
      "points": 20
    }
  ],
  "transfer": { "id": "trf_...", "status": "in_review", "risk_score": 55, "risk_band": "elevated" },
  "case_id": "case_...",
  "case_reference": "RM-1045",
  "hold": null,
  "account": { "id": "acct_omar", "on_hold": false }
}
```
*(In the real response, `transfer` and `account` include all fields shown by `GET /api/transfers` and `GET /api/accounts/{id}`. Between `00:00–05:59 UTC`, the `overnight` factor adds `+10`, raising this example to `65` — still `review`.)*

### Example 3: Resolve a case (`POST /api/cases/{case_id}/resolve`)

**Request body:**
```json
{
  "action": "fraud",
  "reviewer": "Analyst",
  "note": "Account holder confirmed they did not recognize this transfer."
}
```
Returns `200 OK` with `{"case": { ... }}` (`status: "fraud_confirmed"`).

### Error format (consistent across the API)

Every error uses this JSON envelope (`error.code`, `error.message`, `error.details`):

- **Held account (`423 Locked`):**
  ```json
  {
    "error": {
      "code": "account_on_hold",
      "message": "Maya Chen's account is on hold. Outgoing payments are blocked until an analyst lifts the hold.",
      "details": {
        "hold_id": "hold_1043",
        "case_id": "case_1043",
        "reason": "Automatic hold: $3,200.00 payment to Northstar Crypto Exchange scored 70/100."
      }
    }
  }
  ```
- **Validation error (`422 Unprocessable Entity`):** `code: "validation_error"`, with `details.errors` listing invalid fields.
- **Not enough fake balance (`422`):** `code: "insufficient_funds"`.
- **Missing resource (`404`):** `code: "account_not_found"`, `"case_not_found"`, or `"not_found"`.
- **Conflict (`409`):** `code: "case_closed"` (re-resolving a closed case) or `"no_active_hold"` (releasing a hold when none exists).

---

## Run on your computer

Requirements: **Python 3.11 or newer** and **Git**.

```bash
git clone https://github.com/Gunjannnn30/rampart.git
cd rampart
python -m venv .venv
```

*(A virtual environment `.venv` keeps Rampart's Python packages separate from the rest of your computer.)*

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

Open `http://127.0.0.1:8000/` in your browser (or `http://127.0.0.1:8000/docs` for the interactive API explorer).

*Note on `.env.example`:* Rampart reads environment variables from your shell or host — it does **not** automatically load a `.env` file. If you create one, run `python -m uvicorn app.main:app --env-file .env`.

### Run with Docker (optional)

```bash
docker compose up --build
```

Open `http://localhost:8000/`. Docker mounts the named volume `rampart-data` at `/app/data` so your SQLite database persists when the container restarts.

---

## Run the automated checks

```bash
pip install -r requirements.txt
pytest -q
python -m compileall -q app tests
node --check app/static/app.js   # optional, requires Node.js
```

- `pytest -q` runs all `54` tests in `tests/test_rampart.py` using temporary SQLite files (it does not touch `data/rampart.db` or the live Railway demo).
- `python -m compileall -q app tests` verifies Python syntax across all modules and tests.
- `node --check app/static/app.js` verifies JavaScript syntax.

---

## Project structure

```text
rampart/
├── app/
│   ├── __init__.py          # Package docstring and __version__ = "1.0.0"
│   ├── db.py                # SQLite connection helper, 12 tables, 2 hold triggers
│   ├── risk.py              # Pure 0–100 deterministic risk-scoring engine
│   ├── service.py           # Transfers, holds, cases, notes, audit, export, seed data
│   ├── schemas.py           # Pydantic request validation models
│   ├── main.py              # FastAPI app, routes, error handlers, security headers
│   └── static/
│       ├── index.html       # Semantic HTML shell, 5-step guide, 4 screens, dialogs
│       ├── styles.css       # Responsive stylesheet (no inline styles)
│       ├── app.js           # CSP-safe frontend logic & live score preview
│       └── favicon.svg      # App icon
├── tests/
│   └── test_rampart.py      # 54 pytest tests (scoring, service, holds, API, security)
├── .github/workflows/ci.yml # CI: pytest, compileall, JS syntax check (Node 24)
├── pyproject.toml           # Sets pytest pythonpath = ["."]
├── Dockerfile               # python:3.11-slim container with non-root user + health check
├── .dockerignore            # Excludes .git, .venv, data/, tests/, and caches from builds
├── docker-compose.yml       # Local container setup with named volume at /app/data
├── .env.example             # Environment variable template (not auto-loaded)
├── requirements.txt         # Pinned Python dependencies
└── README.md
```

---

## Glossary (plain-English definitions)

Terms are listed in rough learning order, from general web basics to Rampart-specific concepts.

- **API (Application Programming Interface):** A menu of web URLs that lets one program ask another for data or actions. *Analogy:* a restaurant menu — you order by name instead of walking into the kitchen. *In Rampart:* URLs starting with `/api/` let the browser UI talk to the Python server.
- **HTTP (Hypertext Transfer Protocol):** The standard set of rules browsers and servers use to send messages on the web (methods like `GET` to read and `POST` to create/change). *In Rampart:* `GET /api/cases` reads cases; `POST /api/transfers` submits a practice payment.
- **Request / Response:** A **request** is what your browser sends to the server; a **response** is what the server sends back. *Analogy:* sending a text question and getting a reply.
- **Status code:** A 3-digit number in every HTTP response summarizing how it went: `200` (OK), `201` (Created), `404` (Not found), `409` (Conflict), `422` (Invalid input or rule rejected), `423` (Locked by hold). *In Rampart:* a held account returns `423`.
- **Endpoint:** One specific URL + HTTP method pair in an API, such as `GET /api/health` or `POST /api/cases/{case_id}/notes`.
- **JSON (JavaScript Object Notation):** A lightweight text format for structured data using `{ "key": "value" }` pairs. *Analogy:* labeled sticky notes inside a box. *In Rampart:* every API response and case export file uses JSON.
- **Frontend:** The part of the app you see and click inside your web browser. *In Rampart:* `app/static/index.html`, `styles.css`, and `app.js`.
- **Backend:** The part running on a server behind the scenes that stores data and enforces rules. *In Rampart:* the Python files in `app/`.
- **Server:** A program that stays running and answers HTTP requests. *In Rampart:* Uvicorn running FastAPI.
- **Database:** An organized system for saving data so it can be searched, updated, and kept safely. *Analogy:* a structured set of filing cabinets with strict rules about what fits in each folder. *In Rampart:* SQLite storing 12 tables.
- **SQLite:** A popular database engine that stores the whole database in **one single file** instead of requiring a separate database server. *In Rampart:* `data/rampart.db` locally or `/app/data/rampart.db` on Docker/Railway.
- **WAL mode (Write-Ahead Logging):** A SQLite storage mode (`PRAGMA journal_mode = WAL`) that writes changes to a side log file first so readers do not block writers as often. *In Rampart:* enabled on every connection in `app/db.py`.
- **Persistence:** Keeping data alive even after an app stops, crashes, or restarts. *Analogy:* saving a game to a memory card instead of losing progress when you turn off the console. *In Rampart:* achieved via the local `data/` folder or the mounted `/app/data` volume.
- **SQL (Structured Query Language):** The language used to ask a relational database to create tables, save rows, read data, or update records.
- **Parameterized query:** A SQL query that puts placeholders (`?`) where user values go, so the database treats input strictly as data — never as commands. *Analogy:* filling in a blank box on a printed form so nobody can rewrite the form's rules. *In Rampart:* used in `app/service.py` to stop SQL injection.
- **Database trigger:** An automatic rule stored **inside** the database that runs whenever data is inserted or updated. *Analogy:* a bank vault door that locks mechanically even if someone forgets to check a clipboard. *In Rampart:* `block_debit_on_hold_ledger` and `block_outgoing_on_hold_balance` reject outgoing money on held accounts.
- **Foreign key & CHECK constraint:** Database rules that keep data consistent. A **foreign key** makes sure a case references a real transfer/account; a **CHECK constraint** prevents impossible values like a negative balance (`balance_cents >= 0`).
- **CRUD (Create, Read, Update, Delete):** The four basic operations any data app performs — for example, creating a transfer (`POST`), reading cases (`GET`), updating a case when resolving it (`POST`), and deleting rows during `Reset demo`.
- **Validation:** Checking incoming data before trusting it (correct type, safe length, allowed options, positive amount). *In Rampart:* handled by Pydantic in `app/schemas.py` plus business checks in `app/service.py`.
- **Rule-based (deterministic) scoring:** Calculating a score from fixed, written rules with zero randomness or AI. Given the same inputs, you always get the exact same output. *In Rampart:* implemented in `app/risk.py`.
- **Pure function:** A function that depends only on its inputs and changes nothing outside itself. `assess_transfer()` in `app/risk.py` is pure — making it predictable and easy to test.
- **Risk score:** A number from `0` (no risky clues) to `100` (maximum risk cap) showing how unusual a transfer looks.
- **Threshold:** A cutoff number where behavior changes. *In Rampart:* `40` switches from **Clear** to **Review**; `70` switches from **Review** to **Lock**.
- **Hold:** A temporary lock placed on an account that blocks all outgoing payments until someone lifts it (or resolves the case that placed it).
- **Review queue / Case:** A **case** is the folder created for one flagged payment containing its clues, notes, and status. The **case queue** is the list of all flagged cases waiting for (or finished with) review.
- **Audit trail:** A chronological, append-only history of important events (who did what, when, and why). *Analogy:* a flight recorder log. *In Rampart:* the `audit_events` table and **Audit trail** screen.
- **Ledger:** A recordkeeping table tracking money going in and out (`opening`, `debit`). *In Rampart:* `ledger_entries`.
- **Seed / demo data:** Pre-built fictional accounts and history loaded automatically the first time the app starts so the screen isn't empty. *In Rampart:* Maya Chen, Omar Haddad, and Priya Nair.
- **Docker / Image / Container / Volume:** **Docker** is a tool that packages an app so it runs the same way on any computer. An **image** is the packaged blueprint (built from `Dockerfile`). A **container** is a live running copy of that image (like a running app launched from an installer). A **volume** is a permanent storage folder attached to a container so files inside (`/app/data`) are not erased when the container restarts.
- **Environment variable:** A named setting passed to a program from the operating system or host instead of hardcoded inside source files. *In Rampart:* `RAMPART_DB_PATH`, `HOST`, `PORT`, and on Railway `RAILWAY_RUN_UID=0`.
- **Health check:** An automatic ping to a special endpoint (`GET /api/health`) that tells Docker or the host whether the server is alive.
- **Virtual environment (`.venv`):** A private folder of Python packages for one project so installing packages here does not break other Python apps on your machine.
- **UTC (Coordinated Universal Time):** The global reference clock used by servers so timestamps do not depend on a visitor's local time zone. *In Rampart:* `00:00–05:59 UTC` triggers the `+10` overnight rule.
- **CSP (Content Security Policy) & HTML escaping / XSS:** **XSS** (*Cross-Site Scripting*) is an attack where malicious text tries to run as JavaScript inside a user's browser. **HTML escaping** turns special characters like `<` into harmless text. **CSP** is a browser rule sent by the server saying "only run scripts and styles from this app itself."
- **OpenAPI (`/docs`):** A standard interactive web page generated automatically by FastAPI listing every API endpoint so you can read and test them in your browser.
- **CI (Continuous Integration):** Automated checks that run on GitHub every time code is pushed, catching broken tests or syntax errors right away.
- **Python / FastAPI / Uvicorn / Pydantic / JavaScript / HTML / CSS / pytest:** See [Technology stack (explained for beginners)](#technology-stack-explained-for-beginners) for full breakdowns.

---

## FAQ

**Is this a real payment processor?**
No. All accounts, people, balances, and transfers are completely fictional. No real money ever moves.

**Is AI or machine learning used?**
No. Every score is calculated by 7 fixed point rules in [app/risk.py](app/risk.py).

**Does Rampart connect to a bank?**
No. It never connects to external banks, payment gateways, or credit-card networks.

**What is a risk score?**
A number from `0` to `100` calculated by adding points for risky clues (new recipient, unrecognized device, large amount, draining `60%+` of the balance, `2+` recent payments in 24 hours, or overnight UTC timing).

**Why did the `Safe ($250)` example score `10` instead of `0`?**
If you test between `00:00` and `05:59 UTC`, the overnight time rule adds `+10` points. It is still well below `40`, so the outcome is still **Clear**.

**Why can a payment be held?**
When a payment scores `70` or higher (or when a reviewer marks a case as confirmed fraud), Rampart places an active hold on that account so no further outgoing money can leave until the hold is released.

**What does each outcome (`Clear`, `Review`, `Lock`) mean?**
- **Clear (`0–39`):** Sent immediately; no case created.
- **Review (`40–69`):** Payment paused in a case for a human check; account stays open.
- **Lock (`70–100`):** Payment paused in a case **and** account locked inside SQLite.

**What happens if I try to send a second payment from a held account?**
The server returns HTTP `423` (`account_on_hold`), leaves the balance untouched, logs the blocked attempt in `blocked_attempts` and `audit_events`, and shows it inside the blocking case drawer.

**Why does Confirm fraud require a note?**
`app/service.py` enforces a note of at least `4` characters for `fraud` resolutions (and for releasing holds manually) so the audit trail records why a serious account-locking action was taken.

**Can I safely click Reset demo?**
On your **local** computer, yes — if you don't mind losing your practice edits. Remember it **permanently deletes** all transfers, cases, notes, holds, blocked attempts, and audit events and restores the 3 starting fictional accounts (no undo). On the **public live URL**, be considerate because other visitors share that database.

**Will live demo changes be visible to other visitors?**
Yes. Everyone visiting `https://rampart-production-bed0a908.up.railway.app` shares the same single SQLite database on Railway. Do not enter real personal information.

**Does data survive a restart?**
Yes. Both Docker Compose and the live Railway deployment mount a persistent volume at `/app/data` with `RAMPART_DB_PATH=/app/data/rampart.db`. Persistence across a real container restart was verified directly on Railway by saving a note on `RM-1044`, restarting the container in place, and reading the note back afterward.

**What is SQLite and why does hosting need a volume?**
SQLite stores the whole database inside one regular file (`rampart.db`). Many cloud hosts replace a container's normal filesystem on every restart or deploy — so without a **persistent volume** mounted at `/app/data`, that file would be erased every time the server restarts.

**How do I run it locally on Windows, macOS, or Linux?**
Follow the exact step-by-step commands in [Run on your computer](#run-on-your-computer). The only difference is activating `.venv` (`.\.venv\Scripts\Activate.ps1` on PowerShell vs `source .venv/bin/activate` on macOS/Linux) and setting `RAMPART_DB_PATH` (`$env:RAMPART_DB_PATH = "data/rampart.db"` vs `RAMPART_DB_PATH=data/rampart.db`).

**What do I need to change to run it locally?**
Nothing in the code! Install Python 3.11+, install `requirements.txt`, and run Uvicorn. By default it uses `data/rampart.db` and creates the fictional seed data automatically.

**Why might the first visit to the live URL feel slow?**
Railway's free tier puts idle containers to sleep after 5–10 minutes without traffic. The first visit wakes the container back up (taking a few seconds); after that, requests are fast while your SQLite volume stays intact.

**Is there login or authentication?**
No. There are no accounts, passwords, API keys, or role-based permissions in this demo.

**Can I use Rampart for real fraud decisions?**
No. It is strictly a learning and practice project with simplified rules, no authentication, no real identity checks, no rate limiting, and no banking integration.

**What does `/api/health` verify?**
It verifies that the FastAPI web server is running and replying to HTTP requests (`200 {"status":"ok","service":"rampart","version":"1.0.0"}`). It does **not** currently test SQLite connectivity.

**Is Rampart licensed for reuse?**
No license file is provided in this repository, so reuse rights are not granted.

---

## Attribution

Rampart is an original, from-scratch implementation inspired by
[dgexplores/vigil](https://github.com/dgexplores/vigil) (MIT-licensed), which
depends on the attributed `GoogleCloudPlatform/bank-of-anthos` submodule.
Rampart has no shared runtime dependencies or AI services. All demo accounts,
contacts, and payments are fictional.

## License

No license file is provided in this repository, and reuse rights are not granted.
