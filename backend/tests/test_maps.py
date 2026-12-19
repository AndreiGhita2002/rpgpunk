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


def test_a_shared_library_of_tile_and_prop_types(dm, player, sio):
    sludge = {"layer": "floor", "label": "  Toxic\n sludge ", "glyph": " ≈ ", "fg": "#05FFA1", "bg": "nope", "image": "img1"}
    assert player.post("/api/maps/kinds", json=sludge).status_code == 403
    assert player.get("/api/maps/kinds").status_code == 403
    assert dm.post("/api/maps/kinds", json={"layer": "wall"}).status_code == 400
    s = dm.post("/api/maps/kinds", json=sludge).json
    van = dm.post("/api/maps/kinds", json={"layer": "prop", "label": "Van", "glyph": "🚐", "fg": "#ffd319", "solid": 1}).json
    assert s["id"].startswith("c-") and s["maps"] == 0
    assert {k: s[k] for k in ("layer", "label", "glyph", "fg", "bg", "image")} == {
        "layer": "floor", "label": "Toxic sludge", "glyph": "≈", "fg": "#05ffa1", "bg": "#1d1830", "image": "img1"}
    assert van["solid"] is True and "bg" not in van

    # a floor type can't be painted as a prop, nor an unknown built-in id at all
    assert dm.post("/api/maps", json={"grid": grid(props={"0,0": s["id"]})}).status_code == 400
    assert dm.post("/api/maps", json={"grid": grid(tiles={"0,0": "lava"})}).status_code == 400
    m = make_map(dm, tiles={"0,0": s["id"], "1,0": "water", "2,0": "c-deleted"}, props={"0,0": van["id"], "1,0": "dumpster"})
    g = m["grid"]
    assert g["tiles"] == {"0,0": s["id"], "1,0": "water"}  # a type deleted meanwhile is dropped
    assert g["props"] == {"0,0": van["id"], "1,0": "dumpster"}
    # maps go out with the types they use, as they are now
    assert g["kinds"] == {s["id"]: {k: s[k] for k in ("layer", "label", "glyph", "fg", "bg", "image")},
                          van["id"]: {"layer": "prop", "label": "Van", "glyph": "🚐", "fg": "#ffd319", "solid": True}}
    assert make_map(dm, name="Empty")["grid"]["kinds"] == {}
    assert [k["maps"] for k in dm.get("/api/maps/kinds").json] == [1, 1]

    # changing a type changes it on every map, and placed copies are sent again
    el = dm.post("/api/board/elements", json={"resource_id": m["id"], "x": 0, "y": 0}).json
    sio.get_received()
    out = dm.put(f"/api/maps/kinds/{van['id']}", json={"layer": "floor", "label": "Truck", "solid": False}).json
    assert out["layer"] == "prop" and out["label"] == "Truck" and out["maps"] == 1  # the layer stays
    pushed = [e["args"][0] for e in sio.get_received() if e["name"] == "board:element"]
    assert pushed[-1]["id"] == el["id"] and pushed[-1]["resource"]["grid"]["kinds"][van["id"]]["label"] == "Truck"
    assert dm.get(f"/api/maps/{m['id']}").json["grid"]["kinds"][van["id"]]["solid"] is False

    # deleting one clears its cells everywhere
    assert player.delete(f"/api/maps/kinds/{s['id']}").status_code == 403
    assert dm.delete(f"/api/maps/kinds/{s['id']}").json == {"maps": 1}
    assert dm.delete(f"/api/maps/kinds/{s['id']}").status_code == 404
    g = dm.get(f"/api/maps/{m['id']}").json["grid"]
    assert g["tiles"] == {"1,0": "water"} and set(g["kinds"]) == {van["id"]}
    assert [k["id"] for k in dm.get("/api/maps/kinds").json] == [van["id"]]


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


def _old_map(store, name, kinds, tiles=None, props=None, created_at=0.0):
    """A map saved by the first version of custom types: its own types in ``grid.kinds``."""
    return store.resources.insert({
        "type": "gridmap", "name": name, "map": True, "tray": True, "created_at": created_at,
        "grid": {**grid(), "tiles": tiles or {}, "props": props or {}, "kinds": kinds},
    })


