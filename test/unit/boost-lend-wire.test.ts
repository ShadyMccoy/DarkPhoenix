/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { assignCreeps, offerRecycling } from "../../src/ops/planner";
import { givenUpOn } from "../../src/ops/defs/recycle";
import { makeOp } from "../../src/ops/kinds";
import { distTo } from "../../src/ops/nodes";
import type { BoostLendOrder } from "../../src/ops/boostLend";
import type { NodeGraph, Op, OpPlan, WorldNode } from "../../src/ops/types";

Object.assign(global, require("@screeps/common/lib/constants"));

type MainExports = {
  countExistingLentWork?: (creeps?: Iterable<Creep>) => Map<string, number>;
  countExistingLentBuildWork?: (creeps?: Iterable<Creep>) => Map<string, number>;
  runBoostLends?: (homes: unknown[]) => BoostLendOrder[];
  runBoostedLentCreeps?: (homes: unknown[]) => void;
};

type ReactExports = {
  findLentBoost?: (creeps: readonly Creep[], roomName: string) => { creep: Creep; request: any } | null;
};

function loadMain(): MainExports {
  const g = global as Record<string, unknown>;
  if (g.Creep === undefined) {
    g.Creep = class MockCreep {
      public move(): number {
        return OK;
      }
      public moveTo(): number {
        return OK;
      }
    };
  }
  return require("../../src/ops/main") as MainExports;
}

function loadReact(): ReactExports {
  return require("../../src/ops/defs/react") as ReactExports;
}

function withFakeGame(
  gameOverrides: Record<string, unknown>,
  memory: Record<string, unknown>,
  fn: () => void
): void {
  let clock = 0;
  const g = global as Record<string, unknown>;
  const prevGame = g.Game;
  const prevMemory = g.Memory;
  const prevCreep = g.Creep;
  const prevRawMemory = g.RawMemory;
  g.Memory = memory;
  if (g.Creep === undefined) {
    g.Creep = class MockCreep {
      public move(): number {
        return OK;
      }
      public moveTo(): number {
        return OK;
      }
    };
  }
  if (g.RawMemory === undefined) {
    g.RawMemory = { get: () => "{}", set: () => undefined };
  }
  g.Game = {
    time: 500,
    cpu: { getUsed: () => ++clock },
    creeps: {},
    rooms: {},
    map: { getRoomLinearDistance: (a: string, b: string) => (a === b ? 0 : 1) },
    ...gameOverrides
  };
  try {
    fn();
  } finally {
    if (prevGame === undefined) delete g.Game;
    else g.Game = prevGame;
    if (prevMemory === undefined) delete g.Memory;
    else g.Memory = prevMemory;
    if (prevCreep === undefined) delete g.Creep;
    else g.Creep = prevCreep;
    if (prevRawMemory === undefined) delete g.RawMemory;
    else g.RawMemory = prevRawMemory;
  }
}

function makeStore(contents: Partial<Record<ResourceConstant, number>> = {}, cap = 300000): StoreDefinition {
  const store: Record<string, unknown> = { ...contents };
  store.getUsedCapacity = (res?: ResourceConstant) => {
    if (res) return (store[res] as number | undefined) ?? 0;
    return Object.keys(store).reduce((sum, k) => (typeof store[k] === "number" ? sum + (store[k] as number) : sum), 0);
  };
  store.getFreeCapacity = (res?: ResourceConstant) => {
    if (res) return Math.max(0, cap - ((store[res] as number | undefined) ?? 0));
    const used = Object.keys(store).reduce(
      (sum, k) => (typeof store[k] === "number" ? sum + (store[k] as number) : sum),
      0
    );
    return Math.max(0, cap - used);
  };
  store.getCapacity = () => cap;
  return store as unknown as StoreDefinition;
}

function makeBody(work: number, carry = 1, move = 5, boosted = false): BodyPartDefinition[] {
  const parts: BodyPartDefinition[] = [];
  for (let i = 0; i < work; i++) parts.push({ type: WORK, hits: 100, ...(boosted ? { boost: "GH" } : {}) });
  for (let i = 0; i < carry; i++) parts.push({ type: CARRY, hits: 100 });
  for (let i = 0; i < move; i++) parts.push({ type: MOVE, hits: 100 });
  return parts;
}

