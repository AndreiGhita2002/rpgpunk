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


def test_percent_dice():
    r = dice.roll("d%")
    assert r["terms"][0]["sides"] == 100 and 1 <= r["total"] <= 100


@pytest.mark.parametrize("first,extra,total", [(10, 4, 26), (1, 3, 10), (7, None, 19)])
def test_typed_check_crits(monkeypatch, first, extra, total):
    seq = iter([first] + ([extra] if extra else []))
    monkeypatch.setattr(dice, "_d", lambda s: next(seq))
    r = dice.roll("1d10+12")
    assert r["total"] == total
    t = r["terms"][0]
    assert t.get("crit") == ({10: "success", 1: "failure"}.get(first)) and t.get("crit_roll") == extra


def test_no_crits_for_damage_or_multi_dice(monkeypatch):
    monkeypatch.setattr(dice, "_d", lambda s: 10)
    assert dice.roll("1d10", crits=False)["total"] == 10
    assert dice.roll("2d10")["total"] == 20 and "crit" not in dice.roll("2d10")["terms"][0]
    assert dice.roll("1d6+1d10")["total"] == 20  # crits only for a lone d10


def test_dm_rolls_from_player_sheet_are_named(app, store, dm, make_player):
    p = make_player(name="kira")
    cid = p.post("/api/characters", json={}).json["id"]
    p.patch(f"/api/characters/{cid}", json={"path": "handle", "value": "Glass"})
    p.post("/api/me/finish-character", json={})
    m = dm.post("/api/log/check", json={"character_id": cid, "stat": "REF"}).json
    assert m["user_name"] == "DM→kira"
    m = dm.post("/api/log/roll", json={"expr": "3d6", "label": "Pistol DMG", "character_id": cid, "crits": False}).json
    assert m["user_name"] == "DM→kira"
    assert p.post("/api/log/check", json={"character_id": cid, "stat": "REF"}).json["user_name"] == "kira"
