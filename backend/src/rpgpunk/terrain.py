"""What the grid maps on the board do to movement and lines of fire (mirrored in frontend/src/map/terrain.ts).

Board cells are the grid maps' cells (a map sits on the board grid at its top-left ``x, y``), so a
map's edge ``"h:c:r"`` / ``"v:c:r"`` is the board edge ``("h"|"v", c + x/CELL, r + y/CELL)``: ``h`` is
the line along the top of a cell, ``v`` the line along its left side.

Edges:

- ``wall``: blocks movement and shots.
- ``door``: closed (the default) blocks both; the DM opens it on the board (``open_doors`` on the
  placed map: its local edge keys), then it blocks neither.
- ``window`` / ``fence``: block movement, shots go through.
- ``cover`` (low cover): blocks movement; a shot across it is at a penalty (``cover_penalty``).

Solid props (``PROPS[id]`` is True: crates, cars, tables, pillars, ...) fill their cell: no walking
through, and a shot passing over one is behind cover. Flat ones (stairs, ladders, bodies, ...) do
nothing. A map's own prop types (``grid["kinds"]``, made in the map maker) say ``solid`` themselves.
Cells off every map are open ground.
"""

from __future__ import annotations

import heapq
import math

CELL = 32
CLEAR, COVER, BLOCKED = 0, 1, 2
SIGHT = {"wall": BLOCKED, "door": BLOCKED, "cover": COVER, "window": CLEAR, "fence": CLEAR, "open_door": CLEAR}
# every built-in prop: does it fill its cell? (mirrored in frontend/src/map/grid.ts PROPS)
PROPS = {
    "crate": True, "car": True, "stall": True, "terminal": True, "barrel": True, "stairs": False,
    "table": True, "counter": True, "couch": True, "bed": True, "chair": False, "pillar": True,
    "dumpster": True, "vending": True, "server": True, "generator": True, "plant": True, "lamp": True,
    "turret": True, "bike": True, "ladder": False, "body": False, "trash": False, "hatch": False,
}
# a map's own prop types are looked up when the board is read: "solid" / "flat" stand for them
SOLID_PROPS = frozenset({k for k, solid in PROPS.items() if solid} | {"solid"})

Cell = tuple[int, int]
Edge = tuple[str, int, int]


def distance(a: Cell, b: Cell, sqrt2: bool = False) -> float:
    """Squares from a to b: a diagonal step is one square, or √2 with ``sqrt2`` (the DM's setting)."""
    dx, dy = abs(a[0] - b[0]), abs(a[1] - b[1])
    if not sqrt2:
        return max(dx, dy)
    return round(max(dx, dy) + (math.sqrt(2) - 1) * min(dx, dy), 2)


def edge_between(a: Cell, b: Cell) -> Edge:
    """The edge between two side-by-side cells."""
    (c, r), (c2, r2) = a, b
    if r2 == r:
        return ("v", max(c, c2), r)
    return ("h", c, max(r, r2))


