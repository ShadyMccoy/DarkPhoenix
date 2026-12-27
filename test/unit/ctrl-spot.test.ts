import { assert } from "chai";
import { runHauling } from "../../src/ops/ops";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";

interface Tile {
  x: number;
  y: number;
}

const cheb = (a: Tile, b: Tile): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

let rooms = 0;

function placeRoom(opts: {
  spawn: Tile;
  ctrl: Tile;
  sources: Tile[];
  walls?: Tile[];
  swamps?: Tile[];
  occupied?: Tile[];
  builtCtrlContainer?: Tile;
}): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  const roomName = `CS${rooms++}N1`;
  const wallSet = new Set((opts.walls ?? []).map(t => t.x * 50 + t.y));
  const swampSet = new Set((opts.swamps ?? []).map(t => t.x * 50 + t.y));
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (wallSet.has(x * 50 + y) ? 1 : swampSet.has(x * 50 + y) ? 2 : 0)
      })
    }
  };
  const taken = [
    ...(opts.occupied ?? []),
    ...(opts.builtCtrlContainer ? [opts.builtCtrlContainer] : [])
  ];
  try {
    return computeRoomPlacement({
      roomName,
      spawnNode: { id: "spawn", x: opts.spawn.x, y: opts.spawn.y, room: roomName, stores: [] },
      controllerNode: {
        id: "ctrl",
        x: opts.ctrl.x,
        y: opts.ctrl.y,
        room: roomName,
        stores: opts.builtCtrlContainer
          ? [{ structureType: "container", pos: opts.builtCtrlContainer }]
          : []
      },
      sourceNodes: opts.sources.map((s, i) => ({ id: `s${i}`, x: s.x, y: s.y, room: roomName })),
      occupiedPositions: new Set(taken.map(t => t.x * 50 + t.y)),
      containerPositions: new Set(opts.builtCtrlContainer ? [opts.builtCtrlContainer.x * 50 + opts.builtCtrlContainer.y] : [])
    } as any);
  } finally {
    g.Game = saved;
  }
}

function openAdjCtrlSlots(spot: Tile, ctrl: Tile, walls: Tile[] = [], exclude: Tile[] = []): number {
  const wallSet = new Set(walls.map(t => t.x * 50 + t.y));
  const exSet = new Set(exclude.map(t => t.x * 50 + t.y));
  let n = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const x = spot.x + dx;
      const y = spot.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      if (wallSet.has(x * 50 + y) || exSet.has(x * 50 + y)) continue;
      if (cheb({ x, y }, ctrl) <= 3) n++;
    }
  }
  return n;
}

