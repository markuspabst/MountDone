"""MCP endpoint end-to-end: real HTTP server, official MCP client."""

from __future__ import annotations

import json
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import anyio
import httpx
from mcp.client.session import ClientSession
from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client

PASSWORD = "correct horse battery"


def agent_token(live_server: str, username: str) -> str:
    with httpx.Client(base_url=live_server, follow_redirects=True) as web:
        web.post("/register", data={"username": username, "password": PASSWORD})
        page = web.post("/tokens", data={"name": "Claude"}).text
    match = re.search(r"Bearer (mdt_[\w-]+)", page)
    assert match is not None
    return match[1]


async def call_tools(
    live_server: str, token: str, calls: list[tuple[str, dict[str, Any]]]
) -> list[Any]:
    """Runs tool calls in one MCP session; returns parsed JSON results (or error text)."""
    http = create_mcp_http_client(headers={"Authorization": f"Bearer {token}"})
    results: list[Any] = []
    async with (
        http,
        streamable_http_client(f"{live_server}/mcp", http_client=http) as streams,
        ClientSession(streams[0], streams[1]) as session,
    ):
        await session.initialize()
        for name, args in calls:
            result = await session.call_tool(name, args)
            text = result.content[0].text  # type: ignore[union-attr]
            results.append(f"ERROR: {text}" if result.is_error else json.loads(text))
    return results


def run(coro: Any) -> Any:
    """Runs in a worker thread: the Playwright plugin may own an event loop in the main thread."""
    with ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(anyio.run, lambda: coro).result()


def test_rejects_missing_or_invalid_token(live_server: str) -> None:
    assert httpx.post(f"{live_server}/mcp", json={}).status_code == 401
    bad = httpx.post(f"{live_server}/mcp", json={}, headers={"Authorization": "Bearer mdt_nope"})
    assert bad.status_code == 401


def test_fill_and_read_plan(live_server: str) -> None:
    token = agent_token(live_server, "alice")
    (before,) = run(call_tools(live_server, token, [("get_overview", {})]))
    assert before["today_tasks"] == []

    goal, tasks, _, overview, goals, done, week = run(
        call_tools(
            live_server,
            token,
            [
                ("create_goal", {"title": "Launch portal", "milestones": ["Beta live"]}),
                (
                    "create_tasks",
                    {
                        "tasks": [
                            {"title": "Write spec", "goal_id": 1, "priority": "high"},
                            {"title": "Someday"},
                        ]
                    },
                ),
                (
                    "update_task",
                    {"task_id": 1, "scheduled_date": before["today"], "scheduled_time": "10:30"},
                ),
                ("get_overview", {}),
                ("list_goals", {}),
                ("complete_task", {"task_id": 1}),
                ("get_week", {}),
            ],
        )
    )
    assert goal == {"created_goal_id": 1}
    assert [t["title"] for t in tasks["created"]] == ["Write spec", "Someday"]
    assert [t["title"] for t in overview["today_tasks"]] == ["Write spec"]
    assert overview["today_tasks"][0]["goal"] == "Launch portal"
    assert overview["today_tasks"][0]["scheduled_time"] == "10:30"
    assert goals["goals"][0]["milestones"][0]["title"] == "Beta live"
    assert done["status"] == "done"
    assert [t["title"] for t in week["completed_tasks"]] == ["Write spec"]


def test_tokens_are_scoped_to_their_user(live_server: str) -> None:
    alice = agent_token(live_server, "alice")
    bob = agent_token(live_server, "bob")
    run(call_tools(live_server, alice, [("create_tasks", {"tasks": [{"title": "alice secret"}]})]))
    listed, completed = run(
        call_tools(
            live_server, bob, [("list_tasks", {"status": "all"}), ("complete_task", {"task_id": 1})]
        )
    )
    assert listed["total"] == 0
    assert completed.startswith("ERROR") and "not found" in completed


def test_invalid_input_returns_tool_error(live_server: str) -> None:
    token = agent_token(live_server, "alice")
    (result,) = run(
        call_tools(
            live_server, token, [("create_tasks", {"tasks": [{"title": "x", "goal_id": 99}]})]
        )
    )
    assert result.startswith("ERROR") and "Goal 99 not found" in result
