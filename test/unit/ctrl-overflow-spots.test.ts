/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installEnv(): () => void {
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

function makeCreep(
  name: string,
  job: string,
  parts: { work?: number; carry?: number; move?: number },
  ttl = 1400,
  room = "W0N0"
): any {
  const body = Object.entries(parts).reduce<any[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n as number }, () => ({ type, hits: 100 }))),
    []
  );
  return {
    name,
    body,
    spawning: false,
    ticksToLive: ttl,
    memory: { job },
    pos: { x: 25, y: 20, roomName: room },
    room: { name: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => (parts.carry ?? 0) * 50 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length
  };
}

function makeGraph(opts: {
  rcl: number;
  budget: number;
  storageEnergy?: number;
  spawnInflowEt?: number;
  sourceCount?: number;
  spawnCount?: number;
  ctrlContainer?: { x: number; y: number };
  ctrlLink?: { x: number; y: number };
  spawnLink?: { x: number; y: number };
  obstaclePositions?: Set<number>;
}): NodeGraph {
  const room = "W0N0";
  const storageEnergy = opts.storageEnergy ?? 0;
  const spawnCount = opts.spawnCount ?? 1;
  const sourceCount = opts.sourceCount ?? 1;
  const spawns = Array.from({ length: spawnCount }, (_, i) => ({
    name: `Spawn${i}`,
    spawning: null,
    pos: { x: 25 + i, y: 25, roomName: room }
  }));
  const spawnStores: any[] = [];
  if (storageEnergy > 0) {
    spawnStores.push({
      id: "stor_spawn",
      structureType: STRUCTURE_STORAGE,
      pos: { x: 25, y: 24, roomName: room },
      store: { energy: storageEnergy, getUsedCapacity: () => storageEnergy, getFreeCapacity: () => 1000000 - storageEnergy }
    });
  }
  const spawnLink = opts.spawnLink
    ? {
        id: "link_spawn",
        structureType: STRUCTURE_LINK,
        pos: { x: opts.spawnLink.x, y: opts.spawnLink.y, roomName: room },
        store: { energy: 800, getUsedCapacity: () => 800, getFreeCapacity: () => 0 },
        cooldown: 0
      }
    : undefined;
  const ctrlLink = opts.ctrlLink
    ? {
        id: "link_ctrl",
        structureType: STRUCTURE_LINK,
        pos: { x: opts.ctrlLink.x, y: opts.ctrlLink.y, roomName: room },
        store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 800 },
        cooldown: 0
      }
    : undefined;
  const ctrlStores = opts.ctrlContainer
    ? [
        {
          id: "cont_ctrl",
          structureType: STRUCTURE_CONTAINER,
          pos: { x: opts.ctrlContainer.x, y: opts.ctrlContainer.y, roomName: room },
          store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 2000 }
        }
      ]
    : [];
  const spawnEdges: Record<string, any> = {
    [`ctrl:${room}`]: { dist: 15, steps: 15, tiles: 15, swampTiles: 0 }
  };
  const walks: Record<string, Record<string, number>> = {};
  for (const s of spawns) walks[s.name] = { [`ctrl:${room}`]: 15 };
  const sources: WorldNode[] = [];
  const nodes: Record<string, WorldNode> = {};
  const creeps: any[] = [makeCreep("f0", `fill:spawn:${room}`, { carry: 8, move: 8 })];
  const miningRoomOf: Record<string, string> = {};
  for (let i = 0; i < sourceCount; i++) {
    const id = `src${i}:${room}`;
    spawnEdges[id] = { dist: 10, steps: 10, tiles: 10, swampTiles: 0 };
    for (const s of spawns) walks[s.name][id] = 10;
    const src = {
      id,
      kind: "source",
      room,
      x: 10 + i,
      y: 35,
      spots: 3,
      bufferedEnergy: 0,
      piles: [],
      stores: [],
      sourceCapEt: 10,
      edges: {
        [`spawn:${room}`]: { dist: 10, steps: 10, tiles: 10, swampTiles: 0 },
        [`ctrl:${room}`]: { dist: 30, steps: 30, tiles: 30, swampTiles: 0 }
      }
    } as unknown as WorldNode;
    sources.push(src);
    nodes[id] = src;
    miningRoomOf[id] = room;
    creeps.push(makeCreep(`m${i}`, `mine:${id}`, { work: 5, move: 3 }));
    creeps.push(makeCreep(`h${i}`, `haul:${id}->spawn:${room}`, { carry: 6, move: 3 }));
  }
  const spawnNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 25,
    y: 25,
    bufferedEnergy: storageEnergy,
    piles: [],
    stores: spawnStores,
    link: spawnLink,
    inflowEt: opts.spawnInflowEt ?? 0,
    edges: spawnEdges,
    spawns,
    walks
  } as unknown as WorldNode;
  const ctrlNode = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 10,
    bufferedEnergy: 0,
    piles: [],
    stores: ctrlStores,
    link: ctrlLink,
    inflowEt: 0,
    edges: {
      [`spawn:${room}`]: { dist: 15, steps: 15, tiles: 15, swampTiles: 0 },
      ...Object.fromEntries(sources.map(s => [s.id, { dist: 30, steps: 30, tiles: 30, swampTiles: 0 }]))
    },
    controller: { id: "ctrl_id", level: opts.rcl, progress: 0, progressTotal: 135000, ticksToDowngrade: 20000 }
  } as unknown as WorldNode;
  nodes[spawnNode.id] = spawnNode;
  nodes[ctrlNode.id] = ctrlNode;
  for (let i = 0; i < 20; i++) {
    creeps.push(makeCreep(`u${i}`, `upgrade:${ctrlNode.id}`, { work: 12, carry: 1, move: 1 }));
  }
  return {
    tick: 1000,
    roomName: room,
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: sources,
    relayNodes: [],
    damagedRoads: [],
    openSites: [],
    raids: {},
    miningRoomOf,
    hasStorage: storageEnergy > 0,
    built: {
      extension: opts.rcl >= 5 ? 30 : opts.rcl >= 4 ? 20 : 10,
      storage: storageEnergy > 0 ? 1 : 0,
      spawn: spawnCount
    },
    towers: [],
    unseen: [],
    occupiedPositions: new Set<number>(),
    obstaclePositions: opts.obstaclePositions ?? new Set<number>(),
    containerPositions: new Set<number>(),
    roadPositions: new Set<number>(),
    sites: [],
    rooms: {
      [room]: {
        name: room,
        rcl: opts.rcl,
        creeps,
        energyAvailable: opts.budget,
        energyCapacityAvailable: opts.budget,
        storageEnergy
      }
    }
  } as unknown as NodeGraph;
}

