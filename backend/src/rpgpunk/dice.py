"""Server-side dice rolling (so nobody can fudge rolls in their browser).

Supports standard notation: ``2d12``, ``d10``, ``d%``, ``3d6+2``, ``1d10+2d6-1``. Whitespace is ignored.
A typed single-d10 check (``1d10+12``) follows the Cyberpunk RED crit rule too, unless ``crits=False``
(damage rolls).
Also implements the Cyberpunk RED skill check: 1d10 + base, where a natural 10 rolls one more d10
and adds it (critical success) and a natural 1 rolls one more d10 and subtracts it (critical
failure).
"""

from __future__ import annotations

import re
import secrets

MAX_DICE = 100
MAX_SIDES = 1000
MAX_TERMS = 20

_TERM = re.compile(r"\s*([+-])?\s*(?:(\d*)d(\d+|%)|(\d+))\s*", re.IGNORECASE)


class DiceError(ValueError):
    pass


def _d(sides: int) -> int:
    return secrets.randbelow(sides) + 1


def roll(expr: str, *, crits: bool = True) -> dict:
    """Roll a dice expression. Returns ``{expr, terms, total}``.

    Each term is ``{"sign": 1|-1, "count", "sides", "rolls": [...], "subtotal"}`` for dice or
    ``{"sign", "constant", "subtotal"}`` for flat modifiers.
    """
    if not isinstance(expr, str):
        raise DiceError("expression must be a string")
    s = expr.strip()
    if not s:
        raise DiceError("empty expression")
    pos = 0
    terms = []
    total_dice = 0
    while pos < len(s):
        m = _TERM.match(s, pos)
        if not m or m.end() == pos:
            raise DiceError(f"can't parse {expr!r} near {s[pos:]!r}")
        if pos > 0 and not m.group(1):
            raise DiceError(f"missing + or - before {s[pos:]!r}")
        sign = -1 if m.group(1) == "-" else 1
        if m.group(3) is not None:
            count = int(m.group(2) or 1)
            sides = 100 if m.group(3) == "%" else int(m.group(3))
            if count < 1 or sides < 2:
                raise DiceError("need at least one die with at least 2 sides")
            if sides > MAX_SIDES:
                raise DiceError(f"dice can have at most {MAX_SIDES} sides")
            total_dice += count
            if total_dice > MAX_DICE:
                raise DiceError(f"at most {MAX_DICE} dice per roll")
            rolls = [_d(sides) for _ in range(count)]
            terms.append({"sign": sign, "count": count, "sides": sides, "rolls": rolls, "subtotal": sign * sum(rolls)})
        else:
            c = int(m.group(4))
            terms.append({"sign": sign, "constant": c, "subtotal": sign * c})
        if len(terms) > MAX_TERMS:
            raise DiceError(f"at most {MAX_TERMS} terms")
        pos = m.end()
    dice_terms = [t for t in terms if "rolls" in t]
    if crits and len(dice_terms) == 1 and dice_terms[0]["count"] == 1 and dice_terms[0]["sides"] == 10 and dice_terms[0]["sign"] == 1:
        _apply_crit(dice_terms[0])
    return {"expr": re.sub(r"\s+", "", s).lower(), "terms": terms, "total": sum(t["subtotal"] for t in terms)}


def _apply_crit(term: dict) -> None:
    """Natural 10: roll another d10 and add it; natural 1: roll another and subtract it."""
    first = term["rolls"][0]
    if first == 10:
        term["crit"] = "success"
        term["crit_roll"] = _d(10)
        term["subtotal"] = first + term["crit_roll"]
    elif first == 1:
        term["crit"] = "failure"
        term["crit_roll"] = _d(10)
        term["subtotal"] = first - term["crit_roll"]


def skill_check(base: int, label: str = "") -> dict:
    """Cyberpunk RED check: 1d10 + base with critical success/failure."""
    first = _d(10)
    extra = None
    crit = None
    if first == 10:
        extra = _d(10)
        crit = "success"
    elif first == 1:
        extra = _d(10)
        crit = "failure"
    die_total = first + (extra or 0) if crit == "success" else first - (extra or 0) if crit == "failure" else first
    return {
        "expr": f"1d10+{base}" if base >= 0 else f"1d10{base}",
        "check": {"label": label, "base": base, "d10": first, "crit": crit, "crit_roll": extra},
        "total": die_total + base,
    }
