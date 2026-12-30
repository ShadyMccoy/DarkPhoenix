/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runHauling } from "../../src/ops/ops";

function mockStore(energy: number, capacity: number) {
  return {
    energy,
    getFreeCapacity: () => capacity - energy,
    getCapacity: () => capacity
  };
}

function runTick(opts: {
  fromRoom: string;
  toRoom: string;
  toKind?: string;
  carried: number;
  cap: number;
  bankEnergy: number;
  fromRefillNeed?: number;
  toRefills?: any[];
  ttl?: number;
  tripTicks?: number;
  filler?: boolean;
}) {
  const g = global as any;
  const savedGame = g.Game;
  const savedConst = {
    OK: g.OK,
    RESOURCE_ENERGY: g.RESOURCE_ENERGY,
    CREEP_LIFE_TIME: g.CREEP_LIFE_TIME,
    STRUCTURE_STORAGE: g.STRUCTURE_STORAGE,
    FIND_EXIT_LEFT: g.FIND_EXIT_LEFT,
    FIND_EXIT_RIGHT: g.FIND_EXIT_RIGHT,
    FIND_EXIT_TOP: g.FIND_EXIT_TOP,
    FIND_EXIT_BOTTOM: g.FIND_EXIT_BOTTOM,
    WORK: g.WORK,
    CARRY: g.CARRY,
    MOVE: g.MOVE,
    ERR_NO_PATH: g.ERR_NO_PATH,
    RoomPosition: g.RoomPosition
  };
  g.OK = 0;
  g.RESOURCE_ENERGY = "energy";
  g.CREEP_LIFE_TIME = 1500;
  g.STRUCTURE_STORAGE = "storage";
  g.FIND_EXIT_LEFT = 7;
  g.FIND_EXIT_RIGHT = 3;
  g.FIND_EXIT_TOP = 1;
  g.FIND_EXIT_BOTTOM = 5;
  g.WORK = "work";
  g.CARRY = "carry";
  g.MOVE = "move";
  g.ERR_NO_PATH = -2;
  g.RoomPosition = class {
    constructor(public x: number, public y: number, public roomName: string) {}
  };
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {
      [opts.fromRoom]: { name: opts.fromRoom, find: () => [] },
      [opts.toRoom]: { name: opts.toRoom, find: () => [] }
    },
    map: {
      findRoute: () => [],
      getRoomTerrain: () => ({ get: () => 0 })
    }
  };

  const bank = {
    id: "st_from",
    structureType: "storage",
    pos: { x: 25, y: 25, roomName: opts.fromRoom },
    store: mockStore(opts.bankEnergy, 1000000)
  };
  const refills =
    (opts.fromRefillNeed ?? 0) > 0
      ? [
          {
            id: "ext_from",
            structureType: "extension",
            pos: { x: 24, y: 24, roomName: opts.fromRoom },
            store: mockStore(0, opts.fromRefillNeed!)
          }
        ]
      : [];
  const fromNode = {
    id: `spawn:${opts.fromRoom}`,
    kind: "spawn",
    room: opts.fromRoom,
    x: 25,
    y: 25,
    bufferedEnergy: opts.bankEnergy,
    stores: opts.bankEnergy > 0 ? [bank] : [],
    refills,
    piles: [],
    filler: opts.filler ?? true
  };
  const toNode = {
    id: `${opts.toKind ?? "bank"}:${opts.toRoom}`,
    kind: opts.toKind ?? "bank",
    room: opts.toRoom,
    x: 25,
    y: 25,
    bufferedEnergy: 0,
    stores: [],
    refills: opts.toRefills ?? [],
    piles: []
  };
  const memory: Record<string, any> = { d: false, job: `haul:${fromNode.id}->${toNode.id}` };
  const creep = {
    id: "h1",
    name: "h1",
    pos: { x: 25, y: 24, roomName: opts.fromRoom },
    room: { name: opts.fromRoom, find: () => [] },
    memory,
    store: mockStore(opts.carried, opts.cap),
    ticksToLive: opts.ttl ?? 1400,
    getActiveBodyparts: (t: string) => (t === "carry" || t === "move" ? opts.cap / 50 : 0),
    withdraw: () => 0,
    pickup: () => 0,
    transfer: () => 0,
    moveTo: () => 0
  };
  try {
    runHauling(fromNode as any, toNode as any, creep as any, opts.tripTicks ?? 41, (opts.tripTicks ?? 41) * 2);
    return memory;
  } finally {
    g.Game = savedGame;
    Object.assign(g, savedConst);
  }
}

