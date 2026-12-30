import { assert } from "chai";
import { readFileSync } from "fs";
import path from "path";
import { moveToward } from "../../src/ops/defs/move";
import { limitRooms } from "../../src/ops/paths";
import { setPerils } from "../../src/ops/perils";

Object.assign(global, require("@screeps/common/lib/constants"));

class FakeRoomPosition {
  x: number;
  y: number;
  roomName: string;
  constructor(x: number, y: number, roomName: string) {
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

function makeCreep(room: Room, x: number, y: number): { creep: Creep; calls: MoveCall[] } {
  const calls: MoveCall[] = [];
  const creep = {
    name: `c_${room.name}_${x}_${y}`,
    pos: new FakeRoomPosition(x, y, room.name),
    room,
    memory: {},
    move(dir: DirectionConstant): ScreepsReturnCode {
      calls.push({ kind: "move", dir });
      return OK;
    },
    moveTo(target: FakeRoomPosition, opts?: MoveToOpts): ScreepsReturnCode {
      calls.push({ kind: "moveTo", target, opts });
      return OK;
    }
  } as unknown as Creep;
  return { creep, calls };
}

function bfsRoom(rows: string[], sx: number, sy: number, tx: number, ty: number): number {
  const dist = new Int16Array(2500).fill(-1);
  if (rows[sy][sx] === "#") return Infinity;
  const q = [sy * 50 + sx];
  dist[sy * 50 + sx] = 0;
  let head = 0;
  while (head < q.length) {
    const idx = q[head++];
    if (idx === ty * 50 + tx) return dist[idx];
    const x = idx % 50;
    const y = (idx / 50) | 0;
    const nd = dist[idx] + 1;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx > 49 || ny < 0 || ny > 49 || rows[ny][nx] === "#") continue;
        const ni = ny * 50 + nx;
        if (dist[ni] === -1) {
          dist[ni] = nd;
          q.push(ni);
        }
      }
    }
  }
  return Infinity;
}

