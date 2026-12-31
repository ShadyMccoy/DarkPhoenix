/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import type { OpOf } from "../../src/ops/contract";
import { huntBoostNeeds } from "../../src/ops/nodes";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, WorldNode } from "../../src/ops/types";

const C = require("@screeps/common/lib/constants");

const W1N1 = "W1N1";
const W2N1 = "W2N1";
const W0N1 = "W0N1";

function makeStore(contents: Record<string, number>, cap = 300000): any {
  const used = Object.values(contents).reduce((s, v) => s + v, 0);
  return {
    ...contents,
    getFreeCapacity: () => Math.max(0, cap - used),
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : used),
    getCapacity: () => cap
  };
}

function installGlobals(memory: Record<string, any> = {}): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = memory;
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    creeps: {},
    market: { getAllOrders: () => [], getHistory: () => [], calcTransactionCost: () => 0 },
    map: {
      getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }),
      getRoomLinearDistance: (a: string, b: string) => {
        const pa = /^W(\d+)N(\d+)$/.exec(a);
        const pb = /^W(\d+)N(\d+)$/.exec(b);
        if (!pa || !pb) return 5;
        return Math.max(Math.abs(Number(pa[1]) - Number(pb[1])), Math.abs(Number(pa[2]) - Number(pb[2])));
      }
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeLabRoom(name: string, termContents: Record<string, number>, energyCap = 2300) {
  const term = {
    id: `term_${name}`,
    structureType: "terminal",
    pos: { x: 25, y: 22, roomName: name },
    store: makeStore(termContents),
    my: true,
    isActive: () => true
  };
  const stor = {
    id: `stor_${name}`,
    structureType: "storage",
    pos: { x: 25, y: 24, roomName: name },
    store: makeStore({ energy: 50000 }, 1000000),
    my: true,
    isActive: () => true
  };
  const labs = [
    [24, 20],
    [25, 20],
    [26, 20]
  ].map(([x, y], i) => ({
    id: `lab_${name}_${i}`,
    structureType: "lab",
    pos: { x, y, roomName: name },
    mineralType: null,
    cooldown: 0,
    store: makeStore({}, 5000),
    my: true,
    isActive: () => true
  }));
  const structs = [term, stor, ...labs];
  return {
    room: {
      name,
      energyAvailable: energyCap,
      energyCapacityAvailable: energyCap,
      controller: { my: true, level: 6 },
      storage: stor,
      terminal: term,
      find: (t: number) => (t === C.FIND_STRUCTURES || t === C.FIND_MY_STRUCTURES ? structs : [])
    },
    term,
    stor,
    labs
  };
}