SLUDGE = {"layer": "floor", "label": "Sludge", "glyph": "≈", "fg": "#05ffa1", "bg": "#062634", "image": "img1"}
VAN = {"layer": "prop", "label": "Van", "glyph": "▣", "fg": "#00f0ff", "solid": True}


def test_old_maps_own_types_move_into_the_library(dm, store):
    from rpgpunk.api.maps import maps_with_own_kinds, migrate_map_kinds

    a = _old_map(store, "Alley", {"c-sludge": SLUDGE, "c-van": VAN, "c-unused": {**VAN, "label": "Spare"}},
                 tiles={"0,0": "c-sludge", "1,0": "water"}, props={"0,0": "c-van", "1,0": "crate"}, created_at=1)
    # the same sludge copied over (shared), and a van changed in this map only (clashes)
    b = _old_map(store, "Docks", {"c-sludge": SLUDGE, "c-van": {**VAN, "fg": "#ff2a6d"}},
                 tiles={"2,2": "c-sludge"}, props={"3,3": "c-van", "1,1": "c-van"}, created_at=2)
    c = _old_map(store, "Empty", {}, created_at=3)
    plain = make_map(dm, name="Plain", tiles={"0,0": "street"})  # the current format: untouched

    report = migrate_map_kinds(store)
    assert len(report) == 5 and not maps_with_own_kinds(store)
    lib = {k["id"]: k for k in dm.get("/api/maps/kinds").json}
    assert set(lib) >= {"c-sludge", "c-van", "c-unused"} and len(lib) == 4  # + Docks' own van
    docks_van = next(k for k in lib if k not in ("c-sludge", "c-van", "c-unused"))
    assert lib[docks_van]["fg"] == "#ff2a6d" and lib["c-van"]["fg"] == "#00f0ff"
    assert lib["c-sludge"]["image"] == "img1" and lib["c-sludge"]["maps"] == 2

    ga, gb = (dm.get(f"/api/maps/{r['id']}").json["grid"] for r in (a, b))
    assert ga["tiles"] == {"0,0": "c-sludge", "1,0": "water"} and ga["props"] == {"0,0": "c-van", "1,0": "crate"}
    assert ga["kinds"]["c-van"]["fg"] == "#00f0ff"
    assert gb["tiles"] == {"2,2": "c-sludge"} and gb["props"] == {"3,3": docks_van, "1,1": docks_van}
    assert gb["kinds"][docks_van]["fg"] == "#ff2a6d"
    assert "kinds" not in store.resources.get(c["id"])["grid"]
    assert store.resources.get(plain["id"])["grid"] == {k: v for k, v in plain["grid"].items() if k != "kinds"}

    # running it again changes nothing
    before = (store.resources.all(), store.map_kinds.all())
    assert migrate_map_kinds(store) == [] and (store.resources.all(), store.map_kinds.all()) == before


def test_startup_migrates_old_maps_after_a_backup(tmp_path):
    from rpgpunk import create_app, get_store
    from rpgpunk.store import Store

    db = tmp_path / "db.json"
    s = Store(str(db))
    _old_map(s, "Alley", {"c-sludge": SLUDGE}, tiles={"0,0": "c-sludge"})
    s.close()
    old = db.read_bytes()
    app = create_app({"DATA_DIR": str(tmp_path), "TESTING": True})
    backups = list(tmp_path.glob("db.pre-shared-tile-types-*.json"))
    assert len(backups) == 1 and backups[0].read_bytes() == old
    with app.app_context():
        st = get_store()
        assert [k["id"] for k in st.map_kinds.all()] == ["c-sludge"]
        assert st.resources.all()[0]["grid"]["tiles"] == {"0,0": "c-sludge"}
        st.close()
    create_app({"DATA_DIR": str(tmp_path), "TESTING": True})  # nothing left to do: no second backup
    assert len(list(tmp_path.glob("db.pre-shared-tile-types-*.json"))) == 1
