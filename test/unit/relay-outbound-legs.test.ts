/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { relayLegs } from "../../src/ops/sites";
import { computeBestRelaySpot } from "../../src/ops/placement";
import { planRoom } from "../../src/ops/planner";
import type { OpOf } from "../../src/ops/contract";
import type { NodeGraph, Op, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installEnv(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  const exitTile = { x: 49, y: 25, roomName: "W1N1" };
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {
      W1N1: {
        name: "W1N1",
        findExitTo: (to: string) => (to === "W0N1" ? C.FIND_EXIT_RIGHT : C.ERR_NO_PATH),
        find: (kind: FindConstant) => (kind === C.FIND_EXIT_RIGHT ? [exitTile] : [])
      }
    },
    market: {
      getAllOrders: () => [],
      getHistory: () => [],
      calcTransactionCost: (amount: number, from: string, to: string) =>
        from === to ? 0 : Math.ceil(amount * (1 - Math.exp(-1 / 30)))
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

function makeHaulOp(fromId: string, toId: string, rate: number): Op {
  return {
    id: `haul:${fromId}->${toId}`,
    kind: "haul",
    room: "W1N1",
    priority: 50,
    target: 1,
    replaceLead: 10,
    inputs: {
      spawnNodeId: "spawn:W1N1",
      supply: { good: "energy", at: fromId, rate },
      toNodeId: toId,
      dist: 40,
      crew: {
        good: "crew",
        at: "spawn:W1N1",
        rate: 1,
        body: { work: 0, carry: 10, move: 10 },
        walk: 1,
        arrivalTtl: 1499,
        deliveryTicks: 60,
        spawnNodeId: "spawn:W1N1"
      }
    },
    score: {
      gives: [{ good: "energy", at: toId, rate }],
      energyEt: 0.7,
      spawnPartsEt: 0.01,
      cpuPerBody: 0.2
    }
  } as unknown as Op;
}

function makeOutboundGraph(withSpawnLink: boolean, bankDist = 20, energyDemand?: { valuePerEnergy: number; capEt: number }): NodeGraph {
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
    edges: {},
    ...(withSpawnLink ? { link: { pos: { x: 24, y: 25, roomName: "W1N1" } } } : {})
  } as unknown as WorldNode;
  const ctrlNode = {
    id: "ctrl:W1N1",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 12,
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
    x: 15,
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
    x: 15,
    y: 35,
    spots: 3,
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    edges: {}
  } as unknown as WorldNode;
  const foreignBank = {
    id: "bank:W0N1",
    kind: "bank",
    room: "W0N1",
    x: 25,
    y: 25,
    bufferedEnergy: 20000,
    inflowEt: 0,
    energyDemand,
    piles: [],
    stores: [stor("W0N1", 20000)],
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
  setEdge(spawnNode, foreignBank, bankDist);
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
      W0N1: {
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
      [foreignBank.id]: foreignBank
    },
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [s1, s2],
    relayNodes: [],
    mineralNode: null,
    terminalNode: null,
    banks: [foreignBank],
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

describe("RELAY-OUTBOUND-LEGS: outbound vassal border relay links", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installEnv();
  });
  afterEach(() => {
    restore();
  });

  it("collects outbound spawn.link -> foreign bank haul legs toward the hub exit", () => {
    const graph = makeOutboundGraph(true);
    const legs = relayLegs(graph, [makeHaulOp("spawn:W1N1", "bank:W0N1", 10)]);
    assert.lengthOf(legs, 1);
    assert.strictEqual(legs[0].destId, "spawn:W1N1");
    assert.strictEqual(legs[0].entryX, 49);
    assert.strictEqual(legs[0].entryY, 25);
    assert.strictEqual(legs[0].destLinkX, 24);
    assert.strictEqual(legs[0].destLinkY, 25);
    assert.strictEqual(legs[0].flowEt, 10);
  });

  it("skips outbound legs when spawnNode has no link or target is local", () => {
    const noLink = makeOutboundGraph(false);
    assert.lengthOf(relayLegs(noLink, [makeHaulOp("spawn:W1N1", "bank:W0N1", 10)]), 0);

    const withLink = makeOutboundGraph(true);
    assert.lengthOf(relayLegs(withLink, [makeHaulOp("spawn:W1N1", "ctrl:W1N1", 10)]), 0);
    assert.lengthOf(relayLegs(withLink, []), 0);
  });

  it("places the outbound border relay link toward the hub exit", () => {
    const graph = makeOutboundGraph(true);
    const legs = relayLegs(graph, [makeHaulOp("spawn:W1N1", "bank:W0N1", 12)]);
    const spot = computeBestRelaySpot(graph, legs);
    assert.isNotNull(spot);
    assert.isAbove(spot!.x, graph.spawnNode!.x, "relay link should sit toward the east exit (W0N1)");
    assert.isAbove(spot!.score, 0.25);

    assert.isNull(computeBestRelaySpot(graph, []));
  });

  it("shortening the bank haul via a border relay unlocks profitable demandAid to the hub", () => {
    const demand = { valuePerEnergy: 1.35, capEt: 8 };
    const longPlan = planRoom(makeOutboundGraph(true, 220, demand));
    assert.lengthOf(
      longPlan.ops.filter(o => o.kind === "haul" && o.inputs.toNodeId === "bank:W0N1"),
      0,
      "unrelayed long haul should exceed loss threshold"
    );

    const shortPlan = planRoom(makeOutboundGraph(true, 25, demand));
    const hauls = shortPlan.ops.filter((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === "bank:W0N1");
    assert.isAtLeast(hauls.length, 1, "relayed shorter haul should be profitable and planned");
    assert.isAtMost(hauls.reduce((s, o) => s + o.inputs.supply.rate, 0), demand.capEt + 0.5);
  });
});