function makeCreep(opts: {
  name: string;
  room: string;
  work: number;
  carry?: number;
  move?: number;
  spawning?: boolean;
  ttl?: number;
  boosted?: boolean;
  memory: Record<string, unknown>;
  x?: number;
  y?: number;
}): Creep {
  const body = makeBody(opts.work, opts.carry ?? 1, opts.move ?? 5, opts.boosted ?? false);
  const store = makeStore({}, 50 * (opts.carry ?? 1));
  return {
    id: `id:${opts.name}`,
    name: opts.name,
    my: true,
    room: { name: opts.room },
    pos: { x: opts.x ?? 25, y: opts.y ?? 25, roomName: opts.room, getRangeTo: () => 1 },
    body,
    store,
    spawning: opts.spawning ?? false,
    ticksToLive: opts.ttl ?? 1200,
    fatigue: 0,
    memory: opts.memory,
    getActiveBodyparts: (type: BodyPartConstant) => body.filter(p => p.type === type && p.hits > 0).length,
    moveTo: () => OK,
    upgradeController: () => OK,
    withdraw: () => OK,
    pickup: () => OK
  } as unknown as Creep;
}

function makePlan(room: string, ops: Op[] = []): OpPlan {
  return {
    tick: 500,
    room,
    ops,
    chains: [],
    expectedCpEt: 0,
    expectedMinedEt: 18,
    expectedSpawnLoad: 0.05,
    expectedCpuPerTick: 1
  };
}

function makeDonorHome(opts: {
  room?: string;
  gh?: number;
  lh?: number;
  termEnergy?: number;
  storageEnergy?: number;
  energyAvailable?: number;
  energyCapacity?: number;
  busySpawn?: boolean;
  localPlanOps?: Op[];
  creeps?: Creep[];
  spawnCalls?: { parts: BodyPartConstant[]; name: string; memory: Record<string, unknown> }[];
  labBoost?: string;
}): any {
  const roomName = opts.room ?? "W0N0";
  const spawnCalls = opts.spawnCalls ?? [];
  const spawn = {
    id: `spawnobj:${roomName}`,
    name: `Spawn_${roomName}`,
    pos: { x: 25, y: 25, roomName, getDirectionTo: () => TOP },
    spawning: opts.busySpawn ? { name: "local", remainingTime: 10 } : null,
    spawnCreep: (parts: BodyPartConstant[], name: string, o?: { memory?: Record<string, unknown> }) => {
      spawnCalls.push({ parts, name, memory: o?.memory ?? {} });
      return OK;
    }
  };
  const storage = {
    id: `storage:${roomName}`,
    structureType: STRUCTURE_STORAGE,
    pos: { x: 25, y: 23, roomName },
    store: makeStore({ [RESOURCE_ENERGY]: opts.storageEnergy ?? 50000 }, 1000000)
  };
  const terminal = {
    id: `terminal:${roomName}`,
    structureType: STRUCTURE_TERMINAL,
    pos: { x: 34, y: 29, roomName },
    cooldown: 0,
    store: makeStore(
      {
        [RESOURCE_ENERGY]: opts.termEnergy ?? 10000,
        ...(opts.gh && opts.gh > 0 ? { [RESOURCE_GHODIUM_HYDRIDE]: opts.gh } : {}),
        ...(opts.lh && opts.lh > 0 ? { [RESOURCE_LEMERGIUM_HYDRIDE]: opts.lh } : {})
      },
      300000
    )
  };
  const labs = [0, 1, 2].map(i => ({
    id: `lab${i}:${roomName}`,
    structureType: STRUCTURE_LAB,
    pos: { x: 33 + i, y: 27, roomName },
    mineralType: i === 0 && opts.labBoost ? opts.labBoost : undefined,
    store: makeStore({ [RESOURCE_ENERGY]: 2000 }, 5000)
  }));
  const spawnNode: WorldNode = {
    id: `spawn:${roomName}`,
    kind: "spawn",
    room: roomName,
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: opts.storageEnergy ?? 50000,
    spawns: [spawn as unknown as StructureSpawn],
    stores: [storage as unknown as StructureStorage]
  };
  const ctrlNode: WorldNode = {
    id: `ctrl:${roomName}`,
    kind: "controller",
    room: roomName,
    x: 25,
    y: 10,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    controller: { id: `ctrlobj:${roomName}`, level: 6, my: true, pos: { x: 25, y: 10, roomName } } as any
  };
  const termNode: WorldNode = {
    id: `term:${roomName}`,
    kind: "terminal",
    room: roomName,
    x: 34,
    y: 29,
    spots: 8,
    edges: {},
    bufferedEnergy: opts.termEnergy ?? 10000,
    terminal: terminal as unknown as StructureTerminal
  };
  const labNode: WorldNode = {
    id: `lab:${roomName}`,
    kind: "lab",
    room: roomName,
    x: 33,
    y: 27,
    spots: 8,
    edges: {},
    bufferedEnergy: 6000,
    terminal: terminal as unknown as StructureTerminal,
    labs: labs as unknown as StructureLab[],
    posts: [
      { x: 33, y: 28 },
      { x: 34, y: 28 }
    ]
  };
  const energyCap = opts.energyCapacity ?? 2300;
  const energyAvail = opts.energyAvailable ?? energyCap;
  const graph: Partial<NodeGraph> = {
    tick: 500,
    roomName,
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [termNode.id]: termNode, [labNode.id]: labNode },
    sourceNodes: [],
    relayNodes: [],
    openSites: [],
    raids: {},
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode: termNode,
    labNode,
    rooms: {
      [roomName]: {
        rcl: 6,
        rclProgress: 0,
        rclProgressTotal: 100000,
        energyAvailable: energyAvail,
        energyCapacityAvailable: energyCap,
        creeps: opts.creeps ?? []
      }
    }
  };
  const room = {
    name: roomName,
    controller: ctrlNode.controller,
    energyAvailable: energyAvail,
    energyCapacityAvailable: energyCap
  };
  return {
    room,
    graph: graph as NodeGraph,
    plan: makePlan(roomName, opts.localPlanOps ?? []),
    idle: [],
    placement: null
  };
}

