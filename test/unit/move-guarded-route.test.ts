import { assert } from "chai";
import { readFileSync } from "fs";
import path from "path";
import { moveToward } from "../../src/ops/defs/move";
import { limitRooms } from "../../src/ops/paths";
import { setPerils } from "../../src/ops/perils";

Object.assign(global, require("@screeps/common/lib/constants"));

class FakeRoomPosition {
  public x: number;
  public y: number;
  public roomName: string;
  public constructor(x: number, y: number, roomName: string) {
    this.x = x;
    this.y = y;
    this.roomName = roomName;
  }
}

interface MoveCall {
  kind: "move" | "moveTo";
  dir?: DirectionConstant;
  target?: FakeRoomPosition;
  opts?: MoveToOpts;
}

type RoomGraph = Record<string, Partial<Record<ExitConstant, string>>>;

function loadFixture(room: string): { terrain: string[]; objects: { type: string; x: number; y: number }[] } {
  return JSON.parse(readFileSync(path.resolve(__dirname, "../fixtures/real-rooms", `shard0-${room}.json`), "utf8"));
}

function makeTerrain(rows: string[]): RoomTerrain {
  return {
    get(x: number, y: number): number {
      if (x < 0 || x > 49 || y < 0 || y > 49) return TERRAIN_MASK_WALL;
      const ch = rows[y]?.[x];
      if (ch === "#") return TERRAIN_MASK_WALL;
      if (ch === "~") return TERRAIN_MASK_SWAMP;
      return 0;
    }
  } as unknown as RoomTerrain;
}

function openTerrainRows(): string[] {
  return Array.from({ length: 50 }, () => ".".repeat(50));
}

function openExits(rows: string[], dir: ExitConstant, roomName: string): FakeRoomPosition[] {
  const out: FakeRoomPosition[] = [];
  for (let i = 0; i < 50; i++) {
    const x = dir === FIND_EXIT_LEFT ? 0 : dir === FIND_EXIT_RIGHT ? 49 : i;
    const y = dir === FIND_EXIT_TOP ? 0 : dir === FIND_EXIT_BOTTOM ? 49 : i;
    if (rows[y][x] !== "#") out.push(new FakeRoomPosition(x, y, roomName));
  }
  return out;
}

function graphFindRoute(graph: RoomGraph) {
  return (
    fromRoom: string,
    toRoom: string,
    opts?: { routeCallback?: (roomName: string, fromRoomName: string) => number }
  ): { exit: ExitConstant; room: string }[] | ScreepsReturnCode => {
    if (fromRoom === toRoom) return [];
    const cb = opts?.routeCallback ?? (() => 1);
    const dist = new Map<string, number>([[fromRoom, 0]]);
    const prev = new Map<string, { room: string; exit: ExitConstant }>();
    const queue: { room: string; cost: number }[] = [{ room: fromRoom, cost: 0 }];
    while (queue.length > 0) {
      queue.sort((a, b) => a.cost - b.cost);
      const cur = queue.shift()!;
      if (cur.cost > (dist.get(cur.room) ?? Infinity)) continue;
      if (cur.room === toRoom) {
        const pathOut: { exit: ExitConstant; room: string }[] = [];
        let node = toRoom;
        while (node !== fromRoom) {
          const step = prev.get(node)!;
          pathOut.unshift({ exit: step.exit, room: node });
          node = step.room;
        }
        return pathOut;
      }
      const exits = graph[cur.room] ?? {};
      for (const [dirKey, next] of Object.entries(exits)) {
        if (!next) continue;
        const stepCost = cb(next, cur.room);
        if (!Number.isFinite(stepCost)) continue;
        const nextCost = cur.cost + stepCost;
        if (nextCost < (dist.get(next) ?? Infinity)) {
          dist.set(next, nextCost);
          prev.set(next, { room: cur.room, exit: Number(dirKey) as ExitConstant });
          queue.push({ room: next, cost: nextCost });
        }
      }
    }
    return ERR_NO_PATH;
  };
}

function withEnv(game: Record<string, unknown>, memory: Record<string, unknown>, fn: () => void): void {
  const g = global as Record<string, unknown>;
  const prevGame = g.Game;
  const prevMemory = g.Memory;
  const prevRoomPos = g.RoomPosition;
  g.Game = game;
  g.Memory = memory;
  g.RoomPosition = FakeRoomPosition;
  try {
    fn();
  } finally {
    if (prevGame === undefined) delete g.Game;
    else g.Game = prevGame;
    if (prevMemory === undefined) delete g.Memory;
    else g.Memory = prevMemory;
    if (prevRoomPos === undefined) delete g.RoomPosition;
    else g.RoomPosition = prevRoomPos;
    setPerils(new Map());
    limitRooms([], {}, []);
  }
}

