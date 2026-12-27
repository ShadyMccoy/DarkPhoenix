import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";

interface Tile {
  x: number;
  y: number;
}

const EXTENSION_SPOTS = 64;
const key = (t: Tile): number => t.x * 50 + t.y;
const cheb = (a: Tile, b: Tile): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

let rooms = 0;

function placeRoom(opts: {
  spawn: Tile;
  ctrl: Tile;
  sources: Array<Tile & { room?: string; posts?: Tile[] }>;
  walls?: Tile[];
  terrainFn?: (x: number, y: number) => number;
}): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  const roomName = `SP${rooms++}N1`;
  const wallSet = new Set((opts.walls ?? []).map(key));
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: {
      getRoomTerrain: () => ({
        get: opts.terrainFn ?? ((x: number, y: number) => (wallSet.has(x * 50 + y) ? 1 : 0))
      })
    }
  };
  try {
    return computeRoomPlacement({
      roomName,
      spawnNode: { id: "spawn", x: opts.spawn.x, y: opts.spawn.y, room: roomName, stores: [] },
      controllerNode: { id: "ctrl", x: opts.ctrl.x, y: opts.ctrl.y, room: roomName },
      sourceNodes: opts.sources.map((s, i) => ({
        id: `s${i}`,
        x: s.x,
        y: s.y,
        room: s.room ?? roomName,
        ...(s.posts !== undefined ? { posts: s.posts } : {})
      })),
      occupiedPositions: new Set<number>(),
      containerPositions: new Set<number>(),
      obstaclePositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

function sacHits(p: RoomPlacement, tiles: Tile[]): string[] {
  const hitSet = new Set(tiles.map(key));
  const hits: string[] = [];
  for (let i = 0; i < p.sacs.length; i++) {
    for (const t of p.sacs[i].path) {
      if (hitSet.has(key(t))) hits.push(`sacs[${i}].path (${t.x},${t.y})`);
    }
    for (const t of p.sacs[i].extensions) {
      if (hitSet.has(key(t))) hits.push(`sacs[${i}].extensions (${t.x},${t.y})`);
    }
  }
  return hits;
}

describe("placement sacs keep off home-source post tiles", () => {
  it("W43N24@(29,22): sac paths and extensions avoid shared spawn+source post tiles (30,21) and (30,22)", () => {
    const fixture = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../fixtures/real-rooms/shard1-W43N24.json"), "utf8")
    );
    const sources = fixture.objects.filter((o: any) => o.type === "source").map((o: any) => ({ x: o.x, y: o.y }));
    const ctrl = fixture.objects.find((o: any) => o.type === "controller");
    const spawn = { x: 29, y: 22 };
    const p = placeRoom({
      spawn,
      ctrl: { x: ctrl.x, y: ctrl.y },
      sources,
      terrainFn: (x: number, y: number) => {
        const c = fixture.terrain[y]?.[x];
        return c === "#" || c === "1" || c === "3" ? 1 : c === "~" || c === "2" ? 2 : 0;
      }
    });
    assert.isAtLeast(p.extensions.length, EXTENSION_SPOTS);
    assert.deepEqual(sacHits(p, [{ x: 30, y: 21 }, { x: 30, y: 22 }]), []);
  });

  it("W43N24@(29,22) with explicit source.posts avoids those tiles even when passed from nodes.ts", () => {
    const fixture = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../fixtures/real-rooms/shard1-W43N24.json"), "utf8")
    );
    const sources = fixture.objects.filter((o: any) => o.type === "source").map((o: any) => ({
      x: o.x,
      y: o.y,
      posts: o.x === 31 && o.y === 21 ? [{ x: 30, y: 21 }, { x: 30, y: 22 }] : []
    }));
    const ctrl = fixture.objects.find((o: any) => o.type === "controller");
    const p = placeRoom({
      spawn: { x: 29, y: 22 },
      ctrl: { x: ctrl.x, y: ctrl.y },
      sources,
      terrainFn: (x: number, y: number) => {
        const c = fixture.terrain[y]?.[x];
        return c === "#" || c === "1" || c === "3" ? 1 : c === "~" || c === "2" ? 2 : 0;
      }
    });
    assert.isAtLeast(p.extensions.length, EXTENSION_SPOTS);
    assert.deepEqual(sacHits(p, [{ x: 30, y: 21 }, { x: 30, y: 22 }]), []);
  });

  it("synthetic room with range-2 source keeps all sac paths and extensions off shared post tiles", () => {
    const spawn = { x: 25, y: 25 };
    const src = { x: 27, y: 24 };
    const p = placeRoom({ spawn, ctrl: { x: 32, y: 23 }, sources: [src] });
    const shared: Tile[] = [
      { x: 26, y: 24 },
      { x: 26, y: 25 }
    ];
    for (const t of shared) {
      assert.equal(cheb(t, spawn), 1);
      assert.equal(cheb(t, src), 1);
    }
    assert.isAtLeast(p.extensions.length, EXTENSION_SPOTS);
    assert.deepEqual(sacHits(p, shared), []);
  });

  it("room with no shared post tiles still produces full extension sacs", () => {
    const p = placeRoom({
      spawn: { x: 25, y: 25 },
      ctrl: { x: 25, y: 10 },
      sources: [{ x: 10, y: 25 }, { x: 40, y: 25 }]
    });
    assert.isAtLeast(p.extensions.length, EXTENSION_SPOTS);
  });

  it("falls back when excluding a post tile chokes the bank off below EXTENSION_SPOTS", () => {
    const spawn = { x: 25, y: 25 };
    const src = { x: 25, y: 23 };
    const walls: Tile[] = [];
    for (let x = 22; x <= 28; x++) {
      if (x !== 25) walls.push({ x, y: 24 });
      walls.push({ x, y: 28 });
    }
    for (let y = 24; y <= 28; y++) {
      walls.push({ x: 22, y });
      walls.push({ x: 28, y });
    }
    const p = placeRoom({
      spawn,
      ctrl: { x: 25, y: 40 },
      sources: [src],
      walls
    });
    assert.isOk(p.storage);
    assert.isAbove(p.storage!.y, 24, "storage must lie inside the sealed pocket");
    assert.isAtLeast(p.extensions.length, EXTENSION_SPOTS);
    assert.isNotEmpty(sacHits(p, [{ x: 25, y: 24 }]), "fallback must route through the only exit post tile");
  });

  it("does not treat a remote source with matching coordinates or posts as a home post obstacle", () => {
    const at = { spawn: { x: 25, y: 25 }, ctrl: { x: 32, y: 23 } };
    const p = placeRoom({
      ...at,
      sources: [{ x: 27, y: 24, room: "REMOTE1", posts: [{ x: 26, y: 24 }, { x: 26, y: 25 }] }]
    });
    assert.isAtLeast(p.extensions.length, EXTENSION_SPOTS);
    assert.deepEqual(p.sacs, placeRoom({ ...at, sources: [] }).sacs);
  });
});
