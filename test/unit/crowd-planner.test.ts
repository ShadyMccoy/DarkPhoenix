/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { makeCrewedOp } from "../../src/ops/kinds";
import { pickSpawn, planRoom } from "../../src/ops/planner";
import type { NodeGraph, Site, WorldNode } from "../../src/ops/types";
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
  ttl = 1000,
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

function makeGapGraph(opts: {
  creeps: any[];
  openSites: any[];
  spawns?: Array<{ spawning: any }>;
  bufferedEnergy?: number;
  energyAvailable?: number;
  energyCapacityAvailable?: number;
}): any {
  const hub = {
    id: "spawn:W0N0",
    kind: "spawn",
    room: "W0N0",
    x: 25,
    y: 25,
    edges: {},
    bufferedEnergy: opts.bufferedEnergy ?? 0,
    spawns: opts.spawns ?? [{ spawning: null }]
  };
  const ctrl = {
    id: "ctrl:W0N0",
    kind: "controller",
    room: "W0N0",
    x: 25,
    y: 10,
    edges: {},
    bufferedEnergy: 0,
    controller: { level: 8, ticksToDowngrade: 200000 }
  };
  const labs = { id: "labs:W0N0", kind: "lab", room: "W0N0", x: 35, y: 27, edges: {}, bufferedEnergy: 0 };
  return {
    tick: 1753,
    roomName: "W0N0",
    nodes: { [hub.id]: hub, [ctrl.id]: ctrl, [labs.id]: labs },
    spawnNode: hub,
    controllerNode: ctrl,
    sourceNodes: [],
    relayNodes: [],
    damagedRoads: [],
    openSites: opts.openSites,
    raids: {},
    miningRoomOf: {},
    rooms: {
      W0N0: {
        creeps: opts.creeps,
        energyAvailable: opts.energyAvailable ?? 12300,
        energyCapacityAvailable: opts.energyCapacityAvailable ?? 12300,
        rcl: 8
      }
    }
  };
}

function makeFedRoomGraph(opts: {
  ctrlContainer?: { x: number; y: number };
  ctrlInflowEt: number;
  budget: number;
  obstaclePositions?: Set<number>;
}): NodeGraph {
  const room = "W1N2";
  const spawnNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 25,
    y: 25,
    bufferedEnergy: 100000,
    piles: [],
    stores: [
      {
        id: "stor_spawn",
        structureType: STRUCTURE_STORAGE,
        pos: { x: 25, y: 23, roomName: room },
        store: { energy: 100000, getUsedCapacity: () => 100000, getFreeCapacity: () => 900000 }
      }
    ],
    inflowEt: opts.ctrlInflowEt,
    edges: {
      [`ctrl:${room}`]: { dist: 15, steps: 15, tiles: 15, swampTiles: 0 }
    },
    spawns: [{ name: "Spawn1", spawning: null, pos: { x: 25, y: 25, roomName: room } }],
    walks: { Spawn1: { [`ctrl:${room}`]: 15, [`src0:${room}`]: 10 } }
  } as unknown as WorldNode;
  const stores = opts.ctrlContainer
    ? [
        {
          id: "cont_ctrl",
          structureType: STRUCTURE_CONTAINER,
          pos: { x: opts.ctrlContainer.x, y: opts.ctrlContainer.y, roomName: room },
          store: { energy: 1000, getUsedCapacity: () => 1000, getFreeCapacity: () => 1000 }
        }
      ]
    : [];
  const ctrlNode = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 10,
    bufferedEnergy: 1000,
    piles: [],
    stores,
    inflowEt: 0,
    edges: {
      [`spawn:${room}`]: { dist: 15, steps: 15, tiles: 15, swampTiles: 0 }
    },
    controller: { id: "ctrl_id", level: 3, progress: 0, progressTotal: 135000, ticksToDowngrade: 20000 }
  } as unknown as WorldNode;
  const src0 = {
    id: `src0:${room}`,
    kind: "source",
    room,
    x: 15,
    y: 25,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    edges: {
      [`spawn:${room}`]: { dist: 10, steps: 10, tiles: 10, swampTiles: 0 },
      [`ctrl:${room}`]: { dist: 15, steps: 15, tiles: 15, swampTiles: 0 }
    }
  } as unknown as WorldNode;
  return {
    tick: 1000,
    roomName: room,
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [src0.id]: src0 },
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [src0],
    relayNodes: [],
    damagedRoads: [],
    openSites: [],
    raids: {},
    miningRoomOf: { [src0.id]: room },
    hasStorage: true,
    built: { extension: 10, storage: 1, spawn: 1 },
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
        rcl: 3,
        creeps: [
          makeCreep("m0", `mine:${src0.id}`, { work: 5, move: 3 }, 1400, room),
          makeCreep("rh0", `roadHaul:${src0.id}->${spawnNode.id}`, { carry: 8, move: 4 }, 1400, room),
          makeCreep("f0", `fill:${spawnNode.id}`, { carry: 4, move: 4 }, 1400, room),
          ...Array.from({ length: 12 }, (_, i) =>
            makeCreep(`u${i}`, `upgrade:${ctrlNode.id}`, { work: 7, carry: 1, move: 1 }, 1400, room)
          )
        ],
        energyAvailable: opts.budget,
        energyCapacityAvailable: opts.budget,
        storageEnergy: 100000
      }
    }
  } as unknown as NodeGraph;
}