class Terrain:
    def __init__(self, edges: dict[Edge, str] | None = None, props: dict[Cell, str] | None = None):
        self.edges = edges or {}
        self.props = props or {}

    @classmethod
    def from_board(cls, store, include_hidden: bool = False) -> Terrain:
        """Every grid map on the board, lowest first so a map on top wins where they overlap."""
        edges: dict[Edge, str] = {}
        props: dict[Cell, str] = {}
        els = sorted(store.board_elements.all(), key=lambda e: e.get("z", 0))
        for el in els:
            if el.get("hidden") and not include_hidden:
                continue
            r = store.resources.get(el["resource_id"]) if el.get("resource_id") else None
            grid = r.get("grid") if r and r.get("type") == "gridmap" else None
            if not grid:
                continue
            ox, oy = round(el["x"] / CELL), round(el["y"] / CELL)
            cols, rows = grid.get("cols", 0), grid.get("rows", 0)
            # a map on top hides what's under it
            for k in [k for k in edges if ox <= k[1] <= ox + cols and oy <= k[2] <= oy + rows]:
                del edges[k]
            for k in [k for k in props if ox <= k[0] < ox + cols and oy <= k[1] < oy + rows]:
                del props[k]
            opened = set(el.get("open_doors") or [])
            for key, kind in (grid.get("edges") or {}).items():
                o, c, rr = key.split(":")
                edges[(o, int(c) + ox, int(rr) + oy)] = "open_door" if kind == "door" and key in opened else kind
            kinds = grid.get("kinds") or {}
            for key, kind in (grid.get("props") or {}).items():
                c, rr = key.split(",")
                if kind in kinds:
                    kind = "solid" if kinds[kind].get("solid") else "flat"
                props[(int(c) + ox, int(rr) + oy)] = kind
        return cls(edges, props)

    def _sight(self, a: Cell, b: Cell) -> int:
        return SIGHT.get(self.edges.get(edge_between(a, b)), CLEAR)

    def _passable(self, a: Cell, b: Cell) -> bool:
        return self.edges.get(edge_between(a, b)) in (None, "open_door")

    def can_step(self, a: Cell, b: Cell) -> bool:
        """One move from a to a neighbouring cell b (a diagonal needs one of its two corners clear)."""
        if self.props.get(b) in SOLID_PROPS:
            return False
        if a[0] == b[0] or a[1] == b[1]:
            return self._passable(a, b)
        m1, m2 = (b[0], a[1]), (a[0], b[1])
        return (self._passable(a, m1) and self._passable(m1, b)) or (self._passable(a, m2) and self._passable(m2, b))

    def line_of_fire(self, a: Cell, b: Cell) -> int:
        """CLEAR, COVER or BLOCKED along the straight line between the two cells' centres.

        Through a corner the better of the two ways round counts. Cover right by the shooter (the first
        edge the line crosses) doesn't protect the target: you shoot over your own cover.
        """
        c, r = a
        dx, dy = b[0] - a[0], b[1] - a[1]
        nx, ny = abs(dx), abs(dy)
        sx, sy = (dx > 0) - (dx < 0), (dy > 0) - (dy < 0)
        ix = iy = 0
        worst = CLEAR
        first = True
        while ix < nx or iy < ny:
            d = (1 + 2 * ix) * ny - (1 + 2 * iy) * nx
            if d == 0:  # exactly through a corner
                h, v = (c + sx, r), (c, r + sy)
                nxt = (c + sx, r + sy)
                step = min(max(self._sight((c, r), h), self._sight(h, nxt)), max(self._sight((c, r), v), self._sight(v, nxt)))
                c, r, ix, iy = c + sx, r + sy, ix + 1, iy + 1
            elif d < 0:
                step = self._sight((c, r), (c + sx, r))
                c, ix = c + sx, ix + 1
            else:
                step = self._sight((c, r), (c, r + sy))
                r, iy = r + sy, iy + 1
            if step == BLOCKED:
                return BLOCKED
            if not (first and step == COVER):
                worst = max(worst, step)
            first = False
            if (c, r) != tuple(b) and self.props.get((c, r)) in SOLID_PROPS:
                worst = max(worst, COVER)
        return worst


    def reach(self, start: Cell, budget: float, sqrt2: bool = False) -> set[Cell]:
        """The cells reachable from ``start`` within ``budget`` squares of movement, round what blocks it."""
        start = tuple(start)
        cost = {start: 0.0}
        queue = [(0.0, start)]
        while queue:
            d, cell = heapq.heappop(queue)
            if d > cost.get(cell, math.inf):
                continue
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    if not dx and not dy:
                        continue
                    nxt = (cell[0] + dx, cell[1] + dy)
                    nd = d + (math.sqrt(2) if dx and dy and sqrt2 else 1)
                    if nd > budget + 1e-9 or nd >= cost.get(nxt, math.inf) or not self.can_step(cell, nxt):
                        continue
                    cost[nxt] = nd
                    heapq.heappush(queue, (nd, nxt))
        return set(cost)


def door_cells(key: str, ox: int = 0, oy: int = 0) -> set[Cell]:
    """The six board cells next to a map's door edge ``key`` (three on each side, diagonals included),
    for a map whose top-left cell is (ox, oy): a character who can move into one can open or close it."""
    o, c, r = key.split(":")
    c, r = int(c) + ox, int(r) + oy
    if o == "v":
        return {(cc, r + d) for cc in (c - 1, c) for d in (-1, 0, 1)}
    return {(c + d, rr) for rr in (r - 1, r) for d in (-1, 0, 1)}