describe("placement controllerContainer maximizes upgrader park slots", () => {
  it("W1N1 3x3 geometry places controllerContainer at r=2 (25,12) with 8 adjacent park slots (8 open after link), not r=3 corner (22,13)", () => {
    const spawn = { x: 25, y: 25 };
    const ctrl = { x: 25, y: 10 };
    const sources = [
      { x: 10, y: 10 },
      { x: 40, y: 10 },
      { x: 10, y: 40 },
      { x: 40, y: 40 }
    ];
    const p = placeRoom({ spawn, ctrl, sources });
    assert.isOk(p.controllerContainer);
    assert.isOk(p.controllerLink);
    const cont = p.controllerContainer!;
    const link = p.controllerLink!;

    assert.equal(cheb(cont, ctrl), 2, `expected r=2, got (${cont.x},${cont.y})`);
    assert.equal(cont.x, 25);
    assert.equal(cont.y, 12);
    assert.equal(openAdjCtrlSlots(cont, ctrl), 8);
    assert.equal(cheb(link, ctrl), 2);
    assert.equal(cheb(link, cont), 2, `controllerLink (${link.x},${link.y}) should leave a 1-tile walkable gap from container (${cont.x},${cont.y})`);
    assert.equal(openAdjCtrlSlots(cont, ctrl, [], [link]), 8);
  });

  it("diagonal open room places controllerContainer at r=2 (12,12) with 8 adjacent park slots instead of r=3 corner (13,13)", () => {
    const spawn = { x: 25, y: 25 };
    const ctrl = { x: 10, y: 10 };
    const p = placeRoom({ spawn, ctrl, sources: [{ x: 40, y: 40 }] });
    assert.isOk(p.controllerContainer);
    assert.isOk(p.controllerLink);
    const cont = p.controllerContainer!;
    const link = p.controllerLink!;

    assert.equal(cheb(cont, ctrl), 2, `expected r=2, got (${cont.x},${cont.y})`);
    assert.equal(cont.x, 12);
    assert.equal(cont.y, 12);
    assert.equal(openAdjCtrlSlots(cont, ctrl), 8);
    assert.equal(cheb(link, ctrl), 2);
    assert.equal(cheb(link, cont), 2);
    assert.equal(openAdjCtrlSlots(cont, ctrl, [], [link]), 8);
  });

  it("cramped r=2 pocket with walls loses to an open tile with far more adjacent ctrl-range-3 park slots", () => {
    const spawn = { x: 25, y: 25 };
    const ctrl = { x: 25, y: 10 };
    const walls: Tile[] = [
      { x: 24, y: 11 },
      { x: 25, y: 11 },
      { x: 26, y: 11 },
      { x: 24, y: 12 },
      { x: 26, y: 12 }
    ];
    const p = placeRoom({ spawn, ctrl, sources: [], walls });
    assert.isOk(p.controllerContainer);
    const cont = p.controllerContainer!;

    assert.notDeepEqual({ x: cont.x, y: cont.y }, { x: 25, y: 12 }, "should avoid walled-in r=2 pocket");
    assert.isAtLeast(
      openAdjCtrlSlots(cont, ctrl, walls),
      6,
      `chosen (${cont.x},${cont.y}) has too few open ctrl-range-3 park slots`
    );
  });

  it("prefers a plain r=2 tile over a swamp r=2 tile with the same park slots and spawn distance", () => {
    const spawn = { x: 25, y: 25 };
    const ctrl = { x: 25, y: 10 };
    const p = placeRoom({ spawn, ctrl, sources: [], swamps: [{ x: 25, y: 12 }] });
    assert.isOk(p.controllerContainer);
    const cont = p.controllerContainer!;

    assert.equal(cheb(cont, ctrl), 2);
    assert.notDeepEqual({ x: cont.x, y: cont.y }, { x: 25, y: 12 }, "should prefer plain tile over swamp");
    assert.equal(openAdjCtrlSlots(cont, ctrl), 8);
  });

  it("preserves an already-built controllerContainer even on an r=3 corner and keeps all its adjacent park slots open", () => {
    const spawn = { x: 25, y: 25 };
    const ctrl = { x: 25, y: 10 };
    const built = { x: 22, y: 13 };
    const p = placeRoom({ spawn, ctrl, sources: [], builtCtrlContainer: built });
    assert.isOk(p.controllerContainer);
    assert.isOk(p.controllerLink);

    assert.equal(p.controllerContainer!.x, built.x);
    assert.equal(p.controllerContainer!.y, built.y);
    assert.equal(cheb(p.controllerLink!, ctrl), 2);
    assert.equal(cheb(p.controllerLink!, built), 2);
    assert.equal(openAdjCtrlSlots(built, ctrl, [], [p.controllerLink!]), 3);
  });
});

describe("dropping at the controller", () => {
  it("passes over a tile where another player's creep stands", () => {
    const g = global as any;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    Object.assign(g, require("@screeps/common/lib/constants"));
    const saved = { Game: g.Game, RoomPosition: g.RoomPosition };
    const link = { x: 25, y: 12 };
    const onTop = { id: "foe", my: false, fatigue: 0, memory: undefined, getActiveBodyparts: () => 1 };
    const room = {
      name: "W0N0",
      lookForAt: (kind: string, x: number, y: number): any[] => {
        if (x !== 25) return [];
        if (kind === "creep") return y === 11 ? [onTop] : [];
        return y === 10 ? [{ structureType: "controller" }] : y === link.y ? [{ structureType: "link" }] : [];
      }
    };
    const pos = {
      x: 24,
      y: 11,
      roomName: "W0N0",
      getRangeTo: (x: any, y?: number) => cheb({ x: 24, y: 11 }, typeof x === "number" ? { x, y: y! } : x.pos ?? x)
    };
    let dropped = 0;
    const hauler: any = {
      id: "h0",
      name: "h0",
      my: true,
      room,
      pos,
      memory: { d: true },
      store: { energy: 200, getFreeCapacity: () => 0, getCapacity: () => 200, getUsedCapacity: () => 200 },
      getActiveBodyparts: () => 4,
      drop: () => ((dropped += 1), 0),
      moveTo: () => 0
    };
    g.Game = {
      time: 1,
      cpu: { getUsed: () => 0 },
      map: { getRoomTerrain: () => ({ get: () => 0 }) }
    };
    g.RoomPosition = function RoomPosition(this: any, x: number, y: number, roomName: string) {
      Object.assign(this, { x, y, roomName });
    };
    try {
      const at = (id: string, kind: string, x: number, y: number, extra = {}): any => ({ id, kind, room: "W0N0", x, y, edges: {}, ...extra });
      const full = { getFreeCapacity: () => 0, energy: 800 };
      runHauling(at("src", "source", 40, 25), at("ctrl", "controller", 25, 10, { link: { pos: link, store: full } }), hauler);
    } finally {
      Object.assign(g, saved);
    }
    assert.equal(dropped, 1);
  });
});
