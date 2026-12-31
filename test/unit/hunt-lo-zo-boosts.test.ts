/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import type { OpOf } from "../../src/ops/contract";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
import type { Bid, Market } from "../../src/ops/worth";
import { opsBodyCost } from "../../src/ops/defs/shared";

const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";
const SK_ROOM = "W0N1";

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

function makeStore(contents: Record<string, number>, cap: number): any {
  const used = Object.values(contents).reduce((s, v) => s + v, 0);
  return {
    ...contents,
    getFreeCapacity: () => Math.max(0, cap - used),
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : used),
    getCapacity: () => cap
  };
}

const makeMarket = (bids: Record<string, number>, energy = 100): Market => {
  const toBid = (id: string, price: number): Bid => ({ id, price, amount: 1e6, range: 0 });
  return {
    credits: 1e6,
    usual: r => (r === "energy" ? energy : bids[r] ?? null),
    bids: r => {
      if (r === "energy") return [toBid("e", energy)];
      return bids[r] === undefined ? [] : [toBid(`b-${r}`, bids[r])];
    },
    asks: () => []
  };
};

function planSkRoom(opts: {
  rcl: 6 | 7;
  budget: number;
  termStore: Record<string, number>;
  market?: Market;
}): OpPlan {
  const { rcl, budget, termStore } = opts;
  const stor = {
    id: `stor_${ROOM}`,
    structureType: "storage",
    pos: { x: 25, y: 23, roomName: ROOM },
    store: makeStore({ energy: 50000 }, 1000000)
  } as unknown as StructureStorage;
  const term = {
    id: `term_${ROOM}`,
    structureType: "terminal",
    pos: { x: 25, y: 21, roomName: ROOM },
    cooldown: 0,
    store: makeStore({ energy: 20000, ...termStore }, 300000),
    send: () => 0
  } as unknown as StructureTerminal;
  const labs = [
    [24, 20],
    [25, 20],
    [26, 20]
  ].map(([x, y], i) => ({
    id: `lab_${i}`,
    structureType: "lab",
    pos: { x, y, roomName: ROOM },
    mineralType: null,
    cooldown: 0,
    store: makeStore({}, 5000),
    isActive: () => true
  }));
  const spawnNode: WorldNode = {
    id: `spawn:${ROOM}`,
    kind: "spawn",
    room: ROOM,
    x: 25,
    y: 25,
    bufferedEnergy: 50000,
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
    bufferedEnergy: 20000,
    piles: [],
    stores: [term],
    terminal: term,
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const labNode: WorldNode = {
    id: `lab:${ROOM}`,
    kind: "lab",
    room: ROOM,
    x: 25,
    y: 20,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    terminal: term,
    labs,
    posts: [
      { x: 25, y: 21 },
      { x: 24, y: 21 }
    ],
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const sourceNode: WorldNode = {
    id: `src1:${ROOM}`,
    kind: "source",
    room: ROOM,
    x: 35,
    y: 25,
    spots: 3,
    sourceCapEt: 10,
    controllerNodeId: `ctrl:${ROOM}`,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    walks: {},
    edges: { [spawnNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 } }
  } as unknown as WorldNode;
  const sourceNode2: WorldNode = {
    id: `src2:${ROOM}`,
    kind: "source",
    room: ROOM,
    x: 15,
    y: 25,
    spots: 3,
    sourceCapEt: 10,
    controllerNodeId: `ctrl:${ROOM}`,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    walks: {},
    edges: { [spawnNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 } }
  } as unknown as WorldNode;
  const skSrcs: WorldNode[] = [0, 1, 2].map(i => ({
    id: `sk_src${i + 1}:${SK_ROOM}`,
    kind: "source",
    room: SK_ROOM,
    x: 20 + i * 5,
    y: 20,
    spots: 3,
    sourceCapEt: 4000 / 300,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    walks: {},
    edges: { [spawnNode.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 } }
  })) as unknown as WorldNode[];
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
      level: rcl,
      progress: 0,
      progressTotal: 1350000,
      ticksToDowngrade: 100000,
      pos: { x: 25, y: 10, roomName: ROOM }
    },
    walks: {},
    edges: { [spawnNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 } }
  } as unknown as WorldNode;

  const skWalks = Object.fromEntries(skSrcs.map(s => [s.id, 35]));
  const skEdges = Object.fromEntries(skSrcs.map(s => [s.id, { dist: 35, steps: 35, roaded: false, tiles: 0 }]));
  const skRooms = Object.fromEntries(skSrcs.map(s => [s.id, ROOM]));
  const skNodeMap = Object.fromEntries(skSrcs.map(s => [s.id, s]));

  spawnNode.walks = {
    s1: {
      [spawnNode.id]: 1,
      [terminalNode.id]: 2,
      [labNode.id]: 3,
      [sourceNode.id]: 10,
      [sourceNode2.id]: 10,
      [ctrlNode.id]: 13,
      ...skWalks
    }
  };
  spawnNode.edges = {
    [sourceNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 },
    [sourceNode2.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 },
    [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [labNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 },
    [ctrlNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 },
    ...skEdges
  };
  terminalNode.edges = { [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 } };
  labNode.edges = { [spawnNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 } };

  (global as any).Game.rooms[ROOM] = {
    name: ROOM,
    controller: { my: true, level: rcl },
    storage: stor,
    terminal: term
  };

  const graph: NodeGraph = {
    tick: 1000,
    roomName: ROOM,
    rooms: { [ROOM]: { rcl, energyAvailable: budget, energyCapacityAvailable: budget, creeps: [] } },
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode,
    labNode,
    sourceNodes: [sourceNode, sourceNode2, ...skSrcs],
    miningRoomOf: { [sourceNode.id]: ROOM, [sourceNode2.id]: ROOM, ...skRooms },
    controllerNodes: [ctrlNode],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [terminalNode.id]: terminalNode,
      [labNode.id]: labNode,
      [sourceNode.id]: sourceNode,
      [sourceNode2.id]: sourceNode2,
      ...skNodeMap
    },
    built: { extension: rcl === 6 ? 40 : 50, storage: 1, terminal: 1, lab: 3, tower: 2, container: 2, link: 0 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    dens: {
      [SK_ROOM]: {
        lairs: [],
        keepers: [],
        sources: 3,
        walk: 35,
        lap: 120,
        hops: {}
      }
    },
    towers: [],
    unseen: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    containerPositions: new Set(),
    hasStorage: true,
    spawnCount: rcl === 6 ? 1 : 2,
    market: opts.market
  } as unknown as NodeGraph;

  return planRoom(graph);
}

describe("RCL6-SK-BOOST Phase 4: hunt LO/ZO boosts alongside attack", () => {
  let restore: () => void;
  before(() => {
    restore = installConstants();
  });
  after(() => restore());

  it("uses stocked LO to shrink an RCL7 hunter when profitable, and skips it when overpriced", () => {
    const plain = planSkRoom({ rcl: 7, budget: 5600, termStore: {} });
    const plainHunt = plain.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt");
    assert.isDefined(plainHunt);
    assert.isUndefined(plainHunt!.inputs.boost);

    const cheapLo = planSkRoom({
      rcl: 7,
      budget: 5600,
      termStore: { LO: 2000 },
      market: makeMarket({ L: 15, O: 200 })
    });
    const loHunt = cheapLo.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt");
    assert.isDefined(loHunt);
    assert.deepEqual(loHunt!.inputs.boost?.minerals, ["LO"]);
    assert.isBelow(opsBodyCost(loHunt!.body), opsBodyCost(plainHunt!.body));

    const priceyLo = planSkRoom({
      rcl: 7,
      budget: 5600,
      termStore: { LO: 2000 },
      market: makeMarket({ L: 1500, O: 1500 })
    });
    const skippedHunt = priceyLo.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt");
    assert.isDefined(skippedHunt);
    assert.isUndefined(skippedHunt!.inputs.boost);
  });

  it("uses stocked ZO on an RCL7 hunter only when lab energy is outweighed (skips on slack spawn)", () => {
    const withZo = planSkRoom({ rcl: 7, budget: 5600, termStore: { ZO: 2000 } });
    const zoHunt = withZo.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt");
    assert.isDefined(zoHunt);
    assert.isUndefined(zoHunt!.inputs.boost);
  });

  it("picks UH+LO on a slack RCL6 hunter for a smaller, cheaper body than UH alone", () => {
    const noAttack = planSkRoom({ rcl: 6, budget: 2300, termStore: { LO: 2000, ZO: 2000 } });
    assert.isUndefined(noAttack.ops.find(o => o.kind === "hunt"));

    const uhOnly = planSkRoom({ rcl: 6, budget: 2300, termStore: { UH: 2000 } });
    const uhHunt = uhOnly.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt")!;
    assert.deepEqual(uhHunt.inputs.boost?.minerals, ["UH"]);

    const combo = planSkRoom({ rcl: 6, budget: 2300, termStore: { UH: 2000, LO: 2000, ZO: 2000 } });
    const comboHunt = combo.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt")!;
    assert.sameMembers(comboHunt.inputs.boost?.minerals ?? [], ["UH", "LO"]);
    assert.isBelow(opsBodyCost(comboHunt.body), opsBodyCost(uhHunt.body));
  });
});
