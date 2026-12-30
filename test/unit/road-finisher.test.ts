/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { opsBodyCost } from "../../src/ops/ops";
import { builderBodyFor } from "../../src/sizing";
import type { OpOf } from "../../src/ops/contract";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");
const {
  CARRY,
  ERR_NO_PATH,
  MOVE,
  RESOURCE_ENERGY,
  STRUCTURE_CONTAINER,
  STRUCTURE_EXTENSION,
  STRUCTURE_ROAD,
  STRUCTURE_STORAGE,
  WORK
} = C;

function installGlobals(): () => void {
  const g = global as any;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.Game = {
    time: 4705,
    cpu: { getUsed: () => 0 },
    rooms: {
      W0N0: { name: "W0N0", findExitTo: () => ERR_NO_PATH, find: () => [] }
    },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      }),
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

function makeCreep(job: string, body: { work?: number; carry?: number; move?: number }, ttl = 1400): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job, arrived: true },
    spawning: false,
    ticksToLive: ttl,
    room: { name: "W0N0" },
    body: parts,
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => (body.carry ?? 0) * 50 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function join(a: WorldNode, b: WorldNode, dist: number, roaded = true): void {
  a.edges[b.id] = { to: b.id, dist, steps: dist, roaded, swampTiles: 0 };
  b.edges[a.id] = { to: a.id, dist, steps: dist, roaded, swampTiles: 0 };
}

function makeNode(
  id: string,
  kind: WorldNode["kind"],
  room: string,
  x: number,
  y: number,
  extra: Partial<WorldNode> = {}
): WorldNode {
  return { id, kind, room, x, y, spots: 3, edges: {}, bufferedEnergy: 0, ...extra };
}

function buildGraph(opts: {
  rcl: number;
  budget: number;
  openSites: any[];
  storageEnergy?: number;
  extraCreeps?: any[];
}): NodeGraph {
  const storageEnergy = opts.storageEnergy ?? 12000;
  const storage = {
    structureType: STRUCTURE_STORAGE,
    pos: { x: 25, y: 23, roomName: "W0N0" },
    store: {
      [RESOURCE_ENERGY]: storageEnergy,
      getFreeCapacity: () => 1000000 - storageEnergy,
      getUsedCapacity: () => storageEnergy
    }
  } as any;
  const spawn = makeNode("spawn:W0N0", "spawn", "W0N0", 25, 25, {
    post: { x: 25, y: 24 },
    spawns: [{ pos: { x: 25, y: 25 } } as any],
    stores: [storage],
    bufferedEnergy: storageEnergy
  });
  const ctrl = makeNode("ctrl:c0", "controller", "W0N0", 25, 10, {
    owned: true,
    stores: [
      {
        structureType: STRUCTURE_CONTAINER,
        pos: { x: 25, y: 12, roomName: "W0N0" },
        store: { [RESOURCE_ENERGY]: 0, getFreeCapacity: () => 2000 }
      } as any
    ],
    controller: { level: opts.rcl, ticksToDowngrade: 50000 } as any
  });
  const s0 = makeNode("src:s0", "source", "W0N0", 40, 25, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10
  });
  const s1 = makeNode("src:s1", "source", "W0N0", 10, 25, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10
  });
  join(spawn, ctrl, 15, true);
  join(s0, spawn, 15, true);
  join(s1, spawn, 15, true);
  join(s0, ctrl, 20, false);
  join(s1, ctrl, 20, false);

  const creeps: any[] = [
    makeCreep("fill:spawn:W0N0", { carry: 8, move: 8 }),
    makeCreep(`mine:${s0.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s0.id}->spawn:W0N0`, { carry: 8, move: 8 }),
    makeCreep(`mine:${s1.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s1.id}->spawn:W0N0`, { carry: 8, move: 8 }),
    ...(opts.extraCreeps ?? [])
  ];

  const nodes: Record<string, WorldNode> = {
    [spawn.id]: spawn,
    [ctrl.id]: ctrl,
    [s0.id]: s0,
    [s1.id]: s1
  };
  const sitesById = Object.fromEntries(opts.openSites.map(s => [s.id, s]));

  return {
    tick: 4705,
    roomName: "W0N0",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [s0.id]: "W0N0", [s1.id]: "W0N0" },
    rooms: {
      W0N0: {
        rcl: opts.rcl,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: opts.budget,
        energyCapacityAvailable: opts.budget,
        creeps
      }
    },
    nodes,
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl],
    sourceNodes: [s0, s1],
    market: { usual: () => null, bids: () => [], asks: () => [] },
    relayNodes: [],
    openSites: opts.openSites,
    sitesById,
    built: {
      spawn: 1,
      extension: opts.rcl >= 8 ? 60 : 40,
      storage: 1,
      tower: 2
    },
    hasStorage: true,
    containerPositions: new Set([25 * 50 + 12]),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  } as unknown as NodeGraph;
}

