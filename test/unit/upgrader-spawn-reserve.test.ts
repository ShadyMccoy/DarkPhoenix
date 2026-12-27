/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { SPAWN_RATE } from "../../src/primitives";
import { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  CLAIM,
  ERR_NO_PATH,
  FIND_EXIT_RIGHT,
  MOVE,
  RESOURCE_ENERGY,
  STRUCTURE_EXTENSION,
  STRUCTURE_LINK,
  STRUCTURE_ROAD,
  STRUCTURE_SPAWN,
  STRUCTURE_STORAGE,
  WORK
} = constants;

function makeCreep(job: string, body: { work?: number; carry?: number; move?: number; claim?: number }, room = "W1N1"): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  for (let i = 0; i < (body.claim ?? 0); i++) parts.push({ type: CLAIM });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: false,
    ticksToLive: 1400,
    room: { name: room },
    body: parts,
    store: { energy: 0 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function join(a: WorldNode, b: WorldNode, dist: number, roaded = false): void {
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
  return {
    id,
    kind,
    room,
    x,
    y,
    spots: 3,
    edges: {},
    bufferedEnergy: 0,
    ...extra
  };
}

function mockGame(): void {
  (global as any).Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {
      W1N1: {
        name: "W1N1",
        findExitTo: () => ERR_NO_PATH,
        find: () => []
      }
    },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
}

function makeSaturatedRcl8(opts: {
  openSite?: { structureType: string; x: number; y: number; progressTotal: number };
  damagedRoadHits?: number;
  remoteCount?: number;
  remoteDistFar?: number;
  withSpawnLink?: boolean;
  storageEnergy?: number;
} = {}): NodeGraph {
  const {
    openSite,
    damagedRoadHits,
    remoteCount = 16,
    remoteDistFar = 62,
    withSpawnLink = false,
    storageEnergy = 200000
  } = opts;
  const budget = 12900;
  const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
    spawns: [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 23, y: 22 } } as any],
    ...(withSpawnLink ? { link: { pos: { x: 26, y: 25, roomName: "W1N1" } } as any } : {}),
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 24, y: 24 },
        store: { [RESOURCE_ENERGY]: storageEnergy, getFreeCapacity: () => 1000000 - storageEnergy }
      } as any
    ],
    bufferedEnergy: storageEnergy
  });
  const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 25, 10, {
    owned: true,
    link: { pos: { x: 23, y: 12, roomName: "W1N1" } } as any,
    controller: { ticksToDowngrade: 150000 } as any
  });
  join(spawn, ctrl, 12, true);

  const sources: WorldNode[] = [];
  const controllers: WorldNode[] = [ctrl];
  const creeps: any[] = [makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 })];

  const h0 = makeNode("src:h0", "source", "W1N1", 10, 10, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    link: { pos: { x: 9, y: 10, roomName: "W1N1" } } as any
  });
  const h1 = makeNode("src:h1", "source", "W1N1", 40, 10, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  join(h0, spawn, 15, true);
  join(h0, ctrl, 15, true);
  join(h1, spawn, 14, true);
  join(h1, ctrl, 15, true);
  sources.push(h0, h1);
  creeps.push(
    makeCreep(`mine:${h0.id}`, { work: 5, carry: 1, move: 1 }),
    makeCreep(`mine:${h1.id}`, { work: 5, move: 1 }),
    makeCreep(`roadHaul:${h1.id}->${spawn.id}`, { carry: 6, move: 3 })
  );

  for (let i = 0; i < remoteCount; i++) {
    const rm = `W${2 + Math.floor(i / 2)}N1`;
    const cId = `ctrl:${rm}`;
    let rc = controllers.find(c => c.id === cId);
    if (!rc) {
      rc = makeNode(cId, "controller", rm, 25, 25, { owned: false, reservedUntil: 4500 });
      join(rc, spawn, 35);
      controllers.push(rc);
    }
    const s = makeNode(`src:r${i}`, "source", rm, 10 + (i % 2) * 20, 20, {
      controllerNodeId: rc.id,
      sourceCapEt: 10
    });
    const dist = i < 10 ? 33 : remoteDistFar;
    join(s, spawn, dist);
    join(s, ctrl, dist + 5);
    sources.push(s);
  }

  const allNodes: Record<string, WorldNode> = {};
  for (const n of [spawn, ctrl, ...controllers.slice(1), ...sources]) allNodes[n.id] = n;
  const miningRoomOf: Record<string, string> = {};
  for (const s of sources) miningRoomOf[s.id] = "W1N1";

  const openSites = openSite
    ? [
        {
          id: "site0",
          pos: { x: openSite.x, y: openSite.y, roomName: "W1N1" },
          structureType: openSite.structureType,
          progress: 0,
          progressTotal: openSite.progressTotal
        } as any
      ]
    : [];
  const damagedRoads =
    damagedRoadHits !== undefined
      ? [
          {
            id: "road0",
            structureType: STRUCTURE_ROAD,
            pos: { x: 25, y: 20, roomName: "W1N1" },
            hits: damagedRoadHits,
            hitsMax: 5000
          } as any
        ]
      : [];

  return {
    tick: 1000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf,
    rooms: {
      W1N1: {
        rcl: 8,
        rclProgress: 0,
        rclProgressTotal: 0,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        creeps
      }
    },
    nodes: allNodes,
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: controllers,
    sourceNodes: sources,
    relayNodes: [],
    openSites,
    sitesById: {},
    built: { spawn: 2, extension: 50, storage: 1, link: withSpawnLink ? 3 : 2 },
    hasStorage: true,
    containerPositions: new Set(),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads
  };
}

