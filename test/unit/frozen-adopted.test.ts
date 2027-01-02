/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as path from "path";
import * as opsMod from "../../src/ops/ops";

describe("frozen adopted builder finishLoad unloading", () => {
  const g = global as any;
  const srcDir = path.resolve(__dirname, "../../src/ops");
  const mainPath = require.resolve(path.join(srcDir, "main"));
  const nodesPath = require.resolve(path.join(srcDir, "nodes"));
  const opsPath = require.resolve(path.join(srcDir, "ops"));
  const outpostsPath = require.resolve(path.join(srcDir, "outposts"));
  const placementPath = require.resolve(path.join(srcDir, "placement"));
  const trafficPath = require.resolve(path.join(srcDir, "traffic"));
  const plannerPath = require.resolve(path.join(srcDir, "planner"));

  const globalKeys = [
    "Game",
    "Memory",
    "Creep",
    "RoomPosition",
    "FIND_MY_SPAWNS",
    "FIND_MY_CREEPS",
    "FIND_MY_CONSTRUCTION_SITES",
    "RESOURCE_ENERGY",
    "STRUCTURE_SPAWN",
    "STRUCTURE_STORAGE",
    "CARRY",
    "MOVE",
    "WORK",
    "LOOK_STRUCTURES",
    "LOOK_CONSTRUCTION_SITES",
    "OBSTACLE_OBJECT_TYPES",
    "OK"
  ];

  let savedGlobals: Record<string, any> = {};
  let savedModules: Map<string, NodeModule | undefined>;
  let loopFn: () => void;
  let unloadCalls: { tick: number; targetId: string; creepName: string }[];
  let homeCreeps: any[];
  let spawnStores: any[];
  let spawnRefills: any[];

  beforeEach(() => {
    savedGlobals = {};
    for (const k of globalKeys) savedGlobals[k] = g[k];

    g.FIND_MY_SPAWNS = 112;
    g.FIND_MY_CREEPS = 102;
    g.FIND_MY_CONSTRUCTION_SITES = 114;
    g.RESOURCE_ENERGY = "energy";
    g.STRUCTURE_SPAWN = "spawn";
    g.STRUCTURE_STORAGE = "storage";
    g.CARRY = "carry";
    g.MOVE = "move";
    g.WORK = "work";
    g.LOOK_STRUCTURES = "structure";
    g.LOOK_CONSTRUCTION_SITES = "constructionSite";
    g.OBSTACLE_OBJECT_TYPES = ["spawn", "storage"];
    g.OK = 0;
    g.Creep = class {
      public move() {
        return 0;
      }
      public moveTo() {
        return 0;
      }
    };
    g.RoomPosition = class {
      constructor(
        public x: number,
        public y: number,
        public roomName: string
      ) {}
    };

    unloadCalls = [];
    homeCreeps = [];
    spawnStores = [];
    spawnRefills = [];

    const stubPaths = [mainPath, nodesPath, opsPath, outpostsPath, placementPath, trafficPath, plannerPath];
    savedModules = new Map(stubPaths.map(p => [p, require.cache[p]]));
    delete require.cache[mainPath];

    const stub = (id: string, exports: any) => {
      require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
    };

    stub(nodesPath, {
      buildNodeGraph: (room: any) => ({
        roomName: room.name,
        raids: {},
        spawnNode: {
          id: `spawn:${room.name}`,
          room: room.name,
          x: 31,
          y: 20,
          spawns: [],
          stores: spawnStores,
          refills: spawnRefills
        },
        sourceNodes: [],
        openSites: [],
        nodes: {},
        rooms: {
          [room.name]: {
            rcl: 8,
            rclProgress: 0,
            rclProgressTotal: 0,
            energyAvailable: 300,
            energyCapacityAvailable: 300,
            creeps: homeCreeps
          }
        }
      }),
      distTo: () => Infinity,
      hasReachableHub: () => false,
      worldNodes: () => ({})
    });

    stub(opsPath, {
      birthDirections: () => null,
      opsBodyCost: () => 100,
      runCreepSpawning: () => ({ spawned: false }),
      runFromKeepers: () => {},
      runHauling: () => {},
      runPioneer: () => {},
      runRetreat: () => {},
      runUnload: (target: any, c: any) => {
        unloadCalls.push({ tick: g.Game.time, targetId: target.id, creepName: c.name });
        return c.store.energy;
      },
      runUpgrading: () => {}
    });

    stub(outpostsPath, { runOutposts: () => {} });
    stub(placementPath, {
      computeRoomPlacement: () => null,
      planSpawnSpot: () => null
    });
    stub(trafficPath, {
      beginTraffic: () => {},
      installTraffic: () => {},
      resolveTraffic: () => {}
    });
    stub(plannerPath, {
      assignCreeps: () => new Map(),
      bestAdoption: () => null,
      chooseSpawn: () => null,
      describeOpPlan: () => "",
      feedsSpawn: () => true,
      keepCrews: (_graph: any, plan: any) => plan,
      offerRecycling: (_graph: any, plan: any) => plan,
      pickSpawn: () => null,
      planRoom: () => ({ ops: [], tick: g.Game.time }),
      raidedRoom: () => null,
      savesEnergy: () => false,
      spawnShortfall: () => 0,
      voyageKey: () => ""
    });

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    loopFn = require(mainPath).loop;
  });

  afterEach(() => {
    for (const [p, mod] of savedModules.entries()) {
      if (mod) require.cache[p] = mod;
      else delete require.cache[p];
    }
    Object.assign(g, savedGlobals);
  });

  function mkRoom(name: string, storage?: any, my = true) {
    return {
      name,
      storage,
      controller: { my },
      find: (what: number) => (what === g.FIND_MY_SPAWNS ? [{ isActive: () => true, spawning: null }] : []),
      lookForAt: () => []
    };
  }

  function mkStorage(id: string, roomName: string, x: number, y: number, free: number) {
    return {
      id,
      structureType: g.STRUCTURE_STORAGE,
      pos: { x, y, roomName },
      store: { energy: 1000000 - free, getFreeCapacity: () => free }
    };
  }

  function mkBuilder(name: string, room: any, energy = 475, move = 20) {
    return {
      name,
      spawning: false,
      room,
      pos: { x: 15, y: 17, roomName: room.name },
      memory: {
        job: "build:W0N1:src:000000000000000000000004->spawn:W0N1:road",
        opRoom: "W0N1",
        adopted: true,
        arrived: false,
        d: true
      },
      store: { energy, getFreeCapacity: () => 500 - energy },
      getActiveBodyparts: (part: string) => (part === "move" ? move : part === "work" || part === "carry" ? 10 : 0)
    };
  }

  it("unloads an orphaned adopted builder into its current owned room storage after ORPHAN_GRACE", () => {
    const localStorage = mkStorage("w2n1-storage", "W2N1", 15, 16, 800000);
    const homeStorage = mkStorage("w0n1-storage", "W0N1", 31, 20, 800000);
    spawnStores = [homeStorage];
    const w2n1 = mkRoom("W2N1", localStorage, true);
    const w0n1 = mkRoom("W0N1", homeStorage, true);
    const builder = mkBuilder("build_20326_Spawn_W2N1", w2n1, 475, 20);
    homeCreeps = [builder];

    const { getOpsPlans, resetEphemeralMemory } = require("../../src/ops/ambient");
    resetEphemeralMemory();
    getOpsPlans().W0N1 = { tick: 100, ops: [] } as any;
    g.Memory = { creeps: { [builder.name]: builder.memory } };
    g.Game = {
      time: 100,
      rooms: { W0N1: w0n1 },
      creeps: { [builder.name]: builder }
    };

    loopFn();
    g.Game.time = 129;
    loopFn();
    assert.deepEqual(unloadCalls, []);

    g.Game.time = 130;
    loopFn();
    assert.deepEqual(unloadCalls, [{ tick: 130, targetId: "w2n1-storage", creepName: "build_20326_Spawn_W2N1" }]);
  });

  it("falls back to graph.spawnNode stores or refills when current room has no open owned storage", () => {
    const fullLocal = mkStorage("w2n1-storage", "W2N1", 15, 16, 0);
    const homeStorage = mkStorage("w0n1-storage", "W0N1", 31, 20, 500);
    const homeRefill = mkStorage("w0n1-spawn", "W0N1", 31, 21, 300);
    spawnStores = [mkStorage("w0n1-full", "W0N1", 31, 19, 0), homeStorage];
    spawnRefills = [homeRefill];
    const w2n1 = mkRoom("W2N1", fullLocal, true);
    const w0n1 = mkRoom("W0N1", homeStorage, true);
    const builder = mkBuilder("build_remote", w2n1, 300, 10);
    homeCreeps = [builder];

    const { getOpsPlans, resetEphemeralMemory } = require("../../src/ops/ambient");
    resetEphemeralMemory();
    getOpsPlans().W0N1 = { tick: 200, ops: [] } as any;
    g.Memory = { creeps: { [builder.name]: builder.memory } };
    g.Game = {
      time: 200,
      rooms: { W0N1: w0n1 },
      creeps: { [builder.name]: builder }
    };

    loopFn();
    g.Game.time = 230;
    loopFn();
    assert.deepEqual(unloadCalls, [{ tick: 230, targetId: "w0n1-storage", creepName: "build_remote" }]);

    unloadCalls = [];
    spawnStores = [];
    g.Game.time = 231;
    loopFn();
    assert.deepEqual(unloadCalls, [{ tick: 231, targetId: "w0n1-spawn", creepName: "build_remote" }]);
  });

  it("does not unload empty or immobile orphaned builders", () => {
    const localStorage = mkStorage("w2n1-storage", "W2N1", 15, 16, 800000);
    const w2n1 = mkRoom("W2N1", localStorage, true);
    const w0n1 = mkRoom("W0N1", undefined, true);
    const empty = mkBuilder("empty_builder", w2n1, 0, 10);
    const immobile = mkBuilder("immobile_builder", w2n1, 200, 0);
    homeCreeps = [empty, immobile];

    const { getOpsPlans, resetEphemeralMemory } = require("../../src/ops/ambient");
    resetEphemeralMemory();
    getOpsPlans().W0N1 = { tick: 300, ops: [] } as any;
    g.Memory = {
      creeps: { [empty.name]: empty.memory, [immobile.name]: immobile.memory }
    };
    g.Game = {
      time: 300,
      rooms: { W0N1: w0n1 },
      creeps: { [empty.name]: empty, [immobile.name]: immobile }
    };

    loopFn();
    g.Game.time = 340;
    loopFn();
    assert.deepEqual(unloadCalls, []);
  });

  it("runUnload transfers when adjacent with space, moves when far, and skips when empty or full", () => {
    const runUnload = (opsMod as any).runUnload;
    assert.isFunction(runUnload);

    let transferred = 0;
    let moved = 0;
    const mkCreep = (x: number, y: number, energy: number) => ({
      room: { name: "W2N1" },
      pos: { x, y, roomName: "W2N1" },
      store: { energy, getFreeCapacity: () => 500 - energy },
      getActiveBodyparts: () => 10,
      moveTo: () => {
        moved++;
        return 0;
      },
      transfer: () => {
        transferred++;
        return 0;
      }
    });
    const open = mkStorage("st", "W2N1", 15, 16, 500);
    const full = mkStorage("st-full", "W2N1", 15, 16, 0);

    assert.equal(runUnload(open, mkCreep(15, 17, 475)), 475);
    assert.equal(transferred, 1);
    assert.equal(moved, 0);

    assert.equal(runUnload(open, mkCreep(20, 20, 475)), 0);
    assert.equal(moved, 1);

    assert.equal(runUnload(full, mkCreep(15, 17, 475)), 0);
    assert.equal(transferred, 1);

    assert.equal(runUnload(open, mkCreep(15, 17, 0)), 0);
    assert.equal(transferred, 1);
  });
});
