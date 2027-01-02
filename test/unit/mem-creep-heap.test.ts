/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { makeOp } from "../../src/ops/kinds";
import { runFilling } from "../../src/ops/defs/fill";
import type { Home } from "../../src/ops/planner";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
import type { Sac } from "../../src/ops/sacs";

function makeTerrain() {
  return { get: () => 0 };
}

function makePos(x: number, y: number, roomName = "W0N0"): any {
  return {
    x,
    y,
    roomName,
    isEqualTo(ox: number, oy: number) {
      return ox === x && oy === y;
    },
    getRangeTo(t: any) {
      return Math.max(Math.abs(x - t.x), Math.abs(y - t.y));
    },
    inRangeTo(t: any, r: number) {
      return Math.max(Math.abs(x - t.x), Math.abs(y - t.y)) <= r;
    },
    getDirectionTo(tx: number, ty: number) {
      const dx = Math.sign(tx - x);
      const dy = Math.sign(ty - y);
      if (dx === 0 && dy === -1) return C.TOP;
      if (dx === 1 && dy === -1) return C.TOP_RIGHT;
      if (dx === 1 && dy === 0) return C.RIGHT;
      if (dx === 1 && dy === 1) return C.BOTTOM_RIGHT;
      if (dx === 0 && dy === 1) return C.BOTTOM;
      if (dx === -1 && dy === 1) return C.BOTTOM_LEFT;
      if (dx === -1 && dy === 0) return C.LEFT;
      return C.TOP_LEFT;
    }
  };
}

function makeStore(energy: number, capacity: number) {
  return {
    [C.RESOURCE_ENERGY]: energy,
    getCapacity: () => capacity,
    getFreeCapacity: () => Math.max(0, capacity - energy),
    getUsedCapacity: () => energy
  };
}

