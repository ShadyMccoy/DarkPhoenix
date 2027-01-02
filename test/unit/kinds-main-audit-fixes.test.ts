/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as path from "path";
import { OP_TYPES } from "../../src/ops/kinds";

describe("kinds.ts and main.ts static audit fixes", () => {
  const g = global as any;

  describe("kinds.ts build.prepare job id matching", () => {
    let saved: Record<string, any>;

    beforeEach(() => {
      saved = {
        Game: g.Game,
        RESOURCE_ENERGY: g.RESOURCE_ENERGY,
        STRUCTURE_SPAWN: g.STRUCTURE_SPAWN,
        STRUCTURE_ROAD: g.STRUCTURE_ROAD,
        STRUCTURE_STORAGE: g.STRUCTURE_STORAGE
      };
      g.RESOURCE_ENERGY = "energy";
      g.STRUCTURE_SPAWN = "spawn";
      g.STRUCTURE_ROAD = "road";
      g.STRUCTURE_STORAGE = "storage";
      g.Game = { rooms: {} };
    });

    afterEach(() => {
      Object.assign(g, saved);
    });

    function mkCreep(job: string, roomName: string, cap: number, spawning = false) {
      return {
        spawning,
        room: { name: roomName },
        memory: { job },
        store: { getCapacity: () => cap }
      };
    }

    it("counts remote spawn builders with <supply.at suffix and ignores other teams", () => {
      const from = { id: "src:S1", kind: "source", room: "W2N1", x: 10, y: 10, spots: 1, owed: 0 };
      const graph: any = {
        roomName: "W1N1",
        nodes: { "src:S1": from },
        openSites: [],
        rooms: {
          W1N1: {
            creeps: [
              mkCreep("build:siteSpawn<src:S1", "W2N1", 100),
              mkCreep("build:siteSpawn<src:S1", "W2N1", 50, true),
              mkCreep("build:siteSpawn<src:S1", "W1N1", 75),
              mkCreep("build:siteSpawn<src:S2", "W2N1", 150),
              mkCreep("build:siteSpawn", "W2N1", 200)
            ]
          }
        }
      };

      (OP_TYPES.build as any).prepare(
        { graph },
        {
          site: { id: "siteSpawn", room: "W2N1", x: 25, y: 25, structureType: "spawn" },
          supply: { at: "src:S1", rate: 10 }
        }
      );

      assert.equal(from.owed, 100);
    });

    it("continues matching unsuffixed build:<siteId> for home spawn sites", () => {
      const from = { id: "src:S0", kind: "source", room: "W1N1", x: 5, y: 5, spots: 1, owed: 0 };
      const graph: any = {
        roomName: "W1N1",
        nodes: { "src:S0": from },
        openSites: [],
        rooms: {
          W1N1: {
            creeps: [mkCreep("build:siteHome", "W1N1", 150), mkCreep("build:siteHome<src:S0", "W1N1", 200)]
          }
        }
      };

      (OP_TYPES.build as any).prepare(
        { graph },
        {
          site: { id: "siteHome", room: "W1N1", x: 25, y: 25, structureType: "spawn" },
          supply: { at: "src:S0", rate: 10 }
        }
      );

      assert.equal(from.owed, 150);
    });
  });

  describe("main.ts loop orphanSince cleanup and spawnless classification", () => {
    const srcDir = path.resolve(__dirname, "../../src/ops");
    const mainPath = require.resolve(path.join(srcDir, "main"));
    const nodesPath = require.resolve(path.join(srcDir, "nodes"));
    const opsPath = require.resolve(path.join(srcDir, "ops"));
    const outpostsPath = require.resolve(path.join(srcDir, "outposts"));
    const placementPath = require.resolve(path.join(srcDir, "placement"));
    const trafficPath = require.resolve(path.join(srcDir, "traffic"));
    const plannerPath = require.resolve(path.join(srcDir, "planner"));

    let savedGlobals: Record<string, any> = {};
    let savedModules: Map<string, NodeModule | undefined>;
    let loopFn: () => void;
    let builtHomes: string[];
    let haulCalls: string[];
    let pioneerCalls: string[];
    let homeGraphCreeps: any[];
    let worldNodesMap: Record<string, any>;
    let reachableHubs: Set<string>;

    beforeEach(() => {
      const keys = [
        "Game",
        "Memory",
        "Creep",
        "FIND_MY_SPAWNS",
        "FIND_MY_CREEPS",
        "FIND_MY_CONSTRUCTION_SITES",
        "RESOURCE_ENERGY",
        "STRUCTURE_SPAWN",
        "CARRY",
        "MOVE",
        "WORK",
        "LOOK_STRUCTURES",
        "LOOK_CONSTRUCTION_SITES",
        "OBSTACLE_OBJECT_TYPES"
      ];
      savedGlobals = {};
      for (const k of keys) savedGlobals[k] = g[k];

      g.FIND_MY_SPAWNS = 112;
      g.FIND_MY_CREEPS = 102;
      g.FIND_MY_CONSTRUCTION_SITES = 114;
      g.RESOURCE_ENERGY = "energy";
      g.STRUCTURE_SPAWN = "spawn";
      g.CARRY = "carry";
      g.MOVE = "move";
      g.WORK = "work";
      g.LOOK_STRUCTURES = "structure";
      g.LOOK_CONSTRUCTION_SITES = "constructionSite";
      g.OBSTACLE_OBJECT_TYPES = ["spawn"];
      g.Creep = class {
        public move() {
          return 0;
        }
        public moveTo() {
          return 0;
        }
      };

      builtHomes = [];
      haulCalls = [];
      pioneerCalls = [];
      homeGraphCreeps = [];
      worldNodesMap = {};
      reachableHubs = new Set();

      const stubPaths = [mainPath, nodesPath, opsPath, outpostsPath, placementPath, trafficPath, plannerPath];
      savedModules = new Map(stubPaths.map(p => [p, require.cache[p]]));
      delete require.cache[mainPath];

      const stub = (id: string, exports: any) => {
        require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
      };

      stub(nodesPath, {
        buildNodeGraph: (room: any) => {
          builtHomes.push(room.name);
          return {
            roomName: room.name,
            raids: {},
            spawnNode: { id: `spn:${room.name}`, room: room.name, x: 25, y: 25, spawns: [] },
            sourceNodes: [],
            openSites: [],
            nodes: {
              "src:S1": { id: "src:S1", kind: "source", room: room.name, x: 10, y: 10, spots: 1 },
              [`ctrl:${room.name}`]: { id: `ctrl:${room.name}`, kind: "controller", room: room.name, x: 30, y: 30 }
            },
            rooms: {
              [room.name]: {
                rcl: 2,
                rclProgress: 0,
                rclProgressTotal: 1000,
                energyAvailable: 300,
                energyCapacityAvailable: 300,
                creeps: homeGraphCreeps
              }
            }
          };
        },
        distTo: () => Infinity,
        hasReachableHub: (roomName: string) => reachableHubs.has(roomName),
        worldNodes: () => worldNodesMap
      });

      stub(opsPath, {
        birthDirections: () => null,
        opsBodyCost: () => 100,
        runCreepSpawning: () => ({ spawned: false }),
        runFromKeepers: () => {},
        runHauling: (_from: any, _to: any, c: any) => {
          haulCalls.push(`${g.Game.time}:${c.name}`);
        },
        runPioneer: (_src: any, _site: any, c: any) => {
          pioneerCalls.push(c.name);
        },
        runRetreat: () => {},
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

    it("prunes dead creep names from orphanSince even when absent from Memory.creeps", () => {
      const mkOrphan = (name: string) => ({
        name,
        spawning: false,
        room: { name: "W1N1" },
        pos: { x: 20, y: 20, roomName: "W1N1" },
        memory: { job: "haul:src:S1->ctrl:W1N1" },
        store: { energy: 50, getFreeCapacity: () => 0 },
        getActiveBodyparts: (part: string) => (part === "move" || part === "carry" ? 1 : 0)
      });

      const homeRoom = {
        name: "W1N1",
        controller: { my: true },
        find: (what: number) => (what === g.FIND_MY_SPAWNS ? [{ isActive: () => true, spawning: null }] : []),
        lookForAt: () => []
      };

      const creep = mkOrphan("reused");
      homeGraphCreeps = [creep];
      g.Memory = {
        creeps: {},
        opsPlans: { W1N1: { tick: 100, ops: [], colony: undefined, voyage: "" } }
      };
      g.Game = {
        time: 100,
        rooms: { W1N1: homeRoom },
        creeps: { reused: creep },
        cpu: { getUsed: () => 0 }
      };

      loopFn();
      assert.deepEqual(haulCalls, []);

      g.Game.time = 101;
      g.Game.creeps = {};
      homeGraphCreeps = [];
      loopFn();

      const fresh = mkOrphan("reused");
      g.Game.time = 135;
      g.Game.creeps = { reused: fresh };
      homeGraphCreeps = [fresh];
      loopFn();
      assert.deepEqual(haulCalls, [], "reused creep name must get a fresh ORPHAN_GRACE window after death");

      g.Game.time = 165;
      loopFn();
      assert.deepEqual(haulCalls, ["165:reused"]);
    });

    it("classifies a room with only inactive spawns as spawnless and keeps mock spawns without isActive as home", () => {
      const pioneer = {
        name: "pio1",
        spawning: false,
        memory: {},
        getActiveBodyparts: (part: string) => (part === "work" ? 1 : 0)
      };
      worldNodesMap = {
        "src:W2": { id: "src:W2", kind: "source", room: "W2N1", x: 12, y: 12, spots: 2 }
      };

      const mkRoom = (name: string, spawns: any[], creeps: any[] = []) => ({
        name,
        controller: { my: true },
        find: (what: number) => {
          if (what === g.FIND_MY_SPAWNS) return spawns;
          if (what === g.FIND_MY_CREEPS) return creeps;
          return [];
        },
        lookForAt: () => [],
        createConstructionSite: () => 0
      });

      g.Memory = { creeps: {}, opsPlans: {} };
      g.Game = {
        time: 200,
        rooms: {
          W1N1: mkRoom("W1N1", [{ isActive: () => true, spawning: null }]),
          W2N1: mkRoom("W2N1", [{ isActive: () => false, spawning: null }], [pioneer]),
          W3N1: mkRoom("W3N1", [{ spawning: null }])
        },
        creeps: {},
        cpu: { getUsed: () => 0 }
      };

      loopFn();

      assert.deepEqual(builtHomes, ["W1N1", "W3N1"]);
      assert.deepEqual(pioneerCalls, ["pio1"]);
    });

    it("forgets the records of a room it lost or left, and keeps those of a room that only lost its spawn", () => {
      const mkRoom = (name: string, my: boolean, spawns: any[]) => ({
        name,
        controller: { my },
        find: (what: number) => (what === g.FIND_MY_SPAWNS ? spawns : []),
        lookForAt: () => [],
        createConstructionSite: () => 0
      });
      const records = (of: (room: string) => any) =>
        Object.fromEntries(["W1N1", "W2N1", "W3N1", "W4N1"].map(r => [r, of(r)]));

      reachableHubs.add("W2N1");
      const ambient = require("../../src/ops/ambient");
      ambient.resetEphemeralMemory();
      Object.assign(ambient.getOpsPlans(), records(() => ({ tick: 300, ops: [], colony: undefined, voyage: "" })));
      Object.assign(
        ambient.getOpsLedgers(),
        records(() => ({ start: 299, ticks: 1, progress0: 0, rcl0: 2, plannedCp: 0, rows: {} }))
      );
      Object.assign(ambient.getOpsVariance(), records(() => []));
      g.Memory = {
        creeps: {},
        opsSpawn: records(() => ({ tick: 299 })),
        opsRooms: { W3N1: { seen: 300 }, W4N1: { seen: 200 } }
      };
      g.Game = {
        time: 300,
        rooms: {
          W1N1: mkRoom("W1N1", true, [{ isActive: () => true, spawning: null }]),
          W2N1: mkRoom("W2N1", true, []),
          W3N1: mkRoom("W3N1", false, [])
        },
        creeps: {},
        cpu: { getUsed: () => 0 }
      };

      loopFn();

      assert.sameMembers(Object.keys(ambient.getOpsPlans()), ["W1N1", "W2N1"], "opsPlans");
      assert.sameMembers(Object.keys(ambient.getOpsLedgers()), ["W1N1", "W2N1"], "opsLedger");
      assert.sameMembers(Object.keys(ambient.getOpsVariance()), ["W1N1", "W2N1"], "opsVariance");
      assert.notInclude(Object.keys(g.Memory.opsSpawn), "W3N1", "opsSpawn");
      assert.notInclude(Object.keys(g.Memory.opsSpawn), "W4N1", "opsSpawn");
      assert.sameMembers(Object.keys(g.Memory.opsRooms), ["W3N1", "W4N1"], "what was seen there is still true");
    });
  });
});
