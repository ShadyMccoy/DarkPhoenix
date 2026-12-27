/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, OpOf, WorldNode } from "../../src/ops/types";
import { CREEP_LIFE, UPGRADE_POWER } from "../../src/primitives";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

function setupGlobals(): { prevGame: any } {
  const g = global as any;
  Object.assign(g, constants);
  const prevGame = g.Game;
  g.Game = {
    time: 10000,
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
  ttl = 1400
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
    spawning: false,
    ticksToLive: ttl,
    memory: { job },
    room: { name: "W1N1" },
    pos: { x: 25, y: 25, roomName: "W1N1" },
    getActiveBodyparts: (type: string) => counts[type] ?? 0
  };
}

function join(a: WorldNode, b: WorldNode, dist: number): void {
  a.edges[b.id] = { to: b.id, dist, steps: dist, roaded: false, swampTiles: 0 };
  b.edges[a.id] = { to: a.id, dist, steps: dist, roaded: false, swampTiles: 0 };
}

function makeLinkedUpgradeGraph(opts: {
  rcl: 6 | 7;
  budget: number;
  spawns: number;
  bankedEt: number;
  staffedSources: number;
  totalSources: number;
  sourceDist: number;
  ctrlDist: number;
}): NodeGraph {
  const storageEnergy = opts.budget + opts.bankedEt * CREEP_LIFE;
  const storageObj: any = {
    structureType: constants.STRUCTURE_STORAGE,
    pos: { x: 25, y: 23, roomName: "W1N1" },
    store: { energy: storageEnergy, getFreeCapacity: () => 1000000 - storageEnergy }
  };
  const spawnLink: any = {
    id: "link:spawn",
    pos: { x: 25, y: 24, roomName: "W1N1" },
    store: { energy: 0, getFreeCapacity: () => 800 }
  };
  const ctrlLink: any = {
    id: "link:ctrl",
    pos: { x: 25, y: 24 - opts.ctrlDist, roomName: "W1N1" },
    store: { energy: 800, getFreeCapacity: () => 0 }
  };
  const spawns = Array.from({ length: opts.spawns }, (_, i) => ({
    name: i === 0 ? "Spawn1" : `Spawn${i + 1}`,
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
    bufferedEnergy: storageEnergy,
    live: true,
    spawns: spawns as any,
    stores: [storageObj],
    link: spawnLink,
    refills: []
  };
  const ctrlNode: WorldNode = {
    id: "ctrl:c1",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 24 - opts.ctrlDist,
    spots: 8,
    edges: {},
    bufferedEnergy: 800,
    live: true,
    owned: true,
    link: ctrlLink,
    controller: { id: "c1", level: opts.rcl, ticksToDowngrade: 120000 } as any
  };

  join(spawnNode, ctrlNode, opts.ctrlDist);

  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode
  };
  const sourceNodes: WorldNode[] = [];
  const miningRoomOf: Record<string, string> = {};
  const creeps: any[] = [makeCreep("f1", { carry: 12, move: 12 }, "fill:spawn:W1N1")];

  for (let i = 0; i < opts.totalSources; i++) {
    const src: WorldNode = {
      id: `src:s${i + 1}`,
      kind: "source",
      room: "W1N1",
      x: 15,
      y: 10 + i * 5,
      spots: 5,
      edges: {},
      bufferedEnergy: 500,
      live: true,
      controllerNodeId: ctrlNode.id,
      sourceCapEt: 10
    };
    join(spawnNode, src, opts.sourceDist);
    nodes[src.id] = src;
    sourceNodes.push(src);
    miningRoomOf[src.id] = "W1N1";
    if (i < opts.staffedSources) {
      creeps.push(makeCreep(`m${i + 1}`, { work: 5, move: 1 }, `mine:${src.id}`));
      creeps.push(makeCreep(`h${i + 1}`, { carry: 10, move: 10 }, `haul:${src.id}->spawn:W1N1`));
    }
  }

  return {
    tick: 10000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf,
    rooms: {
      W1N1: {
        rcl: opts.rcl,
        rclProgress: 0,
        rclProgressTotal: 1000,
        energyAvailable: opts.budget,
        energyCapacityAvailable: opts.budget,
        creeps
      }
    },
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes,
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: {
      extension: opts.rcl === 7 ? 50 : 40,
      storage: 1,
      spawn: opts.spawns,
      link: 2,
      container: 0
    },
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
}

describe("r7-upmax-link-builders", () => {
  let prevGame: any;
  beforeEach(() => {
    prevGame = setupGlobals().prevGame;
  });
  afterEach(() => {
    (global as any).Game = prevGame;
  });

  describe("Row 43 Part B: UPGRADER-STEADY-R7", () => {
    it("caps upMaxByStaffed using steady rate at RCL7 budget 5600", () => {
      const plan = planRoom(
        makeLinkedUpgradeGraph({
          rcl: 7,
          budget: 5600,
          spawns: 2,
          bankedEt: 65,
          staffedSources: 1,
          totalSources: 3,
          sourceDist: 10,
          ctrlDist: 7
        })
      );
      const upOp = plan.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
      assert.exists(upOp);
      assert.deepEqual(upOp!.inputs.crew.body, { work: 15, carry: 2, move: 1 });
      assert.strictEqual(upOp!.inputs.crew.body.work * UPGRADE_POWER, 15);
      assert.strictEqual(upOp!.target, 5);
    });

    it("keeps using fit.cpEt for upMaxByStaffed at RCL6 budget 2300", () => {
      const plan = planRoom(
        makeLinkedUpgradeGraph({
          rcl: 6,
          budget: 2300,
          spawns: 1,
          bankedEt: 49,
          staffedSources: 1,
          totalSources: 2,
          sourceDist: 10,
          ctrlDist: 10
        })
      );
      const upOp = plan.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
      assert.exists(upOp);
      assert.strictEqual(upOp!.inputs.crew.body.work, 15);
      assert.strictEqual(upOp!.target, 5);
    });
  });
});
