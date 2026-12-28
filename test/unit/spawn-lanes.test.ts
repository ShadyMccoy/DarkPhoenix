/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";

interface Tile {
  x: number;
  y: number;
}

const tileKey = (x: number, y: number): number => x * 50 + y;
const cheb = (a: Tile, b: Tile): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const RING = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0]
];

let rooms = 0;

function placeWithRoads(opts: {
  spawn: Tile;
  ctrl: Tile;
  sources: Tile[];
  roads?: Tile[];
  occupied?: Tile[];
  obstacles?: Tile[];
  containers?: Tile[];
  storage?: Tile;
  spawns?: Tile[];
  terrainFn?: (x: number, y: number) => number;
  omitRoads?: boolean;
}): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  const roomName = `SL${rooms++}N1`;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: {
      getRoomTerrain: () => ({
        get: opts.terrainFn ?? (() => 0)
      })
    }
  };
  try {
    const graph: any = {
      roomName,
      spawnNode: {
        id: "spawn",
        ...opts.spawn,
        room: roomName,
        stores: opts.storage ? [{ structureType: "storage", pos: opts.storage }] : [],
        spawns: (opts.spawns ?? [opts.spawn]).map(pos => ({ pos }))
      },
      controllerNode: { id: "ctrl", ...opts.ctrl, room: roomName, stores: [] },
      sourceNodes: opts.sources.map((s, i) => ({ id: `s${i}`, ...s, room: roomName })),
      occupiedPositions: new Set((opts.occupied ?? []).map(t => tileKey(t.x, t.y))),
      obstaclePositions: new Set((opts.obstacles ?? []).map(t => tileKey(t.x, t.y))),
      containerPositions: new Set((opts.containers ?? []).map(t => tileKey(t.x, t.y))),
      openSites: []
    };
    if (!opts.omitRoads) {
      graph.roadPositions = new Set((opts.roads ?? []).map(t => tileKey(t.x, t.y)));
    }
    return computeRoomPlacement(graph);
  } finally {
    g.Game = saved;
  }
}

function countAdjRoads(spot: Tile, roadSet: Set<number>): number {
  let n = 0;
  for (const [dx, dy] of RING) {
    if (roadSet.has(tileKey(spot.x + dx, spot.y + dy))) n++;
  }
  return n;
}

describe("planSpawns: road lane avoidance", () => {
  it("never places extra spawns directly on existing roadPositions tiles", () => {
    const spawn = { x: 25, y: 25 };
    const ctrl = { x: 25, y: 8 };
    const roads: Tile[] = [];
    for (let x = 20; x <= 30; x++) {
      roads.push({ x, y: 21 });
      roads.push({ x, y: 22 });
    }
    for (let y = 18; y <= 28; y++) {
      roads.push({ x: 23, y });
    }
    const roadSet = new Set(roads.map(r => tileKey(r.x, r.y)));
    const p = placeWithRoads({ spawn, ctrl, sources: [{ x: 40, y: 25 }], roads });
    assert.lengthOf(p.spawns, 2);
    for (const s of p.spawns) {
      assert.isFalse(roadSet.has(tileKey(s.x, s.y)), `spawn placed on road tile (${s.x},${s.y})`);
    }
  });

  it("prefers road-free spawn tiles over tiles beside highway roads without sacrificing bank proximity", () => {
    const spawn = { x: 25, y: 25 };
    const ctrl = { x: 25, y: 8 };
    const roads: Tile[] = [
      { x: 24, y: 22 },
      { x: 23, y: 21 },
      { x: 22, y: 20 },
      { x: 26, y: 22 },
      { x: 27, y: 21 },
      { x: 28, y: 20 }
    ];
    const roadSet = new Set(roads.map(r => tileKey(r.x, r.y)));
    const p = placeWithRoads({ spawn, ctrl, sources: [{ x: 10, y: 10 }, { x: 40, y: 10 }], roads });
    assert.lengthOf(p.spawns, 2);
    assert.equal(countAdjRoads(p.spawns[0], roadSet), 0, `Spawn2 (${p.spawns[0].x},${p.spawns[0].y}) touched a road`);
    assert.isAtMost(cheb(p.spawns[0], p.storage!), 3);
  });

  it("moves W1N1 Spawn2 off the congested NW trunk beside (24,22)-(23,21) in 3x3v2-rcl7", () => {
    const fixture = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../fixtures/remodel/3x3v2-rcl7.json"), "utf8")
    );
    const terrainStr: string = fixture.terrainStrings.W1N1;
    const objs: any[] = Object.values(fixture.roomObjects).filter((o: any) => o && o.room === "W1N1");
    const spawn = objs.find(o => o.type === "spawn");
    const ctrl = objs.find(o => o.type === "controller");
    const sources = objs.filter(o => o.type === "source");
    const roads = objs.filter(o => o.type === "road");
    const conts = objs.filter(o => o.type === "container");
    const storage = objs.find(o => o.type === "storage");
    const roadSet = new Set<number>(roads.map(r => tileKey(r.x, r.y)));
    const occupied = objs.filter(o => o.type !== "creep" && o.type !== "energy").map(o => ({ x: o.x, y: o.y }));
    const obstacles = objs
      .filter(o => !["creep", "energy", "road", "container"].includes(o.type))
      .map(o => ({ x: o.x, y: o.y }));

    const p = placeWithRoads({
      spawn: { x: spawn.x, y: spawn.y },
      ctrl: { x: ctrl.x, y: ctrl.y },
      sources: [...sources.map(s => ({ x: s.x, y: s.y }))],
      roads: roads.map(r => ({ x: r.x, y: r.y })),
      occupied: [...occupied, ...sources.map(s => ({ x: s.x, y: s.y }))],
      obstacles,
      containers: conts.map(c => ({ x: c.x, y: c.y })),
      storage: { x: storage.x, y: storage.y },
      terrainFn: (x: number, y: number) => Number(terrainStr[y * 50 + x]) || 0
    });

    assert.lengthOf(p.spawns, 2);
    const sp2 = p.spawns[0];
    assert.isFalse(roadSet.has(tileKey(sp2.x, sp2.y)), `Spawn2 (${sp2.x},${sp2.y}) landed on a road`);
    assert.equal(countAdjRoads(sp2, roadSet), 0, `Spawn2 (${sp2.x},${sp2.y}) should have zero adjacent roads`);
    assert.notDeepEqual({ x: sp2.x, y: sp2.y }, { x: 23, y: 22 });
    assert.isAtMost(cheb(sp2, p.storage!), 3);
  });

  it("handles undefined roadPositions cleanly without throwing", () => {
    const p = placeWithRoads({
      spawn: { x: 25, y: 25 },
      ctrl: { x: 25, y: 8 },
      sources: [{ x: 40, y: 25 }],
      omitRoads: true
    });
    assert.lengthOf(p.spawns, 2);
  });
});
