"""Walls, doors and cover from the grid maps on the board; the √2 diagonal rule; the eraser."""

import pytest

from rpgpunk.terrain import BLOCKED, CLEAR, COVER, Terrain, distance

from test_combat import _setup, rig  # noqa: F401 (fixture)
from test_maps import grid


def test_distance():
    assert distance((0, 0), (3, 4)) == 4
    assert distance((0, 0), (3, 4), sqrt2=True) == pytest.approx(4 + 3 * 0.4142, abs=0.01)
    assert distance((0, 0), (5, 0), sqrt2=True) == 5


def test_line_of_fire():
    t = Terrain({("v", 5, 0): "wall", ("v", 5, 1): "cover", ("v", 5, 2): "window", ("v", 1, 3): "cover"}, {(3, 4): "car", (3, 5): "stairs"})
    assert t.line_of_fire((0, 0), (9, 0)) == BLOCKED
    assert t.line_of_fire((0, 1), (9, 1)) == COVER
    assert t.line_of_fire((0, 2), (9, 2)) == CLEAR  # windows don't stop bullets
    assert t.line_of_fire((0, 3), (9, 3)) == CLEAR  # your own cover, right by you
    assert t.line_of_fire((9, 3), (0, 3)) == COVER  # ...is the target's from the other side
    assert t.line_of_fire((0, 4), (9, 4)) == COVER  # over a car
    assert t.line_of_fire((0, 4), (3, 4)) == CLEAR  # standing on it isn't behind it
    assert t.line_of_fire((0, 5), (9, 5)) == CLEAR
    assert t.line_of_fire((4, 0), (5, 0)) == BLOCKED
    # through a corner: the better way round counts
    corner = Terrain({("v", 1, 0): "wall"})
    assert corner.line_of_fire((0, 0), (1, 1)) == CLEAR
    both = Terrain({("v", 1, 0): "wall", ("v", 1, 1): "wall"})
    assert both.line_of_fire((0, 0), (1, 1)) == BLOCKED


def test_can_step():
    t = Terrain({("v", 1, 0): "wall", ("v", 1, 1): "wall", ("h", 0, 3): "door", ("h", 1, 3): "open_door"}, {(5, 5): "crate"})
    assert not t.can_step((0, 0), (1, 0)) and not t.can_step((0, 0), (1, 1))  # no squeezing past a wall
    assert t.can_step((0, 2), (1, 1))  # round the wall's end
    assert not t.can_step((0, 2), (0, 3)) and t.can_step((1, 2), (1, 3))
    assert not t.can_step((4, 5), (5, 5))


def _map_on_board(dm, store, edges, x=0, y=0, **extra):
    m = dm.post("/api/maps", json={"name": "Alley", "grid": grid(cols=12, rows=4, edges=edges, **extra)}).json
    return dm.post("/api/board/elements", json={"resource_id": m["id"], "x": x, "y": y}).json


def test_walls_doors_and_cover_change_shots(dm, player, store):
    c, pc_tok, npc, tok = _setup(dm, player, store)  # Nyx at 0,0; Ganger at 10,0; base 14
    aim = {"character_id": c["id"], "weapon": 0, "from_element": pc_tok["id"], "target": {"element_id": tok["id"]}}
    mp = _map_on_board(dm, store, {"v:5:0": "door"})
    p = player.post("/api/combat/aim", json=aim).json
    assert not p["can_fire"] and "line of fire" in p["reason"]

    assert player.patch(f"/api/board/elements/{mp['id']}", json={"open_doors": ["v:5:0"]}).status_code == 403
    assert dm.patch(f"/api/board/elements/{mp['id']}", json={"open_doors": ["v:5:0", "v:9:9"]}).json["open_doors"] == ["v:5:0"]
    p = player.post("/api/combat/aim", json=aim).json
    assert p["can_fire"] and p["base"] == 14 and not p["cover"]

    dm.delete(f"/api/board/elements/{mp['id']}")
    _map_on_board(dm, store, {"v:5:0": "cover"})
    p = player.post("/api/combat/aim", json=aim).json
    assert p["cover"] and p["base"] == 10 and "behind cover: −4" in p["notes"][0]
    assert player.patch("/api/board/settings", json={"cover_penalty": 2}).status_code == 403
    assert dm.patch("/api/board/settings", json={"cover_penalty": 11}).status_code == 400
    assert dm.patch("/api/board/settings", json={"cover_penalty": 2}).json["cover_penalty"] == 2
    assert player.post("/api/combat/aim", json=aim).json["base"] == 12


