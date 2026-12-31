/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runSourceMining } from "../../src/ops/defs/mine";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function makePos(x: number, y: number, roomName = "W0N1"): any {
  return {
    x,
    y,
    roomName,
    getRangeTo: (t: any) => Math.max(Math.abs(x - (t.pos ? t.pos.x : t.x)), Math.abs(y - (t.pos ? t.pos.y : t.y))),
    isNearTo: (t: any) => Math.max(Math.abs(x - (t.pos ? t.pos.x : t.x)), Math.abs(y - (t.pos ? t.pos.y : t.y))) <= 1,
    getDirectionTo: (t: any) => {
      const dx = (t.pos ? t.pos.x : t.x) - x;
      const dy = (t.pos ? t.pos.y : t.y) - y;
      if (dx === 0 && dy < 0) return C.TOP;
      if (dx > 0 && dy < 0) return C.TOP_RIGHT;
      if (dx > 0 && dy === 0) return C.RIGHT;
      if (dx > 0 && dy > 0) return C.BOTTOM_RIGHT;
      if (dx === 0 && dy > 0) return C.BOTTOM;
      if (dx < 0 && dy > 0) return C.BOTTOM_LEFT;
      if (dx < 0 && dy === 0) return C.LEFT;
      if (dx < 0 && dy < 0) return C.TOP_LEFT;
      return C.TOP;
    }
  };
}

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

describe("single-seat miner takeover", () => {
  const saved: Record<string, unknown> = {};
  before(() => {
    for (const k of Object.keys(C)) {
      saved[k] = (global as any)[k];
      (global as any)[k] = C[k];
    }
    saved.Game = (global as any).Game;
    saved.RoomPosition = (global as any).RoomPosition;
    (global as any).Game = { time: 900, cpu: { getUsed: () => 0 } };
    (global as any).RoomPosition = FakeRoomPosition;
  });
  after(() => Object.assign(global, saved));

  function makeScenario(strongX: number, strongY: number) {
    const src = { id: "awaySource", energy: 3000, pos: makePos(28, 12) };
    const weakMoves: number[] = [];
    const strongMoves: number[] = [];
    let weakHarvests = 0;
    const strongMoveToCalls: Array<{ target: any; opts: any }> = [];

    const weak: any = {
      id: "weak1",
      name: "breach_199_Spawn1",
      my: true,
      spawning: false,
      fatigue: 0,
      ticksToLive: 900,
      memory: { job: "mine:src:awaySource", arrived: true },
      pos: makePos(28, 11),
      store: { energy: 0, getFreeCapacity: () => 0, getCapacity: () => 0 },
      getActiveBodyparts: (p: string) => (p === C.WORK ? 3 : p === C.MOVE ? 3 : 0),
      move: (dir: number) => {
        weakMoves.push(dir);
        return C.OK;
      },
      moveTo: () => C.OK,
      harvest: () => {
        weakHarvests++;
        return C.OK;
      }
    };

    const strong: any = {
      id: "strong1",
      name: "mine_608_Spawn1",
      my: true,
      spawning: false,
      fatigue: 0,
      ticksToLive: 1200,
      memory: { job: "mine:src:awaySource" },
      pos: makePos(strongX, strongY),
      store: { energy: 0, getFreeCapacity: () => 0, getCapacity: () => 0 },
      getActiveBodyparts: (p: string) => (p === C.WORK ? 5 : p === C.MOVE ? 1 : 0),
      move: (dir: number) => {
        strongMoves.push(dir);
        return C.OK;
      },
      moveTo: (target: any, opts: any) => {
        strongMoveToCalls.push({ target, opts });
        return C.OK;
      },
      harvest: () => C.OK
    };

    const all = [weak, strong];
    const room: any = {
      name: "W0N1",
      lookForAt: (type: string, x: number, y: number) =>
        type === C.LOOK_CREEPS ? all.filter(c => c.pos.x === x && c.pos.y === y) : [],
      lookForAtArea: (type: string, top: number, left: number, bottom: number, right: number) =>
        type === C.LOOK_CREEPS
          ? all
              .filter(c => c.pos.y >= top && c.pos.y <= bottom && c.pos.x >= left && c.pos.x <= right)
              .map(creep => ({ creep, x: creep.pos.x, y: creep.pos.y }))
          : []
    };
    weak.room = room;
    strong.room = room;

    const sourceNode: any = {
      id: "src:awaySource",
      kind: "source",
      room: "W0N1",
      x: 28,
      y: 12,
      source: src,
      stores: [],
      piles: []
    };

    return {
      sourceNode,
      weak,
      strong,
      weakMoves,
      strongMoves,
      getWeakHarvests: () => weakHarvests,
      strongMoveToCalls
    };
  }

  it("stronger 5W miner at range 2 paths to range 1 of the weaker occupant while occupant keeps harvesting", () => {
    const s = makeScenario(26, 10);
    runSourceMining(s.sourceNode, s.weak, [s.weak, s.strong]);
    assert.strictEqual(s.weakMoves.length, 0, "occupant should not yield prematurely before relief is adjacent");
    assert.strictEqual(s.getWeakHarvests(), 1, "occupant keeps harvesting while relief is still at range 2");

    runSourceMining(s.sourceNode, s.strong, [s.weak, s.strong]);
    assert.strictEqual(s.strongMoveToCalls.length, 1);
    assert.strictEqual(s.strongMoveToCalls[0].target, s.weak, "targets weaker occupant instead of blocked source tile");
    assert.strictEqual(s.strongMoveToCalls[0].opts?.range, 1, "uses range 1 so anchored cost 255 does not block path");
  });

  it("occupant and stronger 5W miner swap atomically once the stronger miner reaches range 1 of the sole seat", () => {
    const s = makeScenario(28, 10);
    runSourceMining(s.sourceNode, s.weak, [s.weak, s.strong]);
    runSourceMining(s.sourceNode, s.strong, [s.weak, s.strong]);
    assert.deepEqual(s.weakMoves, [C.TOP], "occupant steps onto relief tile");
    assert.deepEqual(s.strongMoves, [C.BOTTOM], "relief steps onto occupant seat");
    assert.strictEqual(s.getWeakHarvests(), 0, "occupant steps off instead of harvesting");
  });
});
