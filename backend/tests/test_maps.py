"""Grid maps: the map maker's save format, and snapping maps and tokens on the board."""


def grid(cols=6, rows=4, **extra):
    return {"cols": cols, "rows": rows, "tiles": {}, "props": {}, "edges": {}, "images": [], "strokes": [], **extra}


def make_map(dm, name="Kabuki", **kw):
    r = dm.post("/api/maps", json={"name": name, "grid": grid(**kw)})
    assert r.status_code == 201, r.json
    return r.json


def test_maps_are_dm_only_and_validated(dm, player):
    assert player.post("/api/maps", json={"name": "x", "grid": grid()}).status_code == 403
    assert dm.post("/api/maps", json={"grid": grid(cols=3)}).status_code == 400
    assert dm.post("/api/maps", json={"grid": grid(cols=81)}).status_code == 400
    assert dm.post("/api/maps", json={"grid": grid(tiles={"0,0": "lava"})}).status_code == 400
    m = make_map(
        dm,
        tiles={"0,0": "street", "9,9": "water"},  # outside the map: dropped
        props={"1,1": "crate"},
        edges={"h:0:0": "wall", "v:6:0": "door", "v:7:0": "wall", "x:1:1": "wall"},
        images=[{"resource_id": "abc", "name": "car", "x": 0, "y": 0, "w": 64, "h": 32, "opacity": 0.69}],
        strokes=[{"color": "#00f0ff", "width": 4, "points": [[1, 2], [3, 4]]}],
    )
    g = m["grid"]
    assert m["type"] == "gridmap" and m["map"] and m["tray"]
    assert g["tiles"] == {"0,0": "street"} and g["props"] == {"1,1": "crate"}
    assert g["edges"] == {"h:0:0": "wall", "v:6:0": "door"}  # the right border counts, beyond it doesn't
    assert g["images"][0]["opacity"] == 0.7
    assert m["id"] in [r["id"] for r in dm.get("/api/resources").json]
    assert dm.get(f"/api/maps/{m['id']}").json["grid"] == g


def test_maps_have_their_own_tile_and_prop_types(dm):
    sludge = {"layer": "floor", "label": "  Toxic\n sludge ", "glyph": " ≈ ", "fg": "#05FFA1", "bg": "nope", "image": "img1"}
    van = {"layer": "prop", "label": "Van", "glyph": "🚐", "fg": "#ffd319", "solid": 1}
    assert dm.post("/api/maps", json={"grid": grid(kinds={"lava": sludge})}).status_code == 400  # ids are c-...
    assert dm.post("/api/maps", json={"grid": grid(kinds={"c-x": {"layer": "wall"}})}).status_code == 400
    # a floor type can't be painted as a prop, nor an unknown one at all
    assert dm.post("/api/maps", json={"grid": grid(kinds={"c-s": sludge}, props={"0,0": "c-s"})}).status_code == 400
    assert dm.post("/api/maps", json={"grid": grid(tiles={"0,0": "c-nope"})}).status_code == 400
    g = make_map(dm, kinds={"c-s": sludge, "c-van": van}, tiles={"0,0": "c-s", "1,0": "water"},
                 props={"0,0": "c-van", "1,0": "dumpster"})["grid"]
    assert g["kinds"] == {
        "c-s": {"layer": "floor", "label": "Toxic sludge", "glyph": "≈", "fg": "#05ffa1", "bg": "#1d1830", "image": "img1"},
        "c-van": {"layer": "prop", "label": "Van", "glyph": "🚐", "fg": "#ffd319", "solid": True},
    }
    assert g["tiles"] == {"0,0": "c-s", "1,0": "water"} and g["props"] == {"0,0": "c-van", "1,0": "dumpster"}
    assert make_map(dm)["grid"]["kinds"] == {}


def test_map_texts_are_written_on_the_ground(dm):
    assert dm.post("/api/maps", json={"grid": grid(texts=[{"x": 1, "y": 1}])}).status_code == 400
    assert dm.post("/api/maps", json={"grid": grid(texts=[{"text": "hi", "x": "1", "y": 1}])}).status_code == 400
    g = make_map(
        dm,
        texts=[
            {"id": "t1", "text": "  NO\n  PARKING ", "x": 40, "y": 20.04, "size": 999, "color": "#00f0ff",
             "rotation": -88, "opacity": 0.45},
            {"text": "defaults", "x": 192, "y": 128},  # on the far corner: kept
            {"text": "   ", "x": 10, "y": 10},  # empty: dropped
            {"text": "gone", "x": 193, "y": 10},  # outside the 6x4 map: dropped
        ],
    )["grid"]
    a, b = g["texts"]
    assert a == {"id": "t1", "text": "NO PARKING", "x": 40, "y": 20.0, "size": 160, "color": "#00f0ff",
                 "rotation": 270, "opacity": 0.4}
    assert (b["text"], b["size"], b["color"], b["rotation"], b["opacity"]) == ("defaults", 20, "#e6e1f0", 0, 1.0)
    assert b["id"]
    # older maps saved before texts existed still load
    assert make_map(dm)["grid"]["texts"] == []