function makeRecipientHome(opts: {
  room?: string;
  rcl?: number;
  upgradeFlowEt?: number;
  creeps?: Creep[];
  openSites?: ConstructionSite[];
  storageEnergy?: number;
  sourceNodes?: WorldNode[];
}): any {
  const roomName = opts.room ?? "W1N0";
  const rcl = opts.rcl ?? 5;
  const stores =
    opts.storageEnergy && opts.storageEnergy > 0
      ? [
          {
            id: `storage:${roomName}`,
            structureType: STRUCTURE_STORAGE,
            pos: { x: 25, y: 23, roomName },
            store: makeStore({ [RESOURCE_ENERGY]: opts.storageEnergy }, 1000000)
          } as unknown as StructureStorage
        ]
      : [];
  const spawnNode: WorldNode = {
    id: `spawn:${roomName}`,
    kind: "spawn",
    room: roomName,
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: opts.storageEnergy ?? 5000,
    spawns: [{ id: `sp:${roomName}`, spawning: null } as any],
    stores
  };
  const ctrlNode: WorldNode = {
    id: `ctrl:${roomName}`,
    kind: "controller",
    room: roomName,
    x: 25,
    y: 10,
    spots: 8,
    edges: {},
    bufferedEnergy: 1000,
    controller: { id: `ctrlobj:${roomName}`, level: rcl, my: true, pos: { x: 25, y: 10, roomName } } as any
  };
  const upgradeOp = makeOp(
    "upgrade",
    roomName,
    {
      spawnNodeId: spawnNode.id,
      controllerNodeId: ctrlNode.id,
      supply: { good: "energy", at: ctrlNode.id, rate: opts.upgradeFlowEt ?? 16 },
      crew: { good: "crew", at: ctrlNode.id, rate: 1, body: { work: 9, carry: 1, move: 2 }, walk: 15, arrivalTtl: 1470 },
      dist: 15,
      eachCap: 15
    } as any,
    { priority: 50, replaceLead: 40 }
  );
  const graph: Partial<NodeGraph> = {
    tick: 500,
    roomName,
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode },
    sourceNodes: opts.sourceNodes ?? [],
    relayNodes: [],
    openSites: opts.openSites ?? [],
    raids: {},
    spawnNode,
    controllerNode: ctrlNode,
    rooms: {
      [roomName]: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: 100000,
        energyAvailable: 1800,
        energyCapacityAvailable: 1800,
        creeps: opts.creeps ?? []
      }
    }
  };
  return {
    room: {
      name: roomName,
      controller: ctrlNode.controller,
      energyAvailable: 1800,
      energyCapacityAvailable: 1800,
      find: (type: FindConstant) => (type === FIND_MY_CONSTRUCTION_SITES ? opts.openSites ?? [] : []),
      lookForAt: () => []
    },
    graph: graph as NodeGraph,
    plan: makePlan(roomName, [upgradeOp]),
    idle: [],
    placement: null
  };
}

