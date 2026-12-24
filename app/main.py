"""FastAPI application for Rampart's payment review desk."""

from __future__ import annotations

import os
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, AsyncIterator, Callable

from fastapi import Depends, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import __version__
from .db import Database
from .risk import BANDS, LOCK_THRESHOLD, REVIEW_THRESHOLD
from .schemas import NoteCreate, ReleaseHoldRequest, ResolveRequest, TransferCreate
from .service import DomainError, RampartService

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DEFAULT_DB_PATH = BASE_DIR.parent / "data" / "rampart.db"


def create_app(
    db_path: str | Path | None = None,
    clock: Callable[[], datetime] | None = None,
) -> FastAPI:
    """Build an application bound to one database file."""
    resolved_path = Path(db_path or os.getenv("RAMPART_DB_PATH", str(DEFAULT_DB_PATH)))
    database = Database(resolved_path)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        database.init_schema()
        service = RampartService(database, clock=clock)
        service.ensure_seeded()
        app.state.service = service
        yield

    app = FastAPI(
        title="Rampart",
        version=__version__,
        description="A deterministic suspicious-payment review desk with database-enforced holds.",
        lifespan=lifespan,
    )

    def get_service(request: Request) -> RampartService:
        return request.app.state.service

    # ------------------------------------------------------------------ errors
    @app.exception_handler(DomainError)
    async def domain_error_handler(_: Request, exc: DomainError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error": {
                    "code": exc.code,
                    "message": exc.message,
                    "details": exc.details or {},
                }
            },
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
        errors = []
        for item in exc.errors():
            location = ".".join(str(part) for part in item.get("loc", []) if part != "body")
            errors.append(
                {
                    "field": location or "request",
                    "message": item.get("msg", "Invalid value."),
                    "type": item.get("type", "value_error"),
                }
            )
        first = errors[0] if errors else {"field": "request", "message": "Invalid request."}
        message = f"{first['field']}: {first['message']}" if first["field"] != "request" else first["message"]
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "validation_error",
                    "message": message,
                    "details": {"errors": errors},
                }
            },
        )

    @app.exception_handler(StarletteHTTPException)
    async def http_error_handler(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        codes = {404: "not_found", 405: "method_not_allowed"}
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error": {
                    "code": codes.get(exc.status_code, "http_error"),
                    "message": str(exc.detail),
                    "details": {},
                }
            },
            headers=getattr(exc, "headers", None),
        )

    @app.middleware("http")
    async def security_headers(request: Request, call_next: Any) -> Response:
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if request.url.path == "/" or request.url.path.startswith("/static/"):
            response.headers.setdefault(
                "Content-Security-Policy",
                "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
                "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
            )
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    # ------------------------------------------------------------------- pages
    @app.get("/", include_in_schema=False)
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    @app.get("/favicon.ico", include_in_schema=False)
    def favicon() -> FileResponse:
        return FileResponse(STATIC_DIR / "favicon.svg", media_type="image/svg+xml")

    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

    # --------------------------------------------------------------------- api
    @app.get("/api/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "service": "rampart", "version": __version__}

    @app.get("/api/overview")
    def overview(service: RampartService = Depends(get_service)) -> dict[str, Any]:
        return service.get_overview()

    @app.get("/api/policy")
    def policy() -> dict[str, Any]:
        return {
            "review_threshold": REVIEW_THRESHOLD,
            "lock_threshold": LOCK_THRESHOLD,
            "bands": [dict(band) for band in BANDS],
            "factors": [
                {"code": "new_recipient", "label": "First-time recipient", "points": 25},
                {"code": "new_device", "label": "Unrecognized device", "points": 20},
                {"code": "elevated_amount", "label": "Elevated amount ($1,000+)", "points": 10},
                {"code": "high_value", "label": "High-value transfer ($2,500+)", "points": 25},
                {"code": "balance_drain", "label": "Balance drain (60%+)", "points": 20},
                {"code": "velocity_24h", "label": "Rapid activity (2+ in 24h)", "points": 15},
                {"code": "overnight", "label": "Overnight authorization (00:00-05:59 UTC)", "points": 10},
            ],
        }

    @app.get("/api/accounts")
    def accounts(service: RampartService = Depends(get_service)) -> dict[str, Any]:
        return {"accounts": service.list_accounts()}

    @app.get("/api/accounts/{account_id}")
    def account_detail(account_id: str, service: RampartService = Depends(get_service)) -> dict[str, Any]:
        return {"account": service.get_account_detail(account_id)}

    @app.post("/api/accounts/{account_id}/release-hold")
    def release_hold(
        account_id: str,
        payload: ReleaseHoldRequest,
        service: RampartService = Depends(get_service),
    ) -> dict[str, Any]:
        account = service.release_hold(account_id, actor=payload.actor, note=payload.note)
        return {"account": account}

    @app.get("/api/transfers")
    def transfers(
        limit: int = Query(default=25, ge=1, le=100),
        service: RampartService = Depends(get_service),
    ) -> dict[str, Any]:
        return {"transfers": service.list_transfers(limit=limit)}

    @app.post("/api/transfers", status_code=201)
    def create_transfer(
        payload: TransferCreate,
        service: RampartService = Depends(get_service),
    ) -> dict[str, Any]:
        return service.create_transfer(**payload.model_dump())

    @app.get("/api/cases")
    def cases(
        status: str = Query(default="all", pattern="^(all|open|closed|cleared|declined|fraud_confirmed)$"),
        service: RampartService = Depends(get_service),
    ) -> dict[str, Any]:
        return {"cases": service.list_cases(status=status)}

    @app.get("/api/cases/{case_id}")
    def case_detail(case_id: str, service: RampartService = Depends(get_service)) -> dict[str, Any]:
        return {"case": service.get_case(case_id)}

    @app.post("/api/cases/{case_id}/notes", status_code=201)
    def add_note(
        case_id: str,
        payload: NoteCreate,
        service: RampartService = Depends(get_service),
    ) -> dict[str, Any]:
        return {"case": service.add_note(case_id, author=payload.author, body=payload.body)}

    @app.post("/api/cases/{case_id}/resolve")
    def resolve_case(
        case_id: str,
        payload: ResolveRequest,
        service: RampartService = Depends(get_service),
    ) -> dict[str, Any]:
        return {"case": service.resolve_case(case_id, action=payload.action, reviewer=payload.reviewer, note=payload.note)}

    @app.get("/api/cases/{case_id}/export")
    def export_case(case_id: str, service: RampartService = Depends(get_service)) -> JSONResponse:
        export, filename = service.export_case(case_id)
        return JSONResponse(
            content=export,
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    @app.get("/api/audit")
    def audit(
        limit: int = Query(default=25, ge=1, le=100),
        service: RampartService = Depends(get_service),
    ) -> dict[str, Any]:
        return {"events": service.list_audit(limit=limit)}

    @app.post("/api/demo/reset")
    def reset_demo(service: RampartService = Depends(get_service)) -> dict[str, Any]:
        overview_payload = service.reset_demo()
        return {"overview": overview_payload}

    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.getenv("HOST", "127.0.0.1"), port=int(os.getenv("PORT", "8000")))
