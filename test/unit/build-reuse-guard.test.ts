/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { assignCreeps, pickSpawn, planRoom } from "../../src/ops/planner";
import { NodeGraph, OpOf, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

function setupGlobals(): { prevGame: any } {
  const g = global as any;
  Object.assign(g, constants);
  const prevGame = g.Game;
  g.Game = {
    time: 48559,
    cpu: { getUsed: () => 0 },
    rooms: { W1N1: { name: "W1N1" } },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
  return { prevGame };
}

function makeCreep(
  name: string,
  parts: { work?: number; carry?: number; move?: number },
  job: string,
  ttl = 1404,
  spawning = false
): any {
  const counts: Record<string, number> = {
    work: parts.work ?? 0,
    carry: parts.carry ?? 0,
    move: parts.move ?? 0
  };
  const body: any[] = [];
  for (const [type, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i++) body.push({ type, hits: 100 });
  }
  return {
    name,
    body,
    spawning,
    ticksToLive: spawning ? undefined : ttl,
    memory: { job },
    room: { name: "W1N1" },
    pos: { x: 25, y: 25, roomName: "W1N1" },
    getActiveBodyparts: (type: string) => counts[type] ?? 0
  };
}

function makeRcl8Graph(opts: {
  site: { x: number; y: number; structureType: BuildableStructureConstant; progress?: number; progressTotal?: number };
  hasExtractor?: boolean;
  creeps?: any[];
  priorSiteId?: string;
}): NodeGraph {
  const { site, hasExtractor = true, creeps = [] } = opts;
  const storageObj: any = {
    structureType: constants.STRUCTURE_STORAGE,
    pos: { x: 25, y: 23, roomName: "W1N1" },
    store: { energy: 150000, H: 0, getFreeCapacity: () => 850000 }
  };
  const spawns = [0, 1, 2].map(i => ({
    name: i === 0 ? "Spawn1" : `W1N1-spawn${i + 1}`,
    pos: { x: 25 - i, y: 25, roomName: "W1N1" },
    spawning: null
  }));
  const spawnNode: WorldNode = {
    id: "spawn:W1N1",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: 150000,
    live: true,
    spawns: spawns as any,
    stores: [storageObj],
    refills: []
  };
  const ctrlNode: WorldNode = {
    id: "ctrl:c1",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 10,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    live: true,
    owned: true,
    controller: { id: "c1", level: 8, ticksToDowngrade: 200000 } as any
  };
  const srcNode: WorldNode = {
    id: "src:s1",
    kind: "source",
    room: "W1N1",
    x: 15,
    y: 25,
    spots: 5,
    edges: {},
    bufferedEnergy: 500,
    live: true,
    controllerNodeId: ctrlNode.id,
    sourceCapEt: 10
  };
  const src2Node: WorldNode = {
    id: "src:s2",
    kind: "source",
    room: "W1N1",
    x: 15,
    y: 35,
    spots: 5,
    edges: {},
    bufferedEnergy: 500,
    live: true,
    controllerNodeId: ctrlNode.id,
    sourceCapEt: 10
  };
  const minNode: WorldNode = {
    id: "min:m1",
    kind: "mineral",
    room: "W1N1",
    x: 37,
    y: 13,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    bufferedMineral: 0,
    live: true,
    mineralType: "H" as MineralConstant,
    mineralAmount: 70000,
    mineralStock: 0,
    mineral: { id: "m1", mineralType: "H", mineralAmount: 70000, pos: { x: 37, y: 13, roomName: "W1N1" } } as any,
    extractor: hasExtractor ? ({ id: "e1", cooldown: 0, pos: { x: 37, y: 13, roomName: "W1N1" } } as any) : undefined,
    stores: []
  };
  const join = (a: WorldNode, b: WorldNode, dist: number): void => {
    a.edges[b.id] = { to: b.id, dist, steps: dist, roaded: false, swampTiles: 0 };
    b.edges[a.id] = { to: a.id, dist, steps: dist, roaded: false, swampTiles: 0 };
  };
  join(spawnNode, ctrlNode, 12);
  join(spawnNode, srcNode, 10);
  join(spawnNode, src2Node, 12);
  join(spawnNode, minNode, 12);

  const openSite: any = {
    id: `site:${site.x},${site.y}`,
    structureType: site.structureType,
    progress: site.progress ?? 0,
    progressTotal: site.progressTotal ?? 5000,
    pos: { x: site.x, y: site.y, roomName: "W1N1" },
    room: { name: "W1N1" }
  };

  return {
    tick: 48559,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [srcNode.id]: "W1N1", [src2Node.id]: "W1N1" },
    rooms: {
      W1N1: {
        rcl: 8,
        rclProgress: 0,
        rclProgressTotal: 1000,
        energyAvailable: 12900,
        energyCapacityAvailable: 12900,
        creeps
      }
    },
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [srcNode.id]: srcNode,
      [src2Node.id]: src2Node,
      [minNode.id]: minNode
    },
    spawnNode,
    controllerNode: ctrlNode,
    mineralNode: minNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [srcNode, src2Node],
    relayNodes: [],
    openSites: [openSite],
    sitesById: { [openSite.id]: openSite },
    built: {
      extension: 60,
      storage: 1,
      spawn: 3,
      extractor: hasExtractor ? 1 : 0,
      container: 0
    },
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(hasExtractor ? [37 * 50 + 13] : []),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
}

function baseCrew(): any[] {
  return [
    makeCreep("m1", { work: 5, move: 1 }, "mine:src:s1", 1000),
    makeCreep("m2", { work: 5, move: 1 }, "mine:src:s2", 1000),
    makeCreep("h1", { carry: 10, move: 10 }, "haul:src:s1->spawn:W1N1", 1000),
    makeCreep("h2", { carry: 10, move: 10 }, "haul:src:s2->spawn:W1N1", 1000),
    makeCreep("f1", { carry: 16, move: 16 }, "fill:spawn:W1N1", 1000)
  ];
}

function priorMineralPlan(siteId: string, structureType: BuildableStructureConstant, x: number, y: number): any {
  const site = {
    id: siteId,
    room: "W1N1",
    structureType,
    x,
    y,
    forNodeId: "min:m1",
    cost: 5000,
    gainEt: structureType === "extractor" ? 6 : 1.5,
    why: structureType === "extractor" ? "harvest home mineral" : "no decay at the mineral"
  };
  return {
    tick: 48558,
    room: "W1N1",
    ops: [
      {
        id: `build:${siteId}`,
        kind: "build",
        room: "W1N1",
        inputs: { spawnNodeId: "spawn:W1N1", supply: { good: "energy", at: "spawn:W1N1", rate: 100 }, site, crew: { body: { work: 10, carry: 10, move: 20 }, count: 2 }, walk: 12, dist: 12 },
        target: 2,
        priority: 220,
        replaceLead: 142
      }
    ],
    chains: [],
    expectedCpEt: 0,
    expectedMinedEt: 20,
    expectedSpawnLoad: 0,
    expectedCpuPerTick: 0
  };
}

describe("build reuse guard (Tier 0)", () => {
  let prevGame: any;
  beforeEach(() => {
    prevGame = setupGlobals().prevGame;
  });
  afterEach(() => {
    (global as any).Game = prevGame;
  });

  it("reuses live extractor builders for mineralContainer without spawning a 3rd 10W10C20M builder", () => {
    const extId = "W1N1:37,13:extractor";
    const contId = "W1N1:36,14:container";
    const b1 = makeCreep("build_1", { work: 10, carry: 10, move: 20 }, `build:${extId}`, 1404);
    const b2 = makeCreep("build_2", { work: 10, carry: 10, move: 20 }, `build:${extId}`, 1404);
    const graph = makeRcl8Graph({
      site: { x: 36, y: 14, structureType: constants.STRUCTURE_CONTAINER, progress: 0, progressTotal: 5000 },
      hasExtractor: true,
      creeps: [...baseCrew(), b1, b2]
    });
    const prior = priorMineralPlan(extId, "extractor" as BuildableStructureConstant, 37, 13);
    const plan = planRoom(graph, prior);
    const build = plan.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    assert.exists(build, "expected active build op for mineralContainer");
    assert.isAtMost(
      build!.target,
      2,
      `asked for ${build!.target} builders for mineralContainer despite 2 live extractor builders`
    );

    const moves = assignCreeps(graph, plan);
    assert.equal(moves.get(b1), `build:${contId}`, "b1 should be reassigned to mineralContainer");
    if (build!.target >= 2) {
      assert.equal(moves.get(b2), `build:${contId}`, "b2 should be reassigned to mineralContainer");
    }

    // Apply reassignment and verify pickSpawn does NOT spawn another builder.
    for (const [c, job] of moves) c.memory.job = job;
    const pick = pickSpawn(graph, plan);
    assert.isFalse(
      Boolean(pick?.op?.kind === "spawn" && pick.op.inputs.forId.startsWith("build:")),
      `pickSpawn ordered extra builder ${pick?.op?.id} despite live extractor builders`
    );
  });

  it("caps mineral site builder target at 1 when starting extractor with no live builders", () => {
    const graph = makeRcl8Graph({
      site: { x: 37, y: 13, structureType: "extractor" as BuildableStructureConstant, progress: 0, progressTotal: 5000 },
      hasExtractor: false,
      creeps: baseCrew()
    });
    const prior = priorMineralPlan("W1N1:37,13:extractor", "extractor" as BuildableStructureConstant, 37, 13);
    const plan = planRoom(graph, prior);
    const build = plan.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    assert.exists(build, "expected active build op for extractor");
    assert.equal(build!.target, 1, `expected 1 builder for extractor, got ${build!.target}`);
  });

  it("never borrows a parked 15W2C1M upgrader to fill a build slot", () => {
    const extId = "W1N1:37,13:extractor";
    const b1 = makeCreep("build_1", { work: 10, carry: 10, move: 20 }, `build:${extId}`, 1404);
    const b2 = makeCreep("build_2", { work: 10, carry: 10, move: 20 }, `build:${extId}`, 1404);
    const upgrader = makeCreep("upgrade_1", { work: 15, carry: 2, move: 1 }, "upgrade:ctrl:c1", 1490);
    const graph = makeRcl8Graph({
      site: { x: 36, y: 14, structureType: constants.STRUCTURE_CONTAINER, progress: 0, progressTotal: 5000 },
      hasExtractor: true,
      creeps: [...baseCrew(), b1, b2, upgrader]
    });
    const prior = priorMineralPlan(extId, "extractor" as BuildableStructureConstant, 37, 13);
    const plan = planRoom(graph, prior);
    const moves = assignCreeps(graph, plan);
    assert.isUndefined(moves.get(upgrader), `stole parked 15W2C1M upgrader for ${moves.get(upgrader)}`);
  });
});
