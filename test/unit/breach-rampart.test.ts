/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runBreach, salvageOf } from "../../src/ops/defs/breach";
import { DISMANTLE_HITS } from "../../src/primitives";
import type { WorldNode } from "../../src/ops/types";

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

function makeNode(): WorldNode {
  return {
    id: "src:W1N1",
    kind: "source",
    room: "W1N1",
    x: 10,
    y: 10
  } as WorldNode;
}

function makeCreep(structuresAtTile: any[], workParts = 2): { creep: Creep; dismantled: any[] } {
  const dismantled: any[] = [];
  const creep: any = {
    id: "breacher_1",
    name: "breacher_1",
    ticksToLive: 1000,
    pos: new FakeRoomPosition(10, 11, "W1N1"),
    memory: {},
    room: {
      name: "W1N1",
      lookForAt: (type: string, x: number, y: number) =>
        type === LOOK_STRUCTURES && x === 11 && y === 11 ? structuresAtTile : []
    },
    getActiveBodyparts: (type: BodyPartConstant) => (type === WORK ? workParts : 0),
    dismantle: (target: any) => {
      dismantled.push(target);
      return OK;
    }
  };
  return { creep: creep as Creep, dismantled };
}

describe("breach hostile ramparts", () => {
  const saved: Record<string, any> = {};
  const keys = ["Game", "Memory", "RoomPosition"];

  beforeEach(() => {
    const g = global as any;
    for (const k of keys) saved[k] = g[k];
    g.Game = { time: 100, cpu: { getUsed: () => 0 } };
    g.Memory = {};
    g.RoomPosition = FakeRoomPosition;
  });

  afterEach(() => {
    const g = global as any;
    for (const k of keys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  it("dismantles a hostile non-public rampart at the breach tile", () => {
    const rampart = {
      id: "r_hostile",
      structureType: STRUCTURE_RAMPART,
      hits: 5000,
      my: false,
      isPublic: false
    };
    const { creep, dismantled } = makeCreep([rampart], 3);
    const report = runBreach(makeNode(), { x: 11, y: 11 }, creep);

    assert.deepEqual(dismantled, [rampart]);
    const expectedHits = 3 * DISMANTLE_HITS;
    assert.deepEqual(report.gave, [
      { good: "damage", at: "src:W1N1", amount: expectedHits },
      { good: "energy", at: "src:W1N1", amount: salvageOf(expectedHits) }
    ]);
  });

  it("dismantles a constructed wall at the breach tile", () => {
    const wall = {
      id: "w_1",
      structureType: STRUCTURE_WALL,
      hits: 50
    };
    const { creep, dismantled } = makeCreep([wall], 2);
    const report = runBreach(makeNode(), { x: 11, y: 11 }, creep);

    assert.deepEqual(dismantled, [wall]);
    assert.deepEqual(report.gave, [
      { good: "damage", at: "src:W1N1", amount: 50 },
      { good: "energy", at: "src:W1N1", amount: salvageOf(50) }
    ]);
  });

  it("does not dismantle our own rampart", () => {
    const rampart = {
      id: "r_mine",
      structureType: STRUCTURE_RAMPART,
      hits: 5000,
      my: true,
      isPublic: false
    };
    const { creep, dismantled } = makeCreep([rampart], 2);
    const report = runBreach(makeNode(), { x: 11, y: 11 }, creep);

    assert.isEmpty(dismantled);
    assert.deepEqual(report.gave, [
      { good: "damage", at: "src:W1N1", amount: 0 },
      { good: "energy", at: "src:W1N1", amount: 0 }
    ]);
  });

  it("does not dismantle a public hostile rampart", () => {
    const rampart = {
      id: "r_public",
      structureType: STRUCTURE_RAMPART,
      hits: 5000,
      my: false,
      isPublic: true
    };
    const { creep, dismantled } = makeCreep([rampart], 2);
    const report = runBreach(makeNode(), { x: 11, y: 11 }, creep);

    assert.isEmpty(dismantled);
    assert.deepEqual(report.gave, [
      { good: "damage", at: "src:W1N1", amount: 0 },
      { good: "energy", at: "src:W1N1", amount: 0 }
    ]);
  });

  it("skips non-target structures on the same tile and dismantles the hostile non-public rampart", () => {
    const road = { id: "road_1", structureType: STRUCTURE_ROAD, hits: 5000 };
    const rampart = {
      id: "r_hostile",
      structureType: STRUCTURE_RAMPART,
      hits: 4000,
      my: false,
      isPublic: false
    };
    const { creep, dismantled } = makeCreep([road, rampart], 2);
    const report = runBreach(makeNode(), { x: 11, y: 11 }, creep);

    assert.deepEqual(dismantled, [rampart]);
    const expectedHits = 2 * DISMANTLE_HITS;
    assert.equal(report.gave[0].amount, expectedHits);
    assert.equal(report.gave[1].amount, salvageOf(expectedHits));
  });
});