describe("RCL6-SK-SUSTAIN: 2x UH donor demand, 1-hop hub priority, and live-hunter continuity", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals({
      opsRooms: { [W0N1]: { guards: [{ x: 20, y: 20 }], seen: 1000 } },
      opsWorld: {
        [`s0:${W0N1}`]: { id: `s0:${W0N1}`, kind: "source", room: W0N1, x: 20, y: 20 },
        [`s1:${W0N1}`]: { id: `s1:${W0N1}`, kind: "source", room: W0N1, x: 25, y: 20 },
        [`s2:${W0N1}`]: { id: `s2:${W0N1}`, kind: "source", room: W0N1, x: 30, y: 20 }
      }
    });
  });
  afterEach(() => restore());

  it("requests 2x hunter UH dose on 1-hop hub and skips 2-hop hub when a closer lab hub exists", () => {
    const r1 = makeLabRoom(W1N1, { energy: 5000 });
    const r2 = makeLabRoom(W2N1, { energy: 5000, UH: 600 });
    (global as any).Game.rooms[W1N1] = r1.room;
    (global as any).Game.rooms[W2N1] = r2.room;

    const needs1 = huntBoostNeeds(W1N1);
    assert.lengthOf(needs1, 1);
    assert.equal(needs1[0].room, W0N1);
    const uhOpt = needs1[0].options.find(o => o.resource === "UH");
    assert.isDefined(uhOpt);
    assert.isAtLeast(uhOpt!.amount, 840, "expected 2x hunter UH dose (~900), not 1x (~450)");

    const needs2 = huntBoostNeeds(W2N1);
    assert.lengthOf(needs2, 0, "2-hop W2N1 must not hoard UH when adjacent 1-hop lab hub W1N1 exists");
  });

  it("keeps hunt:W0N1 alive while a live UH-boosted hunter works even after local UH drops to 0", () => {
    const r1 = makeLabRoom(W1N1, { energy: 5000 });
    (global as any).Game.rooms[W1N1] = r1.room;

    const spawnNode: WorldNode = {
      id: `spawn:${W1N1}`,
      kind: "spawn",
      room: W1N1,
      x: 25,
      y: 25,
      bufferedEnergy: 50000,
      piles: [],
      stores: [r1.stor],
      filler: true,
      walks: {},
      edges: {}
    } as unknown as WorldNode;
    const terminalNode: WorldNode = {
      id: `term:${W1N1}`,
      kind: "terminal",
      room: W1N1,
      x: 25,
      y: 21,
      bufferedEnergy: 5000,
      piles: [],
      stores: [r1.term],
      terminal: r1.term,
      walks: {},
      edges: {}
    } as unknown as WorldNode;
    const labNode: WorldNode = {
      id: `lab:${W1N1}`,
      kind: "lab",
      room: W1N1,
      x: 25,
      y: 20,
      bufferedEnergy: 0,
      piles: [],
      stores: [],
      terminal: r1.term,
      labs: r1.labs,
      posts: [
        { x: 24, y: 21 },
        { x: 25, y: 21 }
      ],
      walks: {},
      edges: {}
    } as unknown as WorldNode;
    const homeSrc: WorldNode = {
      id: `src0:${W1N1}`,
      kind: "source",
      room: W1N1,
      x: 15,
      y: 25,
      spots: 3,
      sourceCapEt: 10,
      controllerNodeId: `ctrl:${W1N1}`,
      bufferedEnergy: 0,
      piles: [],
      stores: [],
      walks: {},
      edges: { [spawnNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 } }
    } as unknown as WorldNode;
    const skSrcs: WorldNode[] = [0, 1, 2].map(i => ({
      id: `sk${i}:${W0N1}`,
      kind: "source",
      room: W0N1,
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
      id: `ctrl:${W1N1}`,
      kind: "controller",
      room: W1N1,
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
        pos: { x: 25, y: 10, roomName: W1N1 }
      },
      walks: {},
      edges: { [spawnNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 } }
    } as unknown as WorldNode;

    const walks: Record<string, number> = {
      [spawnNode.id]: 1,
      [terminalNode.id]: 2,
      [labNode.id]: 3,
      [homeSrc.id]: 10,
      [ctrlNode.id]: 13
    };
    const edges: Record<string, any> = {
      [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
      [labNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 },
      [homeSrc.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 },
      [ctrlNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 }
    };
    const nodes: Record<string, WorldNode> = {
      [spawnNode.id]: spawnNode,
      [terminalNode.id]: terminalNode,
      [labNode.id]: labNode,
      [homeSrc.id]: homeSrc,
      [ctrlNode.id]: ctrlNode
    };
    const miningRoomOf: Record<string, string> = { [homeSrc.id]: W1N1 };
    for (const s of skSrcs) {
      walks[s.id] = 35;
      edges[s.id] = { dist: 35, steps: 35, roaded: false, tiles: 0 };
      nodes[s.id] = s;
      miningRoomOf[s.id] = W1N1;
    }
    spawnNode.walks = { s1: walks };
    spawnNode.edges = edges;
    terminalNode.edges = { [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 } };
    labNode.edges = { [spawnNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 } };

    const hunter = {
      id: "hunter1",
      name: "hunter1",
      my: true,
      spawning: false,
      ticksToLive: 1100,
      pos: { x: 20, y: 20, roomName: W0N1 },
      room: { name: W0N1 },
      body: [
        ...Array.from({ length: 15 }, () => ({ type: C.ATTACK, hits: 100, boost: "UH" })),
        { type: C.HEAL, hits: 100 },
        ...Array.from({ length: 17 }, () => ({ type: C.MOVE, hits: 100 }))
      ],
      store: makeStore({}, 0),
      getActiveBodyparts: (t: string) => (t === C.ATTACK ? 15 : t === C.HEAL ? 1 : t === C.MOVE ? 17 : 0),
      memory: { role: "ops", home: W1N1, job: `hunt:${W0N1}` }
    } as unknown as Creep;

    const graph: NodeGraph = {
      tick: 1000,
      roomName: W1N1,
      rooms: { [W1N1]: { rcl: 6, energyAvailable: 2300, energyCapacityAvailable: 2300, creeps: [hunter] } },
      spawnNode,
      controllerNode: ctrlNode,
      terminalNode,
      labNode,
      sourceNodes: [homeSrc, ...skSrcs],
      miningRoomOf,
      controllerNodes: [ctrlNode],
      relayNodes: [],
      banks: [],
      terminalTargets: [],
      nodes,
      built: { extension: 40, storage: 1, terminal: 1, lab: 3, tower: 2, container: 2, link: 0 },
      openSites: [],
      damagedRoads: [],
      raids: {},
      dens: { [W0N1]: { lairs: [], keepers: [], sources: 3, walk: 35, lap: 120, hops: {} } },
      towers: [],
      unseen: [],
      occupiedPositions: new Set(),
      obstaclePositions: new Set(),
      roadPositions: new Set(),
      containerPositions: new Set(),
      hasStorage: true,
      spawnCount: 1
    } as unknown as NodeGraph;

    const plan = planRoom(graph);
    const hunt = plan.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt" && o.inputs.room === W0N1);
    assert.isDefined(hunt, "hunt:W0N1 must stay alive while live UH-boosted hunter has ttl > replaceLead");
    assert.include(hunt!.inputs.boost?.minerals ?? [], "UH");
  });
});