describe("controller overflow ring spots and bridge flow cap", () => {
  let restore: () => void;

  before(() => {
    restore = installEnv();
  });

  after(() => {
    restore();
  });

  it("expands to d<=2 store-anchored overflow ring when !linkFed && hauled && bankedEt > 0 && avail > inner*cpEt", () => {
    const graph = makeGraph({
      rcl: 4,
      budget: 1300,
      storageEnergy: 300000,
      ctrlContainer: { x: 25, y: 12 }
    });
    const plan = planRoom(graph);
    const up = plan.ops.find(o => o.kind === "upgrade");
    assert.exists(up);
    assert.equal(up!.inputs.dist, 0);
    assert.isAbove(up!.target, 8);
    assert.isAtMost(up!.target, 18);
  });

  it("keeps d<=1 cap (8) when bankedEt === 0 even if source inflow exceeds inner ring", () => {
    const graph = makeGraph({
      rcl: 4,
      budget: 1300,
      storageEnergy: 0,
      spawnInflowEt: 0,
      sourceCount: 14,
      spawnCount: 2,
      ctrlContainer: { x: 25, y: 12 }
    });
    const plan = planRoom(graph);
    const up = plan.ops.find(o => o.kind === "upgrade");
    assert.exists(up);
    assert.equal(up!.inputs.dist, 0);
    assert.equal(up!.target, 8);
  });

  it("keeps d<=1 cap (<= 8) when controller is link-only fed even with bankedEt > 0", () => {
    const graph = makeGraph({
      rcl: 5,
      budget: 1800,
      storageEnergy: 80000,
      ctrlContainer: { x: 25, y: 12 },
      ctrlLink: { x: 25, y: 12 },
      spawnLink: { x: 27, y: 25 }
    });
    const plan = planRoom(graph);
    const up = plan.ops.find(o => o.kind === "upgrade");
    const bridgeHaul = plan.ops.find(
      o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.toNodeId === graph.controllerNode!.id
    );
    assert.exists(up);
    assert.isUndefined(bridgeHaul);
    assert.equal(up!.inputs.dist, 0);
    assert.isAtMost(up!.target, 8);
  });

  it("caps bridge haul flow by upCap * singleParked.cpEt when upCap binds", () => {
    const openGraph = makeGraph({
      rcl: 4,
      budget: 1300,
      storageEnergy: 0,
      spawnInflowEt: 0,
      sourceCount: 14,
      spawnCount: 2,
      ctrlContainer: { x: 25, y: 12 }
    });
    const openPlan = planRoom(openGraph);
    const openBridge = openPlan.ops.find(
      o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.toNodeId === openGraph.controllerNode!.id
    );
    assert.exists(openBridge);

    const blocked = new Set<number>();
    for (const [x, y] of [
      [24, 11],
      [26, 11],
      [24, 12]
    ]) {
      blocked.add(x * 50 + y);
    }
    const tightGraph = makeGraph({
      rcl: 4,
      budget: 1300,
      storageEnergy: 0,
      spawnInflowEt: 0,
      sourceCount: 14,
      spawnCount: 2,
      ctrlContainer: { x: 25, y: 12 },
      obstaclePositions: blocked
    });
    const tightPlan = planRoom(tightGraph);
    const tightUp = tightPlan.ops.find(o => o.kind === "upgrade");
    const tightBridge = tightPlan.ops.find(
      o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.toNodeId === tightGraph.controllerNode!.id
    );
    assert.exists(tightUp);
    assert.exists(tightBridge);
    assert.equal(tightUp!.target, 5);
    assert.isBelow(tightBridge!.target, openBridge!.target);
    assert.equal(tightBridge!.target, 3);
  });
});