describe("upgrader spawn reservation (W6-18b)", () => {
  let prevGame: any;

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    prevGame = g.Game;
    mockGame();
    (global as any).Game.rooms.W1N1.findExitTo = () => FIND_EXIT_RIGHT;
  });

  afterEach(() => {
    (global as any).Game = prevGame;
  });

  it("RCL8 saturated spawn honors upgrader reservation when a standing build site is open", () => {
    const graph = makeSaturatedRcl8({
      openSite: { structureType: STRUCTURE_LINK, x: 25, y: 47, progressTotal: 5000 },
      damagedRoadHits: 1000
    });
    const plan = planRoom(graph);
    const upgrade = plan.ops.find(o => o.kind === "upgrade");
    assert.isDefined(upgrade, "expected upgrade op on saturated RCL8 spawn");
    assert.isAtLeast(
      upgrade!.score.gives[0].rate,
      13,
      `upgrade fell short of RCL8 cap: ${upgrade!.score.gives[0].rate.toFixed(1)} cp/t`
    );
    assert.isAtMost(
      plan.expectedSpawnLoad,
      2 * SPAWN_RATE + 1e-6,
      `build/repair oversubscribed physical spawn: ${plan.expectedSpawnLoad.toFixed(4)} > ${(2 * SPAWN_RATE).toFixed(4)}`
    );
  });

  it("RCL8 saturated spawn with spawnLink still reaches >= 13 cp/t under open Spawn3 site", () => {
    const graph = makeSaturatedRcl8({
      withSpawnLink: true,
      openSite: { structureType: STRUCTURE_SPAWN, x: 22, y: 25, progressTotal: 15000 }
    });
    const plan = planRoom(graph);
    const upgrade = plan.ops.find(o => o.kind === "upgrade");
    assert.isDefined(upgrade, "expected upgrade op alongside Spawn3 construction");
    assert.isAtLeast(upgrade!.score.gives[0].rate, 13);
    assert.isAtMost(plan.expectedSpawnLoad, 2 * SPAWN_RATE + 1e-6);
  });

  it("RCL8 tightly saturated spawn caps non-spawn capex under physical spawn while keeping >= 13 cp/t", () => {
    const graph = makeSaturatedRcl8({
      withSpawnLink: true,
      remoteCount: 24,
      remoteDistFar: 22,
      openSite: { structureType: STRUCTURE_LINK, x: 25, y: 47, progressTotal: 5000 }
    });
    const plan = planRoom(graph);
    const upgrade = plan.ops.find(o => o.kind === "upgrade");
    assert.isDefined(upgrade, "expected upgrade op on tightly saturated RCL8 spawn");
    assert.isAtLeast(upgrade!.score.gives[0].rate, 13);
    assert.isAtMost(
      plan.expectedSpawnLoad,
      2 * SPAWN_RATE + 1e-6,
      `non-spawn capex oversubscribed physical spawn: ${plan.expectedSpawnLoad.toFixed(4)} > ${(2 * SPAWN_RATE).toFixed(4)}`
    );
  });

  it("does not double-count estFillSpawn after fill is added to spawnUsed", () => {
    const graph = makeSaturatedRcl8({
      withSpawnLink: true,
      remoteCount: 6,
      damagedRoadHits: 1000,
      openSite: { structureType: STRUCTURE_EXTENSION, x: 28, y: 25, progressTotal: 3000 }
    });
    const plan = planRoom(graph);
    assert.isDefined(plan.ops.find(o => o.kind === "fill"), "expected fill op");
    assert.isDefined(plan.ops.find(o => o.kind === "repair"), "expected urgent repair op with headroom");
    assert.isDefined(plan.ops.find(o => o.kind === "build"), "expected build op with headroom");
    assert.isDefined(plan.ops.find(o => o.kind === "upgrade"), "expected upgrade op");
    assert.isAtMost(plan.expectedSpawnLoad, 2 * SPAWN_RATE + 1e-6);
  });

  it("early RCL2 building is not starved when build consumes the residual energy", () => {
    const budget = 350;
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
      spawns: [{ pos: { x: 25, y: 25 } } as any],
      stores: [],
      bufferedEnergy: 300
    });
    const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 25, 10, {
      owned: true,
      controller: { ticksToDowngrade: 10000 } as any
    });
    const s0 = makeNode("src:s0", "source", "W1N1", 10, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
    const s1 = makeNode("src:s1", "source", "W1N1", 40, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
    join(spawn, ctrl, 15);
    join(spawn, s0, 15);
    join(spawn, s1, 15);
    join(s0, ctrl, 20);
    join(s1, ctrl, 20);

    const creeps = [
      makeCreep(`mine:${s0.id}`, { work: 2, move: 1 }),
      makeCreep(`haul:${s0.id}->${spawn.id}`, { carry: 3, move: 3 }),
      makeCreep(`mine:${s1.id}`, { work: 2, move: 1 }),
      makeCreep(`haul:${s1.id}->${spawn.id}`, { carry: 3, move: 3 })
    ];
    const graph: NodeGraph = {
      tick: 1000,
      roomName: "W1N1",
      raids: {},
      hostiles: {},
      towers: [],
      unseen: [],
      miningRoomOf: { [s0.id]: "W1N1", [s1.id]: "W1N1" },
      rooms: {
        W1N1: {
          rcl: 2,
          rclProgress: 0,
          rclProgressTotal: 45000,
          energyAvailable: budget,
          energyCapacityAvailable: budget,
          creeps
        }
      },
      nodes: { [spawn.id]: spawn, [ctrl.id]: ctrl, [s0.id]: s0, [s1.id]: s1 },
      spawnNode: spawn,
      controllerNode: ctrl,
      controllerNodes: [ctrl],
      sourceNodes: [s0, s1],
      relayNodes: [],
      openSites: [
        {
          id: "ext0",
          pos: { x: 27, y: 25, roomName: "W1N1" },
          structureType: STRUCTURE_EXTENSION,
          progress: 0,
          progressTotal: 3000
        } as any
      ],
      sitesById: {},
      built: { spawn: 1, extension: 1 },
      hasStorage: false,
      containerPositions: new Set(),
      labPositions: [],
      occupiedPositions: new Set(),
      obstaclePositions: new Set(),
      roadPositions: new Set(),
      damagedRoads: []
    };

    const plan = planRoom(graph);
    const build = plan.ops.find(o => o.kind === "build");
    assert.isDefined(build, "RCL2 extension site should still get a build op");
    assert.isAtLeast(build!.target, 1);
  });
});
