/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import type { NodeGraph, Op, OpPlan, WorldNode } from "../../src/ops/types";

const GLOBALS: Record<string, any> = {
  ...C,
  TERRAIN_MASK_WALL: 1,
  TERRAIN_MASK_SWAMP: 2,
  LAB_BOOST_MINERAL: 30,
  LAB_BOOST_ENERGY: 20
};

function makeStore(data: Record<string, number>, cap = 100): any {
  const store: Record<string, any> = { ...data };
  store.getUsedCapacity = (r?: string) =>
    r ? store[r] ?? 0 : Object.keys(store).reduce((s, k) => s + (typeof store[k] === "number" ? store[k] : 0), 0);
  store.getFreeCapacity = (r?: string) => Math.max(0, cap - store.getUsedCapacity(r));
  store.getCapacity = () => cap;
  return store;
}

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

function makeCreep(opts: {
  name: string;
  room: string;
  x: number;
  y: number;
  workBoost?: string;
  memory: Record<string, any>;
  onUpgrade?: () => void;
}): any {
  const body = [
    { type: C.WORK, hits: 100, ...(opts.workBoost ? { boost: opts.workBoost } : {}) },
    { type: C.CARRY, hits: 100 },
    { type: C.MOVE, hits: 100 }
  ];
  const pos: any = {
    x: opts.x,
    y: opts.y,
    roomName: opts.room,
    getRangeTo(t: any) {
      const p = t.pos ?? t;
      return Math.max(Math.abs(this.x - p.x), Math.abs(this.y - p.y));
    },
    inRangeTo(t: any, r: number) {
      return this.getRangeTo(t) <= r;
    }
  };
  return {
    id: `id:${opts.name}`,
    name: opts.name,
    my: true,
    spawning: false,
    fatigue: 0,
    hits: 300,
    hitsMax: 300,
    ticksToLive: 1000,
    room: { name: opts.room, lookForAt: () => [] },
    pos,
    body,
    store: makeStore({ energy: 50 }, 50),
    memory: { ...opts.memory },
    getActiveBodyparts: (type: BodyPartConstant) => body.filter(p => p.type === type && p.hits > 0).length,
    upgradeController: () => {
      opts.onUpgrade?.();
      return C.OK;
    },
    move: () => C.OK,
    moveTo: () => C.OK,
    withdraw: () => C.ERR_NOT_FOUND,
    pickup: () => C.ERR_NOT_FOUND,
    signController: () => C.OK
  };
}

function makeHome(localUpgrader: any): any {
  const roomName = "W1N2";
  const ctrlObj: any = {
    id: "ctrlobj:W1N2",
    level: 2,
    my: true,
    pos: { x: 25, y: 10, roomName }
  };
  const spawnNode: WorldNode = {
    id: `spawn:${roomName}`,
    kind: "spawn",
    room: roomName,
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    spawns: [],
    stores: []
  };
  const ctrlNode: WorldNode = {
    id: `ctrl:${roomName}`,
    kind: "controller",
    room: roomName,
    x: 25,
    y: 10,
    spots: 3,
    edges: {},
    bufferedEnergy: 500,
    controller: ctrlObj,
    stores: [],
    piles: []
  };
  const upgradeOp: Op = {
    id: `upgrade:${ctrlNode.id}`,
    kind: "upgrade",
    room: roomName,
    target: 1,
    priority: 50,
    replaceLead: 0,
    inputs: {
      spawnNodeId: spawnNode.id,
      controllerNodeId: ctrlNode.id,
      supply: { good: "energy", at: ctrlNode.id, rate: 5 },
      crew: { good: "crew", at: ctrlNode.id, rate: 1, body: { work: 1, carry: 1, move: 1 }, walk: 15, arrivalTtl: 1470 },
      dist: 15,
      eachCap: 15
    },
    score: { gives: [], takes: [], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0.2 }
  } as any;
  const graph: NodeGraph = {
    tick: 1500,
    roomName,
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode },
    sourceNodes: [],
    relayNodes: [],
    openSites: [],
    raids: {},
    spawnNode,
    controllerNode: ctrlNode,
    rooms: {
      [roomName]: {
        rcl: 2,
        rclProgress: 0,
        rclProgressTotal: 45000,
        energyAvailable: 300,
        energyCapacityAvailable: 550,
        creeps: [localUpgrader]
      }
    }
  } as any;
  const plan: OpPlan = { room: roomName, tick: 1500, ops: [upgradeOp], expectedCpEt: 0 } as any;
  const room = { name: roomName, controller: ctrlObj, energyAvailable: 300, energyCapacityAvailable: 550 };
  return { graph, plan, idle: [], room, placement: null };
}

describe("ops-dark-pool-defer: deferLocalUpgraders requires actual WORK boost", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(GLOBALS)) setGlobal(k, v);
    setGlobal("RawMemory", { get: () => "{}" });
    setGlobal("Memory", { opsRooms: {}, opsWorld: {}, creeps: {} });
  });

  afterEach(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  for (const useExplicitLentArg of [true, false]) {
    const branchLabel = useExplicitLentArg ? "lentCreeps arg" : "Game.creeps fallback";

    it(`does NOT defer local unboosted upgrader for unboosted lent creep (${branchLabel})`, () => {
      const main = loadMain();
      let upgraded = 0;
      const local = makeCreep({
        name: "local_up",
        room: "W1N2",
        x: 25,
        y: 11,
        memory: { job: "upgrade:ctrl:W1N2", opRoom: "W1N2", d: true },
        onUpgrade: () => {
          upgraded++;
        }
      });
      const lent = makeCreep({
        name: "lent_unboosted",
        room: "W1N2",
        x: 24,
        y: 11,
        memory: { job: "lend:W1N2", opRoom: "W1N0", lendFrom: "W1N0", lendTo: "W1N2", lendBoosted: true }
      });
      setGlobal("Game", {
        time: 1500,
        cpu: { getUsed: () => 0 },
        rooms: { W1N2: { name: "W1N2" } },
        creeps: { local_up: local, lent_unboosted: lent }
      });
      const home = makeHome(local);
      if (useExplicitLentArg) main.runHomes([home], [lent]);
      else main.runHomes([home]);
      assert.equal(upgraded, 1, "unboosted lent creep must not defer local upgrader");
    });

    it(`DOES defer local unboosted upgrader for GH-boosted lent creep (${branchLabel})`, () => {
      const main = loadMain();
      let upgraded = 0;
      const local = makeCreep({
        name: "local_up",
        room: "W1N2",
        x: 25,
        y: 11,
        memory: { job: "upgrade:ctrl:W1N2", opRoom: "W1N2", d: true },
        onUpgrade: () => {
          upgraded++;
        }
      });
      const lent = makeCreep({
        name: "lent_gh",
        room: "W1N2",
        x: 24,
        y: 11,
        workBoost: "GH",
        memory: {
          job: "lend:W1N2",
          opRoom: "W1N0",
          lendFrom: "W1N0",
          lendTo: "W1N2",
          lendCompound: "GH",
          lendBoosted: true
        }
      });
      setGlobal("Game", {
        time: 1500,
        cpu: { getUsed: () => 0 },
        rooms: { W1N2: { name: "W1N2" } },
        creeps: { local_up: local, lent_gh: lent }
      });
      const home = makeHome(local);
      if (useExplicitLentArg) main.runHomes([home], [lent]);
      else main.runHomes([home]);
      assert.equal(upgraded, 0, "GH-boosted lent creep must defer local upgrader when ctrl buffer < 1500");
    });
  }
});