def test_maps_snap_to_the_board_grid(dm, player):
    m = make_map(dm)
    el = dm.post("/api/board/elements", json={"resource_id": m["id"], "x": 70, "y": 47}).json
    assert (el["x"], el["y"], el["w"], el["h"]) == (64, 32, 6 * 32, 4 * 32)
    # moves snap; stretching and turning are ignored
    el = dm.patch(f"/api/board/elements/{el['id']}", json={"x": 100, "y": 15, "w": 999, "rotation": 30}).json
    assert (el["x"], el["y"], el["w"], el["rotation"]) == (96, 0, 192, 0)
    # resizing in the map maker resizes the placed copy, keeping its top-left
    dm.put(f"/api/maps/{m['id']}", json={"name": "Kabuki 2", "grid": grid(cols=8, rows=5)})
    (got,) = [e for e in player.get("/api/board").json["elements"] if e["id"] == el["id"]]
    assert (got["x"], got["y"], got["w"], got["h"]) == (96, 0, 256, 160)
    assert got["resource"]["name"] == "Kabuki 2" and got["resource"]["grid"]["cols"] == 8


def test_tokens_snap_to_map_cells_and_ride_along(dm, player, store):
    pid = store.users.find_one(name="V")["id"]
    m = make_map(dm)
    mp = dm.post("/api/board/elements", json={"resource_id": m["id"], "x": 320, "y": 320}).json
    tok = dm.post("/api/board/elements", json={"token": {"kind": "pc", "user_id": pid}, "x": 0, "y": 0}).json
    assert tok["on_map"] is None

    # the player drops their token over cell C3 R2 (0-based 2, 1): it lands in the cell's centre
    t = player.patch(f"/api/board/elements/{tok['id']}", json={"x": 320 + 2 * 32 + 3, "y": 320 + 32 + 9}).json
    assert t["on_map"] == {"map_id": mp["id"], "c": 2, "r": 1}
    assert (t["x"], t["y"]) == (320 + 64, 320 + 32)  # a 32px token fills its cell exactly

    # off the map: free, exactly where it was let go
    t = player.patch(f"/api/board/elements/{tok['id']}", json={"x": 5, "y": 7}).json
    assert t["on_map"] is None and (t["x"], t["y"]) == (5, 7)

    # back on, then the DM moves the map: the token keeps its cell
    player.patch(f"/api/board/elements/{tok['id']}", json={"x": 320 + 32, "y": 320 + 32})
    dm.patch(f"/api/board/elements/{mp['id']}", json={"x": 640, "y": 320})
    t = store.board_elements.get(tok["id"])
    assert (t["x"], t["y"], t["on_map"]["c"]) == (640 + 32, 320 + 32, 1)

    # snapping off: tokens drop freely on maps too
    assert player.patch("/api/board/settings", json={"snap_tokens": False}).status_code == 403
    assert dm.patch("/api/board/settings", json={"snap_tokens": False}).json["snap_tokens"] is False
    assert player.get("/api/board").json["settings"] == {"snap_tokens": False, "diagonal_sqrt2": False, "cover_penalty": 4, "hp_bars": "owners", "weapon_sounds": True}
    t = player.patch(f"/api/board/elements/{tok['id']}", json={"x": 650, "y": 330}).json
    assert t["on_map"] is None and (t["x"], t["y"]) == (650, 330)
    dm.patch("/api/board/settings", json={"snap_tokens": True})

    # a deleted map lets its tokens go where they stand
    player.patch(f"/api/board/elements/{tok['id']}", json={"x": 640, "y": 320})
    dm.delete(f"/api/board/elements/{mp['id']}")
    t = store.board_elements.get(tok["id"])
    assert t["on_map"] is None and (t["x"], t["y"]) == (640, 320)


def test_topmost_visible_map_wins(dm, player, store):
    pid = store.users.find_one(name="V")["id"]
    a = dm.post("/api/board/elements", json={"resource_id": make_map(dm, "A")["id"], "x": 0, "y": 0}).json
    b = dm.post("/api/board/elements", json={"resource_id": make_map(dm, "B")["id"], "x": 64, "y": 0}).json
    tok = dm.post("/api/board/elements", json={"token": {"kind": "pc", "user_id": pid}, "x": 1000, "y": 1000}).json
    t = player.patch(f"/api/board/elements/{tok['id']}", json={"x": 96, "y": 0}).json
    assert t["on_map"]["map_id"] == b["id"] and t["on_map"]["c"] == 1
    # players can't snap onto a map they can't see
    dm.patch(f"/api/board/elements/{b['id']}", json={"hidden": True})
    t = player.patch(f"/api/board/elements/{tok['id']}", json={"x": 96, "y": 0}).json
    assert t["on_map"]["map_id"] == a["id"] and t["on_map"]["c"] == 3


def test_shrinking_a_map_frees_tokens_on_lost_cells(dm, player, store):
    pid = store.users.find_one(name="V")["id"]
    m = make_map(dm, cols=8)
    mp = dm.post("/api/board/elements", json={"resource_id": m["id"], "x": 0, "y": 0}).json
    tok = dm.post("/api/board/elements", json={"token": {"kind": "pc", "user_id": pid}, "x": 7 * 32, "y": 0}).json
    assert tok["on_map"] == {"map_id": mp["id"], "c": 7, "r": 0}
    dm.put(f"/api/maps/{m['id']}", json={"name": "K", "grid": grid(cols=6)})
    t = store.board_elements.get(tok["id"])
    assert t["on_map"] is None and t["x"] == 7 * 32
    # deleting the map resource also frees tokens
    player.patch(f"/api/board/elements/{tok['id']}", json={"x": 0, "y": 0})
    dm.delete(f"/api/resources/{m['id']}")
    assert store.board_elements.get(tok["id"])["on_map"] is None
