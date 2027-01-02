/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { getOpsPlans } from "../../src/ops/ambient";

const GLOBALS: Record<string, any> = {
  ...C,
  TERRAIN_MASK_WALL: 1,
  TERRAIN_MASK_SWAMP: 2,
  LAB_BOOST_MINERAL: 30,
  LAB_BOOST_ENERGY: 20
};

function loadMain(): any {
  const g = globalThis as any;
  const prevCreep = g.Creep;
  const prevPos = g.RoomPosition;
  if (g.Creep === undefined) {
    g.Creep = class MockCreep {
      public move() {
        return C.OK;
      }
      public moveTo() {
        return C.OK;
      }
    };
  }
  if (g.RoomPosition === undefined) {
    g.RoomPosition = class MockPos {
      public constructor(public x: number, public y: number, public roomName: string) {}
      public getRangeTo(t: any): number {
        const p = t.pos ?? t;
        return Math.max(Math.abs(this.x - p.x), Math.abs(this.y - p.y));
      }
      public inRangeTo(t: any, r: number): boolean {
        return this.getRangeTo(t) <= r;
      }
    };
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("../../src/ops/main");
  } finally {
    if (prevCreep === undefined) delete g.Creep;
    else g.Creep = prevCreep;
    if (prevPos === undefined) delete g.RoomPosition;
    else g.RoomPosition = prevPos;
  }
}

function makeRoom(energyCap: number): any {
  const name = "W1N1";
  const pos = (x: number, y: number) => ({
    x,
    y,
    roomName: name,
    getRangeTo(t: any) {
      const p = t.pos ?? t;
      return Math.max(Math.abs(x - p.x), Math.abs(y - p.y));
    },
    inRangeTo(t: any, r: number) {
      return this.getRangeTo(t) <= r;
    }
  });
  const spawn: any = {
    id: "sp1",
    name: "Spawn1",
    structureType: C.STRUCTURE_SPAWN,
    pos: pos(25, 25),
    room: { name },
    my: true,
    owner: { username: "me" },
    spawning: null,
    isActive: () => true,
    store: { energy: 300, getUsedCapacity: () => 300, getFreeCapacity: () => 0, getCapacity: () => 300 },
    spawnCreep: () => C.ERR_BUSY
  };
  const src: any = {
    id: "src1",
    pos: pos(20, 25),
    room: { name },
    energy: 3000,
    energyCapacity: 3000
  };
  const ctrl: any = {
    id: "ctrl1",
    my: true,
    owner: { username: "me" },
    level: 3,
    progress: 0,
    progressTotal: 135000,
    pos: pos(25, 10),
    room: { name }
  };
  const terrain = {
    get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
  };
  const room: any = {
    name,
    controller: ctrl,
    energyAvailable: 300,
    energyCapacityAvailable: energyCap,
    getTerrain: () => terrain,
    find: (type: number) => {
      if (type === C.FIND_SOURCES) return [src];
      if (type === C.FIND_MY_SPAWNS) return [spawn];
      if (type === C.FIND_STRUCTURES || type === C.FIND_MY_STRUCTURES) return [spawn];
      return [];
    },
    lookForAt: () => [],
    lookForAtArea: () => [],
    createConstructionSite: () => C.OK
  };
  spawn.room = room;
  src.room = room;
  ctrl.room = room;
  return room;
}

describe("ops-replan-energycap: replans promptly when room.energyCapacityAvailable changes", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(GLOBALS)) setGlobal(k, v);
    const plans = getOpsPlans();
    for (const k of Object.keys(plans)) delete plans[k];
    setGlobal("RawMemory", { get: () => "{}" });
    setGlobal("Memory", { opsRooms: {}, opsWorld: {}, creeps: {} });
  });

  afterEach(() => {
    const plans = getOpsPlans();
    for (const k of Object.keys(plans)) delete plans[k];
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  it("stamps plan.energyCap, replans before PLAN_INTERVAL on cap change, and ignores matching or undefined cached energyCap", () => {
    const main = loadMain();
    const room = makeRoom(700);
    const terrain = room.getTerrain();
    setGlobal("Game", {
      time: 100,
      cpu: { getUsed: () => 0, limit: 100, bucket: 10000 },
      gcl: { level: 1 },
      shard: { name: "shard0" },
      spawns: { Spawn1: room.find(C.FIND_MY_SPAWNS)[0] },
      flags: {},
      rooms: { W1N1: room },
      creeps: {},
      map: {
        describeExits: () => ({}),
        getWorldSize: () => 20,
        getRoomTerrain: () => terrain,
        getRoomLinearDistance: () => 0
      },
      market: {
        credits: 0,
        orders: {},
        getHistory: () => [],
        getAllOrders: () => [],
        calcTransactionCost: () => 0
      }
    });

    main.loop();
    const first = getOpsPlans().W1N1;
    assert.isOk(first, "initial plan must be cached");
    assert.equal(first.tick, 100);
    assert.equal(first.energyCap, 700, "plan must stamp room.energyCapacityAvailable on replan");

    (globalThis as any).Game.time = 101;
    main.loop();
    assert.equal(getOpsPlans().W1N1.tick, 100, "matching energyCap must not force replan before PLAN_INTERVAL");

    room.energyCapacityAvailable = 750;
    (globalThis as any).Game.time = 102;
    main.loop();
    const updated = getOpsPlans().W1N1;
    assert.equal(updated.tick, 102, "changed energyCap must trigger immediate replan before PLAN_INTERVAL");
    assert.equal(updated.energyCap, 750, "replanned plan must stamp new energyCap");

    delete updated.energyCap;
    room.energyCapacityAvailable = 800;
    (globalThis as any).Game.time = 103;
    main.loop();
    assert.equal(getOpsPlans().W1N1.tick, 102, "undefined cached.energyCap must not spuriously replan");
  });
});
