/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runHauling } from "../../src/ops/ops";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installGlobals() {
  const g = global as any;
  const saved: Record<string, any> = {};
  const keys = [
    "Game",
    "RoomPosition",
    "OK",
    "RESOURCE_ENERGY",
    "STRUCTURE_STORAGE",
    "STRUCTURE_CONTAINER",
    "STRUCTURE_SPAWN",
    "STRUCTURE_EXTENSION",
    "STRUCTURE_LINK",
    "STRUCTURE_TERMINAL",
    "LOOK_CREEPS",
    "LOOK_STRUCTURES",
    "MOVE",
    "WORK",
    "CARRY",
    "CREEP_LIFE_TIME",
    "TERRAIN_MASK_WALL",
    "TERRAIN_MASK_SWAMP"
  ];
  for (const k of keys) saved[k] = g[k];
  for (const k of keys) {
    if (k !== "Game" && k !== "RoomPosition") g[k] = C[k];
  }
  g.RoomPosition = class MockRoomPosition {
    constructor(public x: number, public y: number, public roomName: string) {}
  };
  g.Game = {
    time: 100,
    cpu: { getUsed: () => 0 },
    rooms: {},
    map: { getRoomTerrain: () => ({ get: () => 0 }), findRoute: () => [] }
  };
  return () => {
    for (const k of keys) g[k] = saved[k];
  };
}

function makePos(x: number, y: number, roomName: string) {
  return {
    x,
    y,
    roomName,
    getRangeTo(a: any, b?: number) {
      const tx = typeof a === "number" ? a : a.x;
      const ty = typeof a === "number" ? b! : a.y;
      return Math.max(Math.abs(x - tx), Math.abs(y - ty));
    },
    inRangeTo(a: any, r: number) {
      return this.getRangeTo(a) <= r;
    }
  };
}

function makeHauler(name: string, x: number, y: number, roomName: string, cap = 500) {
  let energy = 0;
  const withdrawn: number[] = [];
  const creep: any = {
    name,
    my: true,
    room: { name: roomName, lookForAt: () => [] },
    pos: makePos(x, y, roomName),
    ticksToLive: 1000,
    fatigue: 0,
    memory: { d: false, job: "haul:spawn:W1N1->bank:W0N0" },
    getActiveBodyparts: (t: string) => (t === "carry" || t === "move" ? cap / 50 : 0),
    store: {
      get energy() {
        return energy;
      },
      getCapacity: () => cap,
      getFreeCapacity: () => cap - energy
    },
    withdraw(target: any, res: string, amount?: number) {
      if (res !== "energy") return C.ERR_INVALID_ARGS;
      const take = Math.min(cap - energy, target.store.energy, amount ?? Infinity);
      target.store.energy -= take;
      energy += take;
      withdrawn.push(take);
      return C.OK;
    },
    pickup() {
      return C.ERR_NOT_FOUND;
    },
    moveTo: () => C.OK,
    transfer: () => C.OK
  };
  return { creep, withdrawn };
}

function makeNodes(storEnergy: number, refillMissing: number, filler = true) {
  const storeObj: any = {
    structureType: "storage",
    pos: makePos(25, 23, "W1N1"),
    store: {
      energy: storEnergy,
      getFreeCapacity: () => 1000000 - storEnergy
    }
  };
  const refills =
    refillMissing > 0
      ? [
          {
            structureType: "extension",
            pos: makePos(20, 20, "W1N1"),
            store: { energy: 0, getFreeCapacity: () => refillMissing }
          }
        ]
      : [];
  const fromNode: any = {
    id: "spawn:W1N1",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    bufferedEnergy: storEnergy,
    filler,
    stores: [storeObj],
    refills,
    piles: []
  };
  const toNode: any = {
    id: "bank:W0N0",
    kind: "bank",
    room: "W0N0",
    x: 18,
    y: 23,
    bufferedEnergy: 0,
    stores: [],
    piles: []
  };
  return { fromNode, toNode, storeObj };
}

describe("HAUL-REFILL-RESERVE: protect donor storage refill reserve from haulers", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals();
  });
  afterEach(() => {
    restore();
  });

  it("caps two 10C10M haulers withdrawing from stor=500 with refillNeed=400 to <= 100e combined", () => {
    const { fromNode, toNode, storeObj } = makeNodes(500, 400, true);
    const h1 = makeHauler("h1", 24, 23, "W1N1", 500);
    const h2 = makeHauler("h2", 26, 23, "W1N1", 500);

    runHauling(fromNode, toNode, h1.creep, 40, 80);
    runHauling(fromNode, toNode, h2.creep, 40, 80);

    const total = [...h1.withdrawn, ...h2.withdrawn].reduce((s, n) => s + n, 0);
    assert.isAtMost(total, 100, `haulers withdrew ${total}e (expected <= 100e)`);
    assert.isAtLeast(storeObj.store.energy, 400, "donor storage must retain >= refillNeed for fillers");
    assert.equal(fromNode.bufferedEnergy, storeObj.store.energy);
  });

  it("caps a single 10C10M hauler at bufferedEnergy - refillNeed instead of full 500e", () => {
    const { fromNode, toNode, storeObj } = makeNodes(550, 400, true);
    const h1 = makeHauler("h1", 24, 23, "W1N1", 500);

    runHauling(fromNode, toNode, h1.creep, 40, 80);

    assert.deepEqual(h1.withdrawn, [150]);
    assert.equal(storeObj.store.energy, 400);
    assert.equal(fromNode.bufferedEnergy, 400);
  });

  it("withdraws nothing when bufferedEnergy equals refillNeed, and full load when refillNeed is 0", () => {
    const exact = makeNodes(400, 400, true);
    const h0 = makeHauler("h0", 24, 23, "W1N1", 500);
    runHauling(exact.fromNode, exact.toNode, h0.creep, 40, 80);
    assert.deepEqual(h0.withdrawn, []);
    assert.equal(exact.storeObj.store.energy, 400);

    const full = makeNodes(500, 0, true);
    const hFull = makeHauler("hf", 24, 23, "W1N1", 500);
    runHauling(full.fromNode, full.toNode, hFull.creep, 40, 80);
    assert.deepEqual(hFull.withdrawn, [500]);
    assert.equal(full.storeObj.store.energy, 0);
  });

  it("BANK-RESERVE: keeps the reserve on top of the refill, and lets a hauler have only what lies above both", () => {
    const { fromNode, toNode, storeObj } = makeNodes(2300, 400, true);
    fromNode.reserve = 1800;
    const h1 = makeHauler("h1", 24, 23, "W1N1", 500);
    const h2 = makeHauler("h2", 26, 23, "W1N1", 500);
    runHauling(fromNode, toNode, h1.creep, 40, 80);
    runHauling(fromNode, toNode, h2.creep, 40, 80);
    assert.deepEqual([...h1.withdrawn, ...h2.withdrawn], [100]);
    assert.equal(storeObj.store.energy, 2200);
  });

  it("BANK-RESERVE: holds with the extensions full", () => {
    const { fromNode, toNode, storeObj } = makeNodes(1500, 0, true);
    fromNode.reserve = 1800;
    const h1 = makeHauler("h1", 24, 23, "W1N1", 500);
    runHauling(fromNode, toNode, h1.creep, 40, 80);
    assert.deepEqual(h1.withdrawn, []);
    assert.equal(storeObj.store.energy, 1500);
  });
});
