/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { runHunting } from "../../src/ops/defs/hunt";
import type { Den } from "../../src/ops/types";

const C = require("@screeps/common/lib/constants");

const ROOM = "W0N1";

class FakeCostMatrix {
  private readonly data = new Uint8Array(2500);
  public set(x: number, y: number, val: number): void {
    if (x >= 0 && x < 50 && y >= 0 && y < 50) this.data[y * 50 + x] = Math.max(0, Math.min(255, val));
  }
  public get(x: number, y: number): number {
    return x >= 0 && x < 50 && y >= 0 && y < 50 ? this.data[y * 50 + x] : 255;
  }
}

class FakeRoomPosition {
  public constructor(public x: number, public y: number, public roomName: string) {}
  public getDirectionTo(other: { x: number; y: number }): number {
    const dx = Math.sign(other.x - this.x);
    const dy = Math.sign(other.y - this.y);
    const table: Record<string, number> = {
      "0,-1": 1,
      "1,-1": 2,
      "1,0": 3,
      "1,1": 4,
      "0,1": 5,
      "-1,1": 6,
      "-1,0": 7,
      "-1,-1": 8
    };
    return table[`${dx},${dy}`] ?? 0;
  }
  public findClosestByPath<T>(list: T[]): T | null {
    return list[0] ?? null;
  }
  public findClosestByRange<T>(list: T[]): T | null {
    return list[0] ?? null;
  }
}

describe("W6S25-4LAIR-MARKET: wounded hunter walks toward distant next keeper while healing", () => {
  const saved: Record<string, unknown> = {};
  let capturedGoalRange = -1;

  beforeEach(() => {
    const g = global as Record<string, unknown>;
    for (const k of [...Object.keys(C), "Game", "Memory", "PathFinder", "RoomPosition"]) saved[k] = g[k];
    for (const k of Object.keys(C)) g[k] = C[k];
    capturedGoalRange = -1;
    g.Memory = {};
    g.RoomPosition = FakeRoomPosition;
    g.Game = {
      time: 1210,
      cpu: { getUsed: () => 0 },
      rooms: { [ROOM]: { name: ROOM, find: () => [] } },
      map: {
        getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) })
      }
    };
    g.PathFinder = {
      CostMatrix: FakeCostMatrix,
      search: (origin: FakeRoomPosition, goal: { pos: FakeRoomPosition; range: number }, opts: any) => {
        capturedGoalRange = goal.range;
        const costs: FakeCostMatrix = opts?.roomCallback?.(origin.roomName) ?? new FakeCostMatrix();
        const cheb = Math.max(Math.abs(origin.x - goal.pos.x), Math.abs(origin.y - goal.pos.y));
        if (cheb > goal.range) {
          const step = new FakeRoomPosition(
            origin.x + Math.sign(goal.pos.x - origin.x),
            origin.y + Math.sign(goal.pos.y - origin.y),
            origin.roomName
          );
          let blocked = false;
          for (let x = goal.pos.x - goal.range; x <= goal.pos.x + goal.range && !blocked; x++) {
            for (let y = goal.pos.y - goal.range; y <= goal.pos.y + goal.range; y++) {
              if (costs.get(x, y) < 255) {
                blocked = false;
                break;
              }
              blocked = true;
            }
          }
          if (!blocked) return { path: [step], incomplete: false };
        }
        return { path: [], incomplete: true };
      }
    };
  });

  afterEach(() => {
    const g = global as Record<string, unknown>;
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  it("uses goalRange=5 (outside avoidRange=4) and heals while advancing toward a distant keeper", () => {
    const moved: number[] = [];
    let healed = 0;
    const lair = { id: "lair43", structureType: "keeperLair", pos: new FakeRoomPosition(36, 5, ROOM), ticksToSpawn: 0 };
    const keeper = {
      id: "k43",
      name: "Keeperlair43",
      pos: new FakeRoomPosition(36, 5, ROOM),
      hits: 5000,
      hitsMax: 5000,
      getActiveBodyparts: () => 17
    };
    const body = [
      ...Array.from({ length: 18 }, () => ({ type: C.ATTACK, hits: 100 })),
      ...Array.from({ length: 7 }, () => ({ type: C.HEAL, hits: 100 })),
      ...Array.from({ length: 25 }, () => ({ type: C.MOVE, hits: 100 }))
    ];
    const creep = {
      id: "h1",
      name: "hunt_1",
      pos: new FakeRoomPosition(10, 20, ROOM),
      room: { name: ROOM, find: () => [] },
      hits: 2522,
      hitsMax: 5000,
      body,
      memory: { arrived: true, lair: "lair43", lairDue: 1200 },
      getActiveBodyparts: (t: string) => (t === C.ATTACK ? 18 : t === C.HEAL ? 7 : t === C.MOVE ? 25 : 0),
      heal: () => {
        healed++;
        return C.OK;
      },
      attack: () => C.ERR_NOT_IN_RANGE,
      move: (d: number) => {
        moved.push(d);
        return C.OK;
      },
      moveTo: () => C.OK
    } as unknown as Creep;

    const den = {
      walk: 35,
      lap: 83,
      hops: [[0]],
      sources: 1,
      lairs: [lair],
      keepers: [keeper]
    } as unknown as Den;

    runHunting(ROOM, den, creep, undefined, 1);
    assert.equal(healed, 1, "wounded hunter must self-heal while moving");
    assert.equal(capturedGoalRange, 5, "distant wounded keeper goal must use range 5 outside avoidRange 4");
    assert.equal(moved.length, 1, "wounded hunter must step toward distant keeper instead of freezing");
  });
});