describe("ops cross-room send hauler departure guard", () => {
  it("waits for a full load instead of departing at 60e when donor bank temporarily empties", () => {
    const mem = runTick({
      fromRoom: "W1N0",
      toRoom: "W0N0",
      carried: 60,
      cap: 750,
      bankEnergy: 0
    });
    assert.isFalse(mem.d, "cross-room send hauler departed with 60/750 when bank emptied");
  });

  it("waits for a full load instead of departing at 100e when donor filler reserves the bank", () => {
    const mem = runTick({
      fromRoom: "W1N0",
      toRoom: "W0N0",
      carried: 100,
      cap: 750,
      bankEnergy: 200,
      fromRefillNeed: 400
    });
    assert.isFalse(mem.d, "cross-room send hauler departed with 100/750 during donor refill hold");
  });

  it("still departs early for a cross-room destination with urgent spawn/extension refills", () => {
    const mem = runTick({
      fromRoom: "W1N0",
      toRoom: "W0N0",
      carried: 60,
      cap: 750,
      bankEnergy: 0,
      toRefills: [
        {
          id: "sp_to",
          structureType: "spawn",
          pos: { x: 25, y: 25, roomName: "W0N0" },
          store: mockStore(0, 300)
        }
      ]
    });
    assert.isTrue(mem.d, "cross-room urgent-refill send should still depart early");
  });

  it("still departs early on local spawn->controller bridge hauls when bank empties", () => {
    const mem = runTick({
      fromRoom: "W0N0",
      toRoom: "W0N0",
      toKind: "controller",
      carried: 150,
      cap: 700,
      bankEnergy: 0
    });
    assert.isTrue(mem.d, "local bridge haul should still depart early when bank empties");
  });

  it("does not load at lastTrip when standing beside spawn storage outside range 2 of spawnNode", () => {
    const g = global as any;
    const savedGame = g.Game;
    const savedConst = {
      OK: g.OK,
      RESOURCE_ENERGY: g.RESOURCE_ENERGY,
      CREEP_LIFE_TIME: g.CREEP_LIFE_TIME,
      STRUCTURE_STORAGE: g.STRUCTURE_STORAGE,
      WORK: g.WORK,
      CARRY: g.CARRY,
      MOVE: g.MOVE,
      RoomPosition: g.RoomPosition
    };
    g.OK = 0;
    g.RESOURCE_ENERGY = "energy";
    g.CREEP_LIFE_TIME = 1500;
    g.STRUCTURE_STORAGE = "storage";
    g.WORK = "work";
    g.CARRY = "carry";
    g.MOVE = "move";
    g.RoomPosition = class {
      constructor(public x: number, public y: number, public roomName: string) {}
    };
    g.Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      rooms: { W0N0: { name: "W0N0", find: () => [] } },
      map: { findRoute: () => [], getRoomTerrain: () => ({ get: () => 0 }) }
    };
    let withdrew = 0;
    const storage = {
      id: "st_w0n0",
      structureType: "storage",
      pos: { x: 18, y: 23, roomName: "W0N0" },
      store: mockStore(700, 1000000)
    };
    const fromNode = {
      id: "spawn:W0N0",
      kind: "spawn",
      room: "W0N0",
      x: 16,
      y: 23,
      bufferedEnergy: 700,
      stores: [storage],
      refills: [],
      piles: [],
      filler: true
    };
    const toNode = {
      id: "ctrl:c1",
      kind: "controller",
      room: "W0N0",
      x: 34,
      y: 36,
      bufferedEnergy: 0,
      stores: [],
      refills: [],
      piles: []
    };
    const creep = {
      id: "br1",
      name: "br1",
      pos: { x: 19, y: 24, roomName: "W0N0" },
      room: { name: "W0N0", find: () => [] },
      memory: { d: false, retired: true, job: "roadHaul:spawn:W0N0->ctrl:c1" },
      store: mockStore(0, 700),
      ticksToLive: 14,
      getActiveBodyparts: (t: string) => (t === "carry" ? 14 : t === "move" ? 7 : 0),
      withdraw: () => (withdrew++, 0),
      pickup: () => 0,
      transfer: () => 0,
      moveTo: () => 0
    };
    try {
      runHauling(fromNode as any, toNode as any, creep as any, 23, 46);
    } finally {
      g.Game = savedGame;
      Object.assign(g, savedConst);
    }
    assert.equal(withdrew, 0, "lastTrip hauler withdrew energy it could not deliver from range-3 storage");
  });
});