function makeRoom(name: string, exitsByDir: Partial<Record<ExitConstant, FakeRoomPosition[]>>): Room {
  return {
    name,
    find(type: FindConstant): unknown[] {
      if (type === FIND_HOSTILE_CREEPS || type === FIND_MY_SPAWNS) return [];
      return exitsByDir[type as ExitConstant] ?? [];
    }
  } as unknown as Room;
}

function makeCreep(
  room: Room,
  x: number,
  y: number,
  opts: {
    job?: string;
    moveToResult?: (pos: FakeRoomPosition) => ScreepsReturnCode;
  } = {}
): { creep: Creep; calls: MoveCall[] } {
  const calls: MoveCall[] = [];
  const creep = {
    name: `c_${room.name}_${x}_${y}`,
    pos: new FakeRoomPosition(x, y, room.name),
    room,
    memory: { job: opts.job },
    move(dir: DirectionConstant): ScreepsReturnCode {
      calls.push({ kind: "move", dir });
      return OK;
    },
    moveTo(target: FakeRoomPosition, moveOpts?: MoveToOpts): ScreepsReturnCode {
      calls.push({ kind: "moveTo", target, opts: moveOpts });
      return opts.moveToResult ? opts.moveToResult(target) : OK;
    }
  } as unknown as Creep;
  return { creep, calls };
}

