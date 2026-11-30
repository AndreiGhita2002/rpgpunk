import pytest

from rpgpunk import dice


@pytest.mark.parametrize("expr", ["2d12", "d10", "3d6+2", "1d10 + 2d6 - 1", "5"])
def test_valid(expr):
    r = dice.roll(expr)
    assert r["total"] == sum(t["subtotal"] for t in r["terms"])


def test_bounds():
    for _ in range(200):
        r = dice.roll("2d6")
        assert 2 <= r["total"] <= 12


@pytest.mark.parametrize("expr", ["", "2d", "d1", "abc", "2d6 3", "1000d6", "1d100000"])
def test_invalid(expr):
    with pytest.raises(dice.DiceError):
        dice.roll(expr)


def test_skill_check_crits(monkeypatch):
    seq = iter([10, 7])
    monkeypatch.setattr(dice, "_d", lambda s: next(seq))
    r = dice.skill_check(12)
    assert r["total"] == 29 and r["check"]["crit"] == "success"
    seq2 = iter([1, 4])
    monkeypatch.setattr(dice, "_d", lambda s: next(seq2))
    r = dice.skill_check(12)
    assert r["total"] == 9 and r["check"]["crit"] == "failure"
