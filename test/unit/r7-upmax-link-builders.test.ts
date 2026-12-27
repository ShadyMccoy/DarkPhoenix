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

function makeRcl6BuildGraph(opts: {
  site: { x: number; y: number; structureType: BuildableStructureConstant; progressTotal?: number };
}): NodeGraph {
  const { site } = opts;
  const storageEnergy = 2300 + 45 * CREEP_LIFE;
  const storageObj: any = {
    structureType: constants.STRUCTURE_STORAGE,
    pos: { x: 25, y: 23, roomName: "W1N1" },
    store: { energy: storageEnergy, getFreeCapacity: () => 1000000 - storageEnergy }
  };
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
    spawns: [{ name: "Spawn1", pos: { x: 25, y: 25, roomName: "W1N1" }, spawning: null } as any],
    stores: [storageObj],
    refills: []
  };
  const ctrlNode: WorldNode = {
    id: "ctrl:c1",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 5,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    live: true,
    owned: true,
    controller: { id: "c1", level: 6, ticksToDowngrade: 120000 } as any
  };
  const src1: WorldNode = {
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
  const src2: WorldNode = {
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
    extractor:
      site.structureType === constants.STRUCTURE_EXTRACTOR
        ? undefined
        : ({ id: "e1", cooldown: 0, pos: { x: 37, y: 13, roomName: "W1N1" } } as any),
    stores: []
  };

  join(spawnNode, ctrlNode, 20);
  join(spawnNode, src1, 10);
  join(spawnNode, src2, 12);
  join(spawnNode, minNode, 15);

  const openSite: any = {
    id: `site:${site.x},${site.y}`,
    structureType: site.structureType,
    progress: 0,
    progressTotal: site.progressTotal ?? 5000,
    pos: { x: site.x, y: site.y, roomName: "W1N1" },
    room: { name: "W1N1" }
  };

  const creeps = [
    makeCreep("m1", { work: 5, move: 1 }, "mine:src:s1"),
    makeCreep("m2", { work: 5, move: 1 }, "mine:src:s2"),
    makeCreep("h1", { carry: 10, move: 10 }, "haul:src:s1->spawn:W1N1"),
    makeCreep("h2", { carry: 10, move: 10 }, "haul:src:s2->spawn:W1N1"),
    makeCreep("f1", { carry: 12, move: 12 }, "fill:spawn:W1N1")
  ];

  return {
    tick: 10000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [src1.id]: "W1N1", [src2.id]: "W1N1" },
    rooms: {
      W1N1: {
        rcl: 6,
        rclProgress: 0,
        rclProgressTotal: 1000,
        energyAvailable: 2300,
        energyCapacityAvailable: 2300,
        creeps
      }
    },
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [src1.id]: src1,
      [src2.id]: src2,
      [minNode.id]: minNode
    },
    spawnNode,
    controllerNode: ctrlNode,
    mineralNode: minNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [src1, src2],
    relayNodes: [],
    openSites: [openSite],
    sitesById: { [openSite.id]: openSite },
    built: {
      extension: 40,
      storage: 1,
      spawn: 1,
      extractor: site.structureType === constants.STRUCTURE_EXTRACTOR ? 0 : 1,
      container: 0
    },
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(site.structureType === constants.STRUCTURE_EXTRACTOR ? [] : [37 * 50 + 13]),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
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

  describe("Row 38A: LINK-MAX-BUILDERS", () => {
    it("allows > 1 builder for STRUCTURE_LINK at RCL6 with storage", () => {
      const plan = planRoom(
        makeRcl6BuildGraph({
          site: { x: 27, y: 25, structureType: constants.STRUCTURE_LINK, progressTotal: 5000 }
        })
      );
      const buildOp = plan.ops.find((o): o is OpOf<"build"> => o.kind === "build");
      assert.exists(buildOp);
      assert.strictEqual(buildOp!.inputs.site.structureType, constants.STRUCTURE_LINK);
      assert.strictEqual(buildOp!.target, 3);
    });

    it("keeps tower, road, container, and mineral sites capped at 1 builder at RCL6 with storage", () => {
      const cases: Array<{
        label: string;
        site: { x: number; y: number; structureType: BuildableStructureConstant; progressTotal?: number };
      }> = [
        { label: "tower", site: { x: 27, y: 25, structureType: constants.STRUCTURE_TOWER, progressTotal: 5000 } },
        { label: "road", site: { x: 27, y: 25, structureType: constants.STRUCTURE_ROAD, progressTotal: 5000 } },
        {
          label: "container",
          site: { x: 27, y: 25, structureType: constants.STRUCTURE_CONTAINER, progressTotal: 5000 }
        },
        {
          label: "mineral extractor",
          site: { x: 37, y: 13, structureType: constants.STRUCTURE_EXTRACTOR, progressTotal: 5000 }
        },
        {
          label: "mineral container",
          site: { x: 36, y: 13, structureType: constants.STRUCTURE_CONTAINER, progressTotal: 5000 }
        }
      ];

      for (const tc of cases) {
        const plan = planRoom(makeRcl6BuildGraph({ site: tc.site }));
        const buildOp = plan.ops.find((o): o is OpOf<"build"> => o.kind === "build");
        assert.exists(buildOp, tc.label);
        assert.strictEqual(buildOp!.target, 1, tc.label);
      }
    });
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
