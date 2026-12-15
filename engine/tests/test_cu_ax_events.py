"""Background keyboard input (macOS): events go to one pid, never through the user's focus."""
import sys
import types

import pytest

from o_engine.cu.backends import ax_events


def test_parse_combo():
    assert ax_events.parse_combo("cmd+shift+s") == ({"cmd", "shift"}, "s")
    assert ax_events.parse_combo("Return") == (set(), "return")
    with pytest.raises(ValueError):
        ax_events.parse_combo("cmd+")
    with pytest.raises(ValueError):
        ax_events.parse_combo("super+x")


def test_pid_of_node():
    assert ax_events.pid_of_node(types.SimpleNamespace(id="p4242.17")) == 4242
    assert ax_events.pid_of_node(types.SimpleNamespace(id="w1")) is None


class FakeQuartz:
    kCGEventFlagMaskCommand = 1 << 20
    kCGEventFlagMaskShift = 1 << 17
    kCGEventFlagMaskControl = 1 << 18
    kCGEventFlagMaskAlternate = 1 << 19

    def __init__(self):
        self.posted = []

    def CGEventCreateKeyboardEvent(self, src, code, down):
        return {"code": code, "down": down, "flags": 0, "text": None}

    def CGEventSetFlags(self, ev, flags):
        ev["flags"] = flags

    def CGEventKeyboardSetUnicodeString(self, ev, n, s):
        ev["text"] = s

    def CGEventPostToPid(self, pid, ev):
        self.posted.append((pid, dict(ev)))


@pytest.fixture
def quartz(monkeypatch):
    q = FakeQuartz()
    monkeypatch.setitem(sys.modules, "Quartz", q)
    monkeypatch.setattr(ax_events.time, "sleep", lambda s: None)
    return q


def test_post_key_sends_down_and_up_to_the_pid_with_modifier_flags(quartz):
    ax_events.post_key(777, "cmd+return")
    assert [p for p, _ in quartz.posted] == [777, 777]
    down, up = (ev for _, ev in quartz.posted)
    assert down["code"] == 36 and down["down"] is True and down["flags"] == FakeQuartz.kCGEventFlagMaskCommand
    assert up["code"] == 36 and up["down"] is False


def test_post_text_types_unicode_and_newlines(quartz):
    ax_events.post_text(9, "hé\n")
    texts = [ev["text"] for _, ev in quartz.posted if ev["text"] is not None]
    assert texts == ["h", "h", "é", "é"], "each character down and up as Unicode"
    assert any(ev["code"] == 36 for _, ev in quartz.posted), "the newline is a Return key press"
    assert all(p == 9 for p, _ in quartz.posted)
