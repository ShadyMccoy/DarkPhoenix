/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import "../../src/ops/ambient";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, rangeTo, runUntil } from "../sim/opsWorld";
import { buildNodeGraph } from "../../src/ops/nodes";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const CTRL = { x: 25, y: 10 };
const ON_SPAWN = { name: "OnSpawn", x: 25, y: 20 };
const OFF_SPAWN = { name: "OffSpawn", x: 25, y: 35 };
const SOURCE = { x: 25, y: 38 };

const born = (sim: any) => objects(sim).filter(o => o.type === "creep");
const spawnOf = (creep: { name: string }): string => creep.name.split("_").pop()!;

function twoSpawnWorld(
  botFile: string,
  level: number,
  order: (typeof ON_SPAWN)[],
  exts = 0,
  extra: object[] = []
) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", ...CTRL, owned: true, level, progress: 0 },
    { type: "source", ...SOURCE },
    ...order.map(s => ({ type: "spawn", ...s, energy: 300 })),
    ...extensions(exts, { level, energy: 50 }),
    ...extra
  ]);
  return sim;
}

describe("ops inactive spawns and structures", function () {
  this.timeout(120000);
  const bot = opsBot("ops-inactive-spawn");

  it("ignores an inactive excess spawn listed first and nearer the source", () => {
    const sim = twoSpawnWorld(bot.file, 4, [OFF_SPAWN, ON_SPAWN]);
    assert.isTrue(
      runUntil(sim, 30, () => born(sim).length > 0),
      "spawn loop wedged on the inactive spawn"
    );
    assert.equal(spawnOf(born(sim)[0] as any), "OnSpawn", "creep spawned from inactive spawn");
    const hire = plan(sim, ROOM).ops.find((o: any) => o.id.startsWith("spawn:mine:"));
    assert.isAbove(hire.inputs.walk, rangeTo(OFF_SPAWN, SOURCE), "walk measured from the inactive spawn");
    assert.equal(sim.errors.length, 0);
  });

  it("ignores an inactive excess spawn nearer the source even when the active spawn is listed first", () => {
    const sim = twoSpawnWorld(bot.file, 5, [ON_SPAWN, OFF_SPAWN], 20, [{ type: "source", x: 40, y: 38 }]);
    assert.isTrue(
      runUntil(sim, 30, () => born(sim).length > 0),
      "spawn loop wedged on the inactive spawn"
    );
    for (const c of born(sim)) {
      assert.equal(spawnOf(c as any), "OnSpawn", "creep spawned from inactive spawn");
    }
    assert.equal(sim.errors.length, 0);
  });

  it("does not wire an inactive excess link at RCL5", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const srcNearOff = { x: 43, y: 45 };
    const offLink = { x: 41, y: 45 };
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 5, progress: 0 },
      { type: "link", x: 25, y: 12 },
      { type: "spawn", name: "OnSpawn", x: 25, y: 24, energy: 300 },
      { type: "storage", x: 25, y: 26, energy: 5000 },
      { type: "link", x: 27, y: 24 },
      { type: "source", ...srcNearOff },
      { type: "link", ...offLink },
      ...extensions(30, { level: 5, energy: 50 })
    ]);
    sim.tick();
    sim.tick();
    const linkOps = (plan(sim, ROOM)?.ops ?? []).filter((o: any) => o.kind === "link");
    const usesSrcLink = linkOps.some((o: any) => o.inputs.supply.at.startsWith("src:"));
    assert.isFalse(usesSrcLink, "plan wired an inactive source link");
    assert.equal(sim.errors.length, 0);
  });

  it("filters inactive spawns, extensions, and links in buildNodeGraph while tolerating mocks without isActive", () => {
    const savedGlobals: Record<string, any> = {};
    const globals: Record<string, any> = {
      Game: null,
      Memory: {},
      FIND_SOURCES: 105,
      FIND_MY_SPAWNS: 112,
      FIND_MY_STRUCTURES: 108,
      FIND_STRUCTURES: 107,
      FIND_DROPPED_RESOURCES: 106,
      FIND_MY_CONSTRUCTION_SITES: 114,
      RESOURCE_ENERGY: "energy",
      STRUCTURE_SPAWN: "spawn",
      STRUCTURE_EXTENSION: "extension",
      STRUCTURE_CONTAINER: "container",
      STRUCTURE_STORAGE: "storage",
      STRUCTURE_LINK: "link",
      STRUCTURE_TOWER: "tower",
      STRUCTURE_KEEPER_LAIR: "keeperLair",
      STRUCTURE_PORTAL: "portal",
      STRUCTURE_INVADER_CORE: "invaderCore",
      STRUCTURE_ROAD: "road",
      STRUCTURE_RAMPART: "rampart",
      TERRAIN_MASK_WALL: 1,
      CREEP_LIFE_TIME: 1500,
      CREEP_CLAIM_LIFE_TIME: 600,
      TOWER_OPTIMAL_RANGE: 5,
      TOWER_FALLOFF_RANGE: 20,
      TOWER_FALLOFF: 0.75,
      TOWER_POWER_REPAIR: 800,
      TOWER_ENERGY_COST: 10,
      ROAD_DECAY_AMOUNT: 100,
      ROAD_HITS: 5000,
      ROAD_DECAY_TIME: 1000,
      CONTAINER_DECAY: 5000,
      CONTAINER_DECAY_TIME_OWNED: 500
    };
    for (const k of Object.keys(globals)) {
      savedGlobals[k] = (global as any)[k];
      (global as any)[k] = globals[k];
    }
    try {
      const pos = (x: number, y: number, roomName = "W9N9") => ({ x, y, roomName });
      const mkStore = (energy: number, free: number) => ({
        energy,
        getFreeCapacity: () => free
      });
      const offSpawn = {
        id: "spOff",
        name: "Off",
        structureType: "spawn",
        pos: pos(25, 35),
        store: mkStore(0, 300),
        isActive: () => false
      };
      const onSpawn = {
        id: "spOn",
        name: "On",
        structureType: "spawn",
        pos: pos(25, 20),
        store: mkStore(100, 200),
        isActive: () => true
      };
      const mockSpawn = {
        id: "spMock",
        name: "Mock",
        structureType: "spawn",
        pos: pos(26, 20),
        store: mkStore(100, 200)
      };
      const offExt = {
        id: "extOff",
        structureType: "extension",
        pos: pos(25, 40),
        store: mkStore(0, 50),
        isActive: () => false
      };
      const onExt = {
        id: "extOn",
        structureType: "extension",
        pos: pos(25, 21),
        store: mkStore(0, 50),
        isActive: () => true
      };
      const mockExt = {
        id: "extMock",
        structureType: "extension",
        pos: pos(26, 21),
        store: mkStore(0, 50)
      };
      const offLink = {
        id: "lkOff",
        structureType: "link",
        pos: pos(25, 22),
        store: mkStore(0, 800),
        isActive: () => false
      };
      const onLink = {
        id: "lkOn",
        structureType: "link",
        pos: pos(27, 20),
        store: mkStore(0, 800),
        isActive: () => true
      };
      const downgradedStorage = {
        id: "stOff",
        structureType: "storage",
        pos: pos(24, 20),
        store: mkStore(5000, 995000),
        isActive: () => false
      };
      const ctrl = { id: "ctrl9", my: true, level: 3, progress: 0, progressTotal: 135000, pos: pos(25, 10) };
      const src = { id: "src9", pos: pos(25, 36), energyCapacity: 3000 };
      const myStructures = [offSpawn, onSpawn, mockSpawn, offExt, onExt, mockExt, offLink, onLink, downgradedStorage];
      const room: any = {
        name: "W9N9",
        controller: ctrl,
        energyAvailable: 200,
        energyCapacityAvailable: 700,
        find(type: number) {
          if (type === globals.FIND_MY_SPAWNS) return [offSpawn, onSpawn, mockSpawn];
          if (type === globals.FIND_MY_STRUCTURES) return myStructures;
          if (type === globals.FIND_STRUCTURES) return myStructures;
          if (type === globals.FIND_SOURCES) return [src];
          return [];
        }
      };
      const remoteRoom: any = {
        name: "W9N8",
        controller: { id: "ctrl8", my: true, level: 1, progress: 0, progressTotal: 200, pos: pos(25, 10, "W9N8") },
        find(type: number) {
          if (type === globals.FIND_MY_SPAWNS) return [{ ...offSpawn, pos: pos(25, 35, "W9N8") }];
          return [];
        }
      };
      (global as any).Game = {
        time: 10,
        rooms: { W9N9: room, W9N8: remoteRoom },
        creeps: {},
        spawns: {},
        gcl: { level: 1 },
        map: {
          describeExits: () => ({}),
          getRoomStatus: () => ({ status: "normal" }),
          getRoomTerrain: () => ({
            get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
          })
        }
      };
      const graph = buildNodeGraph(room);
      assert.deepEqual(
        graph.spawnNode!.spawns!.map(s => s.name),
        ["On", "Mock"],
        "inactive spawn stayed in spawnNode.spawns or mock without isActive was dropped"
      );
      assert.deepEqual(
        graph.spawnNode!.refills!.map((s: any) => s.id),
        ["spOn", "spMock", "extOn", "extMock"],
        "inactive spawn/extension stayed in spawnNode.refills"
      );
      assert.equal(graph.spawnNode!.link?.id, "lkOn", "inactive link attached to spawnNode");
      assert.isTrue(graph.hasStorage, "downgraded storage should remain visible for withdrawal");
      assert.equal(graph.spawnNode!.stores!.some((s: any) => s.id === "stOff"), true);
      assert.equal(graph.miningRoomOf["src:src9"], "W9N9");
      assert.isTrue(graph.occupiedPositions.has(25 * 50 + 35), "inactive spawn must stay occupied");
    } finally {
      for (const k of Object.keys(globals)) {
        (global as any)[k] = savedGlobals[k];
      }
    }
  });
});
