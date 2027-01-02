import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { milestoneComplete, roomEnergyDemand } from "../../src/ops/energyDemand";
import { foreignEnergyDemand, pickPreRcl6Hub } from "../../src/ops/nodes";
import {
  DEFAULT_GROWTH_DRIP_WEIGHT,
  MAX_RANK_DRIP_SCALE,
  MIN_RANK_DRIP_SCALE,
  defaultRoomCreditPolicy,
  rankDripScale
} from "../../src/ops/darkPool";
import type { OpOf } from "../../src/ops/contract";
import type { EnergyDemand, NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installConstants(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    market: {
      getAllOrders: () => [],
      getHistory: () => [],
      calcTransactionCost: (amount: number, from: string, to: string) => {
        const range = from === to ? 0 : 1;
        return Math.ceil(amount * (1 - Math.exp(-range / 30)));
      }
    },
    map: {
      getRoomLinearDistance: (from: string, to: string) => (from === to ? 0 : 1),
      getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) })
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeRcl5SenderGraph(opts: { bankDist: number; energyDemand?: EnergyDemand; inflowEt?: number }): NodeGraph {
  const stor = (roomName: string, energy: number) =>
    ({
      id: `stor_${roomName}`,
      structureType: "storage",
      pos: { x: 26, y: 26, roomName },
      store: { energy, getFreeCapacity: () => Math.max(0, 1000000 - energy), getUsedCapacity: () => energy }
    }) as unknown as StructureStorage;

  const spawnNode = {
    id: "spawn:W1N1",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    bufferedEnergy: 20000,
    piles: [],
    stores: [stor("W1N1", 20000)],
    walks: {},
    edges: {}
  } as unknown as WorldNode;

  const ctrlNode = {
    id: "ctrl:W1N1",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 22,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    edges: {}
  } as unknown as WorldNode;

  const s1 = {
    id: "src:W1N1:1",
    kind: "source",
    room: "W1N1",
    x: 20,
    y: 25,
    spots: 3,
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    edges: {}
  } as unknown as WorldNode;

  const s2 = {
    id: "src:W1N1:2",
    kind: "source",
    room: "W1N1",
    x: 30,
    y: 25,
    spots: 3,
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    edges: {}
  } as unknown as WorldNode;

  const theirBank = {
    id: "bank:W2N1",
    kind: "bank",
    room: "W2N1",
    x: 25,
    y: 25,
    bufferedEnergy: 20000,
    inflowEt: opts.inflowEt ?? 0,
    energyDemand: opts.energyDemand,
    piles: [],
    stores: [stor("W2N1", 20000)],
    edges: {}
  } as unknown as WorldNode;

  const setEdge = (a: WorldNode, b: WorldNode, dist: number) => {
    a.edges[b.id] = { dist, steps: dist, swamp: 0 };
    b.edges[a.id] = { dist, steps: dist, swamp: 0 };
  };
  setEdge(spawnNode, ctrlNode, 3);
  setEdge(spawnNode, s1, 5);
  setEdge(s1, spawnNode, 5);
  setEdge(spawnNode, s2, 5);
  setEdge(s2, spawnNode, 5);
  setEdge(spawnNode, theirBank, opts.bankDist);

  return {
    tick: 1000,
    roomName: "W1N1",
    miningRoomOf: { [s1.id]: "W1N1", [s2.id]: "W1N1" },
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    rooms: {
      W1N1: {
        rcl: 5,
        rclProgress: 135000,
        rclProgressTotal: C.CONTROLLER_LEVELS[5],
        energyAvailable: 1800,
        energyCapacityAvailable: 1800,
        creeps: []
      },
      W2N1: {
        rcl: 6,
        rclProgress: 400000,
        rclProgressTotal: C.CONTROLLER_LEVELS[6],
        energyAvailable: 2300,
        energyCapacityAvailable: 2300,
        creeps: []
      }
    },
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [s1.id]: s1,
      [s2.id]: s2,
      [theirBank.id]: theirBank
    },
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [s1, s2],
    relayNodes: [],
    mineralNode: null,
    terminalNode: null,
    banks: [theirBank],
    terminalTargets: [],
    labNode: null,
    openSites: [],
    sitesById: {},
    built: { spawn: 1, extension: 30, storage: 1 },
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  } as unknown as NodeGraph;
}

