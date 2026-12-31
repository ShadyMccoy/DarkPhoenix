/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { cachedMoveTo } from "../../src/ops/defs/move";

function makePos(x: number, y: number, roomName: string): RoomPosition {
  return { x, y, roomName } as RoomPosition;
}

function makeCreep(name: string, pos: RoomPosition, memory: Record<string, any> = {}, fatigue = 0) {
  const moves: number[] = [];
  const moveTos: { target: RoomPosition; opts: MoveToOpts }[] = [];
  const creep: any = {
    name,
    pos,
    memory,
    fatigue,
    move: (dir: DirectionConstant) => {
      moves.push(dir);
      return fatigue > 0 ? C.ERR_TIRED : C.OK;
    },
    moveTo: (target: RoomPosition, opts: MoveToOpts) => {
      moveTos.push({ target, opts });
      return C.OK;
    }
  };
  return { creep, moves, moveTos };
}

describe("cachedMoveTo (PERF CACHED-MOVE-STEP)", () => {
  const saved: Record<string, any> = {};

  beforeEach(() => {
    for (const k of ["Game", "Memory", "OK", "ERR_TIRED", "ERR_NO_PATH"]) saved[k] = (global as any)[k];
    (global as any).OK = C.OK;
    (global as any).ERR_TIRED = C.ERR_TIRED;
    (global as any).ERR_NO_PATH = C.ERR_NO_PATH;
    (global as any).Game = { time: 100, creeps: {} };
    (global as any).Memory = {};
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete (global as any)[k];
      else (global as any)[k] = v;
    }
  });

  it("calls creep.move(dir) directly on valid _move cache hits without calling creep.moveTo", () => {
    const dest = makePos(14, 10, "W0N0");
    const mem = {
      _move: {
        dest: { x: 14, y: 10, room: "W0N0" },
        time: 99,
        room: "W0N0",
        path: "11103333"
      }
    };
    const { creep, moves, moveTos } = makeCreep("c1", makePos(11, 10, "W0N0"), mem);
    (global as any).Game.creeps = { c1: creep };

    const rc1 = cachedMoveTo(creep, dest, { reusePath: 10 });
    assert.equal(rc1, C.OK);
    assert.deepEqual(moves, [3]);
    assert.equal(moveTos.length, 0);

    (global as any).Game.time = 101;
    creep.pos = makePos(12, 10, "W0N0");
    const rc2 = cachedMoveTo(creep, dest, { reusePath: 10 });
    assert.equal(rc2, C.OK);
    assert.deepEqual(moves, [3, 3]);
    assert.equal(moveTos.length, 0);
  });

  it("falls back to creep.moveTo on origin, dest, room, reusePath expiry, displacement, or path end", () => {
    const dest = makePos(14, 10, "W0N0");
    const mkMem = (overrides: Record<string, any> = {}) => ({
      _move: {
        dest: { x: 14, y: 10, room: "W0N0" },
        time: 100,
        room: "W0N0",
        path: "111033",
        ...overrides
      }
    });

    const expired = makeCreep("e1", makePos(11, 10, "W0N0"), mkMem({ time: 80 }));
    (global as any).Game.creeps = { e1: expired.creep };
    cachedMoveTo(expired.creep, dest, { reusePath: 10 });
    assert.equal(expired.moves.length, 0);
    assert.equal(expired.moveTos.length, 1);

    const wrongDest = makeCreep("d1", makePos(11, 10, "W0N0"), mkMem({ dest: { x: 20, y: 10, room: "W0N0" } }));
    (global as any).Game.creeps = { d1: wrongDest.creep };
    cachedMoveTo(wrongDest.creep, dest, { reusePath: 10 });
    assert.equal(wrongDest.moveTos.length, 1);

    const wrongRoom = makeCreep("r1", makePos(11, 10, "W1N0"), mkMem());
    (global as any).Game.creeps = { r1: wrongRoom.creep };
    cachedMoveTo(wrongRoom.creep, dest, { reusePath: 10 });
    assert.equal(wrongRoom.moveTos.length, 1);

    const displaced = makeCreep("x1", makePos(30, 30, "W0N0"), mkMem());
    (global as any).Game.creeps = { x1: displaced.creep };
    cachedMoveTo(displaced.creep, dest, { reusePath: 10 });
    assert.equal(displaced.moveTos.length, 1);

    const atEnd = makeCreep("z1", makePos(12, 10, "W0N0"), mkMem());
    (global as any).Game.creeps = { z1: atEnd.creep };
    cachedMoveTo(atEnd.creep, dest, { reusePath: 10 });
    assert.equal(atEnd.moveTos.length, 1);
  });

  it("handles origin retry on fatigue/bump and falls back to moveTo after 2 consecutive unfatigued stall ticks", () => {
    const dest = makePos(14, 10, "W0N0");
    const mem = {
      _move: {
        dest: { x: 14, y: 10, room: "W0N0" },
        time: 100,
        room: "W0N0",
        path: "11103333"
      }
    };
    const { creep, moves, moveTos } = makeCreep("s1", makePos(10, 10, "W0N0"), mem);
    (global as any).Game.creeps = { s1: creep };

    cachedMoveTo(creep, dest, { reusePath: 10 });
    assert.deepEqual(moves, [3]);
    assert.equal(moveTos.length, 0);

    (global as any).Game.time = 101;
    cachedMoveTo(creep, dest, { reusePath: 10 });
    assert.deepEqual(moves, [3, 3]);
    assert.equal(moveTos.length, 0);

    (global as any).Game.time = 102;
    cachedMoveTo(creep, dest, { reusePath: 10 });
    assert.equal(moveTos.length, 1);
  });

  it("falls back to moveTo when visualizePathStyle is set or reusePath is 0", () => {
    const dest = makePos(14, 10, "W0N0");
    const mem = {
      _move: {
        dest: { x: 14, y: 10, room: "W0N0" },
        time: 100,
        room: "W0N0",
        path: "11103333"
      }
    };
    const { creep, moves, moveTos } = makeCreep("v1", makePos(11, 10, "W0N0"), mem);
    (global as any).Game.creeps = { v1: creep };

    cachedMoveTo(creep, dest, { reusePath: 0 });
    cachedMoveTo(creep, dest, { reusePath: 10, visualizePathStyle: {} });
    assert.equal(moves.length, 0);
    assert.equal(moveTos.length, 2);
  });

  it("falls back to moveTo if bumped back to origin after advancing past step 0 (splice parity)", () => {
    const dest = makePos(24, 14, "W1N1");
    const mem = {
      _move: {
        dest: { x: 24, y: 14, room: "W1N1" },
        time: 100,
        room: "W1N1",
        path: "241768823"
      }
    };
    const { creep, moves, moveTos } = makeCreep("b1", makePos(24, 17, "W1N1"), mem);
    (global as any).Game.creeps = { b1: creep };

    cachedMoveTo(creep, dest, { reusePath: 10 });
    assert.deepEqual(moves, [8]);
    assert.equal(moveTos.length, 0);

    (global as any).Game.time = 101;
    creep.pos = makePos(25, 16, "W1N1");
    cachedMoveTo(creep, dest, { reusePath: 10 });
    assert.equal(moveTos.length, 1);
  });
});