describe("moveToward guarded-room fallback, portal routing, and split-span retry", () => {
  it("routes W8S26 -> W8S25 -> W7S25 -> W6S25 -> W6S24 -> W10S26 using safe gaps instead of raw moveTo", () => {
    const w8s26 = loadFixture("W8S26");
    const w8s25 = loadFixture("W8S25");
    const w7s25 = loadFixture("W7S25");
    const w6s25 = loadFixture("W6S25");
    const open = openTerrainRows();
    const terrains: Record<string, string[]> = {
      W8S26: w8s26.terrain,
      W8S25: w8s25.terrain,
      W7S25: w7s25.terrain,
      W6S25: w6s25.terrain
    };
    const graph: RoomGraph = {
      W8S26: { [FIND_EXIT_TOP]: "W8S25" },
      W8S25: { [FIND_EXIT_BOTTOM]: "W8S26", [FIND_EXIT_RIGHT]: "W7S25" },
      W7S25: { [FIND_EXIT_LEFT]: "W8S25", [FIND_EXIT_RIGHT]: "W6S25", [FIND_EXIT_BOTTOM]: "W7S26" },
      W7S26: { [FIND_EXIT_TOP]: "W7S25", [FIND_EXIT_BOTTOM]: "W7S27" },
      W6S25: { [FIND_EXIT_LEFT]: "W7S25", [FIND_EXIT_TOP]: "W6S24", [FIND_EXIT_BOTTOM]: "W6S26" },
      W6S24: { [FIND_EXIT_BOTTOM]: "W6S25", [FIND_EXIT_LEFT]: "W7S24" },
      W7S24: { [FIND_EXIT_RIGHT]: "W6S24", [FIND_EXIT_LEFT]: "W8S24" },
      W8S24: { [FIND_EXIT_RIGHT]: "W7S24", [FIND_EXIT_LEFT]: "W9S24" },
      W9S24: { [FIND_EXIT_RIGHT]: "W8S24", [FIND_EXIT_LEFT]: "W10S24" },
      W10S24: { [FIND_EXIT_RIGHT]: "W9S24", [FIND_EXIT_BOTTOM]: "W10S25" },
      W10S25: { [FIND_EXIT_TOP]: "W10S24", [FIND_EXIT_BOTTOM]: "W10S26" },
      W10S26: { [FIND_EXIT_TOP]: "W10S25" }
    };
    const roomW8S26 = makeRoom("W8S26", { [FIND_EXIT_TOP]: openExits(w8s26.terrain, FIND_EXIT_TOP, "W8S26") });
    const roomW8S25 = makeRoom("W8S25", { [FIND_EXIT_RIGHT]: openExits(w8s25.terrain, FIND_EXIT_RIGHT, "W8S25") });
    const roomW7S25 = makeRoom("W7S25", { [FIND_EXIT_RIGHT]: openExits(w7s25.terrain, FIND_EXIT_RIGHT, "W7S25") });
    const roomW6S25 = makeRoom("W6S25", { [FIND_EXIT_TOP]: openExits(w6s25.terrain, FIND_EXIT_TOP, "W6S25") });
    const guardSpots = w6s25.objects
      .filter(o => o.type === "keeperLair" || o.type === "source" || o.type === "mineral")
      .map(o => ({ x: o.x, y: o.y }));
    const game: Record<string, unknown> = {
      time: 900001,
      rooms: { W8S26: roomW8S26, W8S25: roomW8S25, W7S25: roomW7S25, W6S25: roomW6S25 },
      map: {
        describeExits: (r: string) => graph[r] ?? {},
        findRoute: graphFindRoute(graph),
        getRoomTerrain: (r: string) => makeTerrain(terrains[r] ?? open)
      }
    };
    withEnv(game, { opsRooms: {} }, () => {
      limitRooms(["W7S27"], { W6S25: guardSpots, W6S26: [{ x: 25, y: 25 }] });

      const c1 = makeCreep(roomW8S26, 20, 20, { job: "scout:W8S26" });
      moveToward(c1.creep, { x: 25, y: 25, room: "W10S26" }, 20);
      assert.strictEqual(c1.calls.length, 1);
      assert.strictEqual(c1.calls[0].kind, "moveTo");
      assert.strictEqual(c1.calls[0].target!.roomName, "W8S26");
      assert.strictEqual(c1.calls[0].target!.y, 0);
      assert.strictEqual(c1.calls[0].opts?.maxRooms, 1);

      const c2 = makeCreep(roomW8S25, 20, 20, { job: "scout:W8S26" });
      moveToward(c2.creep, { x: 25, y: 25, room: "W10S26" }, 20);
      assert.strictEqual(c2.calls.length, 1);
      assert.strictEqual(c2.calls[0].kind, "moveTo");
      assert.strictEqual(c2.calls[0].target!.roomName, "W8S25");
      assert.strictEqual(c2.calls[0].target!.x, 49);
      assert.strictEqual(c2.calls[0].opts?.maxRooms, 1);

      const c3 = makeCreep(roomW7S25, 25, 25, { job: "scout:W8S26" });
      moveToward(c3.creep, { x: 25, y: 25, room: "W10S26" }, 20);
      assert.strictEqual(c3.calls.length, 1);
      assert.strictEqual(c3.calls[0].kind, "moveTo");
      assert.strictEqual(c3.calls[0].target!.roomName, "W7S25");
      assert.strictEqual(c3.calls[0].target!.x, 49);
      assert.strictEqual(c3.calls[0].target!.y, 12);
      assert.strictEqual(c3.calls[0].opts?.maxRooms, 1);

      const c4 = makeCreep(roomW6S25, 10, 10, { job: "scout:W8S26" });
      moveToward(c4.creep, { x: 25, y: 25, room: "W10S26" }, 20);
      assert.strictEqual(c4.calls.length, 1);
      assert.strictEqual(c4.calls[0].kind, "moveTo");
      assert.strictEqual(c4.calls[0].target!.roomName, "W6S25");
      assert.strictEqual(c4.calls[0].target!.y, 0);
      assert.isAtLeast(c4.calls[0].target!.x, 3);
      assert.isAtMost(c4.calls[0].target!.x, 5);
      assert.strictEqual(c4.calls[0].opts?.maxRooms, 1);
    });
  });

  it("still holds off-border via stepOffBorder when wayRaided is true for non-scout/non-guard creeps", () => {
    const open = openTerrainRows();
    const roomFrom = makeRoom("W1N1", {
      [FIND_EXIT_RIGHT]: openExits(open, FIND_EXIT_RIGHT, "W1N1"),
      [FIND_EXIT_TOP]: openExits(open, FIND_EXIT_TOP, "W1N1")
    });
    const graph: RoomGraph = {
      W1N1: { [FIND_EXIT_RIGHT]: "W0N1", [FIND_EXIT_TOP]: "W1N2" },
      W0N1: { [FIND_EXIT_LEFT]: "W1N1", [FIND_EXIT_RIGHT]: "E0N1" },
      W1N2: { [FIND_EXIT_BOTTOM]: "W1N1", [FIND_EXIT_RIGHT]: "W0N2" },
      W0N2: { [FIND_EXIT_LEFT]: "W1N2", [FIND_EXIT_RIGHT]: "E0N2" },
      E0N2: { [FIND_EXIT_LEFT]: "W0N2", [FIND_EXIT_BOTTOM]: "E0N1" },
      E0N1: { [FIND_EXIT_LEFT]: "W0N1", [FIND_EXIT_TOP]: "E0N2" }
    };
    const game: Record<string, unknown> = {
      time: 900010,
      rooms: { W1N1: roomFrom },
      map: {
        describeExits: (r: string) => graph[r] ?? {},
        findRoute: graphFindRoute(graph),
        getRoomTerrain: () => makeTerrain(open)
      }
    };
    withEnv(game, { opsRooms: { W0N1: { raid: { until: 900500 } } } }, () => {
      limitRooms([], { W0N2: [{ x: 25, y: 25 }] });
      const { creep, calls } = makeCreep(roomFrom, 49, 25, { job: "claim:ctrl1" });
      moveToward(creep, { x: 25, y: 25, room: "E0N1" }, 1);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].kind, "moveTo");
      assert.strictEqual(calls[0].target!.roomName, "W1N1");
      assert.strictEqual(calls[0].target!.x, 25);
      assert.strictEqual(calls[0].target!.y, 25);
      assert.strictEqual(calls[0].opts?.range, 20);
      assert.strictEqual(calls[0].opts?.maxRooms, 1);
    });
  });

  it("routes room-by-room toward a portal in a distant room instead of calling raw cross-room moveTo", () => {
    const open = openTerrainRows();
    const roomFrom = makeRoom("W1N1", {
      [FIND_EXIT_RIGHT]: openExits(open, FIND_EXIT_RIGHT, "W1N1")
    });
    const graph: RoomGraph = {
      W1N1: { [FIND_EXIT_RIGHT]: "W0N1" },
      W0N1: { [FIND_EXIT_LEFT]: "W1N1", [FIND_EXIT_RIGHT]: "E0N1" },
      E0N1: { [FIND_EXIT_LEFT]: "W0N1" }
    };
    const game: Record<string, unknown> = {
      time: 900020,
      rooms: { W1N1: roomFrom },
      map: {
        describeExits: (r: string) => graph[r] ?? {},
        findRoute: graphFindRoute(graph),
        getRoomTerrain: () => makeTerrain(open)
      }
    };
    withEnv(game, { opsRooms: {} }, () => {
      limitRooms([], {}, [{ room: "E0N1", x: 10, y: 10, to: { room: "E30N30", x: 10, y: 10 } }]);
      const { creep, calls } = makeCreep(roomFrom, 25, 25, { job: "scout:W1N1" });
      moveToward(creep, { x: 25, y: 25, room: "E30N30" }, 20);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].kind, "moveTo");
      assert.strictEqual(calls[0].target!.roomName, "W1N1");
      assert.strictEqual(calls[0].target!.x, 49);
      assert.strictEqual(calls[0].opts?.maxRooms, 1);
    });
  });

  it("retries the other exit span on the same border when the first span returns ERR_NO_PATH", () => {
    const rows = Array.from({ length: 50 }, (_, y) =>
      Array.from({ length: 50 }, (_, x) => {
        if (y === 0) return (x >= 10 && x <= 14) || (x >= 35 && x <= 39) ? "." : "#";
        return ".";
      }).join("")
    );
    const roomFrom = makeRoom("W1N1", {
      [FIND_EXIT_TOP]: openExits(rows, FIND_EXIT_TOP, "W1N1")
    });
    const graph: RoomGraph = {
      W1N1: { [FIND_EXIT_TOP]: "W1N2" },
      W1N2: { [FIND_EXIT_BOTTOM]: "W1N1" }
    };
    const game: Record<string, unknown> = {
      time: 900030,
      rooms: { W1N1: roomFrom },
      map: {
        describeExits: (r: string) => graph[r] ?? {},
        findRoute: graphFindRoute(graph),
        getRoomTerrain: () => makeTerrain(rows)
      }
    };
    withEnv(game, { opsRooms: {} }, () => {
      const { creep, calls } = makeCreep(roomFrom, 12, 20, {
        job: "scout:W1N1",
        moveToResult: pos => (pos.x <= 14 ? ERR_NO_PATH : OK)
      });
      moveToward(creep, { x: 12, y: 20, room: "W1N2" }, 1);
      assert.strictEqual(calls.length, 2);
      assert.isAtMost(calls[0].target!.x, 14);
      assert.isAtLeast(calls[1].target!.x, 35);
      assert.isAtMost(calls[1].target!.x, 39);
      assert.strictEqual(calls[1].target!.y, 0);
      assert.strictEqual(calls[1].opts?.maxRooms, 1);
    });
  });
});