describe("energy-demand-aid: marginal-value pooling from node/op scoring", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installConstants();
  });
  afterEach(() => {
    restore();
  });

  it("roomEnergyDemand prices RCL6 lab boost shortfall above unboosted and drops to 0 when labs saturate", () => {
    const open = roomEnergyDemand({
      rcl: 6,
      labs: 3,
      hasTerminal: true,
      ownEnergyEt: 12,
      compound: "GH"
    });
    assert.isAbove(open.valuePerEnergy, 1.2);
    assert.isAbove(open.capEt, 5);
    assert.isBelow(open.capEt, 15);

    const saturated = roomEnergyDemand({
      rcl: 6,
      labs: 3,
      hasTerminal: true,
      ownEnergyEt: 30,
      compound: "GH"
    });
    assert.strictEqual(saturated.capEt, 0);
    assert.isAtMost(saturated.valuePerEnergy, 0.91);
  });

  it("RCL 5 neighbor sends to RCL 6 hub only up to demand cap, then upgrades locally", () => {
    const graph = makeRcl5SenderGraph({
      bankDist: 20,
      energyDemand: { valuePerEnergy: 1.35, capEt: 8 }
    });
    const plan = planRoom(graph);
    const hauls = plan.ops.filter(
      (o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === "bank:W2N1"
    );
    assert.isAtLeast(hauls.length, 1, "expected inter-room bank haul to W2N1");
    const sentEt = hauls.reduce((s, o) => s + o.inputs.supply.rate, 0);
    assert.isAtLeast(sentEt, 6);
    assert.isAtMost(sentEt, 8.5, "should not exceed hub demand cap");

    const upgrades = plan.ops.filter((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
    assert.isAtLeast(upgrades.length, 1, "should keep remaining energy to upgrade locally");
    assert.isAbove(plan.expectedCpEt, 5, "local upgrading should still run alongside capped aid");
  });

  it("plans no transfer when haul loss exceeds (targetValue / myValue) - 1", () => {
    const graph = makeRcl5SenderGraph({
      bankDist: 220,
      energyDemand: { valuePerEnergy: 1.35, capEt: 8 }
    });
    const plan = planRoom(graph);
    const hauls = plan.ops.filter(
      (o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === "bank:W2N1"
    );
    assert.lengthOf(hauls, 0, "excessive haul loss should reject transfer");
    assert.isAbove(plan.expectedCpEt, 10, "all residual energy should go to local upgrading");
  });

  it("stops transfers once RCL 6 labs are saturated", () => {
    const saturatedCap = makeRcl5SenderGraph({
      bankDist: 20,
      energyDemand: { valuePerEnergy: 1.35, capEt: 0 }
    });
    const planZeroCap = planRoom(saturatedCap);
    assert.lengthOf(
      planZeroCap.ops.filter(o => o.kind === "haul" && o.inputs.toNodeId === "bank:W2N1"),
      0
    );

    const saturatedVal = makeRcl5SenderGraph({
      bankDist: 20,
      energyDemand: { valuePerEnergy: 0.91, capEt: 10 }
    });
    const planLowVal = planRoom(saturatedVal);
    assert.lengthOf(
      planLowVal.ops.filter(o => o.kind === "haul" && o.inputs.toNodeId === "bank:W2N1"),
      0
    );
    assert.isAbove(planLowVal.expectedCpEt, 10);
  });

  it("picks the higher-scoring hub first when two RCL 6 hubs compete", () => {
    const graph = makeRcl5SenderGraph({
      bankDist: 20,
      energyDemand: { valuePerEnergy: 1.2, capEt: 16 }
    });
    const stor = (roomName: string, energy: number) =>
      ({
        id: `stor_${roomName}`,
        structureType: "storage",
        pos: { x: 26, y: 26, roomName },
        store: { energy, getFreeCapacity: () => Math.max(0, 1000000 - energy), getUsedCapacity: () => energy }
      }) as unknown as StructureStorage;
    const betterHub = {
      id: "bank:W1N2",
      kind: "bank",
      room: "W1N2",
      x: 25,
      y: 25,
      bufferedEnergy: 20000,
      inflowEt: 0,
      energyDemand: { valuePerEnergy: 1.45, capEt: 16 },
      piles: [],
      stores: [stor("W1N2", 20000)],
      edges: {}
    } as unknown as WorldNode;
    graph.nodes[betterHub.id] = betterHub;
    graph.rooms.W1N2 = {
      rcl: 6,
      rclProgress: 400000,
      rclProgressTotal: C.CONTROLLER_LEVELS[6],
      energyAvailable: 2300,
      energyCapacityAvailable: 2300,
      creeps: []
    };
    graph.spawnNode!.edges[betterHub.id] = { dist: 20, steps: 20, swamp: 0 };
    graph.banks!.push(betterHub);

    const plan = planRoom(graph);
    const toBetter = plan.ops
      .filter((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === "bank:W1N2")
      .reduce((s, o) => s + o.inputs.supply.rate, 0);
    const toWorse = plan.ops
      .filter((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === "bank:W2N1")
      .reduce((s, o) => s + o.inputs.supply.rate, 0);
    assert.isAbove(toBetter, toWorse, "should prioritize higher valuePerEnergy hub W1N2 over W2N1");
    assert.isAtLeast(toBetter, 8);
  });

  it("picks the closer hub when haul loss flips the net score ranking", () => {
    const graph = makeRcl5SenderGraph({
      bankDist: 10,
      energyDemand: { valuePerEnergy: 1.25, capEt: 12 }
    });
    const stor = (roomName: string, energy: number) =>
      ({
        id: `stor_${roomName}`,
        structureType: "storage",
        pos: { x: 26, y: 26, roomName },
        store: { energy, getFreeCapacity: () => Math.max(0, 1000000 - energy), getUsedCapacity: () => energy }
      }) as unknown as StructureStorage;
    const farHighVal = {
      id: "bank:W1N2",
      kind: "bank",
      room: "W1N2",
      x: 25,
      y: 25,
      bufferedEnergy: 20000,
      inflowEt: 0,
      energyDemand: { valuePerEnergy: 1.35, capEt: 12 },
      piles: [],
      stores: [stor("W1N2", 20000)],
      edges: {}
    } as unknown as WorldNode;
    graph.nodes[farHighVal.id] = farHighVal;
    graph.rooms.W1N2 = {
      rcl: 6,
      rclProgress: 400000,
      rclProgressTotal: C.CONTROLLER_LEVELS[6],
      energyAvailable: 2300,
      energyCapacityAvailable: 2300,
      creeps: []
    };
    graph.spawnNode!.edges[farHighVal.id] = { dist: 150, steps: 150, swamp: 0 };
    graph.banks!.push(farHighVal);

    const plan = planRoom(graph);
    const toNear = plan.ops
      .filter((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === "bank:W2N1")
      .reduce((s, o) => s + o.inputs.supply.rate, 0);
    const toFar = plan.ops
      .filter((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === "bank:W1N2")
      .reduce((s, o) => s + o.inputs.supply.rate, 0);
    assert.isAbove(toNear, toFar, "closer hub W2N1 should beat farther W1N2 after haul loss");
    assert.isAtLeast(toNear, 10);
  });

  it("tilts treasury drip subsidies toward higher-ranked rooms without double-counting roomRank", () => {
    const avg = (40 + 20) / 2;
    const goodScale = rankDripScale(40, avg);
    const badScale = rankDripScale(20, avg);
    assert.isAbove(goodScale, badScale);

    const goodPolicy = defaultRoomCreditPolicy(6, false, true, false, goodScale);
    const badPolicy = defaultRoomCreditPolicy(6, false, true, false, badScale);
    assert.isAbove(goodPolicy.dripWeight ?? 0, badPolicy.dripWeight ?? 0);
    assert.closeTo(goodPolicy.dripWeight ?? 0, DEFAULT_GROWTH_DRIP_WEIGHT * (40 / 30), 1e-6);
    assert.closeTo(badPolicy.dripWeight ?? 0, DEFAULT_GROWTH_DRIP_WEIGHT * (20 / 30), 1e-6);

    assert.strictEqual(rankDripScale(1000, 30), MAX_RANK_DRIP_SCALE);
    assert.strictEqual(rankDripScale(1, 30), MIN_RANK_DRIP_SCALE);
    assert.strictEqual(rankDripScale(undefined, 30), 1);
    assert.strictEqual(rankDripScale(30, undefined), 1);
  });

  it("foreignEnergyDemand wires owned RCL 6+ lab rooms into planRoom and returns undefined when ineligible or saturated", () => {
    const makeRoom = (opts: { rcl: number; my?: boolean; terminal?: boolean; labs: number; sources?: number }) =>
      ({
        controller: { my: opts.my ?? true, level: opts.rcl },
        terminal: opts.terminal === false ? undefined : { my: true },
        find: (kind: FindConstant) => {
          if (kind === FIND_MY_STRUCTURES) {
            return Array.from({ length: opts.labs }, () => ({ structureType: STRUCTURE_LAB }));
          }
          if (kind === FIND_SOURCES) {
            return Array.from({ length: opts.sources ?? 2 }, () => ({}));
          }
          return [];
        }
      }) as unknown as Room;

    assert.isUndefined(foreignEnergyDemand(makeRoom({ rcl: 5, labs: 3 }), { expectedMinedEt: 10 }));
    assert.isUndefined(foreignEnergyDemand(makeRoom({ rcl: 8, labs: 10 }), { expectedMinedEt: 10 }));
    assert.isUndefined(foreignEnergyDemand(makeRoom({ rcl: 6, labs: 2 }), { expectedMinedEt: 10 }));
    assert.isUndefined(foreignEnergyDemand(makeRoom({ rcl: 6, labs: 3, terminal: false }), { expectedMinedEt: 10 }));
    assert.isUndefined(foreignEnergyDemand(makeRoom({ rcl: 6, labs: 3, my: false }), { expectedMinedEt: 10 }));
    assert.isUndefined(foreignEnergyDemand(makeRoom({ rcl: 6, labs: 3 }), { expectedMinedEt: 30 }));

    const demand = foreignEnergyDemand(makeRoom({ rcl: 6, labs: 3 }), { expectedMinedEt: 12 });
    assert.isOk(demand);
    assert.isAbove(demand!.valuePerEnergy, 1.2);
    assert.isAbove(demand!.capEt, 5);

    const graph = makeRcl5SenderGraph({ bankDist: 20, energyDemand: demand });
    const plan = planRoom(graph);
    const hauls = plan.ops.filter((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === "bank:W2N1");
    assert.isAtLeast(hauls.length, 1);
    const sentEt = hauls.reduce((s, o) => s + o.inputs.supply.rate, 0);
    assert.isAtMost(sentEt, demand!.capEt + 0.5);
    assert.isAbove(plan.expectedCpEt, 4);
  });

  it("keeps energyDemand active seamlessly through building unlocked RCL 6 terminal/labs and RCL 7 spawn/labs", () => {
    assert.isFalse(milestoneComplete(6, { rcl: 5, hasTerminal: false, labs: 0 }));
    assert.isFalse(milestoneComplete(6, { rcl: 6, hasTerminal: true, labs: 2 }));
    assert.isFalse(milestoneComplete(6, { rcl: 6, hasTerminal: false, labs: 3 }));
    assert.isTrue(milestoneComplete(6, { rcl: 6, hasTerminal: true, labs: 3 }));

    assert.isFalse(milestoneComplete(7, { rcl: 6, hasTerminal: true, labs: 3, spawns: 1 }));
    assert.isFalse(milestoneComplete(7, { rcl: 7, hasTerminal: true, labs: 6, spawns: 1 }));
    assert.isFalse(milestoneComplete(7, { rcl: 7, hasTerminal: true, labs: 5, spawns: 2 }));
    assert.isTrue(milestoneComplete(7, { rcl: 7, hasTerminal: true, labs: 6, spawns: 2 }));

    const upgradingR6 = roomEnergyDemand({ rcl: 5, hasTerminal: false, labs: 0, ownEnergyEt: 15, milestoneTargetRcl: 6 });
    const buildingR6 = roomEnergyDemand({ rcl: 6, hasTerminal: false, labs: 1, ownEnergyEt: 15, milestoneTargetRcl: 6 });
    assert.deepEqual(buildingR6, upgradingR6, "external EnergyDemand is interchangeable during upgrade and build");

    const doneR6 = roomEnergyDemand({ rcl: 6, hasTerminal: true, labs: 3, ownEnergyEt: 30, milestoneTargetRcl: 6 });
    assert.strictEqual(doneR6.capEt, 0, "demand drops cleanly once milestone stands and labs are saturated");

    const makeBuildingRoom = (opts: { rcl: number; terminal: boolean; labs: number; spawns: number; sites: StructureConstant[] }) =>
      ({
        controller: { my: true, level: opts.rcl },
        terminal: opts.terminal ? { my: true } : undefined,
        find: (kind: FindConstant) => {
          if (kind === FIND_MY_STRUCTURES) return Array.from({ length: opts.labs }, () => ({ structureType: STRUCTURE_LAB }));
          if (kind === FIND_MY_SPAWNS) return Array.from({ length: opts.spawns }, () => ({}));
          if (kind === FIND_MY_CONSTRUCTION_SITES) {
            return opts.sites.map(structureType => ({ structureType, progress: 1000, progressTotal: 15000 }));
          }
          if (kind === FIND_SOURCES) return [{}, {}];
          return [];
        }
      }) as unknown as Room;

    const r6Build = foreignEnergyDemand(
      makeBuildingRoom({ rcl: 6, terminal: false, labs: 1, spawns: 1, sites: [STRUCTURE_TERMINAL, STRUCTURE_LAB] }),
      { expectedMinedEt: 30 }
    );
    assert.isOk(r6Build, "RCL 6 room building terminal/labs should still advertise demand");
    assert.isAbove(r6Build!.valuePerEnergy, 1.1);

    const r7Build = foreignEnergyDemand(
      makeBuildingRoom({ rcl: 7, terminal: true, labs: 3, spawns: 1, sites: [STRUCTURE_SPAWN] }),
      { expectedMinedEt: 60 }
    );
    assert.isOk(r7Build, "RCL 7 room building 2nd spawn should still advertise demand");
    assert.isAbove(r7Build!.valuePerEnergy, 1.1);

    const r7Done = foreignEnergyDemand(
      makeBuildingRoom({ rcl: 7, terminal: true, labs: 6, spawns: 2, sites: [] }),
      { expectedMinedEt: 80 }
    );
    assert.isUndefined(r7Done, "once 2nd spawn + 6 labs stand and room is saturated, demand stops");
  });

  it("pickPreRcl6Hub picks the most central/highest-ranked RCL 5 room and drops once a hub finishes RCL 6 terminal+labs", () => {
    const mk = (name: string, rcl: number, progress: number, terminal = false, labs = 0) =>
      ({
        name,
        controller: { my: true, level: rcl, progress },
        terminal: terminal ? { my: true } : undefined,
        find: (kind: FindConstant) => {
          if (kind === FIND_MY_STRUCTURES) return Array.from({ length: labs }, () => ({ structureType: STRUCTURE_LAB }));
          if (kind === FIND_MY_SPAWNS) return [{}];
          if (kind === FIND_MY_CONSTRUCTION_SITES) return [];
          if (kind === FIND_SOURCES) return [{}, {}];
          return [];
        }
      }) as unknown as Room;

    const allR5: Record<string, Room> = {
      W2N2: mk("W2N2", 5, 600000),
      W2N1: mk("W2N1", 5, 500000),
      W2N0: mk("W2N0", 5, 500000),
      W1N2: mk("W1N2", 5, 500000),
      W1N1: mk("W1N1", 5, 450000),
      W1N0: mk("W1N0", 5, 500000)
    };
    const picked = pickPreRcl6Hub(allR5, {
      W1N1: { mean: 40 },
      W2N1: { mean: 30 },
      W1N2: { mean: 30 }
    });
    assert.strictEqual(picked, "W1N1", "highest-ranked central room with max neighbors within range 2 wins");

    // Once W1N1 levels to 6 without terminal/labs, it stays locked as the hub until built.
    const buildingHub = { ...allR5, W1N1: mk("W1N1", 6, 0, false, 1) };
    assert.strictEqual(pickPreRcl6Hub(buildingHub), "W1N1");
    const hubDemand = foreignEnergyDemand(buildingHub.W1N1, { expectedMinedEt: 20 }, undefined, "W1N1");
    assert.isOk(hubDemand);
    assert.isAbove(hubDemand!.valuePerEnergy, 1.1);

    // Once W1N1 finishes terminal + 3 labs, pre-RCL6 hub selection turns off cleanly.
    const readyHub = { ...allR5, W1N1: mk("W1N1", 6, 0, true, 3) };
    assert.isUndefined(pickPreRcl6Hub(readyHub));
  });
});
