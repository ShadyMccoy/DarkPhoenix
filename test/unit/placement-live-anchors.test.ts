import { assert } from "chai";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";

interface Tile {
  x: number;
  y: number;
}

const cheb = (a: Tile, b: Tile): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

let rooms = 0;

function makeGlobals(walls: Tile[] = [], swamps: Tile[] = []) {
  const g = global as any;
  const saved = g.Game;
  const wallSet = new Set(walls.map(t => t.x * 50 + t.y));
  const swampSet = new Set(swamps.map(t => t.x * 50 + t.y));
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (wallSet.has(x * 50 + y) ? 1 : swampSet.has(x * 50 + y) ? 2 : 0)
      })
    }
  };
  return () => {
    g.Game = saved;
  };
}

function makeGraph(
  roomName: string,
  opts: {
    spawn: Tile;
    ctrl: Tile;
    sources?: Tile[];
    occupied?: Tile[];
    builtCtrlLink?: Tile;
    builtCtrlContainer?: Tile;
  }
) {
  const taken = [
    ...(opts.occupied ?? []),
    ...[opts.builtCtrlLink, opts.builtCtrlContainer].filter((t): t is Tile => Boolean(t))
  ];
  return {
    roomName,
    spawnNode: { id: "spawn", x: opts.spawn.x, y: opts.spawn.y, room: roomName, stores: [] },
    controllerNode: {
      id: "ctrl",
      x: opts.ctrl.x,
      y: opts.ctrl.y,
      room: roomName,
      stores: opts.builtCtrlContainer ? [{ structureType: "container", pos: opts.builtCtrlContainer }] : [],
      link: opts.builtCtrlLink ? { pos: opts.builtCtrlLink } : undefined
    },
    sourceNodes: (opts.sources ?? []).map((s, i) => ({ id: `s${i}`, x: s.x, y: s.y, room: roomName })),
    occupiedPositions: new Set(taken.map(t => t.x * 50 + t.y)),
    containerPositions: new Set(opts.builtCtrlContainer ? [opts.builtCtrlContainer.x * 50 + opts.builtCtrlContainer.y] : [])
  } as any;
}

function placeRoom(
  opts: Parameters<typeof makeGraph>[1] & { walls?: Tile[]; swamps?: Tile[]; roomName?: string }
): RoomPlacement {
  const roomName = opts.roomName ?? `LA${rooms++}N1`;
  const restore = makeGlobals(opts.walls, opts.swamps);
  try {
    return computeRoomPlacement(makeGraph(roomName, opts));
  } finally {
    restore();
  }
}

function openAdjCtrlSlots(spot: Tile, ctrl: Tile, exclude: Tile[] = []): number {
  const exSet = new Set(exclude.map(t => t.x * 50 + t.y));
  let n = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const x = spot.x + dx;
      const y = spot.y + dy;
      if (exSet.has(x * 50 + y)) continue;
      if (cheb({ x, y }, ctrl) <= 3) n++;
    }
  }
  return n;
}