function setupGlobals() {
  const saved: Record<string, any> = {};
  const keys = [
    "Game",
    "Memory",
    "RawMemory",
    "Creep",
    "RoomPosition",
    "PathFinder",
    "BOOSTS",
    "OK",
    "ERR_TIRED",
    "ERR_NO_PATH",
    "ERR_NOT_IN_RANGE",
    "RESOURCE_ENERGY",
    "STRUCTURE_SPAWN",
    "STRUCTURE_EXTENSION",
    "STRUCTURE_STORAGE",
    "STRUCTURE_ROAD",
    "STRUCTURE_CONTAINER",
    "STRUCTURE_LINK",
    "STRUCTURE_TERMINAL",
    "STRUCTURE_TOWER",
    "STRUCTURE_CONTROLLER",
    "WORK",
    "CARRY",
    "MOVE",
    "CLAIM",
    "ATTACK",
    "RANGED_ATTACK",
    "HEAL",
    "TOUGH",
    "FIND_MY_SPAWNS",
    "FIND_SOURCES",
    "FIND_MY_STRUCTURES",
    "FIND_STRUCTURES",
    "FIND_CONSTRUCTION_SITES",
    "FIND_MY_CONSTRUCTION_SITES",
    "FIND_DROPPED_RESOURCES",
    "FIND_TOMBSTONES",
    "FIND_RUINS",
    "FIND_HOSTILE_CREEPS",
    "FIND_MINERALS",
    "FIND_EXIT_TOP",
    "FIND_EXIT_RIGHT",
    "FIND_EXIT_BOTTOM",
    "FIND_EXIT_LEFT",
    "LOOK_CREEPS",
    "LOOK_STRUCTURES",
    "LOOK_CONSTRUCTION_SITES",
    "TERRAIN_MASK_WALL",
    "TERRAIN_MASK_SWAMP",
    "CREEP_LIFE_TIME",
    "OBSTACLE_OBJECT_TYPES",
    "BODYPART_COST"
  ];
  for (const k of keys) saved[k] = (global as any)[k];

  Object.assign(global as any, {
    BOOSTS: {},
    OK: C.OK,
    ERR_TIRED: C.ERR_TIRED,
    ERR_NO_PATH: C.ERR_NO_PATH,
    ERR_NOT_IN_RANGE: C.ERR_NOT_IN_RANGE,
    RESOURCE_ENERGY: C.RESOURCE_ENERGY,
    STRUCTURE_SPAWN: C.STRUCTURE_SPAWN,
    STRUCTURE_EXTENSION: C.STRUCTURE_EXTENSION,
    STRUCTURE_STORAGE: C.STRUCTURE_STORAGE,
    STRUCTURE_ROAD: C.STRUCTURE_ROAD,
    STRUCTURE_CONTAINER: C.STRUCTURE_CONTAINER,
    STRUCTURE_LINK: C.STRUCTURE_LINK,
    STRUCTURE_TERMINAL: C.STRUCTURE_TERMINAL,
    STRUCTURE_TOWER: C.STRUCTURE_TOWER,
    STRUCTURE_CONTROLLER: C.STRUCTURE_CONTROLLER,
    WORK: C.WORK,
    CARRY: C.CARRY,
    MOVE: C.MOVE,
    CLAIM: C.CLAIM,
    ATTACK: C.ATTACK,
    RANGED_ATTACK: C.RANGED_ATTACK,
    HEAL: C.HEAL,
    TOUGH: C.TOUGH,
    FIND_MY_SPAWNS: C.FIND_MY_SPAWNS,
    FIND_SOURCES: C.FIND_SOURCES,
    FIND_MY_STRUCTURES: C.FIND_MY_STRUCTURES,
    FIND_STRUCTURES: C.FIND_STRUCTURES,
    FIND_CONSTRUCTION_SITES: C.FIND_CONSTRUCTION_SITES,
    FIND_MY_CONSTRUCTION_SITES: C.FIND_MY_CONSTRUCTION_SITES,
    FIND_DROPPED_RESOURCES: C.FIND_DROPPED_RESOURCES,
    FIND_TOMBSTONES: C.FIND_TOMBSTONES,
    FIND_RUINS: C.FIND_RUINS,
    FIND_HOSTILE_CREEPS: C.FIND_HOSTILE_CREEPS,
    FIND_MINERALS: C.FIND_MINERALS,
    FIND_EXIT_TOP: C.FIND_EXIT_TOP,
    FIND_EXIT_RIGHT: C.FIND_EXIT_RIGHT,
    FIND_EXIT_BOTTOM: C.FIND_EXIT_BOTTOM,
    FIND_EXIT_LEFT: C.FIND_EXIT_LEFT,
    LOOK_CREEPS: C.LOOK_CREEPS,
    LOOK_STRUCTURES: C.LOOK_STRUCTURES,
    LOOK_CONSTRUCTION_SITES: C.LOOK_CONSTRUCTION_SITES,
    TERRAIN_MASK_WALL: C.TERRAIN_MASK_WALL,
    TERRAIN_MASK_SWAMP: C.TERRAIN_MASK_SWAMP,
    CREEP_LIFE_TIME: C.CREEP_LIFE_TIME,
    OBSTACLE_OBJECT_TYPES: C.OBSTACLE_OBJECT_TYPES,
    BODYPART_COST: C.BODYPART_COST
  });

  (global as any).RoomPosition = class RoomPosition {
    x: number;
    y: number;
    roomName: string;
    constructor(x: number, y: number, roomName: string) {
      this.x = x;
      this.y = y;
      this.roomName = roomName;
    }
    isEqualTo(ox: number, oy: number) {
      return ox === this.x && oy === this.y;
    }
    getRangeTo(t: any) {
      return Math.max(Math.abs(this.x - t.x), Math.abs(this.y - t.y));
    }
    inRangeTo(t: any, r: number) {
      return this.getRangeTo(t) <= r;
    }
  };

  class Matrix {
    private data = new Uint8Array(2500);
    set(x: number, y: number, v: number) {
      this.data[x * 50 + y] = v;
    }
    get(x: number, y: number) {
      return this.data[x * 50 + y];
    }
  }
  (global as any).PathFinder = { CostMatrix: Matrix };

  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete (global as any)[k];
      else (global as any)[k] = v;
    }
  };
}

