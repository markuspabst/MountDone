"""FastAPI application factory."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.routing import Route

from mountdone import db
from mountdone.config import Config
from mountdone.domain import NotFoundError, ValidationError
from mountdone.mcp_server import AuthenticatedMcpApp, build_mcp
from mountdone.web import actions, pages
from mountdone.web.deps import LoginRequiredError

STATIC_DIR = Path(__file__).parent / "web" / "static"
MCP_PATH = "/mcp"
MCP_METHODS = ["GET", "POST", "DELETE"]
# Task endpoints called by fetch() from drag and drop; they answer errors as JSON.
DRAG_ENDPOINTS = ("/move", "/schedule")

log = logging.getLogger(__name__)


def create_app(config: Config) -> FastAPI:
    db.initialize(config.database_path)
    mcp_app = AuthenticatedMcpApp(build_mcp(config.database_path), config.database_path)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        async with mcp_app.session_manager.run():
            yield

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.config = config
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
    app.router.routes.append(Route(MCP_PATH, endpoint=mcp_app, methods=MCP_METHODS))
    app.include_router(pages.router)
    app.include_router(actions.router)

    @app.get("/health")
    def health() -> dict[str, bool]:
        return {"ok": True}

    @app.exception_handler(LoginRequiredError)
    def login_required(request: Request, _: LoginRequiredError) -> Response:
        if request.headers.get("hx-request"):
            return Response(status_code=204, headers={"HX-Redirect": "/login"})
        return RedirectResponse("/login", status_code=303)

    @app.exception_handler(NotFoundError)
    def not_found(request: Request, error: NotFoundError) -> Response:
        return _error_page(request, 404, str(error))

    @app.exception_handler(ValidationError)
    def invalid(request: Request, error: ValidationError) -> Response:
        return _error_page(request, 400, str(error))

    return app


def _error_page(request: Request, status: int, message: str) -> Response:
    if request.url.path.startswith("/tasks/") and request.url.path.endswith(DRAG_ENDPOINTS):
        return JSONResponse({"error": message}, status_code=status)
    response: HTMLResponse = pages.TEMPLATES.TemplateResponse(
        request, "error.html", {"message": message}, status_code=status
    )
    # htmx does not swap 4xx responses by default; retarget so the user sees the message.
    response.headers["HX-Retarget"] = "body"
    response.headers["HX-Reswap"] = "innerHTML"
    return response
