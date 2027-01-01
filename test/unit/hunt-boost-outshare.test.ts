/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import type { OpOf } from "../../src/ops/contract";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, WorldNode } from "../../src/ops/types";
import type { Bid, Market } from "../../src/ops/worth";

const C = require("@screeps/common/lib/constants");

const HOME = "W1N1";
const SK = "W0N1";

function makeStore(contents: Record<string, number>, cap = 300000): any {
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

const makeMarket = (): Market => {
  const usual: Record<string, number> = { energy: 148, H: 417.5, K: 73, U: 59, L: 242, Z: 2.45, O: 263, X: 898 };
  const toBid = (id: string, price: number): Bid => ({ id, price, amount: 1e6, range: 5 });
  return {
    credits: 1e6,
    usual: r => usual[r] ?? null,
    bids: r => (usual[r] === undefined ? [] : [toBid(`b-${r}`, usual[r])]),
    asks: r => (usual[r] === undefined ? [] : [toBid(`a-${r}`, usual[r])])
  };
};

function planSkHunter(lap: number, mineralLap: number | undefined, withMineral: boolean, termBoosts: Record<string, number>) {
  const stor = {
    id: `stor_${HOME}`,
    structureType: "storage",
    pos: { x: 25, y: 23, roomName: HOME },
    store: makeStore({ energy: 50000 }, 1000000)
  } as unknown as StructureStorage;
  const term = {
    id: `term_${HOME}`,
    structureType: "terminal",
    pos: { x: 25, y: 21, roomName: HOME },
    cooldown: 0,
    store: makeStore({ energy: 30000, ...termBoosts }, 300000),
    send: () => 0
  } as unknown as StructureTerminal;
  const labs = [
    [24, 20],
    [25, 20],
    [26, 20]
  ].map(([x, y], i) => ({
    id: `lab_${i}`,
    structureType: "lab",
    pos: { x, y, roomName: HOME },
    mineralType: null,
    cooldown: 0,
    store: makeStore({}, 5000),
    isActive: () => true
  }));
  const spawnNode: WorldNode = {
    id: `spawn:${HOME}`,
    kind: "spawn",
    room: HOME,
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
    id: `term:${HOME}`,
    kind: "terminal",
    room: HOME,
    x: 25,
    y: 21,
    bufferedEnergy: 30000,
    piles: [],
    stores: [term],
    terminal: term,
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const labNode: WorldNode = {
    id: `lab:${HOME}`,
    kind: "lab",
    room: HOME,
    x: 25,
    y: 20,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    terminal: term,
    labs,
    posts: [
      { x: 24, y: 21 },
      { x: 25, y: 21 }
    ],
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const skSrcs: WorldNode[] = [0, 1, 2].map(i => ({
    id: `sk${i}:${SK}`,
    kind: "source",
    room: SK,
    x: 15 + i * 10,
    y: 20,
    spots: 3,
    sourceCapEt: 4000 / 300,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    walks: {},
    edges: { [spawnNode.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 } }
  })) as unknown as WorldNode[];
  const minNode: WorldNode | null = withMineral
    ? ({
        id: `min:${SK}`,
        kind: "mineral",
        room: SK,
        x: 35,
        y: 5,
        spots: 2,
        extractor: { id: "ext1" },
        mineral: { id: "m1", mineralType: "X", mineralAmount: 70000, density: 3 },
        bufferedEnergy: 0,
        piles: [],
        stores: [],
        walks: {},
        edges: { [terminalNode.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 } }
      } as unknown as WorldNode)
    : null;
  const ctrlNode: WorldNode = {
    id: `ctrl:${HOME}`,
    kind: "controller",
    room: HOME,
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    controller: {
      id: "ctrl1",
      level: 7,
      progress: 0,
      progressTotal: 1350000,
      ticksToDowngrade: 100000,
      pos: { x: 25, y: 10, roomName: HOME }
    },
    walks: {},
    edges: { [spawnNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 } }
  } as unknown as WorldNode;

  const walks: Record<string, number> = {
    [spawnNode.id]: 1,
    [terminalNode.id]: 2,
    [labNode.id]: 3,
    [ctrlNode.id]: 13
  };
  const edges: Record<string, any> = {
    [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [labNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 },
    [ctrlNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 }
  };
  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [terminalNode.id]: terminalNode,
    [labNode.id]: labNode,
    [ctrlNode.id]: ctrlNode
  };
  const miningRoomOf: Record<string, string> = {};
  for (const s of skSrcs) {
    walks[s.id] = 35;
    edges[s.id] = { dist: 35, steps: 35, roaded: false, tiles: 0 };
    nodes[s.id] = s;
    miningRoomOf[s.id] = HOME;
  }
  if (minNode) {
    walks[minNode.id] = 35;
    nodes[minNode.id] = minNode;
  }
  spawnNode.walks = { s1: walks };
  spawnNode.edges = edges;
  terminalNode.edges = { [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 } };
  labNode.edges = { [spawnNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 } };

  (global as any).Game.rooms[HOME] = {
    name: HOME,
    controller: { my: true, level: 7 },
    storage: stor,
    terminal: term
  };

  const graph: NodeGraph = {
    tick: 1000,
    roomName: HOME,
    rooms: { [HOME]: { rcl: 7, energyAvailable: 5600, energyCapacityAvailable: 5600, creeps: [] } },
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode,
    labNode,
    sourceNodes: skSrcs,
    remoteMinerals: minNode ? [minNode] : [],
    miningRoomOf,
    controllerNodes: [ctrlNode],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    nodes,
    built: { extension: 50, storage: 1, terminal: 1, lab: 3, tower: 2, container: 2, link: 0 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    dens: {
      [SK]: {
        lairs: [],
        mineralLairs: withMineral ? [{} as StructureKeeperLair] : [],
        keepers: [],
        sources: 3,
        walk: 35,
        lap,
        mineralLap,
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
    spawnCount: 2,
    market: makeMarket()
  } as unknown as NodeGraph;

  return planRoom(graph);
}

describe("FEAT HUNT-BOOST-OUTSHARE: unshrunk boosted 4-lair hunter pricing", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals();
  });
  afterEach(() => restore());

  it("picks unshrunk 21A4H25M with UH+LO (not shrunk 14A3H17M or T3) on W6S25-like l=4 lap=132", () => {
    const plan = planSkHunter(83, 132, true, { UH: 4000, LO: 4000, XUH2O: 4000, XLHO2: 4000 });
    const hunt = plan.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt" && o.inputs.room === SK)!;
    assert.isDefined(hunt);
    assert.equal(hunt.inputs.lairs, 4);
    assert.equal(hunt.body.attack, 21, "must keep full unshrunk 21 ATTACK body");
    assert.equal(hunt.body.heal, 4, "must keep full unshrunk 4 HEAL body");
    assert.equal(hunt.body.move, 25);
    assert.sameMembers(hunt.inputs.boost?.minerals ?? [], ["LO"]);
  });

  it("leaves extraOut=0 on 3-lair hunter when plainCycle <= SOURCE_REGEN_TICKS (never boosts unshrunk body)", () => {
    const plain = planSkHunter(61, undefined, false, {}).ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt")!;
    const plan = planSkHunter(61, undefined, false, { UH: 4000, LO: 4000, XUH2O: 4000, XLHO2: 4000 });
    const hunt = plan.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt" && o.inputs.room === SK)!;
    assert.isDefined(hunt);
    assert.equal(hunt.inputs.lairs, 3);
    if (hunt.inputs.boost) {
      const parts = (b: typeof hunt.body) => (b.attack ?? 0) + (b.heal ?? 0) + (b.move ?? 0);
      assert.isBelow(parts(hunt.body), parts(plain.body), "3-lair <=300t boost may only shrink the body, not keep unshrunk plainBody");
    }
  });
});
