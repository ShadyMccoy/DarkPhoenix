/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import type { OpOf } from "../../src/ops/contract";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, WorldNode } from "../../src/ops/types";

const C = require("@screeps/common/lib/constants");

const ROOM = "W1N1";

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

function planRemoteBoost(termStore: Record<string, number>) {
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
      { x: 24, y: 21 },
      { x: 25, y: 21 }
    ],
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const remoteSrc: WorldNode = {
    id: `src_far:W0N1`,
    kind: "source",
    room: "W0N1",
    x: 25,
    y: 25,
    spots: 3,
    sourceCapEt: 10,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    walks: {},
    edges: { [spawnNode.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 } }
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
      level: 7,
      progress: 0,
      progressTotal: 1350000,
      ticksToDowngrade: 100000,
      pos: { x: 25, y: 10, roomName: ROOM }
    },
    walks: {},
    edges: { [spawnNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 } }
  } as unknown as WorldNode;

  spawnNode.walks = {
    s1: {
      [spawnNode.id]: 1,
      [terminalNode.id]: 2,
      [labNode.id]: 3,
      [remoteSrc.id]: 35,
      [ctrlNode.id]: 13
    }
  };
  spawnNode.edges = {
    [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [labNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 },
    [remoteSrc.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 },
    [ctrlNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 }
  };
  terminalNode.edges = { [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 } };
  labNode.edges = { [spawnNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 } };

  (global as any).Game.rooms[ROOM] = {
    name: ROOM,
    controller: { my: true, level: 7 },
    storage: stor,
    terminal: term
  };

  const graph: NodeGraph = {
    tick: 1000,
    roomName: ROOM,
    rooms: { [ROOM]: { rcl: 7, energyAvailable: 5600, energyCapacityAvailable: 5600, creeps: [] } },
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode,
    labNode,
    sourceNodes: [remoteSrc],
    miningRoomOf: { [remoteSrc.id]: ROOM },
    controllerNodes: [ctrlNode],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    nodes: {
      [spawnNode.id]: spawnNode,
      [terminalNode.id]: terminalNode,
      [labNode.id]: labNode,
      [remoteSrc.id]: remoteSrc,
      [ctrlNode.id]: ctrlNode
    },
    built: { extension: 50, storage: 1, terminal: 1, lab: 3, tower: 2, container: 2, link: 0 },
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
    spawnCount: 2
  } as unknown as NodeGraph;

  return planRoom(graph);
}

