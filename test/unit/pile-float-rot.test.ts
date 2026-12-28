import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, WorldNode } from "../../src/ops/types";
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
    market: { getAllOrders: () => [], getHistory: () => [] },
    map: {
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

function unstoredSendGraph(dist: number, childEnergy: number): NodeGraph {
  const stor = {
    id: "stor_W0N1",
    structureType: "storage",
    pos: { x: 26, y: 26, roomName: "W0N1" },
    store: { energy: 300000, getFreeCapacity: () => 700000, getUsedCapacity: () => 300000 }
  } as unknown as StructureStorage;
  const spawnNode = {
    id: "spawn:W0N1",
    kind: "spawn",
    room: "W0N1",
    x: 25,
    y: 25,
    bufferedEnergy: 300000,
    piles: [],
    stores: [stor],
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const ctrlNode = {
    id: "ctrl:W0N1",
    kind: "controller",
    room: "W0N1",
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    controller: { level: 8, ticksToDowngrade: 20000 },
    edges: {}
  } as unknown as WorldNode;
  const childSpawn = {
    id: "spawn:W0N2",
    kind: "spawn",
    room: "W0N2",
    x: 25,
    y: 25,
    bufferedEnergy: childEnergy,
    inflowEt: 0,
    piles: [],
    stores: [],
    edges: {}
  } as unknown as WorldNode;
  const childCtrl = {
    id: "ctrl:W0N2",
    kind: "controller",
    room: "W0N2",
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    controller: { level: 1, ticksToDowngrade: 20000 },
    edges: {}
  } as unknown as WorldNode;
  spawnNode.edges[ctrlNode.id] = { dist: 15, steps: 15, roaded: true, tiles: 0 };
  ctrlNode.edges[spawnNode.id] = spawnNode.edges[ctrlNode.id];
  spawnNode.edges[childSpawn.id] = { dist, steps: dist, roaded: false, tiles: 0 };
  const s1 = {
    id: "src:W0N1:1",
    kind: "source",
    room: "W0N1",
    x: 14,
    y: 21,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    edges: {
      [spawnNode.id]: { dist: 11, steps: 11, roaded: true, tiles: 0 },
      [ctrlNode.id]: { dist: 20, steps: 20, roaded: false, tiles: 0 }
    }
  } as unknown as WorldNode;
  spawnNode.edges[s1.id] = s1.edges[spawnNode.id];
  ctrlNode.edges[s1.id] = s1.edges[ctrlNode.id];
  const creep = (name: string, job: string, work: number, carry: number, move: number) => ({
    name,
    room: { name: "W0N1" },
    body: [
      ...Array(work).fill({ type: "work", hits: 100 }),
      ...Array(carry).fill({ type: "carry", hits: 100 }),
      ...Array(move).fill({ type: "move", hits: 100 })
    ],
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => carry * 50 },
    spawning: false,
    ticksToLive: 1400,
    getActiveBodyparts: (t: string) => (t === "work" ? work : t === "carry" ? carry : t === "move" ? move : 0),
    memory: { job }
  });
  return {
    tick: 1000,
    roomName: "W0N1",
    rooms: {
      W0N1: {
        rcl: 8,
        energyAvailable: 12900,
        energyCapacityAvailable: 12900,
        creeps: [creep("m1", `mine:${s1.id}`, 5, 0, 1), creep("h1", `haul:${s1.id}->spawn:W0N1`, 0, 5, 5)]
      }
    },
    spawnNode,
    controllerNode: ctrlNode,
    sourceNodes: [s1],
    miningRoomOf: { [s1.id]: "W0N1" },
    controllerNodes: [ctrlNode, childCtrl],
    relayNodes: [],
    banks: [childSpawn],
    terminalTargets: [],
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [s1.id]: s1, [childSpawn.id]: childSpawn, [childCtrl.id]: childCtrl },
    built: { extension: 60, storage: 1, tower: 6, container: 5, link: 6 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    containerPositions: new Set(),
    hasStorage: true,
    spawnCount: 3
  } as unknown as NodeGraph;
}

describe("PILE-FLOAT-ROT: dynamic ground-pile cap for unstored fed rooms", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    restore?.();
  });

  it("caps W0N1 -> W0N2 @ d=56 (653e on ground) at <=55 e/t instead of 133 e/t", () => {
    const plan = planRoom(unstoredSendGraph(56, 653));
    const send = plan.ops.find(o => o.kind === "haul" && o.inputs.toNodeId === "spawn:W0N2");
    assert.isOk(send, `expected send op (chains: ${plan.chains.join(" | ")})`);
    assert.isAtMost(send!.score.gives[0].rate, 55, `oversized unstored send: ${send!.score.gives[0].rate.toFixed(1)} e/t`);
  });

  it("stops sending to a far (d=100) unstored room once its ground pile reaches 10,000e", () => {
    const plan = planRoom(unstoredSendGraph(100, 10000));
    const send = plan.ops.find(o => o.kind === "haul" && o.inputs.toNodeId === "spawn:W0N2");
    assert.isUndefined(send, `expected no send at 10,000e pile (got ${send?.score.gives[0].rate})`);
  });
});
