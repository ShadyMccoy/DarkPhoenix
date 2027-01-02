/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { computeLabSite } from "../../src/ops/labSite";
import { computeRoomPlacement } from "../../src/ops/placement";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, WorldNode } from "../../src/ops/types";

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

function link(a: WorldNode, b: WorldNode, dist: number): void {
  a.edges[b.id] = { dist, steps: dist, roaded: false };
  b.edges[a.id] = { dist, steps: dist, roaded: false };
}

function withFakeEnv(fn: () => void): void {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  Object.assign(global as any, require("@screeps/common/lib/constants"));
  const prevGame = (global as any).Game;
  const prevMem = (global as any).Memory;
  const terrain = { get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) };
  (global as any).Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => terrain },
    rooms: {
      W0N0: {
        name: "W0N0",
        getTerrain: () => terrain,
        find: () => [],
        lookForAt: () => []
      }
    }
  };
  (global as any).Memory = {};
  try {
    fn();
  } finally {
    (global as any).Game = prevGame;
    (global as any).Memory = prevMem;
  }
}

function extensionCoords(): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let dx = -4; dx <= 4 && out.length < 40; dx++) {
    for (let dy = -4; dy <= 4 && out.length < 40; dy++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) <= 2) continue;
      if ((dx + dy) % 2 !== 0) continue;
      out.push({ x: 25 + dx, y: 25 + dy });
    }
  }
  return out;
}

function makeRcl6LabGraph(opts: {
  builtLabs?: { x: number; y: number }[];
  sitePos: { x: number; y: number };
  progress?: number;
  ohBid?: boolean;
  ohVolume?: number;
}): NodeGraph {
  const { builtLabs = [], sitePos, progress = 49900, ohBid = true, ohVolume = 5000 } = opts;
  const tile = (p: { x: number; y: number }) => p.x * 50 + p.y;
  const storeObj: any = {
    pos: { roomName: "W0N0", x: 25, y: 23 },
    structureType: "storage",
    store: { energy: 100000, O: 3000, H: 3000, getFreeCapacity: () => 894000, getUsedCapacity: () => 106000 }
  };
  const termObj: any = {
    pos: { roomName: "W0N0", x: 27, y: 23 },
    structureType: "terminal",
    store: { energy: 0, getFreeCapacity: () => 300000, getUsedCapacity: () => 0 }
  };
  const spawn = makeNode("spawn:W0N0", "spawn", "W0N0", 25, 25, {
    spawns: [{ pos: { x: 25, y: 25 } } as any],
    stores: [storeObj],
    walks: {},
    bufferedEnergy: 100000
  });
  const ctrl = makeNode("ctrl:c1", "controller", "W0N0", 25, 10, {
    owned: true,
    stores: [{ pos: { x: 25, y: 12 }, structureType: "container", store: { energy: 0 } } as any]
  });
  const s1 = makeNode("src:s1", "source", "W0N0", 10, 25, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    stores: [{ pos: { x: 11, y: 25 }, structureType: "container", store: { energy: 0 } } as any]
  });
  const s2 = makeNode("src:s2", "source", "W0N0", 40, 25, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    stores: [{ pos: { x: 39, y: 25 }, structureType: "container", store: { energy: 0 } } as any]
  });
  const term = makeNode("terminal:t1", "terminal", "W0N0", 27, 23, {
    terminal: termObj,
    stores: [termObj]
  });
  link(s1, spawn, 14);
  link(s2, spawn, 14);
  link(spawn, ctrl, 12);
  link(spawn, term, 1);
  const makeCreep = (name: string, job: string, parts: string[]) => ({
    name,
    spawning: false,
    ticksToLive: 1400,
    memory: { job },
    body: parts.map(type => ({ type, hits: 100 })),
    getActiveBodyparts: (t: string) => parts.filter(p => p === t).length
  });
  const hauler = [...Array(6).fill("carry"), ...Array(6).fill("move")];
  const creeps: any[] = [
    makeCreep("ms1", "mine:src:s1", ["work", "work", "work", "work", "work", "move"]),
    makeCreep("ms2", "mine:src:s2", ["work", "work", "work", "work", "work", "move"]),
    makeCreep("hs1", "haul:src:s1->spawn:W0N0", hauler),
    makeCreep("hs2", "haul:src:s2->spawn:W0N0", hauler),
    makeCreep("f0", "fill:W0N0", hauler)
  ];
  const exts = extensionCoords();
  const towers = [
    { x: 27, y: 27 },
    { x: 28, y: 27 }
  ];
  const containers = [
    { x: 11, y: 25 },
    { x: 39, y: 25 },
    { x: 25, y: 12 }
  ];
  const obstacles = new Set<number>([
    tile({ x: 25, y: 23 }),
    tile({ x: 27, y: 23 }),
    ...exts.map(tile),
    ...towers.map(tile),
    ...builtLabs.map(tile)
  ]);
  const occupied = new Set<number>([
    tile(spawn),
    tile(ctrl),
    tile(s1),
    tile(s2),
    ...containers.map(tile),
    ...obstacles
  ]);
  const siteId = `W0N0:${sitePos.x},${sitePos.y}:lab`;
  const site = {
    id: siteId,
    pos: { roomName: "W0N0", x: sitePos.x, y: sitePos.y },
    structureType: "lab",
    progress,
    progressTotal: 50000
  };
  return {
    tick: 1,
    roomName: "W0N0",
    rooms: {
      W0N0: {
        rcl: 6,
        energyAvailable: 2300,
        energyCapacityAvailable: 2300,
        creeps
      }
    },
    nodes: {
      [spawn.id]: spawn,
      [ctrl.id]: ctrl,
      [s1.id]: s1,
      [s2.id]: s2,
      [term.id]: term
    },
    sourceNodes: [s1, s2],
    controllerNodes: [ctrl],
    relayNodes: [],
    miningRoomOf: { [s1.id]: "W0N0", [s2.id]: "W0N0" },
    spawnNode: spawn,
    controllerNode: ctrl,
    terminalNode: term,
    terminalPosition: { x: 27, y: 23 },
    labPositions: builtLabs,
    hasStorage: true,
    built: {
      controller: 1,
      spawn: 1,
      storage: 1,
      terminal: 1,
      container: 3,
      tower: 2,
      extension: 40,
      lab: builtLabs.length
    },
    openSites: [site],
    sitesById: { [siteId]: site },
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: occupied,
    obstaclePositions: obstacles,
    containerPositions: new Set(containers.map(tile)),
    roadPositions: new Set<number>(),
    market: {
      usual: (r: string) => ({ energy: 1, O: 1, H: 1, OH: 40 } as Record<string, number>)[r] ?? null,
      traded: (r: string) => (r === "OH" ? ohVolume : 500000),
      bids: (r: string) =>
        ohBid && r === "OH" ? [{ id: "bid-oh", price: 40, amount: 5000, range: 1 }] : []
    }
  } as unknown as NodeGraph;
}