describe("BOOST-LEND slice 2 (wiring)", () => {
  it("single-room colony returns [] and does not spawn any lent creep", () => {
    const { runBoostLends } = loadMain();
    assert.isFunction(runBoostLends);
    const spawnCalls: any[] = [];
    const donor = makeDonorHome({ gh: 3000, spawnCalls });
    withFakeGame({ creeps: {}, rooms: { W0N0: donor.room } }, {}, () => {
      const orders = runBoostLends!([donor]);
      assert.deepEqual(orders, []);
      assert.lengthOf(spawnCalls, 0);
    });
  });

  it("countExistingLentWork prevents double-spawning while lent creep is spawning, boosting, walking, or upgrading", () => {
    const { countExistingLentWork, runBoostLends } = loadMain();
    assert.isFunction(countExistingLentWork);
    assert.isFunction(runBoostLends);

    const phases: { label: string; creep: Creep }[] = [
      {
        label: "spawning",
        creep: makeCreep({
          name: "lend_spawning",
          room: "W0N0",
          work: 14,
          spawning: true,
          memory: { job: "lend:W1N0", opRoom: "W0N0", lendFrom: "W0N0", lendTo: "W1N0", lendCompound: "GH", lendBoosted: false }
        })
      },
      {
        label: "boosting",
        creep: makeCreep({
          name: "lend_boosting",
          room: "W0N0",
          work: 14,
          spawning: false,
          memory: { job: "lend:W1N0", opRoom: "W0N0", lendFrom: "W0N0", lendTo: "W1N0", lendCompound: "GH", lendBoosted: false }
        })
      },
      {
        label: "in transit",
        creep: makeCreep({
          name: "lend_walking",
          room: "W0N0",
          work: 14,
          boosted: true,
          memory: { job: "lend:W1N0", opRoom: "W0N0", lendFrom: "W0N0", lendTo: "W1N0", lendCompound: "GH", lendBoosted: true }
        })
      },
      {
        label: "upgrading",
        creep: makeCreep({
          name: "lend_upgrading",
          room: "W1N0",
          work: 14,
          boosted: true,
          memory: { job: "lend:W1N0", opRoom: "W0N0", lendFrom: "W0N0", lendTo: "W1N0", lendCompound: "GH", lendBoosted: true }
        })
      }
    ];

    for (const { label, creep } of phases) {
      const counts = countExistingLentWork!([creep]);
      assert.strictEqual(counts.get("W1N0"), 14, `${label}: expected 14 lent WORK counted`);

      const spawnCalls: any[] = [];
      const donor = makeDonorHome({ gh: 3000, creeps: creep.room.name === "W0N0" ? [creep] : [], spawnCalls });
      const recipient = makeRecipientHome({ upgradeFlowEt: 15, creeps: creep.room.name === "W1N0" ? [creep] : [] });
      withFakeGame({ creeps: { [creep.name]: creep }, rooms: { W0N0: donor.room, W1N0: recipient.room } }, {}, () => {
        const orders = runBoostLends!([donor, recipient]);
        assert.deepEqual(orders, [], `${label}: must not plan duplicate lend order`);
        assert.lengthOf(spawnCalls, 0, `${label}: must not spawn duplicate lent creep`);
      });
    }
  });

  it("does not spawn a lent creep when donor spawn is busy or GH stock is at or below ownReserve", () => {
    const { runBoostLends } = loadMain();
    assert.isFunction(runBoostLends);

    const busyCalls: any[] = [];
    const busyDonor = makeDonorHome({ gh: 3000, busySpawn: true, spawnCalls: busyCalls });
    const recipient = makeRecipientHome({ upgradeFlowEt: 16 });
    withFakeGame({ creeps: {}, rooms: { W0N0: busyDonor.room, W1N0: recipient.room } }, {}, () => {
      const orders = runBoostLends!([busyDonor, recipient]);
      assert.isAtLeast(orders.length, 1);
      assert.lengthOf(busyCalls, 0, "busy donor spawn must not spawn a lent creep");
    });

    const localUpgrader = makeCreep({
      name: "local_up",
      room: "W0N0",
      work: 12,
      memory: { job: "upgrade:ctrl:W0N0", opRoom: "W0N0" }
    });
    const lowStockCalls: any[] = [];
    const lowStockDonor = makeDonorHome({ gh: 360, creeps: [localUpgrader], spawnCalls: lowStockCalls });
    withFakeGame(
      { creeps: { [localUpgrader.name]: localUpgrader }, rooms: { W0N0: lowStockDonor.room, W1N0: recipient.room } },
      {},
      () => {
        const orders = runBoostLends!([lowStockDonor, recipient]);
        assert.deepEqual(orders, [], "GH at donor ownReserve must not generate lend orders");
        assert.lengthOf(lowStockCalls, 0, "GH at donor ownReserve must not spawn lent creep");
      }
    );
  });

  it("spawns a cleanly tagged lent upgrader with even WORK for GH when donor is spare and stocked", () => {
    const { runBoostLends } = loadMain();
    assert.isFunction(runBoostLends);

    const recipient = makeRecipientHome({ upgradeFlowEt: 16 });
    const unstaffedCalls: any[] = [];
    const unstaffedDonor = makeDonorHome({ gh: 3000, spawnCalls: unstaffedCalls });
    unstaffedDonor.plan.ops.push({ kind: "react", id: "react:lab:W0N0", inputs: {}, retiring: false } as any);
    withFakeGame({ creeps: {}, rooms: { W0N0: unstaffedDonor.room, W1N0: recipient.room } }, {}, () => {
      const orders = runBoostLends!([unstaffedDonor, recipient]);
      assert.isAtLeast(orders.length, 1);
      assert.lengthOf(unstaffedCalls, 0, "donor with running react op but no tender or loaded lab must not spawn lent creep");
    });

    const idleStockedCalls: any[] = [];
    const idleStockedDonor = makeDonorHome({ gh: 3000, spawnCalls: idleStockedCalls });
    withFakeGame({ creeps: {}, rooms: { W0N0: idleStockedDonor.room, W1N0: recipient.room } }, {}, () => {
      const orders = runBoostLends!([idleStockedDonor, recipient]);
      assert.isAtLeast(orders.length, 1);
      assert.lengthOf(idleStockedCalls, 1, "idle stocked 3-lab donor without running react op spawns upgrade lend");
    });

    const tender = makeCreep({
      name: "tender_W0N0",
      room: "W0N0",
      work: 0,
      carry: 8,
      move: 4,
      memory: { job: "react:lab:W0N0", opRoom: "W0N0" }
    });
    const spawnCalls: any[] = [];
    const donor = makeDonorHome({ gh: 3000, creeps: [tender], spawnCalls });
    withFakeGame({ creeps: { [tender.name]: tender }, rooms: { W0N0: donor.room, W1N0: recipient.room } }, {}, () => {
      const orders = runBoostLends!([donor, recipient]);
      assert.isAtLeast(orders.length, 1);
      assert.strictEqual(orders[0].donorRoom, "W0N0");
      assert.strictEqual(orders[0].recipientRoom, "W1N0");
      assert.strictEqual(orders[0].compound, "GH");
      assert.strictEqual(orders[0].body.work % 2, 0);
      assert.lengthOf(spawnCalls, 1);
      assert.deepEqual(spawnCalls[0].memory, {
        job: "lend:W1N0",
        opRoom: "W0N0",
        lendFrom: "W0N0",
        lendTo: "W1N0",
        lendCompound: "GH",
        lendBoosted: false,
        spawnedAt: 500,
        arrived: false
      });
    });
  });

  it("protects lent creeps from orphan/recycle/reassign while boosting or walking to recipient", () => {
    const lentBoost = makeCreep({
      name: "lent_boost",
      room: "W0N0",
      work: 14,
      memory: {
        job: "lend:W1N0",
        opRoom: "W0N0",
        lendFrom: "W0N0",
        lendTo: "W1N0",
        lendCompound: "GH",
        lendBoosted: false,
        idleSince: 1
      }
    });
    const lentWalk = makeCreep({
      name: "lent_walk",
      room: "W1N0",
      work: 14,
      boosted: true,
      memory: {
        job: "lend:W1N0",
        opRoom: "W0N0",
        lendFrom: "W0N0",
        lendTo: "W1N0",
        lendCompound: "GH",
        lendBoosted: true,
        idleSince: 1
      }
    });

    assert.isFalse(givenUpOn(lentBoost, 9999), "boosting lent creep must never be given up on");
    assert.isFalse(givenUpOn(lentWalk, 9999), "walking lent creep must never be given up on");

    const donor = makeDonorHome({ creeps: [lentBoost] });
    const idleDonor: Creep[] = [];
    const movesDonor = assignCreeps(donor.graph, donor.plan, idleDonor);
    assert.strictEqual(movesDonor.size, 0, "assignCreeps must not reassign boosting lent creep");
    assert.lengthOf(idleDonor, 0, "boosting lent creep must not be marked idle");

    const recipient = makeRecipientHome({ creeps: [lentWalk] });
    const idleRecipient: Creep[] = [];
    const movesRecipient = assignCreeps(recipient.graph, recipient.plan, idleRecipient);
    assert.strictEqual(movesRecipient.size, 0, "assignCreeps must not hijack walking lent creep");
    assert.lengthOf(idleRecipient, 0, "walking lent creep must not be marked idle");

    const recycledDonor = offerRecycling(donor.graph, donor.plan, distTo);
    const recycleOp = recycledDonor.ops.find(o => o.kind === "recycle");
    assert.deepEqual(recycleOp?.kind === "recycle" ? recycleOp.inputs.creeps : [], []);
  });

  it("findLentBoost selects eligible unboosted lent creep and ignores boosted or wrong-room creeps", () => {
    const { findLentBoost } = loadReact();
    assert.isFunction(findLentBoost);

    const eligible = makeCreep({
      name: "need_gh",
      room: "W0N0",
      work: 14,
      memory: { job: "lend:W1N0", lendFrom: "W0N0", lendTo: "W1N0", lendCompound: "GH", lendBoosted: false }
    });
    const alreadyBoosted = makeCreep({
      name: "done_gh",
      room: "W0N0",
      work: 14,
      boosted: true,
      memory: { job: "lend:W1N0", lendFrom: "W0N0", lendTo: "W1N0", lendCompound: "GH", lendBoosted: false }
    });
    const otherDonor = makeCreep({
      name: "other_donor",
      room: "W0N0",
      work: 14,
      memory: { job: "lend:W1N0", lendFrom: "W2N0", lendTo: "W1N0", lendCompound: "GH", lendBoosted: false }
    });

    assert.isNull(findLentBoost!([alreadyBoosted, otherDonor], "W0N0"));
    const pick = findLentBoost!([alreadyBoosted, otherDonor, eligible], "W0N0");
    assert.isNotNull(pick);
    assert.strictEqual(pick!.creep.name, "need_gh");
    assert.strictEqual(pick!.request.mineral, "GH");
    assert.strictEqual(pick!.request.parts, 14);
  });
});