describe("crowd planner guards", () => {
  let restore: () => void;

  before(() => {
    restore = installEnv();
  });

  after(() => {
    restore();
  });

  describe("pickSpawn gap rule with sinkWaitsForBuild and finishing sites", () => {
    const reactOp = () =>
      makeCrewedOp(
        "react",
        "W0N0",
        {
          spawnNodeId: "spawn:W0N0",
          labNodeId: "labs:W0N0",
          body: { work: 0, carry: 20, move: 10 },
          count: 1,
          walk: 10,
          goal: { batch: ["H", "O"], target: "OH" } as any,
          rate: 1
        },
        { priority: 80, replaceLead: 118 }
      )[1];

    const upgradeOp = () =>
      makeCrewedOp(
        "upgrade",
        "W0N0",
        {
          spawnNodeId: "spawn:W0N0",
          supply: { good: "energy", at: "spawn:W0N0", rate: 15 },
          controllerNodeId: "ctrl:W0N0",
          body: { work: 15, carry: 2, move: 1 },
          count: 1,
          walk: 15,
          dist: 0,
          eachCap: 15
        },
        { priority: 100, replaceLead: 244 }
      )[1];

    const ctrlHaulOp = () =>
      makeCrewedOp(
        "haul",
        "W0N0",
        {
          supply: { good: "energy", at: "spawn:W0N0", rate: 15 },
          toNodeId: "ctrl:W0N0",
          body: { work: 0, carry: 8, move: 4 },
          count: 1,
          walk: 10,
          dist: 15
        },
        { priority: 200, replaceLead: 100 }
      )[1];

    const buildOp = (site: Site, work = 1, replaceLead = 32) =>
      makeCrewedOp(
        "build",
        "W0N0",
        {
          spawnNodeId: "spawn:W0N0",
          supply: { good: "energy", at: "spawn:W0N0", rate: 10 },
          site,
          body: { work, carry: 1, move: 1 },
          count: 1,
          walk: 10,
          dist: 10
        },
        { priority: 300, replaceLead }
      )[1];

    it("blocks tender when a non-road build site finishes inside gap and hides a due upgrade op", () => {
      const react = reactOp();
      const up = upgradeOp();
      const site: Site = {
        room: "W0N0",
        x: 25,
        y: 12,
        structureType: STRUCTURE_CONTAINER,
        cost: 5000,
        gainEt: 1
      };
      const build = buildOp(site, 10, 143);
      const openSites = [
        { pos: { roomName: "W0N0", x: 25, y: 12 }, structureType: STRUCTURE_CONTAINER, progress: 4000, progressTotal: 5000 }
      ];
      const creeps = [
        makeCreep("b1", build.id, { work: 10, carry: 10, move: 10 }, 544),
        makeCreep("u1", up.id, { work: 15, carry: 2, move: 1 }, 228)
      ];
      const pick = pickSpawn(makeGapGraph({ creeps, openSites }), {
        tick: 1753,
        room: "W0N0",
        ops: [react, build, up],
        expectedMinedEt: 20
      } as any);
      assert.equal(pick?.rule, "gap");
      assert.isNull(pick?.op);
      assert.isFalse(pick?.ready);
    });

    it("blocks tender when a non-road build site finishes inside gap and hides a due ctrlHaul op", () => {
      const react = reactOp();
      const ch = ctrlHaulOp();
      const site: Site = {
        room: "W0N0",
        x: 25,
        y: 12,
        structureType: STRUCTURE_EXTENSION,
        cost: 3000,
        gainEt: 1
      };
      const build = buildOp(site, 10, 143);
      const openSites = [
        { pos: { roomName: "W0N0", x: 25, y: 12 }, structureType: STRUCTURE_EXTENSION, progress: 2000, progressTotal: 3000 }
      ];
      const creeps = [
        makeCreep("b1", build.id, { work: 10, carry: 10, move: 10 }, 544),
        makeCreep("h1", ch.id, { carry: 8, move: 4 }, 150)
      ];
      const pick = pickSpawn(makeGapGraph({ creeps, openSites }), {
        tick: 1753,
        room: "W0N0",
        ops: [react, build, ch],
        expectedMinedEt: 20
      } as any);
      assert.equal(pick?.rule, "gap");
      assert.isNull(pick?.op);
      assert.isFalse(pick?.ready);
    });

    it("blocks tender when a small non-road build site finishes inside gap even without hidden due ops", () => {
      const react = reactOp();
      const up = upgradeOp();
      const site: Site = {
        room: "W0N0",
        x: 25,
        y: 12,
        structureType: STRUCTURE_CONTAINER,
        cost: 5000,
        gainEt: 1
      };
      const build = buildOp(site, 1, 32);
      const openSites = [
        { pos: { roomName: "W0N0", x: 25, y: 12 }, structureType: STRUCTURE_CONTAINER, progress: 4955, progressTotal: 5000 }
      ];
      const creeps = [
        makeCreep("b1", build.id, { work: 1, carry: 1, move: 1 }, 544),
        makeCreep("u1", up.id, { work: 15, carry: 2, move: 1 }, 1200)
      ];
      const pick = pickSpawn(makeGapGraph({ creeps, openSites }), {
        tick: 1753,
        room: "W0N0",
        ops: [react, build, up],
        expectedMinedEt: 20
      } as any);
      assert.equal(pick?.rule, "gap");
      assert.isNull(pick?.op);
      assert.isFalse(pick?.ready);
    });

    it("allows tender when the open non-road build site will not finish inside gap", () => {
      const react = reactOp();
      const up = upgradeOp();
      const site: Site = {
        room: "W0N0",
        x: 25,
        y: 12,
        structureType: STRUCTURE_CONTAINER,
        cost: 5000,
        gainEt: 1
      };
      const build = buildOp(site, 10, 143);
      const openSites = [
        { pos: { roomName: "W0N0", x: 25, y: 12 }, structureType: STRUCTURE_CONTAINER, progress: 0, progressTotal: 5000 }
      ];
      const creeps = [
        makeCreep("b1", build.id, { work: 10, carry: 10, move: 10 }, 544),
        makeCreep("u1", up.id, { work: 15, carry: 2, move: 1 }, 228)
      ];
      const pick = pickSpawn(makeGapGraph({ creeps, openSites }), {
        tick: 1753,
        room: "W0N0",
        ops: [react, build, up],
        expectedMinedEt: 20
      } as any);
      assert.equal(pick?.rule, "gap");
      assert.equal(pick?.op?.id, react.id);
      assert.isTrue(pick?.ready);
    });

    it("allows tender on a 3-spawn room when refill <= 0 and only 1 hidden op comes due as a large site finishes", () => {
      const react = reactOp();
      const up = upgradeOp();
      const site: Site = {
        room: "W0N0",
        x: 25,
        y: 12,
        structureType: STRUCTURE_CONTAINER,
        cost: 5000,
        gainEt: 1
      };
      const build = buildOp(site, 10, 143);
      const openSites = [
        { pos: { roomName: "W0N0", x: 25, y: 12 }, structureType: STRUCTURE_CONTAINER, progress: 4000, progressTotal: 5000 }
      ];
      const creeps = [
        makeCreep("b1", build.id, { work: 10, carry: 10, move: 10 }, 544),
        makeCreep("u1", up.id, { work: 15, carry: 2, move: 1 }, 228)
      ];
      const pick = pickSpawn(
        makeGapGraph({
          creeps,
          openSites,
          bufferedEnergy: 1500,
          spawns: [{ spawning: null }, { spawning: null }, { spawning: null }]
        }),
        { tick: 1753, room: "W0N0", ops: [react, build, up], expectedMinedEt: 20 } as any
      );
      assert.equal(pick?.rule, "gap");
      assert.equal(pick?.op?.id, react.id);
      assert.isTrue(pick?.ready);
    });
  });

  describe("planRoom controller supply-adjacent upgrader slot cap", () => {
    it("allows d<=2 overflow ring around controller container when bankedEt > 0 exceeds inner ring", () => {
      const graph = makeFedRoomGraph({ ctrlContainer: { x: 25, y: 12 }, ctrlInflowEt: 90, budget: 800 });
      const plan = planRoom(graph);
      const up = plan.ops.find(o => o.kind === "upgrade");
      assert.exists(up);
      assert.equal(up!.inputs.dist, 0);
      assert.equal(up!.target, 18);
    });

    it("never caps upgraders below 1 even when all container tiles are blocked", () => {
      const blocked = new Set<number>();
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          blocked.add((25 + dx) * 50 + (12 + dy));
        }
      }
      const graph = makeFedRoomGraph({
        ctrlContainer: { x: 25, y: 12 },
        ctrlInflowEt: 90,
        budget: 800,
        obstaclePositions: blocked
      });
      const src1 = {
        id: "src1:W1N2",
        kind: "source",
        room: "W1N2",
        x: 25,
        y: 8,
        spots: 3,
        bufferedEnergy: 0,
        piles: [],
        stores: [],
        sourceCapEt: 10,
        controllerNodeId: graph.controllerNode!.id,
        edges: {
          [graph.controllerNode!.id]: { dist: 2, steps: 2, tiles: 2, swampTiles: 0 },
          [graph.spawnNode!.id]: { dist: 30, steps: 30, tiles: 30, swampTiles: 0 }
        }
      } as unknown as WorldNode;
      graph.nodes[src1.id] = src1;
      graph.sourceNodes.push(src1);
      graph.miningRoomOf[src1.id] = "W1N2";
      graph.controllerNode!.edges[src1.id] = { dist: 2, steps: 2, tiles: 2, swampTiles: 0 } as any;
      graph.spawnNode!.edges[src1.id] = { dist: 30, steps: 30, tiles: 30, swampTiles: 0 } as any;
      graph.rooms.W1N2.creeps.push(makeCreep("m1", `mine:${src1.id}`, { work: 5, move: 3 }, 1400, "W1N2"));
      const plan = planRoom(graph);
      const up = plan.ops.find(o => o.kind === "upgrade");
      assert.exists(up);
      assert.equal(up!.inputs.dist, 0);
      assert.equal(up!.target, 1);
    });
  });
});