describe("BUILD-LAB-TAIL-SUPPLY nextInLine labPositions", () => {
  it("keeps full build supply and multi-builder target at the tail of lab #1 when lab #2 is waiting", () => {
    withFakeEnv(() => {
      const base = makeRcl6LabGraph({ sitePos: { x: 0, y: 0 } });
      const labPlan = computeLabSite(base, computeRoomPlacement(base));
      assert.isOk(labPlan);
      assert.isAtLeast(labPlan!.labs.length, 3);
      const graph = makeRcl6LabGraph({ sitePos: labPlan!.labs[0], progress: 49900, ohBid: true });
      const pl = planRoom(graph);
      const build = pl.ops.find(o => o.kind === "build") as any;
      assert.exists(build);
      assert.isAtLeast(build.inputs.supply.rate, 40);
      assert.isAtLeast(build.target, 2);
    });
  });

  it("keeps full build supply and multi-builder target at the tail of lab #2 when lab #3 is waiting", () => {
    withFakeEnv(() => {
      const base = makeRcl6LabGraph({ sitePos: { x: 0, y: 0 } });
      const labPlan = computeLabSite(base, computeRoomPlacement(base));
      assert.isOk(labPlan);
      const graph = makeRcl6LabGraph({
        builtLabs: [labPlan!.labs[0]],
        sitePos: labPlan!.labs[1],
        progress: 49900,
        ohBid: true
      });
      const pl = planRoom(graph);
      const build = pl.ops.find(o => o.kind === "build") as any;
      assert.exists(build);
      assert.isAtLeast(build.inputs.supply.rate, 40);
      assert.isAtLeast(build.target, 2);
    });
  });

  it("tapers build supply at the tail of lab #3 when RCL6 is already at its 3-lab cap", () => {
    withFakeEnv(() => {
      const base = makeRcl6LabGraph({ sitePos: { x: 0, y: 0 } });
      const labPlan = computeLabSite(base, computeRoomPlacement(base));
      assert.isOk(labPlan);
      const graph = makeRcl6LabGraph({
        builtLabs: labPlan!.labs.slice(0, 2),
        sitePos: labPlan!.labs[2],
        progress: 49900,
        ohBid: true
      });
      const pl = planRoom(graph);
      const build = pl.ops.find(o => o.kind === "build") as any;
      assert.exists(build);
      assert.isBelow(build.inputs.supply.rate, 10);
      assert.equal(build.target, 1);
    });
  });

  it("tapers build supply at the tail of lab #1 when OH is thin with no live bids", () => {
    withFakeEnv(() => {
      const base = makeRcl6LabGraph({ sitePos: { x: 0, y: 0 } });
      const labPlan = computeLabSite(base, computeRoomPlacement(base));
      assert.isOk(labPlan);
      const graph = makeRcl6LabGraph({
        sitePos: labPlan!.labs[0],
        progress: 49900,
        ohBid: false,
        ohVolume: 5000
      });
      const pl = planRoom(graph);
      const build = pl.ops.find(o => o.kind === "build") as any;
      assert.exists(build);
      assert.equal(build.inputs.supply.rate, 2);
      assert.equal(build.target, 1);
    });
  });
});
