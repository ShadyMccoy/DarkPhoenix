/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { DEFAULT_ENERGY_RESERVE } from "../../src/ops/boostShare";
import type { OpOf } from "../../src/ops/contract";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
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
      calcTransactionCost: () => 0
    },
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

function makeStore(contents: Record<string, number>, cap: number): any {
  const used = Object.values(contents).reduce((s, v) => s + v, 0);
  return {
    ...contents,
    getFreeCapacity: () => Math.max(0, cap - used),
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : used),
    getCapacity: () => cap
  };
}

function makeGraph(opts: {
  storageEnergy: number;
  termEnergy: number;
  termGoods?: Record<string, number>;
  rcl?: number;
}): NodeGraph {
  const room = "W0N0";
  const rcl = opts.rcl ?? 6;
  const budget = 2300;
  const stor: StructureStorage = {
    id: `stor_${room}`,
    structureType: "storage",
    pos: { x: 25, y: 23, roomName: room },
    store: makeStore({ energy: opts.storageEnergy }, 1000000)
  } as unknown as StructureStorage;
  const termContents: Record<string, number> = { energy: opts.termEnergy, ...(opts.termGoods ?? {}) };
  const term: StructureTerminal = {
    id: `term_${room}`,
    structureType: "terminal",
    pos: { x: 25, y: 21, roomName: room },
    cooldown: 0,
    store: makeStore(termContents, 300000),
    send: () => 0
  } as unknown as StructureTerminal;

  const spawnNode: WorldNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 25,
    y: 25,
    bufferedEnergy: opts.storageEnergy,
    piles: [],
    stores: [stor],
    filler: true,
    walks: {},
    edges: {}
  } as unknown as WorldNode;

  const terminalNode: WorldNode = {
    id: `term:${room}`,
    kind: "terminal",
    room,
    x: 25,
    y: 21,
    bufferedEnergy: opts.termEnergy,
    piles: [],
    stores: [term],
    terminal: term,
    walks: {},
    edges: {}
  } as unknown as WorldNode;

  const sourceNode: WorldNode = {
    id: `src1:${room}`,
    kind: "source",
    room,
    x: 35,
    y: 25,
    spots: 3,
    sourceCapEt: 10,
    controllerNodeId: `ctrl:${room}`,
    bufferedEnergy: 0,
    piles: [],
    stores: [
      {
        id: "cont1",
        structureType: "container",
        pos: { x: 34, y: 25, roomName: room },
        store: makeStore({ energy: 0 }, 2000)
      }
    ],
    walks: {},
    edges: {
      [spawnNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 },
      [`ctrl:${room}`]: { dist: 15, steps: 15, roaded: false, tiles: 0 }
    }
  } as unknown as WorldNode;

  const controllerNode: WorldNode = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [
      {
        id: "cont2",
        structureType: "container",
        pos: { x: 25, y: 12, roomName: room },
        store: makeStore({ energy: 0 }, 2000)
      }
    ],
    controller: {
      id: "ctrl1",
      level: rcl,
      progress: 0,
      progressTotal: 1350000,
      ticksToDowngrade: 100000,
      pos: { x: 25, y: 10, roomName: room }
    },
    walks: {},
    edges: {
      [spawnNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 },
      [sourceNode.id]: { dist: 15, steps: 15, roaded: false, tiles: 0 }
    }
  } as unknown as WorldNode;

  spawnNode.walks = {
    s1: {
      [spawnNode.id]: 1,
      [terminalNode.id]: 2,
      [sourceNode.id]: 10,
      [controllerNode.id]: 13
    }
  };
  spawnNode.edges = {
    [sourceNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 },
    [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [controllerNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 }
  };
  terminalNode.edges = {
    [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 }
  };

  const fakeCreep = {
    id: "miner1",
    name: "miner1",
    my: true,
    spawning: false,
    ticksToLive: 1000,
    pos: { x: 34, y: 25, roomName: room },
    room: { name: room },
    body: [
      ...Array.from({ length: 5 }, () => ({ type: "work", hits: 100 })),
      ...Array.from({ length: 1 }, () => ({ type: "move", hits: 100 }))
    ],
    store: makeStore({}, 0),
    getActiveBodyparts: (t: string) => (t === "work" ? 5 : t === "move" ? 1 : 0),
    memory: { role: "ops", home: room, job: `mine:${sourceNode.id}` }
  } as unknown as Creep;

  const fakeHauler = {
    id: "hauler1",
    name: "hauler1",
    my: true,
    spawning: false,
    ticksToLive: 1000,
    pos: { x: 30, y: 25, roomName: room },
    room: { name: room },
    body: [
      ...Array.from({ length: 4 }, () => ({ type: "carry", hits: 100 })),
      ...Array.from({ length: 4 }, () => ({ type: "move", hits: 100 }))
    ],
    store: makeStore({}, 200),
    getActiveBodyparts: (t: string) => (t === "carry" ? 4 : t === "move" ? 4 : 0),
    memory: { role: "ops", home: room, job: `roadHaul:${sourceNode.id}->${spawnNode.id}` }
  } as unknown as Creep;

  (global as any).Game.rooms[room] = {
    name: room,
    controller: { my: true, level: rcl },
    storage: stor,
    terminal: term
  };

  return {
    tick: 1000,
    roomName: room,
    rooms: { [room]: { rcl, energyAvailable: budget, energyCapacityAvailable: budget, creeps: [fakeCreep, fakeHauler] } },
    spawnNode,
    controllerNode,
    terminalNode,
    sourceNodes: [sourceNode],
    miningRoomOf: { [sourceNode.id]: room },
    controllerNodes: [controllerNode],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    nodes: {
      [spawnNode.id]: spawnNode,
      [terminalNode.id]: terminalNode,
      [sourceNode.id]: sourceNode,
      [controllerNode.id]: controllerNode
    },
    built: { extension: 40, storage: 1, terminal: 1, tower: 2, container: 2, link: 0 },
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
}

describe("TERM-FUEL-PRIME: standing terminal shipping-energy buffer", () => {
  let restore: () => void;

  beforeEach(() => {
    restore = installConstants();
  });

  afterEach(() => {
    restore();
  });

  it("emits minHaul to prime a stalled terminal above DEFAULT_ENERGY_RESERVE when storage has spare energy", () => {
    const graph = makeGraph({ storageEnergy: 50000, termEnergy: 200, termGoods: { GH: 3000 } });
    const plan = planRoom(graph);
    const minHaul = plan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    assert.isDefined(
      minHaul,
      `expected minHaul op, got ops=${plan.ops.map(o => o.id).join(",")} chains=${plan.chains.join(" | ")}`
    );
    assert.isAbove(minHaul!.inputs.fuel, DEFAULT_ENERGY_RESERVE);
  });

  it("keeps primed terminal energy and does not unload it back to storage when idle", () => {
    const graph = makeGraph({ storageEnergy: 50000, termEnergy: 3000 });
    const plan = planRoom(graph);
    const minHaul = plan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    const unload = plan.ops.find(
      (o): o is OpOf<"haul"> =>
        o.kind === "haul" && o.inputs.supply.at === graph.terminalNode!.id && o.inputs.toNodeId === graph.spawnNode.id
    );
    assert.isUndefined(minHaul, "already at standing fuel buffer");
    assert.isUndefined(unload, "must not drain standing shipping buffer back to storage");
  });

  it("uses hysteresis between floor and target so minHaul does not thrash", () => {
    const graph = makeGraph({ storageEnergy: 50000, termEnergy: 2500 });
    const cold = planRoom(graph);
    assert.isUndefined(
      cold.ops.find(o => o.kind === "minHaul"),
      "should not respawn minHaul inside hysteresis band"
    );

    const prior: OpPlan = {
      ...cold,
      ops: [
        {
          id: `minHaul:${graph.terminalNode!.id}`,
          kind: "minHaul",
          retiring: false
        } as any
      ]
    };
    const warm = planRoom(graph, prior);
    const minHaul = warm.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    assert.isDefined(minHaul, "active minHaul should finish priming up to target");
    assert.equal(minHaul!.inputs.fuel, 3000);
  });

  it("does not prime low-energy / poor rooms", () => {
    const graph = makeGraph({ storageEnergy: 2500, termEnergy: 200, termGoods: { GH: 3000 } });
    const plan = planRoom(graph);
    const minHaul = plan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    assert.isUndefined(minHaul, "poor room must not divert storage energy to standing terminal fuel");
  });

  it("preserves the standing shipping buffer when unloading excess energy from an idle terminal", () => {
    const graph = makeGraph({ storageEnergy: 50000, termEnergy: 10000 });
    const plan = planRoom(graph);
    const unload = plan.ops.find(
      (o): o is OpOf<"haul"> =>
        o.kind === "haul" && o.inputs.supply.at === graph.terminalNode!.id && o.inputs.toNodeId === graph.spawnNode.id
    );
    assert.isDefined(unload, "expected excess terminal energy above standing buffer to unload");
    assert.isAtLeast(unload!.inputs.leave ?? 0, 3000);
  });
});