function makeRoadRoutePrior(
  tileCount: number,
  startX = 20,
  y = 18
): { openSite: any; prior: OpPlan } {
  const tiles = Array.from({ length: tileCount }, (_, i) => ({
    x: startX + i,
    y,
    cost: 300
  }));
  const first = tiles[0];
  const openSite = {
    id: "site_road_0",
    structureType: STRUCTURE_ROAD,
    pos: { roomName: "W0N0", x: first.x, y: first.y },
    progress: 0,
    progressTotal: 300
  };
  const routeSite = {
    id: "W0N0:src:s1->ctrl:c0:road",
    room: "W0N0",
    x: first.x,
    y: first.y,
    structureType: STRUCTURE_ROAD,
    forNodeId: "src:s1",
    gainEt: 0.09,
    why: "route",
    cost: tileCount * 300,
    tiles
  };
  const prior = {
    tick: 4700,
    room: "W0N0",
    ops: [
      {
        id: `build:${routeSite.id}`,
        kind: "build",
        room: "W0N0",
        priority: 190,
        replaceLead: 0,
        inputs: { site: routeSite, supply: { good: "energy", at: "spawn:W0N0", rate: 16 } }
      }
    ],
    chains: [],
    expectedCpEt: 0,
    expectedMinedEt: 0,
    expectedSpawnLoad: 0,
    expectedCpuPerTick: 0
  } as unknown as OpPlan;
  return { openSite, prior };
}

describe("road finisher builder sizing", () => {
  let restore: () => void;

  beforeEach(() => {
    restore = installGlobals();
  });

  afterEach(() => {
    restore();
  });

  it("sizes a slim finisher body for the final 8 road tiles (~2,400e) instead of a 1,350e giant", () => {
    const { openSite, prior } = makeRoadRoutePrior(8, 17, 18);
    const graph = buildGraph({ rcl: 6, budget: 2300, openSites: [openSite] });
    const plan = planRoom(graph, prior);
    const build = plan.ops.find((op): op is OpOf<"build"> => op.kind === "build");
    assert.exists(build, "expected a build op for the finishing road route");
    const cost = opsBodyCost(build!.body);
    assert.isAtMost(cost, 600, `expected slim road finisher (<=600e), got ${cost}e (${build!.body.work}W${build!.body.carry}C${build!.body.move}M)`);
    assert.equal(build!.target, 1);
    const derived = builderBodyFor(2300, build!.inputs.dist, build!.inputs.supply.rate, build!.inputs.walk)!;
    assert.deepEqual(
      { work: build!.body.work, carry: build!.body.carry, move: build!.body.move },
      { work: derived.work, carry: derived.carry, move: derived.move }
    );
  });

  it("keeps full road builder sizing on a large 20-tile road route (6,000e)", () => {
    const { openSite, prior } = makeRoadRoutePrior(20, 12, 18);
    const graph = buildGraph({ rcl: 6, budget: 2300, openSites: [openSite] });
    const plan = planRoom(graph, prior);
    const build = plan.ops.find((op): op is OpOf<"build"> => op.kind === "build");
    assert.exists(build, "expected a build op for the large road route");
    assert.isAbove(build!.inputs.supply.rate, 12, "large road route should keep high supply rate");
    assert.isAtLeast(build!.body.work, 4, "large road route should keep normal builder sizing");
    assert.equal(build!.target, 1);
  });

  it("caps a finishing 2,400e road at RCL8 budget (5,600e) instead of spawning a 2,500e giant", () => {
    const { openSite, prior } = makeRoadRoutePrior(8, 17, 18);
    const graph = buildGraph({ rcl: 8, budget: 5600, openSites: [openSite] });
    const plan = planRoom(graph, prior);
    const build = plan.ops.find((op): op is OpOf<"build"> => op.kind === "build");
    assert.exists(build, "expected a build op for the finishing road route");
    const cost = opsBodyCost(build!.body);
    assert.isAtMost(cost, 600, `expected slim RCL8 road finisher (<=600e), got ${cost}e`);
  });

  it("leaves non-road extension build sizing untouched", () => {
    const extSite = {
      id: "site_ext_0",
      structureType: STRUCTURE_EXTENSION,
      pos: { roomName: "W0N0", x: 17, y: 18 },
      progress: 0,
      progressTotal: 3000
    };
    const graph = buildGraph({ rcl: 6, budget: 2300, openSites: [extSite] });
    const plan = planRoom(graph, undefined);
    const build = plan.ops.find((op): op is OpOf<"build"> => op.kind === "build");
    assert.exists(build, "expected a build op for the extension site");
    assert.isAtLeast(build!.body.work, 4, `extension builder undersized: ${build!.body.work}W${build!.body.carry}C${build!.body.move}M`);
    assert.isAtLeast(opsBodyCost(build!.body), 900);
  });

  it("sizes a minimal finisher body with honest floor rate for a single 300e road tile", () => {
    const roadSite = {
      id: "site_road_single",
      structureType: STRUCTURE_ROAD,
      pos: { roomName: "W0N0", x: 26, y: 25 },
      progress: 0,
      progressTotal: 300
    };
    const graph = buildGraph({ rcl: 4, budget: 1300, openSites: [roadSite] });
    const plan = planRoom(graph, undefined);
    const build = plan.ops.find((op): op is OpOf<"build"> => op.kind === "build");
    assert.exists(build, "expected a build op for the single road tile");
    assert.isAtMost(opsBodyCost(build!.body), 300);
    assert.isAtLeast(build!.inputs.supply.rate, 2);
    const derived = builderBodyFor(1300, build!.inputs.dist, build!.inputs.supply.rate, build!.inputs.walk)!;
    assert.deepEqual(
      { work: build!.body.work, carry: build!.body.carry, move: build!.body.move },
      { work: derived.work, carry: derived.carry, move: derived.move }
    );
  });
});
