/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { offeredSites } from "../../src/ops/sites";
import type { NodeGraph, Op } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installGlobals(swampTile: { x: number; y: number }) {
  const g = global as any;
  const saved: Record<string, any> = {};
  const keys = ["Game", "RoomPosition", "PathFinder", ...Object.keys(C)];
  for (const k of keys) saved[k] = g[k];
  for (const k of Object.keys(C)) g[k] = C[k];
  g.RoomPosition = class MockRoomPosition {
    constructor(public x: number, public y: number, public roomName: string) {}
  };
  g.PathFinder = {
    CostMatrix: class {
      set() {
        return;
      }
      get() {
        return 0;
      }
    },
    search: (from: any, goal: any) => {
      const target = goal.pos ?? goal;
      const path: any[] = [];
      let cx = from.x;
      let cy = from.y;
      while (cx !== target.x || cy !== target.y) {
        cx += Math.sign(target.x - cx);
        cy += Math.sign(target.y - cy);
        path.push(new g.RoomPosition(cx, cy, from.roomName));
      }
      return { path, incomplete: false };
    }
  };
  const terrain = {
    get: (x: number, y: number) => {
      if (x === swampTile.x && y === swampTile.y) return C.TERRAIN_MASK_SWAMP;
      return 0;
    }
  };
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {
      W1N0: {
        name: "W1N0",
        findExitTo: () => C.FIND_EXIT_RIGHT,
        find: (what: number) =>
          what === C.FIND_EXIT_RIGHT ? [new g.RoomPosition(49, 25, "W1N0")] : [],
        lookForAt: () => []
      }
    },
    map: {
      getRoomTerrain: () => terrain,
      getRoomLinearDistance: (a: string, b: string) => {
        const ax = Number(a[1]);
        const ay = Number(a[3]);
        const bx = Number(b[1]);
        const by = Number(b[3]);
        return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
      }
    }
  };
  return () => {
    for (const k of keys) g[k] = saved[k];
  };
}

function makeGraph(toRoom: string, dist: number): { graph: NodeGraph; ops: Op[] } {
  const spawnNode: any = {
    id: "spawn:W1N0",
    kind: "spawn",
    room: "W1N0",
    x: 25,
    y: 25,
    bufferedEnergy: 0,
    stores: [],
    edges: { [`bank:${toRoom}`]: { dist, steps: dist, roaded: false, tiles: 0 } }
  };
  const bankNode: any = {
    id: `bank:${toRoom}`,
    kind: "bank",
    room: toRoom,
    x: 10,
    y: 25,
    bufferedEnergy: 0,
    stores: [],
    edges: {}
  };
  const graph: any = {
    tick: 1000,
    roomName: "W1N0",
    rooms: { W1N0: { rcl: 8, energyAvailable: 12900, energyCapacityAvailable: 12900, creeps: [] } },
    spawnNode,
    controllerNode: { id: "ctrl:W1N0", kind: "controller", room: "W1N0", x: 25, y: 38, owned: true, controller: { level: 8 }, edges: {} },
    sourceNodes: [],
    controllerNodes: [],
    relayNodes: [],
    banks: [bankNode],
    nodes: { [spawnNode.id]: spawnNode, [bankNode.id]: bankNode },
    built: { extension: 60, storage: 1, spawn: 1, tower: 2, link: 3, container: 3 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set<number>([25 * 50 + 25]),
    obstaclePositions: new Set<number>(),
    roadPositions: new Set<number>(),
    containerPositions: new Set<number>(),
    hasStorage: true,
    spawnCount: 1
  };
  const ops: any[] = [
    {
      id: `haul:spawn:W1N0->bank:${toRoom}`,
      kind: "haul",
      room: "W1N0",
      target: 2,
      priority: 70,
      inputs: {
        spawnNodeId: "spawn:W1N0",
        supply: { good: "energy", at: "spawn:W1N0", rate: 16 },
        toNodeId: `bank:${toRoom}`,
        body: { work: 0, carry: 15, move: 15 },
        count: 2,
        walk: 1,
        dist
      },
      score: {
        ok: true,
        gives: [{ good: "energy", at: `bank:${toRoom}`, rate: 16 }],
        energyEt: 2.06,
        spawnPartsEt: 0.04,
        cpuPerTick: 0.4
      }
    },
    {
      id: `spawn:haul:spawn:W1N0->bank:${toRoom}`,
      kind: "spawn",
      room: "W1N0",
      target: 1,
      priority: 70,
      inputs: {},
      score: {
        ok: true,
        gives: [],
        energyEt: 2.06,
        spawnPartsEt: 0.04,
        cpuPerTick: 0.05
      }
    }
  ];
  return { graph, ops };
}

const surveyFor = (graph: NodeGraph, ops: Op[]) => ({
  graph,
  ops,
  budget: 12900,
  placement: { extensions: [], sacs: [], spawns: [], towers: [], sourceLinks: {} } as any
});

describe("SEND-SWAMP-PAVE: swamp-only paving on lin=1 land-send corridors", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals({ x: 30, y: 25 });
  });
  afterEach(() => {
    restore();
  });

  it("offers unroaded swamp tile (cost=1500) on lin=1 land-send corridor and skips plain tiles", () => {
    const { graph, ops } = makeGraph("W0N0", 45);
    const offers = offeredSites(surveyFor(graph, ops));
    const swamp = offers.find(o => o.structureType === "road" && o.id?.endsWith(":swamp"));
    assert.isOk(swamp, "expected a send-corridor swamp road offer");
    assert.equal(swamp!.cost, 1500);
    assert.deepEqual(
      swamp!.tiles?.map(t => ({ x: t.x, y: t.y, cost: t.cost })),
      [{ x: 30, y: 25, cost: 1500 }]
    );
  });

  it("skips lin>=2 land-send corridors (terminals beat roads there)", () => {
    const { graph, ops } = makeGraph("W3N0", 120);
    const offers = offeredSites(surveyFor(graph, ops));
    assert.isUndefined(
      offers.find(o => o.structureType === "road" && o.id?.endsWith(":swamp")),
      "must not offer swamp road on lin>=2 send corridor"
    );
  });
});
