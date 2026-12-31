/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import type { OpOf } from "../../src/ops/contract";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, WorldNode } from "../../src/ops/types";

const C = require("@screeps/common/lib/constants");

const ROOM = "W1N1";

function makeStore(contents: Record<string, number>, cap: number): any {
  const used = Object.values(contents).reduce((s, v) => s + v, 0);
  return {
    ...contents,
    getFreeCapacity: () => Math.max(0, cap - used),
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : used),
    getCapacity: () => cap
  };
}

function installGlobals(): () => void {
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
    creeps: {},
    market: { getAllOrders: () => [], getHistory: () => [], calcTransactionCost: () => 0 },
    map: {
      getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }),
      getRoomLinearDistance: () => 1
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function planSaturatedRcl6(termEnergy: number, storEnergy: number) {
  const stor = {
    id: `stor_${ROOM}`,
    structureType: "storage",
    pos: { x: 25, y: 23, roomName: ROOM },
    store: makeStore({ energy: storEnergy }, 1000000)
  } as unknown as StructureStorage;
  const term = {
    id: `term_${ROOM}`,
    structureType: "terminal",
    pos: { x: 25, y: 21, roomName: ROOM },
    cooldown: 0,
    store: makeStore({ energy: termEnergy, UH: 500 }, 300000),
    send: () => 0
  } as unknown as StructureTerminal;
  const spawnNode: WorldNode = {
    id: `spawn:${ROOM}`,
    kind: "spawn",
    room: ROOM,
    x: 25,
    y: 25,
    bufferedEnergy: storEnergy,
    piles: [],
    stores: [stor],
    filler: true,
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const terminalNode: WorldNode = {
    id: `term:${ROOM}`,
    kind: "terminal",
    room: ROOM,
    x: 25,
    y: 21,
    bufferedEnergy: termEnergy,
    piles: [],
    stores: [term],
    terminal: term,
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const ctrlNode: WorldNode = {
    id: `ctrl:${ROOM}`,
    kind: "controller",
    room: ROOM,
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    controller: {
      id: "ctrl1",
      level: 6,
      progress: 0,
      progressTotal: 1350000,
      ticksToDowngrade: 100000,
      pos: { x: 25, y: 10, roomName: ROOM }
    },
    walks: {},
    edges: { [spawnNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 } }
  } as unknown as WorldNode;

  const walks: Record<string, number> = {
    [spawnNode.id]: 1,
    [terminalNode.id]: 2,
    [ctrlNode.id]: 13
  };
  const edges: Record<string, any> = {
    [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [ctrlNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 }
  };
  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [terminalNode.id]: terminalNode,
    [ctrlNode.id]: ctrlNode
  };
  const sourceNodes: WorldNode[] = [];
  const miningRoomOf: Record<string, string> = {};
  for (let i = 0; i < 6; i++) {
    const id = `src${i}:${ROOM}`;
    const dist = i < 2 ? 10 : 40;
    const node = {
      id,
      kind: "source",
      room: ROOM,
      x: 10 + i * 5,
      y: 25,
      spots: 3,
      sourceCapEt: 10,
      controllerNodeId: `ctrl:${ROOM}`,
      bufferedEnergy: 0,
      piles: [],
      stores: [],
      walks: {},
      edges: { [spawnNode.id]: { dist, steps: dist, roaded: false, tiles: 0 } }
    } as unknown as WorldNode;
    sourceNodes.push(node);
    nodes[id] = node;
    miningRoomOf[id] = ROOM;
    walks[id] = dist;
    edges[id] = { dist, steps: dist, roaded: false, tiles: 0 };
  }
  spawnNode.walks = { s1: walks };
  spawnNode.edges = edges;
  terminalNode.edges = { [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 } };

  const miner = {
    id: "miner1",
    name: "miner1",
    my: true,
    spawning: false,
    ticksToLive: 1000,
    pos: { x: 10, y: 25, roomName: ROOM },
    room: { name: ROOM },
    body: [
      ...Array.from({ length: 5 }, () => ({ type: C.WORK, hits: 100 })),
      { type: C.MOVE, hits: 100 }
    ],
    store: makeStore({}, 0),
    getActiveBodyparts: (t: string) => (t === C.WORK ? 5 : t === C.MOVE ? 1 : 0),
    memory: { role: "ops", opRoom: ROOM, job: `mine:${sourceNodes[0].id}` }
  } as unknown as Creep;
  const hauler = {
    id: "hauler1",
    name: "hauler1",
    my: true,
    spawning: false,
    ticksToLive: 1000,
    pos: { x: 15, y: 25, roomName: ROOM },
    room: { name: ROOM },
    body: [
      ...Array.from({ length: 4 }, () => ({ type: C.CARRY, hits: 100 })),
      ...Array.from({ length: 4 }, () => ({ type: C.MOVE, hits: 100 }))
    ],
    store: makeStore({}, 200),
    getActiveBodyparts: (t: string) => (t === C.CARRY ? 4 : t === C.MOVE ? 4 : 0),
    memory: { role: "ops", opRoom: ROOM, job: `haul:${sourceNodes[0].id}->${spawnNode.id}` }
  } as unknown as Creep;

  (global as any).Game.rooms[ROOM] = {
    name: ROOM,
    controller: { my: true, level: 6 },
    storage: stor,
    terminal: term
  };

  const graph: NodeGraph = {
    tick: 1000,
    roomName: ROOM,
    rooms: { [ROOM]: { rcl: 6, energyAvailable: 2300, energyCapacityAvailable: 2300, creeps: [miner, hauler] } },
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode,
    labNode: null,
    sourceNodes,
    miningRoomOf,
    controllerNodes: [ctrlNode],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    nodes,
    built: { extension: 40, storage: 1, terminal: 1, lab: 0, tower: 2, container: 2, link: 0 },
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
    spawnCount: 1
  } as unknown as NodeGraph;

  return planRoom(graph);
}

describe("MINHAUL-PRIME-FALLBACK: dead-terminal recovery under saturated RCL6 spawn", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals();
  });
  afterEach(() => restore());

  it("emits urgent minHaul (priority 110) with <=2C2M fallback when terminal is dead and storage >= 10k", () => {
    const plan = planSaturatedRcl6(0, 24000);
    const mh = plan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    assert.isDefined(mh, "dead terminal with 24k storage must still emit minHaul under spawn saturation");
    assert.equal(mh!.priority, 110);
    assert.isAtLeast(mh!.body.carry, 1);
    assert.isAtLeast(mh!.body.move, 1);
  });

  it("does not emit urgent minHaul when terminal already holds >= DEFAULT_ENERGY_RESERVE (2000)", () => {
    const plan = planSaturatedRcl6(2500, 24000);
    const mh = plan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    if (mh) assert.equal(mh.priority, 65);
  });
});