describe("BOOST-LEND-BUILDERS (wiring)", () => {
  it("counts existing lent build work separately from lent upgrade work", () => {
    const { countExistingLentWork, countExistingLentBuildWork, runBoostLends } = loadMain();
    assert.isFunction(countExistingLentWork);
    assert.isFunction(countExistingLentBuildWork);
    assert.isFunction(runBoostLends);

    const upgrader = makeCreep({
      name: "lent_up",
      room: "W1N0",
      work: 14,
      boosted: true,
      memory: {
        job: "lend:W1N0",
        opRoom: "W0N0",
        lendFrom: "W0N0",
        lendTo: "W1N0",
        lendCompound: "GH",
        lendBoosted: true
      }
    });
    const builder = makeCreep({
      name: "lent_build",
      room: "W0N0",
      work: 5,
      carry: 6,
      move: 11,
      spawning: true,
      memory: {
        job: "lendBuild:W1N0",
        opRoom: "W0N0",
        lendFrom: "W0N0",
        lendTo: "W1N0",
        lendKind: "build",
        lendCompound: "LH",
        lendBoosted: false
      }
    });

    assert.strictEqual(countExistingLentWork!([upgrader, builder]).get("W1N0"), 14);
    assert.strictEqual(countExistingLentBuildWork!([upgrader, builder]).get("W1N0"), 5);

    const site = {
      id: "site:spawn2",
      structureType: STRUCTURE_SPAWN,
      progress: 0,
      progressTotal: 15000,
      pos: { x: 20, y: 20, roomName: "W1N0" }
    } as unknown as ConstructionSite;
    const spawnCalls: any[] = [];
    const donor = makeDonorHome({ lh: 3000, creeps: [builder], spawnCalls });
    const recipient = makeRecipientHome({ openSites: [site], storageEnergy: 30000, creeps: [upgrader] });
    withFakeGame(
      { creeps: { [upgrader.name]: upgrader, [builder.name]: builder }, rooms: { W0N0: donor.room, W1N0: recipient.room } },
      {},
      () => {
        const orders = runBoostLends!([donor, recipient]);
        assert.deepEqual(orders, []);
        assert.lengthOf(spawnCalls, 0);
      }
    );
  });

  it("spawns a cleanly tagged lent builder for LH when donor is ready and recipient has a major site", () => {
    const { runBoostLends } = loadMain();
    const tender = makeCreep({
      name: "tender_W0N0",
      room: "W0N0",
      work: 0,
      carry: 8,
      move: 4,
      memory: { job: "react:lab:W0N0", opRoom: "W0N0" }
    });
    const site = {
      id: "site:storage",
      structureType: STRUCTURE_STORAGE,
      progress: 2000,
      progressTotal: 30000,
      pos: { x: 20, y: 20, roomName: "W1N0" }
    } as unknown as ConstructionSite;
    const spawnCalls: any[] = [];
    const donor = makeDonorHome({ lh: 3000, creeps: [tender], spawnCalls });
    const recipient = makeRecipientHome({ openSites: [site], storageEnergy: 30000 });
    withFakeGame({ creeps: { [tender.name]: tender }, rooms: { W0N0: donor.room, W1N0: recipient.room } }, {}, () => {
      const orders = runBoostLends!([donor, recipient]);
      assert.isAtLeast(orders.length, 1);
      assert.strictEqual(orders[0].kind, "build");
      assert.strictEqual(orders[0].compound, "LH");
      assert.lengthOf(spawnCalls, 1);
      assert.deepEqual(spawnCalls[0].memory, {
        job: "lendBuild:W1N0",
        opRoom: "W0N0",
        lendFrom: "W0N0",
        lendTo: "W1N0",
        lendKind: "build",
        lendCompound: "LH",
        lendBoosted: false,
        spawnedAt: 500,
        arrived: false
      });
    });
  });

  it("respects donor ownBuildWork reserve and skips minor sites (< 10k)", () => {
    const { runBoostLends } = loadMain();
    const tender = makeCreep({
      name: "tender_W0N0",
      room: "W0N0",
      work: 0,
      carry: 8,
      move: 4,
      memory: { job: "react:lab:W0N0", opRoom: "W0N0" }
    });
    const localBuilder = makeCreep({
      name: "local_builder",
      room: "W0N0",
      work: 5,
      carry: 5,
      move: 5,
      memory: { job: "build:site:local", opRoom: "W0N0" }
    });
    const majorSite = {
      id: "site:spawn2",
      structureType: STRUCTURE_SPAWN,
      progress: 0,
      progressTotal: 15000,
      pos: { x: 20, y: 20, roomName: "W1N0" }
    } as unknown as ConstructionSite;
    const minorSite = {
      id: "site:ext",
      structureType: STRUCTURE_EXTENSION,
      progress: 0,
      progressTotal: 3000,
      pos: { x: 22, y: 22, roomName: "W1N0" }
    } as unknown as ConstructionSite;

    const lowCalls: any[] = [];
    const lowDonor = makeDonorHome({ lh: 150, creeps: [tender, localBuilder], spawnCalls: lowCalls });
    const majorRecip = makeRecipientHome({ upgradeFlowEt: 0, openSites: [majorSite], storageEnergy: 30000 });
    withFakeGame(
      {
        creeps: { [tender.name]: tender, [localBuilder.name]: localBuilder },
        rooms: { W0N0: lowDonor.room, W1N0: majorRecip.room }
      },
      {},
      () => {
        const orders = runBoostLends!([lowDonor, majorRecip]);
        assert.deepEqual(orders, []);
        assert.lengthOf(lowCalls, 0);
      }
    );

    const minorCalls: any[] = [];
    const donor = makeDonorHome({ lh: 3000, creeps: [tender], spawnCalls: minorCalls });
    const minorRecip = makeRecipientHome({ upgradeFlowEt: 0, openSites: [minorSite], storageEnergy: 30000 });
    withFakeGame({ creeps: { [tender.name]: tender }, rooms: { W0N0: donor.room, W1N0: minorRecip.room } }, {}, () => {
      const orders = runBoostLends!([donor, minorRecip]);
      assert.deepEqual(orders, []);
      assert.lengthOf(minorCalls, 0);
    });
  });

  it("runBoostedLentCreeps runs runBuilding against recipient site when lendKind is build", () => {
    const { runBoostedLentCreeps } = loadMain();
    assert.isFunction(runBoostedLentCreeps);

    const built: string[] = [];
    const site = {
      id: "site:spawn2",
      structureType: STRUCTURE_SPAWN,
      progress: 0,
      progressTotal: 15000,
      pos: { x: 20, y: 20, roomName: "W1N0" }
    } as unknown as ConstructionSite;
    const body = makeBody(5, 6, 11, true).map(p => (p.type === WORK ? { ...p, boost: "LH" } : p));
    const store = makeStore({ [RESOURCE_ENERGY]: 300 }, 300);
    const builder = {
      id: "id:lent_b",
      name: "lent_b",
      my: true,
      room: { name: "W1N0", lookForAt: () => [] },
      pos: { x: 21, y: 20, roomName: "W1N0", getRangeTo: () => 1 },
      body,
      store,
      spawning: false,
      ticksToLive: 1200,
      fatigue: 0,
      memory: {
        job: "lendBuild:W1N0",
        opRoom: "W0N0",
        lendFrom: "W0N0",
        lendTo: "W1N0",
        lendKind: "build",
        lendCompound: "LH",
        lendBoosted: true,
        d: true
      },
      getActiveBodyparts: (type: BodyPartConstant) => body.filter(p => p.type === type && p.hits > 0).length,
      moveTo: () => OK,
      build: (s: ConstructionSite) => {
        built.push(s.id);
        return OK;
      },
      withdraw: () => OK,
      pickup: () => OK,
      harvest: () => OK
    } as unknown as Creep;

    const recipient = makeRecipientHome({ openSites: [site], storageEnergy: 30000, creeps: [builder] });
    withFakeGame({ creeps: { [builder.name]: builder }, rooms: { W1N0: recipient.room } }, {}, () => {
      runBoostedLentCreeps!([recipient]);
    });
    assert.deepEqual(built, ["site:spawn2"]);
  });

  it("runBoostedLentCreeps falls back to nearest recipient source when no store has energy", () => {
    const { runBoostedLentCreeps } = loadMain();
    const harvested: string[] = [];
    const site = {
      id: "site:spawn2",
      structureType: STRUCTURE_SPAWN,
      progress: 0,
      progressTotal: 15000,
      pos: { x: 20, y: 20, roomName: "W1N0" }
    } as unknown as ConstructionSite;
    const srcObj = {
      id: "srcObj:1",
      energy: 3000,
      pos: { x: 19, y: 20, roomName: "W1N0" }
    } as unknown as Source;
    const sourceNode: WorldNode = {
      id: "src:W1N0:1",
      kind: "source",
      room: "W1N0",
      x: 19,
      y: 20,
      spots: 3,
      edges: {},
      bufferedEnergy: 0,
      source: srcObj
    };
    const body = makeBody(5, 6, 11, true).map(p => (p.type === WORK ? { ...p, boost: "LH" } : p));
    const store = makeStore({}, 300);
    const builder = {
      id: "id:lent_b2",
      name: "lent_b2",
      my: true,
      room: { name: "W1N0", find: () => [], lookForAt: () => [] },
      pos: { x: 19, y: 21, roomName: "W1N0", getRangeTo: () => 1 },
      body,
      store,
      spawning: false,
      ticksToLive: 1200,
      fatigue: 0,
      memory: {
        job: "lendBuild:W1N0",
        opRoom: "W0N0",
        lendFrom: "W0N0",
        lendTo: "W1N0",
        lendKind: "build",
        lendCompound: "LH",
        lendBoosted: true,
        d: false
      },
      getActiveBodyparts: (type: BodyPartConstant) => body.filter(p => p.type === type && p.hits > 0).length,
      moveTo: () => OK,
      build: () => OK,
      withdraw: () => OK,
      pickup: () => OK,
      harvest: (s: Source) => {
        harvested.push(s.id);
        return OK;
      }
    } as unknown as Creep;

    const recipient = makeRecipientHome({ openSites: [site], storageEnergy: 0, sourceNodes: [sourceNode], creeps: [builder] });
    srcObj.room = recipient.room;
    withFakeGame({ creeps: { [builder.name]: builder }, rooms: { W1N0: recipient.room } }, {}, () => {
      runBoostedLentCreeps!([recipient]);
    });
    assert.deepEqual(harvested, ["srcObj:1"]);
  });
});
