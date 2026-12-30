import { assert } from "chai";
import { exitEdgeOf, moveToward, raidersIn, roomRaided } from "../../src/ops/defs/move";
import { limitRooms } from "../../src/ops/paths";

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

interface MoveRecord {
  kind: "move" | "moveTo";
  dir?: DirectionConstant;
  target?: FakeRoomPosition;
  opts?: MoveToOpts;
}

function withEnv(
  game: Record<string, unknown>,
  memory: Record<string, unknown>,
  fn: () => void
): void {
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
    limitRooms([], {}, []);
  }
}

function makeRoom(
  name: string,
  exitsByDir: Partial<Record<ExitConstant, FakeRoomPosition[]>>,
  hostiles: Creep[] = []
): { room: Room; exitCalls: Map<ExitConstant, number>; hostileCalls: () => number; setExits: (dir: ExitConstant, list: FakeRoomPosition[]) => void; setHostiles: (list: Creep[]) => void } {
  const exitCalls = new Map<ExitConstant, number>();
  let hostileCount = 0;
  let curHostiles = hostiles;
  const room = {
    name,
    find(type: FindConstant): unknown[] {
      if (type === FIND_HOSTILE_CREEPS) {
        hostileCount++;
        return curHostiles;
      }
      if (type === FIND_MY_SPAWNS) return [];
      const dir = type as ExitConstant;
      exitCalls.set(dir, (exitCalls.get(dir) ?? 0) + 1);
      return exitsByDir[dir] ?? [];
    }
  } as unknown as Room;
  return {
    room,
    exitCalls,
    hostileCalls: () => hostileCount,
    setExits: (dir: ExitConstant, list: FakeRoomPosition[]) => {
      exitsByDir[dir] = list;
    },
    setHostiles: (list: Creep[]) => {
      curHostiles = list;
    }
  };
}

function makeCreep(
  room: Room,
  x: number,
  y: number,
  opts?: { job?: string; opRoom?: string; moveToResult?: (pos: FakeRoomPosition) => ScreepsReturnCode }
): { creep: Creep; calls: MoveRecord[] } {
  const calls: MoveRecord[] = [];
  const creep = {
    name: `c_${room.name}_${x}_${y}`,
    pos: new FakeRoomPosition(x, y, room.name),
    room,
    memory: {
      ...(opts?.job ? { job: opts.job } : {}),
      ...(opts?.opRoom ? { opRoom: opts.opRoom } : {})
    },
    move(dir: DirectionConstant): ScreepsReturnCode {
      calls.push({ kind: "move", dir });
      return OK;
    },
    moveTo(target: FakeRoomPosition, moveOpts?: MoveToOpts): ScreepsReturnCode {
      calls.push({ kind: "moveTo", target, opts: moveOpts });
      return opts?.moveToResult ? opts.moveToResult(target) : OK;
    }
  } as unknown as Creep;
  return { creep, calls };
}

function makeHostile(owner: string, parts: Partial<Record<BodyPartConstant, number>>): Creep {
  return {
    owner: { username: owner },
    getActiveBodyparts: (p: BodyPartConstant) => parts[p] ?? 0
  } as unknown as Creep;
}

