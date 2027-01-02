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
  workCount?: number;
  workBoost?: string;
  memory: Record<string, any>;
  onUpgrade?: () => void;
}): any {
  const workParts = Array.from({ length: opts.workCount ?? 1 }, () => ({
    type: C.WORK,
    hits: 100,
    ...(opts.workBoost ? { boost: opts.workBoost } : {})
  }));
  const body = [...workParts, { type: C.CARRY, hits: 100 }, { type: C.MOVE, hits: 100 }];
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

describe("ops-dark-pool-spawn-gate: idle-queue spawnBusyOrBacklogged and unboosted upgrade work >= 4", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(GLOBALS)) setGlobal(k, v);
    setGlobal("RawMemory", { get: () => "{}" });
    setGlobal("Memory", { opsRooms: {}, opsWorld: {}, creeps: {}, opsCredits: { treasury: 0, accounts: {} } });
  });

  afterEach(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  function makeDonorHome(spawnCalls: any[], energyCap = 12900, storageEnergy = 250000): any {
    const roomName = "W1N1";
    const storage: any = {
      id: "stor:W1N1",
      structureType: C.STRUCTURE_STORAGE,
      pos: { x: 25, y: 23, roomName },
      store: makeStore({ energy: storageEnergy }, 1000000)
    };
    const spawn: any = {
      id: "sp:W1N1",
      name: "SpawnD",
      spawning: null,
      spawnCreep: (body: any, name: string, opts: any) => {
        spawnCalls.push({ body, name, opts });
        return C.OK;
      }
    };
    const spawnNode: WorldNode = {
      id: "spawn:W1N1",
      kind: "spawn",
      room: roomName,
      x: 25,
      y: 25,
      spots: 8,
      edges: {},
      bufferedEnergy: storageEnergy,
      spawns: [spawn],
      stores: [storage]
    };
    const graph: NodeGraph = {
      tick: 800,
      roomName,
      nodes: { [spawnNode.id]: spawnNode },
      sourceNodes: [],
      relayNodes: [],
      openSites: [],
      raids: {},
      spawnNode,
      controllerNode: null,
      terminalNode: null,
      labNode: null,
      rooms: {
        [roomName]: {
          rcl: energyCap >= 12900 ? 8 : 5,
          rclProgress: 0,
          rclProgressTotal: 100000,
          energyAvailable: energyCap,
          energyCapacityAvailable: energyCap,
          creeps: []
        }
      }
    } as any;
    const room = {
      name: roomName,
      controller: { my: true, level: energyCap >= 12900 ? 8 : 5 },
      storage,
      energyAvailable: energyCap,
      energyCapacityAvailable: energyCap
    };
    return {
      room,
      graph,
      plan: { room: roomName, tick: 800, ops: [], expectedCpEt: 0 } as any,
      idle: [],
      placement: null
    };
  }

  function makeRecipient(opts: { spawning: boolean; storageEnergy: number; upgradeFlowEt: number; usedSpawnEt: number }): any {
    const roomName = "W1N2";
    const stores =
      opts.storageEnergy > 0
        ? [
            {
              id: "stor:W1N2",
              structureType: C.STRUCTURE_STORAGE,
              pos: { x: 25, y: 23, roomName },
              store: makeStore({ energy: opts.storageEnergy }, 1000000)
            }
          ]
        : [];
    const spawnNode: WorldNode = {
      id: "spawn:W1N2",
      kind: "spawn",
      room: roomName,
      x: 25,
      y: 25,
      spots: 8,
      edges: {},
      bufferedEnergy: opts.storageEnergy > 0 ? opts.storageEnergy : 5000,
      spawns: [{ id: "sp:W1N2", name: "SpawnR", spawning: opts.spawning ? { name: "routine" } : null } as any],
      stores: stores as any
    };
    const ctrlNode: WorldNode = {
      id: "ctrl:W1N2",
      kind: "controller",
      room: roomName,
      x: 25,
      y: 10,
      spots: 3,
      edges: {},
      bufferedEnergy: 1000,
      controller: { id: "ctrlobj:W1N2", level: 5, my: true, pos: { x: 25, y: 10, roomName } } as any
    };
    const ops: any[] = [
      {
        id: "upgrade:ctrl:W1N2",
        kind: "upgrade",
        room: roomName,
        target: 1,
        priority: 50,
        replaceLead: 0,
        body: { work: 3, carry: 1, move: 1 },
        inputs: {
          spawnNodeId: spawnNode.id,
          controllerNodeId: ctrlNode.id,
          supply: { good: "energy", at: ctrlNode.id, rate: opts.upgradeFlowEt },
          crew: { good: "crew", at: ctrlNode.id, rate: 1, body: { work: 3, carry: 1, move: 1 }, walk: 15, arrivalTtl: 1470 },
          dist: 15,
          eachCap: 15
        },
        score: { gives: [], takes: [], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0.2 }
      }
    ];
    if (opts.usedSpawnEt > 0) {
      ops.push({
        id: "spawn:upgrade:ctrl:W1N2",
        kind: "spawn",
        room: roomName,
        target: 1,
        priority: 50,
        replaceLead: 0,
        body: { work: 3, carry: 1, move: 1 },
        inputs: { forId: "upgrade:ctrl:W1N2", spawnNodeId: spawnNode.id, body: { work: 3, carry: 1, move: 1 }, count: 1, walk: 15 },
        score: { gives: [], takes: [], energyEt: 0, spawnPartsEt: opts.usedSpawnEt, cpuPerBody: 0 }
      });
    }
    const localUp = makeCreep({
      name: "local_up_W1N2",
      room: roomName,
      x: 25,
      y: 11,
      workCount: 3,
      memory: { job: "upgrade:ctrl:W1N2", opRoom: roomName }
    });
    const graph: NodeGraph = {
      tick: 800,
      roomName,
      nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode },
      sourceNodes: [],
      relayNodes: [],
      openSites: [],
      raids: {},
      spawnNode,
      controllerNode: ctrlNode,
      terminalNode: null,
      labNode: null,
      rooms: {
        [roomName]: {
          rcl: 5,
          rclProgress: 0,
          rclProgressTotal: 100000,
          energyAvailable: 1800,
          energyCapacityAvailable: 1800,
          creeps: [localUp]
        }
      }
    } as any;
    const room = {
      name: roomName,
      controller: ctrlNode.controller,
      energyAvailable: 1800,
      energyCapacityAvailable: 1800,
      find: () => [],
      lookForAt: () => []
    };
    return {
      room,
      graph,
      plan: { room: roomName, tick: 800, ops, expectedCpEt: 0 } as any,
      idle: [],
      placement: null
    };
  }

  it("does NOT mark a 1-spawn room spawnBottlenecked while spawning with empty queue and rawBankFlow <= 20", () => {
    const main = loadMain();
    const spawnCalls: any[] = [];
    const donor = makeDonorHome(spawnCalls);
    const recipient = makeRecipient({ spawning: true, storageEnergy: 0, upgradeFlowEt: 15, usedSpawnEt: 0.1 });
    setGlobal("Game", {
      time: 800,
      cpu: { getUsed: () => 0 },
      rooms: { W1N1: donor.room, W1N2: recipient.room },
      creeps: {},
      map: { getRoomLinearDistance: () => 1 }
    });
    const orders = main.runBoostLends([donor, recipient], []);
    assert.deepEqual(orders, [], "routine spawning with empty queue and low bankFlow must not emit unboosted lend");
    assert.lengthOf(spawnCalls, 0);
  });

  it("skips spawning unboosted upgrade orders with body.work < 4 while keeping unboosted build orders untouched", () => {
    const main = loadMain();
    const upCalls: any[] = [];
    const donorUp = makeDonorHome(upCalls);
    const recipientSmallUp = makeRecipient({ spawning: true, storageEnergy: 0, upgradeFlowEt: 3, usedSpawnEt: 0.3 });
    setGlobal("Game", {
      time: 801,
      cpu: { getUsed: () => 0 },
      rooms: { W1N1: donorUp.room, W1N2: recipientSmallUp.room },
      creeps: {},
      map: { getRoomLinearDistance: () => 1 }
    });
    const upOrders = main.runBoostLends([donorUp, recipientSmallUp], []);
    assert.isAtLeast(upOrders.length, 1);
    assert.isBelow(upOrders[0].body.work, 4);
    assert.lengthOf(upCalls, 0, "unboosted upgrade order with body.work < 4 must not spawn");

    const buildCalls: any[] = [];
    const donorBuild = makeDonorHome(buildCalls, 300, 250000);
    const spawnlessSite = {
      id: "site:sp1",
      structureType: C.STRUCTURE_SPAWN,
      progress: 0,
      progressTotal: 15000,
      pos: { x: 25, y: 25, roomName: "W1N2" }
    };
    const spawnlessRoom: any = {
      name: "W1N2",
      controller: { my: true, level: 1 },
      energyAvailable: 0,
      energyCapacityAvailable: 300,
      find: (type: FindConstant) => {
        if (type === C.FIND_MY_CONSTRUCTION_SITES) return [spawnlessSite];
        if (type === C.FIND_SOURCES) return [{ id: "s1", pos: { x: 20, y: 25, roomName: "W1N2" }, energy: 3000 }];
        return [];
      }
    };
    setGlobal("Game", {
      time: 802,
      cpu: { getUsed: () => 0 },
      rooms: { W1N1: donorBuild.room, W1N2: spawnlessRoom },
      creeps: {},
      map: { getRoomLinearDistance: () => 1 }
    });
    const buildOrders = main.runBoostLends([donorBuild], [], [spawnlessRoom]);
    assert.isAtLeast(buildOrders.length, 1);
    assert.equal(buildOrders[0].kind, "build");
    assert.isBelow(buildOrders[0].body.work, 4);
    assert.isAtLeast(buildCalls.length, 1, "unboosted build orders with body.work < 4 must remain untouched");
  });
});