describe("moveToward multi-hop exit selection", () => {
  it("picks the exit into the middle room that avoids an internal wall instead of the first Chebyshev tie", () => {
    const open = openTerrainRows();
    const mid = Array.from({ length: 50 }, (_, y) =>
      Array.from({ length: 50 }, (_, x) => {
        if (x === 0 || x === 49) return y >= 5 && y <= 40 ? "." : "#";
        if (x === 40 && y < 30) return "#";
        if (x === 40 && y > 35) return "#";
        return ".";
      }).join("")
    );
    const fromRows = open.map((row, y) => (y >= 5 && y <= 40 ? "." : "#") + row.slice(1));
    const roomFrom = makeRoom("W2N1", { [FIND_EXIT_LEFT]: openExits(fromRows, FIND_EXIT_LEFT, "W2N1") });
    const graph: Record<string, Record<number, string>> = {
      W2N1: { [FIND_EXIT_LEFT]: "W1N1" },
      W1N1: { [FIND_EXIT_RIGHT]: "W2N1", [FIND_EXIT_LEFT]: "W0N1" },
      W0N1: { [FIND_EXIT_RIGHT]: "W1N1" }
    };
    const game: Record<string, unknown> = {
      time: 800001,
      rooms: { W2N1: roomFrom },
      map: {
        describeExits: (r: string) => graph[r] ?? {},
        findRoute: (from: string, to: string) => {
          if (from === "W2N1" && to === "W0N1") {
            return [
              { exit: FIND_EXIT_LEFT, room: "W1N1" },
              { exit: FIND_EXIT_LEFT, room: "W0N1" }
            ];
          }
          return [];
        },
        getRoomTerrain: (r: string) => makeTerrain(r === "W1N1" ? mid : r === "W2N1" ? fromRows : open)
      }
    };
    withEnv(game, { opsRooms: {} }, () => {
      const { creep, calls } = makeCreep(roomFrom, 30, 10);
      moveToward(creep, { x: 25, y: 10, room: "W0N1" }, 1);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].kind, "moveTo");
      const chosenY = calls[0].target!.y;
      assert.strictEqual(calls[0].target!.x, 0);
      assert.isAtLeast(chosenY, 21, `expected exit avoiding W1N1 wall y<30, got y=${chosenY}`);
      assert.isAtMost(chosenY, 35, `expected exit near W1N1 gap y=30..35, got y=${chosenY}`);
    });
  });

  it("picks an optimal W5S25 -> W6S25 -> W7S25 exit on shard0-W6S25 instead of the y=7 dead-end pocket", () => {
    const w6 = JSON.parse(
      readFileSync(path.resolve(__dirname, "../fixtures/real-rooms/shard0-W6S25.json"), "utf8")
    ) as { terrain: string[] };
    const w5 = JSON.parse(
      readFileSync(path.resolve(__dirname, "../fixtures/real-rooms/shard0-W5S25.json"), "utf8")
    ) as { terrain: string[] };
    const w7 = JSON.parse(
      readFileSync(path.resolve(__dirname, "../fixtures/real-rooms/shard0-W7S25.json"), "utf8")
    ) as { terrain: string[] };
    const roomW5 = makeRoom("W5S25", { [FIND_EXIT_LEFT]: openExits(w5.terrain, FIND_EXIT_LEFT, "W5S25") });
    const roomW7 = makeRoom("W7S25", { [FIND_EXIT_RIGHT]: openExits(w7.terrain, FIND_EXIT_RIGHT, "W7S25") });
    const graph: Record<string, Record<number, string>> = {
      W5S25: { [FIND_EXIT_LEFT]: "W6S25" },
      W6S25: { [FIND_EXIT_RIGHT]: "W5S25", [FIND_EXIT_LEFT]: "W7S25" },
      W7S25: { [FIND_EXIT_RIGHT]: "W6S25" }
    };
    const terrains: Record<string, string[]> = { W5S25: w5.terrain, W6S25: w6.terrain, W7S25: w7.terrain };
    const game: Record<string, unknown> = {
      time: 800010,
      rooms: { W5S25: roomW5, W7S25: roomW7 },
      map: {
        describeExits: (r: string) => graph[r] ?? {},
        findRoute: (from: string, to: string) => {
          if (from === "W5S25" && to === "W7S25") {
            return [
              { exit: FIND_EXIT_LEFT, room: "W6S25" },
              { exit: FIND_EXIT_LEFT, room: "W7S25" }
            ];
          }
          if (from === "W7S25" && to === "W5S25") {
            return [
              { exit: FIND_EXIT_RIGHT, room: "W6S25" },
              { exit: FIND_EXIT_RIGHT, room: "W5S25" }
            ];
          }
          return [];
        },
        getRoomTerrain: (r: string) => makeTerrain(terrains[r] ?? openTerrainRows())
      }
    };
    withEnv(game, { opsRooms: {} }, () => {
      const c4b = makeCreep(roomW5, 38, 14);
      moveToward(c4b.creep, { x: 25, y: 10, room: "W7S25" }, 2);
      const y4b = c4b.calls[0].target!.y;
      const dist4b = bfsRoom(w6.terrain, 49, y4b, 0, 12);
      assert.isAtMost(dist4b, 55, `004b chose W5->W6 y=${y4b}, W6S25 crossing=${dist4b} (y=7 costs 75)`);

      const c4a = makeCreep(roomW5, 14, 11);
      moveToward(c4a.creep, { x: 25, y: 10, room: "W7S25" }, 2);
      const y4a = c4a.calls[0].target!.y;
      const dist4a = bfsRoom(w6.terrain, 49, y4a, 0, 12);
      assert.isAtMost(dist4a, 58, `004a chose W5->W6 y=${y4a}, W6S25 crossing=${dist4a} (y=7 costs 75)`);

      const cEmpty = makeCreep(roomW7, 25, 23);
      moveToward(cEmpty.creep, { x: 38, y: 14, room: "W5S25" }, 2);
      const yEmpty = cEmpty.calls[0].target!.y;
      const distEmpty = bfsRoom(w6.terrain, 0, yEmpty, 49, 29);
      assert.isAtMost(distEmpty, 51, `empty return chose W7->W6 y=${yEmpty}, W6S25 crossing=${distEmpty} (y=12 costs 53)`);
    });
  });

  it("falls back cleanly to Chebyshev exit selection when getRoomTerrain is unavailable or throws", () => {
    const open = openTerrainRows();
    const roomFrom = makeRoom("W12N1", {
      [FIND_EXIT_LEFT]: [new FakeRoomPosition(0, 10, "W12N1"), new FakeRoomPosition(0, 30, "W12N1")]
    });
    const graph: Record<string, Record<number, string>> = {
      W12N1: { [FIND_EXIT_LEFT]: "W11N1" },
      W11N1: { [FIND_EXIT_RIGHT]: "W12N1", [FIND_EXIT_LEFT]: "W10N1" },
      W10N1: { [FIND_EXIT_RIGHT]: "W11N1" }
    };
    const game: Record<string, unknown> = {
      time: 800020,
      rooms: { W12N1: roomFrom },
      map: {
        describeExits: (r: string) => graph[r] ?? {},
        findRoute: () => [
          { exit: FIND_EXIT_LEFT, room: "W11N1" },
          { exit: FIND_EXIT_LEFT, room: "W10N1" }
        ],
        getRoomTerrain: () => {
          throw new Error("no terrain");
        }
      }
    };
    withEnv(game, { opsRooms: {} }, () => {
      const { creep, calls } = makeCreep(roomFrom, 5, 29);
      moveToward(creep, { x: 25, y: 29, room: "W10N1" }, 1);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].target!.y, 30);
    });
    assert.ok(open.length === 50);
  });
});