describe("opt-move-haul-cpu", () => {
  it("caches room.find(exitDir) per tick via WeakMap and invalidates when Game.time advances", () => {
    const r1 = makeRoom("W41N41", {
      [FIND_EXIT_RIGHT]: [new FakeRoomPosition(49, 10, "W41N41"), new FakeRoomPosition(49, 30, "W41N41")]
    });
    const r2 = makeRoom("W41N41", {
      [FIND_EXIT_RIGHT]: [new FakeRoomPosition(49, 40, "W41N41")]
    });
    const game: Record<string, unknown> = {
      time: 500001,
      rooms: { W41N41: r1.room },
      map: {
        findRoute: () => [{ exit: FIND_EXIT_RIGHT, room: "W40N41" }],
        describeExits: () => ({ [FIND_EXIT_RIGHT]: "W40N41" })
      }
    };
    withEnv(game, { opsRooms: {} }, () => {
      const c1 = makeCreep(r1.room, 40, 11);
      const c2 = makeCreep(r1.room, 40, 29);
      moveToward(c1.creep, { x: 10, y: 20, room: "W40N41" }, 1);
      moveToward(c2.creep, { x: 10, y: 20, room: "W40N41" }, 1);
      assert.strictEqual(r1.exitCalls.get(FIND_EXIT_RIGHT), 1);
      assert.strictEqual(c1.calls[0].target?.y, 10);
      assert.strictEqual(c2.calls[0].target?.y, 30);
      assert.deepEqual(c1.calls[0].opts, { reusePath: 10, maxRooms: 1 });

      const cOther = makeCreep(r2.room, 40, 11);
      moveToward(cOther.creep, { x: 10, y: 20, room: "W40N41" }, 1);
      assert.strictEqual(r2.exitCalls.get(FIND_EXIT_RIGHT), 1);
      assert.strictEqual(cOther.calls[0].target?.y, 40);

      r1.setExits(FIND_EXIT_RIGHT, [new FakeRoomPosition(49, 5, "W41N41")]);
      game.time = 500002;
      const c3 = makeCreep(r1.room, 40, 29);
      moveToward(c3.creep, { x: 10, y: 20, room: "W40N41" }, 1);
      assert.strictEqual(r1.exitCalls.get(FIND_EXIT_RIGHT), 2);
      assert.strictEqual(c3.calls[0].target?.y, 5);
    });
  });

  it("caches empty exit arrays per tick without re-querying room.find", () => {
    const r = makeRoom("W42N42", { [FIND_EXIT_TOP]: [] });
    const game: Record<string, unknown> = {
      time: 500010,
      rooms: { W42N42: r.room },
      map: {
        findRoute: () => [{ exit: FIND_EXIT_TOP, room: "W42N43" }],
        describeExits: () => ({ [FIND_EXIT_TOP]: "W42N43" })
      }
    };
    withEnv(game, { opsRooms: {} }, () => {
      const c1 = makeCreep(r.room, 20, 20);
      const c2 = makeCreep(r.room, 22, 22);
      moveToward(c1.creep, { x: 20, y: 20, room: "W42N43" }, 1);
      moveToward(c2.creep, { x: 20, y: 20, room: "W42N43" }, 1);
      assert.strictEqual(r.exitCalls.get(FIND_EXIT_TOP), 1);
    });
  });

  it("caches liveRaidIn per tick via WeakMap, invalidates on Game.time or opsFoes swap, and filters raiders accurately", () => {
    const r1 = makeRoom("W43N43", {});
    const r2 = makeRoom("W43N43", {}, [makeHostile("Invader", { [ATTACK]: 1 })]);
    const memory: Record<string, unknown> = { opsRooms: {}, opsFoes: {} };
    const game: Record<string, unknown> = {
      time: 500020,
      rooms: { W43N43: r1.room },
      map: { findRoute: () => [], describeExits: () => ({}) }
    };
    withEnv(game, memory, () => {
      assert.isFalse(roomRaided("W43N43"));
      assert.isFalse(roomRaided("W43N43"));
      assert.strictEqual(r1.hostileCalls(), 1);

      game.rooms = { W43N43: r2.room };
      assert.isTrue(roomRaided("W43N43"));
      assert.strictEqual(r2.hostileCalls(), 1);

      game.rooms = { W43N43: r1.room };
      r1.setHostiles([
        makeHostile("Source Keeper", { [ATTACK]: 5 }),
        makeHostile("ally", { [RANGED_ATTACK]: 2 }),
        makeHostile("Invader", { [WORK]: 3 })
      ]);
      game.time = 500021;
      assert.isFalse(roomRaided("W43N43"));
      assert.strictEqual(r1.hostileCalls(), 2);

      memory.opsFoes = { ally: 500021 };
      assert.isTrue(roomRaided("W43N43"));
      assert.strictEqual(r1.hostileCalls(), 3);
      assert.strictEqual(raidersIn("W43N43").length, 1);

      r1.setHostiles([makeHostile("ally", { [HEAL]: 1 })]);
      game.time = 500022;
      assert.isTrue(roomRaided("W43N43"));
      assert.strictEqual(r1.hostileCalls(), 5);

      r1.setHostiles([]);
      game.time = 500023;
      assert.isFalse(roomRaided("W43N43"));
      assert.strictEqual(r1.hostileCalls(), 6);
    });
  });

  it("preserves bestExitCandidate ordering and ERR_NO_PATH fallback for 2 and 3 exit directions", () => {
    const r2 = makeRoom("W44N44", {
      [FIND_EXIT_RIGHT]: [new FakeRoomPosition(49, 25, "W44N44")],
      [FIND_EXIT_TOP]: [new FakeRoomPosition(25, 0, "W44N44")]
    });
    const r3 = makeRoom("W45N45", {
      [FIND_EXIT_TOP]: [new FakeRoomPosition(25, 0, "W45N45")],
      [FIND_EXIT_RIGHT]: [new FakeRoomPosition(49, 25, "W45N45")],
      [FIND_EXIT_BOTTOM]: [new FakeRoomPosition(25, 49, "W45N45")]
    });
    const game2: Record<string, unknown> = {
      time: 500030,
      rooms: { W44N44: r2.room },
      map: {
        findRoute: (from: string, to: string) => {
          if (from === "W44N44" && to === "W43N45") {
            return [
              { exit: FIND_EXIT_TOP, room: "W44N45" },
              { exit: FIND_EXIT_RIGHT, room: "W43N45" }
            ];
          }
          return [];
        },
        describeExits: (from: string) => {
          if (from === "W44N44") return { [FIND_EXIT_TOP]: "W44N45", [FIND_EXIT_RIGHT]: "W43N44" };
          if (from === "W44N45") return { [FIND_EXIT_RIGHT]: "W43N45" };
          if (from === "W43N44") return { [FIND_EXIT_TOP]: "W43N45" };
          return {};
        }
      }
    };
    withEnv(game2, { opsRooms: {} }, () => {
      const c = makeCreep(r2.room, 40, 25, {
        moveToResult: pos => (pos.x === 49 ? ERR_NO_PATH : OK)
      });
      moveToward(c.creep, { x: 25, y: 25, room: "W43N45" }, 1, { reusePath: 7 });
      assert.strictEqual(c.calls.length, 2);
      assert.strictEqual(c.calls[0].target?.x, 49);
      assert.strictEqual(c.calls[1].target?.y, 0);
      assert.deepEqual(c.calls[0].opts, { reusePath: 7, maxRooms: 1 });

      const onEdge = makeCreep(r2.room, 49, 25);
      moveToward(onEdge.creep, { x: 25, y: 25, room: "W43N45" }, 1);
      assert.deepEqual(onEdge.calls, [{ kind: "move", dir: RIGHT }]);
      assert.strictEqual(exitEdgeOf(onEdge.creep.pos)?.dir, RIGHT);
    });

    const game3: Record<string, unknown> = {
      time: 500031,
      rooms: { W45N45: r3.room },
      map: {
        findRoute: (from: string, to: string) => {
          if (from === "W45N45" && to === "W42N45") {
            return [
              { exit: FIND_EXIT_TOP, room: "W45N46" },
              { exit: FIND_EXIT_RIGHT, room: "W44N46" },
              { exit: FIND_EXIT_RIGHT, room: "W43N46" },
              { exit: FIND_EXIT_BOTTOM, room: "W42N45" }
            ];
          }
          if (from === "W44N45" || from === "W45N44") {
            return [
              { exit: FIND_EXIT_RIGHT, room: "X" },
              { exit: FIND_EXIT_RIGHT, room: "Y" },
              { exit: FIND_EXIT_RIGHT, room: "W42N45" }
            ];
          }
          return [];
        },
        describeExits: (from: string) => {
          if (from === "W45N45") {
            return {
              [FIND_EXIT_TOP]: "W45N46",
              [FIND_EXIT_RIGHT]: "W44N45",
              [FIND_EXIT_BOTTOM]: "W45N44"
            };
          }
          return {};
        }
      }
    };
    withEnv(game3, { opsRooms: {} }, () => {
      const c = makeCreep(r3.room, 30, 25, {
        moveToResult: pos => (pos.x === 49 ? ERR_NO_PATH : OK)
      });
      moveToward(c.creep, { x: 25, y: 25, room: "W42N45" }, 1, { reusePath: 4, maxRooms: 3 });
      assert.strictEqual(c.calls.length, 2);
      assert.strictEqual(c.calls[0].target?.x, 49);
      assert.strictEqual(c.calls[1].target?.y, 0);
      assert.deepEqual(c.calls[0].opts, { reusePath: 4, maxRooms: 3 });
    });
  });

  it("breaks exact total-distance ties using shorter remaining distance to target", () => {
    const r = makeRoom("W46N46", {
      [FIND_EXIT_RIGHT]: [new FakeRoomPosition(49, 10, "W46N46"), new FakeRoomPosition(49, 25, "W46N46")]
    });
    const game: Record<string, unknown> = {
      time: 500040,
      rooms: { W46N46: r.room },
      map: {
        findRoute: () => [{ exit: FIND_EXIT_RIGHT, room: "W45N46" }],
        describeExits: () => ({ [FIND_EXIT_RIGHT]: "W45N46" })
      }
    };
    withEnv(game, { opsRooms: {} }, () => {
      const c = makeCreep(r.room, 40, 15);
      moveToward(c.creep, { x: 10, y: 25, room: "W45N46" }, 1);
      assert.strictEqual(c.calls[0].target?.y, 25);
    });
  });
});