describe("BOOST-REPLACE-LEAD: add per-stage boost lead to boosted mine/haul replaceLead", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals();
  });
  afterEach(() => restore());

  it("adds 30t per boost mineral to boosted mine and haul replaceLead while leaving plain ops unchanged", () => {
    const plain = planRemoteBoost({});
    const boosted = planRemoteBoost({ UO: 5000, KH: 5000, ZO: 5000 });

    const pMine = plain.ops.find((o): o is OpOf<"mine"> => o.kind === "mine")!;
    const bMine = boosted.ops.find((o): o is OpOf<"mine"> => o.kind === "mine")!;
    assert.isDefined(pMine);
    assert.isDefined(bMine);
    const mineStages = bMine.inputs.boost?.minerals?.length ?? 0;
    assert.isAbove(mineStages, 0, "expected UO-boosted remote miner");
    const { SPAWN_TICKS_PER_PART, walkPace } = require("../../src/primitives");
    const delivOf = (op: OpOf<"mine"> | OpOf<"haul"> | OpOf<"roadHaul">) =>
      (op.body.work + op.body.carry + op.body.move) * SPAWN_TICKS_PER_PART + 35 * walkPace(op.body, false);
    assert.equal(pMine.replaceLead, delivOf(pMine) + 35, "plain mine replaceLead must stay unchanged");
    assert.equal(
      bMine.replaceLead,
      delivOf(bMine) + 35 + 30 * mineStages,
      "boosted mine must add 30t per stage"
    );

    const pHaul = plain.ops.find(
      (o): o is OpOf<"haul"> | OpOf<"roadHaul"> =>
        (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src_far:W0N1"
    )!;
    const bHaul = boosted.ops.find(
      (o): o is OpOf<"haul"> | OpOf<"roadHaul"> =>
        (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src_far:W0N1"
    )!;
    assert.isDefined(pHaul);
    assert.isDefined(bHaul);
    const haulStages = bHaul.inputs.boost?.minerals?.length ?? 0;
    assert.isAbove(haulStages, 0, "expected KH/ZO-boosted remote hauler");
    assert.equal(pHaul.replaceLead, delivOf(pHaul) + 10, "plain haul replaceLead must stay unchanged");
    assert.equal(
      bHaul.replaceLead,
      delivOf(bHaul) + 10 + 30 * haulStages,
      "boosted haul must add 30t per stage"
    );
  });

  it("keeps hunt:<room> alive with replaceLead=0 when a healthy UH-boosted RCL6 hunter has ttl=100 and UH=0", () => {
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
      store: makeStore({ energy: 20000 }, 300000),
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
        { x: 24, y: 21 },
        { x: 25, y: 21 }
      ],
      walks: {},
      edges: {}
    } as unknown as WorldNode;
    const skSrc: WorldNode = {
      id: "sk0:W0N1",
      kind: "source",
      room: "W0N1",
      x: 25,
      y: 25,
      spots: 3,
      sourceCapEt: 4000 / 300,
      bufferedEnergy: 0,
      piles: [],
      stores: [],
      walks: {},
      edges: { [spawnNode.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 } }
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
    spawnNode.walks = {
      s1: { [spawnNode.id]: 1, [terminalNode.id]: 2, [labNode.id]: 3, [skSrc.id]: 35, [ctrlNode.id]: 13 }
    };
    spawnNode.edges = {
      [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
      [labNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 },
      [skSrc.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 },
      [ctrlNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 }
    };
    terminalNode.edges = { [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 } };
    labNode.edges = { [spawnNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 } };
    const hunter = {
      id: "hunter_low_ttl",
      name: "hunter_low_ttl",
      my: true,
      spawning: false,
      ticksToLive: 100,
      pos: { x: 25, y: 25, roomName: "W0N1" },
      room: { name: "W0N1" },
      body: [
        ...Array.from({ length: 15 }, () => ({ type: C.ATTACK, hits: 100, boost: "UH" })),
        { type: C.HEAL, hits: 100 },
        ...Array.from({ length: 17 }, () => ({ type: C.MOVE, hits: 100 }))
      ],
      store: makeStore({}, 0),
      getActiveBodyparts: (t: string) => (t === C.ATTACK ? 15 : t === C.HEAL ? 1 : t === C.MOVE ? 17 : 0),
      memory: { role: "ops", opRoom: ROOM, job: "hunt:W0N1" }
    } as unknown as Creep;
    (global as any).Game.rooms[ROOM] = {
      name: ROOM,
      controller: { my: true, level: 6 },
      storage: stor,
      terminal: term
    };
    const plan = planRoom({
      tick: 1000,
      roomName: ROOM,
      rooms: { [ROOM]: { rcl: 6, energyAvailable: 2300, energyCapacityAvailable: 2300, creeps: [hunter] } },
      spawnNode,
      controllerNode: ctrlNode,
      terminalNode,
      labNode,
      sourceNodes: [skSrc],
      miningRoomOf: { [skSrc.id]: ROOM },
      controllerNodes: [ctrlNode],
      relayNodes: [],
      banks: [],
      terminalTargets: [],
      nodes: {
        [spawnNode.id]: spawnNode,
        [ctrlNode.id]: ctrlNode,
        [terminalNode.id]: terminalNode,
        [labNode.id]: labNode,
        [skSrc.id]: skSrc
      },
      built: { extension: 40, storage: 1, terminal: 1, lab: 3, tower: 2, container: 2, link: 0 },
      openSites: [],
      damagedRoads: [],
      raids: {},
      dens: { W0N1: { lairs: [], keepers: [], sources: 3, walk: 35, lap: 120, hops: {} } },
      towers: [],
      unseen: [],
      occupiedPositions: new Set(),
      obstaclePositions: new Set(),
      roadPositions: new Set(),
      containerPositions: new Set(),
      hasStorage: true,
      spawnCount: 1
    } as unknown as NodeGraph);
    const hunt = plan.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt" && o.inputs.room === "W0N1");
    assert.isDefined(hunt, "must not drop/recycle healthy live boosted hunter at ttl=100 when UH=0");
    assert.equal(hunt!.replaceLead, 0, "must hold replacement spawning while UH=0");
  });
});