describe("placement respects live ctrl.link anchor", () => {
  it("pins pre-built ctrl.link at (25,12) and places controllerContainer off it at cheb 2 with max park slots", () => {
    const spawn = { x: 25, y: 25 };
    const ctrl = { x: 25, y: 10 };
    const builtCtrlLink = { x: 25, y: 12 };
    const p = placeRoom({
      spawn,
      ctrl,
      sources: [{ x: 10, y: 10 }, { x: 40, y: 10 }],
      builtCtrlLink
    });

    assert.isOk(p.controllerLink);
    assert.isOk(p.controllerContainer);
    assert.deepEqual([p.controllerLink!.x, p.controllerLink!.y], [builtCtrlLink.x, builtCtrlLink.y]);
    assert.notDeepEqual([p.controllerContainer!.x, p.controllerContainer!.y], [builtCtrlLink.x, builtCtrlLink.y]);
    assert.equal(cheb(p.controllerContainer!, ctrl), 2);
    assert.equal(cheb(p.controllerContainer!, builtCtrlLink), 2);
    assert.equal(openAdjCtrlSlots(p.controllerContainer!, ctrl, [builtCtrlLink]), 8);
  });

  it("pins pre-built ctrl.link and built controllerContainer together without overlap", () => {
    const builtCtrlLink = { x: 25, y: 12 };
    const builtCtrlContainer = { x: 23, y: 12 };
    const p = placeRoom({
      spawn: { x: 25, y: 25 },
      ctrl: { x: 25, y: 10 },
      sources: [{ x: 40, y: 25 }],
      builtCtrlLink,
      builtCtrlContainer
    });

    assert.deepEqual([p.controllerLink!.x, p.controllerLink!.y], [builtCtrlLink.x, builtCtrlLink.y]);
    assert.deepEqual([p.controllerContainer!.x, p.controllerContainer!.y], [builtCtrlContainer.x, builtCtrlContainer.y]);
  });

  it("gives the cheb===2 adjLink combo bonus over closer cheb===1 or cheb>2 tiles", () => {
    const spawn = { x: 25, y: 25 };
    const ctrl = { x: 25, y: 10 };
    const builtCtrlLink = { x: 25, y: 12 };
    const p = placeRoom({
      spawn,
      ctrl,
      swamps: [{ x: 23, y: 12 }, { x: 27, y: 12 }],
      builtCtrlLink
    });

    assert.isOk(p.controllerContainer);
    assert.equal(cheb(p.controllerContainer!, builtCtrlLink), 2);
    assert.equal(cheb(p.controllerContainer!, ctrl), 2);
    assert.equal(openAdjCtrlSlots(p.controllerContainer!, ctrl, [builtCtrlLink]), 8);
  });

  it("preserves fresh room controllerContainer and controllerLink placement when ctrl.link is absent", () => {
    const p = placeRoom({
      spawn: { x: 25, y: 25 },
      ctrl: { x: 25, y: 10 },
      sources: [{ x: 10, y: 10 }, { x: 40, y: 10 }]
    });

    assert.deepEqual([p.controllerContainer!.x, p.controllerContainer!.y], [25, 12]);
    assert.equal(cheb(p.controllerLink!, { x: 25, y: 10 }), 2);
    assert.equal(cheb(p.controllerLink!, p.controllerContainer!), 2);
  });

  it("invalidates placement cache when ctrl.link appears or moves on the same roomName", () => {
    const roomName = `LACACHE${rooms++}N1`;
    const spawn = { x: 25, y: 25 };
    const ctrl = { x: 25, y: 10 };
    const sources = [{ x: 40, y: 25 }];
    const restore = makeGlobals();
    try {
      const fresh = computeRoomPlacement(makeGraph(roomName, { spawn, ctrl, sources }));
      assert.deepEqual([fresh.controllerContainer!.x, fresh.controllerContainer!.y], [25, 12]);

      const withCtrlLink = computeRoomPlacement(
        makeGraph(roomName, { spawn, ctrl, sources, builtCtrlLink: { x: 25, y: 12 } })
      );
      assert.deepEqual([withCtrlLink.controllerLink!.x, withCtrlLink.controllerLink!.y], [25, 12]);
      assert.notDeepEqual([withCtrlLink.controllerContainer!.x, withCtrlLink.controllerContainer!.y], [25, 12]);
      assert.equal(cheb(withCtrlLink.controllerContainer!, { x: 25, y: 12 }), 2);

      const movedCtrlLink = computeRoomPlacement(
        makeGraph(roomName, { spawn, ctrl, sources, builtCtrlLink: { x: 23, y: 12 } })
      );
      assert.deepEqual([movedCtrlLink.controllerLink!.x, movedCtrlLink.controllerLink!.y], [23, 12]);
      assert.notDeepEqual([movedCtrlLink.controllerContainer!.x, movedCtrlLink.controllerContainer!.y], [23, 12]);
      assert.equal(cheb(movedCtrlLink.controllerContainer!, { x: 23, y: 12 }), 2);
    } finally {
      restore();
    }
  });
});
