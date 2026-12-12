"""Browser tests for behavior that needs real JavaScript: drag and drop, shortcuts, clocks."""

from __future__ import annotations

import re

import pytest
from playwright.sync_api import Page, expect

PASSWORD = "correct horse battery"

pytestmark = pytest.mark.browser


def sign_up(page: Page, live_server: str, username: str = "alice") -> None:
    page.goto(f"{live_server}/login")
    page.get_by_text("Create an account").click()
    page.get_by_label("New username").fill(username)
    page.get_by_label("New password").fill(PASSWORD)
    page.get_by_role("button", name="Create account").click()
    expect(page.get_by_role("heading", name="Today", exact=True)).to_be_visible()


def add_today_task(page: Page, title: str, goal: str = "No goal") -> None:
    page.get_by_label("New task for today").fill(title)
    page.get_by_label("Goal").select_option(label=goal)
    page.get_by_role("button", name="Add", exact=True).click()
    expect(page.locator(".task", has_text=title)).to_be_visible()


def test_login_error_is_shown(page: Page, live_server: str) -> None:
    page.goto(f"{live_server}/login")
    page.get_by_label("Username", exact=True).fill("nobody")
    page.get_by_label("Password", exact=True).fill("wrong-password")
    page.get_by_role("button", name="Sign in").click()
    expect(page.get_by_role("alert")).to_have_text("Invalid username or password")


def test_account_menu_opens_and_signs_out(page: Page, live_server: str) -> None:
    sign_up(page, live_server)
    menu = page.get_by_role("menu")
    expect(menu).to_be_hidden()

    page.get_by_text("alice", exact=True).click()
    expect(menu.get_by_role("menuitem", name="Settings")).to_be_visible()
    page.get_by_role("heading", name="Today", exact=True).click()
    expect(menu).to_be_hidden()

    page.get_by_text("alice", exact=True).click()
    menu.get_by_role("menuitem", name="Sign out").click()
    expect(page.get_by_role("button", name="Sign in")).to_be_visible()


def test_focus_flow_with_keyboard(page: Page, live_server: str) -> None:
    sign_up(page, live_server)
    page.goto(f"{live_server}/goals")
    page.get_by_label("New goal").fill("Launch portal")
    page.get_by_role("button", name="Add goal").click()
    expect(page.get_by_role("heading", name="Milestones")).to_be_visible()
    page.goto(live_server)
    add_today_task(page, "Write spec", "Launch portal")

    page.keyboard.press("f")
    expect(page.locator(".focus-title")).to_have_text("Write spec")
    page.keyboard.press(" ")  # start
    expect(page.get_by_role("button", name=re.compile("Pause"))).to_be_visible()
    expect(page.locator(".clock")).not_to_have_text("00:00:00", timeout=3000)
    page.keyboard.press("ControlOrMeta+Enter")
    expect(page.get_by_text("Nothing to focus on")).to_be_visible()

    page.get_by_role("link", name="Review").click()
    expect(page.locator(".bar-row", has_text="Launch portal")).to_be_visible()


def test_command_menu_and_new_task_shortcut(page: Page, live_server: str) -> None:
    sign_up(page, live_server)
    add_today_task(page, "Findable task")
    page.keyboard.press("ControlOrMeta+k")
    page.get_by_label("Command").fill("findable")
    expect(page.locator("#palette li", has_text="Findable task")).to_be_visible()
    page.get_by_label("Command").fill("week")
    page.keyboard.press("Enter")
    expect(page.get_by_role("heading", name="Week", exact=True)).to_be_visible()

    page.keyboard.press("n")
    page.get_by_label("Title").fill("From shortcut")
    page.get_by_role("button", name="Save").click()
    expect(page.locator('[data-column="backlog"]').get_by_text("From shortcut")).to_be_visible()


def test_page_shortcuts(page: Page, live_server: str) -> None:
    sign_up(page, live_server)
    shortcuts = {
        "w": "/week",
        "g": "/goals",
        "r": "/review",
        "s": "/settings",
        "f": "/focus",
        "t": "/",
    }
    for key, path in shortcuts.items():
        page.keyboard.press(key)
        expect(page).to_have_url(f"{live_server}{path}")


def test_mobile_menu_bar_does_not_stretch(page: Page, live_server: str) -> None:
    sign_up(page, live_server)
    page.set_viewport_size({"width": 420, "height": 900})
    sidebar = page.locator(".sidebar").bounding_box()
    assert sidebar is not None
    # Two wrapped rows of links fit well under this; stretching filled the spare viewport height.
    assert sidebar["height"] < 150


def test_drag_task_onto_day_view_sets_time(page: Page, live_server: str) -> None:
    sign_up(page, live_server)
    add_today_task(page, "Plan sprint")
    page.locator(".task", has_text="Plan sprint").drag_to(
        page.locator('.dayview-slot[data-time="10:30"]')
    )
    block = page.locator(".dayview-block", has_text="Plan sprint")
    expect(block).to_contain_text("10:30")
    block.drag_to(page.locator('.dayview-slot[data-time="14:00"]'))
    expect(page.locator(".dayview-block", has_text="Plan sprint")).to_contain_text("14:00")


def test_week_drag_and_drop(page: Page, live_server: str) -> None:
    sign_up(page, live_server)
    add_today_task(page, "Movable")
    page.get_by_role("link", name="Week", exact=True).click()
    backlog = page.locator('[data-column="backlog"]')
    page.locator("[data-task]", has_text="Movable").drag_to(backlog)
    expect(backlog.get_by_text("Movable")).to_be_visible()
    page.reload()
    expect(page.locator('[data-column="backlog"]').get_by_text("Movable")).to_be_visible()
