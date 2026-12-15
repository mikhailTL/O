"""Keystrokes and text delivered to one process without touching the user's focus (macOS).

``CGEventPostToPid`` hands a keyboard event straight to an application's event queue: the app receives it
whether or not it is frontmost, the user's own typing and mouse are never involved, and nothing is brought to
the front. This is how O types and presses keys in a background app while the user keeps working. It needs the
same Accessibility permission as the AX tree (the engine process must be allowed in System Settings).

Only keyboard events: a background click that needs the mouse is still a pixel action and stays refused, since
mouse events cannot be delivered to a window the user is not looking at without moving the real cursor.
"""
from __future__ import annotations

import time
from typing import Any

# macOS virtual key codes (ANSI layout). Letters and digits map through ``_KEYCODES``; anything else types as
# Unicode text, which needs no key code.
_KEYCODES: dict[str, int] = {
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13,
    "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25,
    "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38,
    "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
    "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
    "forwarddelete": 117, "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
    "left": 123, "right": 124, "down": 125, "up": 126,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109,
    "f11": 103, "f12": 111,
}
_MODIFIERS = {"command": "cmd", "cmd": "cmd", "shift": "shift", "control": "ctrl", "ctrl": "ctrl", "option": "alt", "alt": "alt"}


def _quartz() -> Any:
    try:
        import Quartz  # type: ignore
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"Quartz (pyobjc) not importable: {e}") from None
    return Quartz


def _flags(q: Any, mods: set[str]) -> int:
    flags = 0
    if "cmd" in mods:
        flags |= q.kCGEventFlagMaskCommand
    if "shift" in mods:
        flags |= q.kCGEventFlagMaskShift
    if "ctrl" in mods:
        flags |= q.kCGEventFlagMaskControl
    if "alt" in mods:
        flags |= q.kCGEventFlagMaskAlternate
    return flags


def parse_combo(keys: str) -> tuple[set[str], str]:
    """``"cmd+shift+s"`` → ({"cmd", "shift"}, "s"); ``"return"`` → (set(), "return")."""
    parts = [p.strip().lower() for p in str(keys).split("+") if p.strip()]
    if not parts:
        raise ValueError("empty key combination")
    mods: set[str] = set()
    key = parts[-1]
    for p in parts[:-1]:
        if p not in _MODIFIERS:
            raise ValueError(f"unknown modifier {p!r}")
        mods.add(_MODIFIERS[p])
    if key in _MODIFIERS:
        raise ValueError("a key combination needs a key, not only modifiers")
    return mods, key


def post_key(pid: int, keys: str, *, settle_s: float = 0.03) -> None:
    """Press one key (with modifiers) in the process ``pid``. Unknown single characters go as Unicode text."""
    q = _quartz()
    mods, key = parse_combo(keys)
    code = _KEYCODES.get(key)
    if code is None:
        if len(key) == 1:
            post_text(pid, key, flags=_flags(q, mods))
            return
        raise ValueError(f"unknown key {key!r}")
    flags = _flags(q, mods)
    for down in (True, False):
        ev = q.CGEventCreateKeyboardEvent(None, code, down)
        q.CGEventSetFlags(ev, flags)
        q.CGEventPostToPid(int(pid), ev)
        time.sleep(settle_s)


def post_text(pid: int, text: str, *, flags: int = 0, settle_s: float = 0.012) -> None:
    """Type ``text`` into the process ``pid`` as Unicode keyboard events (no key codes needed, any script)."""
    q = _quartz()
    for ch in str(text):
        if ch == "\n":
            post_key(pid, "return")
            continue
        for down in (True, False):
            ev = q.CGEventCreateKeyboardEvent(None, 0, down)
            q.CGEventKeyboardSetUnicodeString(ev, len(ch), ch)
            if flags:
                q.CGEventSetFlags(ev, flags)
            q.CGEventPostToPid(int(pid), ev)
        time.sleep(settle_s)


def pid_of_node(node: Any) -> int | None:
    """The process a tree node belongs to: node ids are ``p<pid>.<n>`` (``ax.py``)."""
    nid = str(getattr(node, "id", "") or "")
    if nid.startswith("p"):
        head = nid[1:].split(".", 1)[0]  # "p22" (the application node) or "p22.17"
        if head.isdigit():
            return int(head)
    return None