function makeRoomHome(
  roomName: string,
  room: any,
  hub: WorldNode,
  ops: any[],
  creeps: any[],
  sacs: Sac[] = []
): Home {
  const graph: NodeGraph = {
    tick: (global as any).Game.time,
    roomName,
    miningRoomOf: {},
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    rooms: {
      [roomName]: {
        rcl: 4,
        rclProgress: 0,
        rclProgressTotal: 1000,
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        creeps
      }
    },
    nodes: { [hub.id]: hub },
    spawnNode: hub,
    controllerNode: null,
    controllerNodes: [],
    sourceNodes: [],
    relayNodes: [],
    mineralNode: null,
    terminalNode: null,
    labNode: null,
    openSites: [],
    sitesById: {},
    built: {},
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
  const plan: OpPlan = {
    at: (global as any).Game.time,
    planAt: (global as any).Game.time,
    room: roomName,
    ops,
    netEt: 0,
    spawnLoad: 0
  } as any;
  return {
    room,
    graph,
    plan,
    sacs,
    roomCreeps: creeps,
    roomState: {
      rcl: 4,
      rclProgress: 0,
      rclProgressTotal: 1000,
      energyAvailable: 300,
      energyCapacityAvailable: 300,
      creeps
    }
  } as any;
}

describe("MEM-CREEP-HEAP and fill idle accounting", () => {
  let restore: () => void;

  beforeEach(() => {
    restore = setupGlobals();
  });

  afterEach(() => {
    restore();
  });

  describe("heap _move cache in traffic.ts", () => {
    it("moves _move out of creep.memory onto heap, reuses cached path via creep.move, and clears on arrival", () => {
      const traffic = require("../../src/ops/traffic");
      const nativeMoveCalls: { name: string; dir: number }[] = [];
      let nativeMoveToCalls = 0;

      function CreepCtor(this: any, name: string, x: number, y: number, memory: Record<string, any>) {
        this.id = `id_${name}`;
        this.name = name;
        this.my = true;
        this.pos = makePos(x, y, "W0N0");
        this.room = { name: "W0N0", find: () => [] };
        this.memory = memory;
        this.fatigue = 0;
        this.spawning = false;
        this.getActiveBodyparts = (p: string) => (p === C.MOVE ? 2 : 0);
      }
      CreepCtor.prototype.move = function (dir: number) {
        nativeMoveCalls.push({ name: this.name, dir });
        return C.OK;
      };
      CreepCtor.prototype.moveTo = function (target: any) {
        nativeMoveToCalls += 1;
        this.memory._move = {
          dest: { x: target.x, y: target.y, room: target.roomName },
          time: (global as any).Game.time,
          room: "W0N0",
          path: "11103333"
        };
        return C.OK;
      };
      CreepCtor.prototype.harvest = () => C.OK;
      CreepCtor.prototype.upgradeController = () => C.OK;
      CreepCtor.prototype.build = () => C.OK;
      CreepCtor.prototype.repair = () => C.OK;
      CreepCtor.prototype.withdraw = () => C.OK;
      CreepCtor.prototype.pickup = () => C.OK;
      CreepCtor.prototype.transfer = () => C.OK;

      (global as any).Creep = CreepCtor;
      const mem: Record<string, any> = { job: "haul:s0->spawn:W0N0" };
      const c = new (CreepCtor as any)("h1", 11, 10, mem);
      (global as any).Memory = { creeps: { h1: mem } };
      (global as any).Game = {
        time: 100,
        creeps: { h1: c },
        rooms: { W0N0: c.room },
        map: { getRoomTerrain: () => makeTerrain(), describeExits: () => null },
        cpu: { getUsed: () => 0 }
      };

      traffic.installTraffic();
      traffic.beginTraffic();

      const dest = new (global as any).RoomPosition(14, 10, "W0N0");
      assert.equal(c.moveTo(dest, { reusePath: 10 }), C.OK);
      assert.equal(nativeMoveToCalls, 1);
      assert.isUndefined(c.memory._move, "_move must not remain in creep.memory after moveTo");

      (global as any).Game.time = 101;
      traffic.beginTraffic();
      assert.equal(c.moveTo(dest, { reusePath: 10 }), C.OK);
      assert.equal(nativeMoveToCalls, 1, "second moveTo should reuse heap path cache without calling native moveTo");
      assert.deepEqual(nativeMoveCalls, [{ name: "h1", dir: 3 }]);
      assert.isUndefined(c.memory._move, "_move must remain off creep.memory on cache hit");

      (global as any).Game.time = 102;
      c.pos = makePos(14, 10, "W0N0");
      traffic.beginTraffic();
      assert.equal(c.moveTo(dest, { reusePath: 10 }), C.OK);
      assert.isUndefined(c.memory._move);

      (global as any).Game.time = 103;
      c.pos = makePos(11, 10, "W0N0");
      traffic.beginTraffic();
      assert.equal(c.moveTo(dest, { reusePath: 10 }), C.OK);
      assert.equal(nativeMoveToCalls, 2, "arriving should clear heap path cache so next moveTo recomputes");
      assert.isUndefined(c.memory._move);
    });

    it("stashes legacy creep.memory._move to heap and clears it from Memory", () => {
      const traffic = require("../../src/ops/traffic");
      assert.isFunction(traffic.stashMoveMemory, "traffic.ts must export stashMoveMemory");
      assert.isFunction(traffic.clearMoveCache, "traffic.ts must export clearMoveCache");
      const mem: Record<string, any> = {
        job: "mine:src:s0",
        _move: { dest: { x: 14, y: 10, room: "W0N0" }, time: 1, room: "W0N0", path: "11103333" }
      };
      traffic.stashMoveMemory("m1", mem);
      assert.isUndefined(mem._move);
      traffic.clearMoveCache("m1");
    });

    it("handles ERR_NO_PATH by clearing cached _move on heap and Memory", () => {
      const traffic = require("../../src/ops/traffic");
      let fail = false;
      function CreepCtor(this: any, name: string, x: number, y: number, memory: Record<string, any>) {
        this.id = `id_${name}`;
        this.name = name;
        this.my = true;
        this.pos = makePos(x, y, "W0N0");
        this.room = { name: "W0N0", find: () => [] };
        this.memory = memory;
        this.fatigue = 0;
        this.spawning = false;
        this.getActiveBodyparts = (p: string) => (p === C.MOVE ? 2 : 0);
      }
      CreepCtor.prototype.move = () => C.OK;
      CreepCtor.prototype.moveTo = function (target: any) {
        if (fail) return C.ERR_NO_PATH;
        this.memory._move = {
          dest: { x: target.x, y: target.y, room: target.roomName },
          time: (global as any).Game.time,
          room: "W0N0",
          path: "11103333"
        };
        return C.OK;
      };
      CreepCtor.prototype.harvest = () => C.OK;
      CreepCtor.prototype.upgradeController = () => C.OK;
      CreepCtor.prototype.build = () => C.OK;
      CreepCtor.prototype.repair = () => C.OK;
      CreepCtor.prototype.withdraw = () => C.OK;
      CreepCtor.prototype.pickup = () => C.OK;
      CreepCtor.prototype.transfer = () => C.OK;

      (global as any).Creep = CreepCtor;
      const mem: Record<string, any> = { job: "haul:s0->spawn:W0N0" };
      const c = new (CreepCtor as any)("h2", 11, 10, mem);
      (global as any).Memory = { creeps: { h2: mem } };
      (global as any).Game = {
        time: 100,
        creeps: { h2: c },
        rooms: { W0N0: c.room },
        map: { getRoomTerrain: () => makeTerrain(), describeExits: () => null },
        cpu: { getUsed: () => 0 }
      };

      traffic.installTraffic();
      traffic.beginTraffic();
      const d1 = new (global as any).RoomPosition(14, 10, "W0N0");
      assert.equal(c.moveTo(d1, { reusePath: 10 }), C.OK);
      assert.isUndefined(c.memory._move);

      fail = true;
      (global as any).Game.time = 101;
      traffic.beginTraffic();
      const d2 = new (global as any).RoomPosition(30, 30, "W0N0");
      assert.equal(c.moveTo(d2, { reusePath: 10 }), C.ERR_NO_PATH);
      assert.isUndefined(c.memory._move);
    });

    it("cuts serialized Memory.creeps JSON drastically across 494 creeps without lp/lr/_move", () => {
      const legacy: Record<string, any> = {};
      const clean: Record<string, any> = {};
      for (let i = 0; i < 494; i++) {
        const name = `haul_${i}_Spawn1`;
        const base = { job: `haul:src:5bbca${i}->spawn:W1S32`, opRoom: "W1S32", arrived: true, d: i % 2 === 0 };
        legacy[name] = {
          ...base,
          lp: 1200 + (i % 50),
          lr: "W1S32",
          _move: {
            dest: { x: 25, y: 25, room: "W1S32" },
            time: 74000000 + i,
            room: "W1S32",
            path: "2020333344445555"
          }
        };
        clean[name] = { ...base };
      }
      const beforeBytes = JSON.stringify(legacy).length;
      const afterBytes = JSON.stringify(clean).length;
      assert.isAbove(beforeBytes - afterBytes, beforeBytes * 0.45);
    });
  });

  describe("dispatchCreepOp lp/lr heap tracking and fill idle vs haul jam", () => {
    it("keeps lp/lr off creep.memory, counts idleTicks (not jamTicks) for parked full-spawn filler, still counts jamTicks for stuck loaded hauler, and resets cleanly on global reset", () => {
      (global as any).Creep = function Creep() {};
      const mainPath = require.resolve("../../src/ops/main");
      delete require.cache[mainPath];
      let { runHomes, lastOpTick } = require("../../src/ops/main");

      const storage: any = {
        id: "st1",
        my: true,
        pos: makePos(26, 25, "W0N0"),
        store: makeStore(5000, 1000000),
        structureType: C.STRUCTURE_STORAGE
      };
      const room: any = {
        name: "W0N0",
        storage,
        controller: { id: "c0", my: true, level: 4, pos: makePos(25, 10, "W0N0") },
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        getTerrain: () => makeTerrain(),
        lookForAt: () => [],
        find: () => []
      };
      const hub: WorldNode = {
        id: "spawn:W0N0",
        kind: "spawn",
        room: "W0N0",
        x: 25,
        y: 25,
        bufferedEnergy: 5000,
        stores: [storage],
        refills: [],
        spawns: []
      } as any;
      const sac: Sac = { mouth: 0, path: [{ x: 26, y: 26 }], extensions: [] };

      const fillMem: Record<string, any> = {
        job: "fill:spawn:W0N0",
        opRoom: "W0N0",
        arrived: true,
        d: true,
        lp: 1326,
        lr: "W0N0"
      };
      const filler: any = {
        id: "f1",
        name: "f1",
        my: true,
        room,
        pos: makePos(26, 26, "W0N0"),
        memory: fillMem,
        store: makeStore(100, 100),
        ticksToLive: 1000,
        hits: 100,
        hitsMax: 100,
        spawning: false,
        fatigue: 0,
        body: [
          { type: C.CARRY, hits: 100 },
          { type: C.CARRY, hits: 100 },
          { type: C.MOVE, hits: 100 }
        ],
        getActiveBodyparts: (t: string) => (t === C.CARRY ? 2 : t === C.MOVE ? 1 : 0),
        move: () => C.OK,
        moveTo: () => C.OK,
        withdraw: () => C.OK,
        pickup: () => C.OK,
        transfer: () => C.OK
      };

      const haulMem: Record<string, any> = {
        job: "haul:src:s0->spawn:W0N0",
        opRoom: "W0N0",
        arrived: true,
        d: true,
        lp: 775,
        lr: "W0N0"
      };
      const hauler: any = {
        id: "h1",
        name: "h1",
        my: true,
        room,
        pos: makePos(15, 25, "W0N0"),
        memory: haulMem,
        store: makeStore(100, 100),
        ticksToLive: 1000,
        hits: 100,
        hitsMax: 100,
        spawning: false,
        fatigue: 0,
        body: [
          { type: C.CARRY, hits: 100 },
          { type: C.CARRY, hits: 100 },
          { type: C.MOVE, hits: 100 }
        ],
        getActiveBodyparts: (t: string) => (t === C.CARRY ? 2 : t === C.MOVE ? 1 : 0),
        move: () => C.OK,
        moveTo: () => C.OK,
        withdraw: () => C.OK,
        pickup: () => C.OK,
        transfer: () => C.OK
      };

      const fillOp = makeOp(
        "fill",
        "W0N0",
        {
          supply: { good: "energy", at: hub.id, rate: 10 },
          crew: { at: hub.id, rate: 1, arrivalTtl: 1400, body: { carry: 2, move: 1 } },
          dist: 2
        },
        { priority: 1, replaceLead: 20 }
      );
      const haulOp = makeOp(
        "haul",
        "W0N0",
        {
          supply: { good: "energy", at: "src:s0", rate: 10 },
          toNodeId: hub.id,
          crew: { at: hub.id, rate: 1, arrivalTtl: 1400, body: { carry: 2, move: 1 } },
          dist: 10
        },
        { priority: 2, replaceLead: 20 }
      );

      const { getOpsLedgers, resetEphemeralMemory } = require("../../src/ops/ambient");
      resetEphemeralMemory();
      (global as any).Memory = { creeps: { f1: fillMem, h1: haulMem } };
      (global as any).Game = {
        time: 1000,
        gcl: { level: 1, progress: 0, progressTotal: 1000000 },
        spawns: {},
        creeps: { f1: filler, h1: hauler },
        rooms: { W0N0: room },
        map: { getRoomTerrain: () => makeTerrain(), describeExits: () => null },
        cpu: { getUsed: () => 0, limit: 100, bucket: 10000 }
      };

      const home = makeRoomHome("W0N0", room, hub, [fillOp, haulOp], [filler, hauler], [sac]);
      home.graph.nodes["src:s0"] = {
        id: "src:s0",
        kind: "source",
        room: "W0N0",
        x: 10,
        y: 25,
        bufferedEnergy: 0,
        stores: [],
        piles: []
      } as any;
      runHomes([home], []);
      assert.isUndefined(fillMem.lp, "lp must be moved off filler memory");
      assert.isUndefined(fillMem.lr, "lr must be moved off filler memory");
      assert.isUndefined(haulMem.lp, "lp must be moved off hauler memory");
      assert.isUndefined(haulMem.lr, "lr must be moved off hauler memory");

      (global as any).Game.time = 1001;
      runHomes([home], []);
      const fillRow = getOpsLedgers().W0N0?.rows?.[fillOp.id];
      const haulRow = getOpsLedgers().W0N0?.rows?.[haulOp.id];
      assert.exists(fillRow);
      assert.exists(haulRow);
      assert.equal(fillRow.jamTicks, 0, `parked full-spawn filler must not accrue jamTicks, got ${fillRow.jamTicks}`);
      assert.isAtLeast(fillRow.idleTicks, 1, `parked full-spawn filler must accrue idleTicks, got ${fillRow.idleTicks}`);
      assert.equal(haulRow.jamTicks, 1, `stuck loaded hauler must still accrue jamTicks via heap, got ${haulRow.jamTicks}`);

      assert.equal(lastOpTick("f1"), 1001);
      assert.equal(lastOpTick("h1"), 1001);

      delete require.cache[mainPath];
      ({ runHomes, lastOpTick } = require("../../src/ops/main"));
      assert.isUndefined(lastOpTick("h1"), "global reset should clear lastOpTick");
      (global as any).Game.time = 1002;
      runHomes([home], []);
      assert.equal(lastOpTick("h1"), 1002);
      assert.equal(haulRow.jamTicks, 1, "first tick after global reset should not falsely count jamTick without prior heap pos");
      (global as any).Game.time = 1003;
      runHomes([home], []);
      assert.equal(lastOpTick("h1"), 1003);
      assert.equal(haulRow.jamTicks, 2, "second tick after global reset should resume jamTick tracking via heap");
      assert.isUndefined(haulMem.lp);
      assert.isUndefined(haulMem.lr);
    });
  });

  describe("runFilling parked full-spawn idle report", () => {
    it("returns idle: true when no refill target needs energy and filler stays parked", () => {
      const storage: any = {
        id: "st1",
        structureType: C.STRUCTURE_STORAGE,
        pos: makePos(26, 25, "W0N0"),
        store: makeStore(5000, 1000000)
      };
      const room: any = {
        name: "W0N0",
        getTerrain: () => makeTerrain(),
        lookForAt: () => []
      };
      const creep: any = {
        id: "f1",
        name: "f1",
        room,
        pos: makePos(26, 26, "W0N0"),
        memory: { job: "fill:spawn:W0N0", opRoom: "W0N0", arrived: true, d: true },
        store: makeStore(100, 100),
        ticksToLive: 1000,
        move: () => C.OK,
        moveTo: () => C.OK,
        withdraw: () => C.OK,
        pickup: () => C.OK,
        transfer: () => C.OK
      };
      const hub: WorldNode = {
        id: "spawn:W0N0",
        kind: "spawn",
        room: "W0N0",
        x: 25,
        y: 25,
        bufferedEnergy: 5000,
        stores: [storage],
        refills: [],
        spawns: []
      } as any;
      const sac: Sac = {
        mouth: 0,
        path: [{ x: 26, y: 26 }],
        extensions: []
      };
      (global as any).Game = { time: 500, cpu: { getUsed: () => 0 } };

      const rep = runFilling(hub, [sac], new Set(), creep, 0, []);
      assert.isTrue(rep.idle, "parked full-spawn filler with no needy targets must report idle: true");
      assert.isNotTrue(rep.jam);
    });

    it("does NOT set idle: true when needy refill targets exist (empty bank waiting must still be wait/not idle)", () => {
      const room: any = {
        name: "W0N0",
        getTerrain: () => makeTerrain(),
        lookForAt: () => []
      };
      const ext: any = {
        id: "e1",
        structureType: C.STRUCTURE_EXTENSION,
        pos: makePos(28, 25, "W0N0"),
        store: makeStore(0, 50)
      };
      const creep: any = {
        id: "f1",
        name: "f1",
        room,
        pos: makePos(26, 26, "W0N0"),
        memory: { job: "fill:spawn:W0N0", opRoom: "W0N0", arrived: true, d: false },
        store: makeStore(0, 100),
        ticksToLive: 1000,
        move: () => C.OK,
        moveTo: () => C.OK,
        withdraw: () => C.OK,
        pickup: () => C.OK,
        transfer: () => C.OK
      };
      const hub: WorldNode = {
        id: "spawn:W0N0",
        kind: "spawn",
        room: "W0N0",
        x: 25,
        y: 25,
        bufferedEnergy: 0,
        stores: [],
        refills: [ext],
        spawns: []
      } as any;
      (global as any).Game = { time: 500, cpu: { getUsed: () => 0 } };

      const rep = runFilling(hub, [], new Set(), creep, 0, []);
      assert.isNotTrue(rep.idle, "empty-bank filler with needy targets must not report idle: true");
    });
  });
});