def test_sqrt2_diagonals(dm, player, store):
    c, pc_tok, npc, tok = _setup(dm, player, store)
    dm.patch(f"/api/board/elements/{tok['id']}", json={"x": 320, "y": 160})  # 10 across, 5 down
    aim = {"character_id": c["id"], "weapon": 0, "from_element": pc_tok["id"], "target": {"element_id": tok["id"]}}
    assert player.post("/api/combat/aim", json=aim).json["metres"] == 20
    dm.patch("/api/board/settings", json={"diagonal_sqrt2": True})
    p = player.post("/api/combat/aim", json=aim).json
    assert p["squares"] == pytest.approx(12.07) and p["metres"] == pytest.approx(24.1) and p["dv"] == 20


def test_walls_shelter_from_a_blast(dm, player, store, rig):  # noqa: F811
    c, pc_tok, npc, tok = _setup(dm, player, store)
    near = dm.post("/api/characters", json={"kind": "npc", "handle": "Near"}).json
    dm.post("/api/board/elements", json={"token": {"kind": "sheet", "character_id": near["id"]}, "x": 352, "y": 64})  # 11,2
    _map_on_board(dm, store, {"h:11:2": "wall"})  # between 11,1 and 11,2
    rig.extend([9, 9, 1, 1, 1, 1, 1, 1])  # throw 9 (+2 + 6 = 17 > DV 15); no dodge (REF 5); 6d6 = 6
    player.post("/api/combat/aim", json={"character_id": c["id"], "weapon": 2, "from_element": pc_tok["id"], "target": {"cell": [11, 0]}})
    a = player.post("/api/combat/confirm").json["attack"]
    assert a["hit"] and [t["name"] for t in a["targets"]] == ["Ganger"]


def test_eraser_splits_strokes(dm, player, make_player, store):
    s = player.post("/api/board/strokes", json={"points": [[0, 0], [10, 0], [20, 0], [30, 0]]}).json
    other = make_player("Rook", "#87d7ff")
    assert other.post(f"/api/board/strokes/{s['id']}/pieces", json={"pieces": []}).status_code == 403
    out = player.post(f"/api/board/strokes/{s['id']}/pieces", json={"pieces": [[[0, 0], [8, 0]], [[22, 0], [30, 0]]]}).json
    assert [p["points"] for p in out] == [[[0, 0], [8, 0]], [[22, 0], [30, 0]]]
    assert all(p["color"] == s["color"] and p["user_id"] == s["user_id"] for p in out)
    assert store.strokes.get(s["id"]) is None
    assert dm.post(f"/api/board/strokes/{out[0]['id']}/pieces", json={"pieces": []}).json == []
    assert len(store.strokes.all()) == 1


def test_door_cells():
    from rpgpunk.terrain import door_cells
    assert door_cells("v:6:3") == {(5, 2), (5, 3), (5, 4), (6, 2), (6, 3), (6, 4)}
    assert door_cells("h:2:5", 10, 0) == {(11, 4), (12, 4), (13, 4), (11, 5), (12, 5), (13, 5)}


def test_players_open_doors_next_to_their_token(dm, player, make_player, store):
    c, pc_tok, npc, tok = _setup(dm, player, store)  # Nyx at 0,0
    mp = _map_on_board(dm, store, {"v:1:1": "door", "v:6:0": "door", "v:5:0": "wall"})
    url = f"/api/board/elements/{mp['id']}/doors"
    assert player.post(url, json={"key": "v:5:0"}).status_code == 400  # a wall
    assert player.post(url, json={"key": "v:6:0"}).status_code == 403  # too far
    # v:1:1 is between 0,1 and 1,1: Nyx at 0,0 is diagonally next to it
    assert player.post(url, json={"key": "v:1:1"}).json["open_doors"] == ["v:1:1"]
    assert player.post(url, json={"key": "v:1:1", "open": True}).json["open_doors"] == ["v:1:1"]
    assert player.post(url, json={"key": "v:1:1"}).json["open_doors"] == []
    rook = make_player("Rook", "#87d7ff")  # no token anywhere near
    assert rook.post(url, json={"key": "v:1:1"}).status_code == 403
    assert dm.post(url, json={"key": "v:6:0", "open": True}).json["open_doors"] == ["v:6:0"]
