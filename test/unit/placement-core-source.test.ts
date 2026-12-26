import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";

interface Tile {
  x: number;
  y: number;
}

const range = (a: Tile, b: Tile): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

let rooms = 0;

function placeRoom(opts: {
  spawn: Tile;
  ctrl: Tile;
  sources: Array<Tile & { room?: string }>;
  walls?: Tile[];
  swamps?: Tile[];
  terrainFn?: (x: number, y: number) => number;
  occupied?: Tile[];
  builtStorage?: Tile;
  builtLink?: Tile;
}): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  const roomName = `PS${rooms++}N1`;
  const wallSet = new Set((opts.walls ?? []).map(t => t.x * 50 + t.y));
  const swampSet = new Set((opts.swamps ?? []).map(t => t.x * 50 + t.y));
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: {
      getRoomTerrain: () => ({
        get: opts.terrainFn ?? ((x: number, y: number) => (wallSet.has(x * 50 + y) ? 1 : swampSet.has(x * 50 + y) ? 2 : 0))
      })
    }
  };
  const taken = [
    ...(opts.occupied ?? []),
    ...[opts.builtStorage, opts.builtLink].filter((t): t is Tile => Boolean(t))
  ];
  try {
    return computeRoomPlacement({
      roomName,
      spawnNode: {
        id: "spawn",
        x: opts.spawn.x,
        y: opts.spawn.y,
        room: roomName,
        stores: opts.builtStorage ? [{ structureType: "storage", pos: opts.builtStorage }] : [],
        link: opts.builtLink ? { pos: opts.builtLink } : undefined
      },
      controllerNode: { id: "ctrl", x: opts.ctrl.x, y: opts.ctrl.y, room: roomName },
      sourceNodes: opts.sources.map((s, i) => ({
        id: `s${i}`,
        x: s.x,
        y: s.y,
        room: s.room ?? roomName
      })),
      occupiedPositions: new Set(taken.map(t => t.x * 50 + t.y)),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

describe("placement core and fallback bank avoid source range-1 rings", () => {
  it("W21N9@(11,6) fallback 6b does not place storage adjacent to near source (8,4)", () => {
    const fixture = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../fixtures/real-rooms/shard3-W21N9.json"), "utf8")
    );
    const sources = fixture.objects.filter((o: any) => o.type === "source").map((o: any) => ({ x: o.x, y: o.y }));
    const ctrl = fixture.objects.find((o: any) => o.type === "controller");
    const spawn = { x: 11, y: 6 };
    const p = placeRoom({
      spawn,
      ctrl: { x: ctrl.x, y: ctrl.y },
      sources,
      terrainFn: (x: number, y: number) => {
        const c = fixture.terrain[y]?.[x];
        return c === "#" ? 1 : c === "~" ? 2 : 0;
      }
    });
    assert.isNull(p.tellerPost);
    assert.isOk(p.storage);
    assert.equal(range(p.storage!, spawn), 2);
    for (const s of sources) {
      assert.isAbove(range(p.storage!, s), 1, `storage (${p.storage!.x},${p.storage!.y}) adjacent to source (${s.x},${s.y})`);
    }
  });

  it("planCore skips a source-adjacent bank tile even when it is closest to the controller", () => {
    const spawn = { x: 25, y: 25 };
    const src = { x: 25, y: 22 };
    const p = placeRoom({ spawn, ctrl: { x: 25, y: 8 }, sources: [src] });
    assert.isOk(p.tellerPost);
    assert.isOk(p.storage);
    assert.equal(range(p.storage!, spawn), 2);
    assert.isAbove(range(p.storage!, src), 1);
  });

  it("falls back from planCore to 6b when every core bank tile is source-adjacent but a diagonal range-2 tile is free", () => {
    const spawn = { x: 25, y: 25 };
    const sources = [
      { x: 25, y: 22 },
      { x: 25, y: 28 },
      { x: 22, y: 25 },
      { x: 28, y: 25 }
    ];
    const p = placeRoom({ spawn, ctrl: { x: 25, y: 8 }, sources });
    assert.isNull(p.tellerPost);
    assert.isOk(p.storage);
    assert.equal(range(p.storage!, spawn), 2);
    for (const s of sources) {
      assert.isAbove(range(p.storage!, s), 1);
    }
  });

  it("falls back gracefully in 6b when every buildable range-2 tile is adjacent to a home source", () => {
    const spawn = { x: 25, y: 25 };
    const walls: Tile[] = [];
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== 2) continue;
        if (dx === -2 && dy === -1) continue;
        if (dx === -2 && dy === 0) continue;
        walls.push({ x: spawn.x + dx, y: spawn.y + dy });
      }
    }
    const p = placeRoom({
      spawn,
      ctrl: { x: 25, y: 8 },
      sources: [{ x: 22, y: 25 }],
      walls
    });
    assert.isOk(p.storage);
    assert.equal(range(p.storage!, spawn), 2);
  });

  it("preserves an already-built storage even when it sits adjacent to a home source", () => {
    const spawn = { x: 25, y: 25 };
    const builtStorage = { x: 25, y: 23 };
    const p = placeRoom({
      spawn,
      ctrl: { x: 25, y: 8 },
      sources: [{ x: 25, y: 22 }],
      builtStorage
    });
    assert.isOk(p.storage);
    assert.deepEqual([p.storage!.x, p.storage!.y], [builtStorage.x, builtStorage.y]);
  });

  it("does not treat a remote source with matching coordinates as a home source obstacle", () => {
    const spawn = { x: 25, y: 25 };
    const p = placeRoom({
      spawn,
      ctrl: { x: 25, y: 8 },
      sources: [{ x: 25, y: 22, room: "REMOTE1" }]
    });
    assert.isOk(p.tellerPost);
    assert.isOk(p.storage);
    assert.deepEqual([p.storage!.x, p.storage!.y], [25, 23]);
  });
});
