/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { limitKey, limitRooms } from "../../src/ops/paths";

const constants = require("@screeps/common/lib/constants");

const TILE: Record<string, number> = { ".": 0, "#": 1, "~": 2 };
const NAMES = ["W7S25", "W7S26", "W8S25", "W8S26"];

interface Fixture {
  terrain: string[];
  objects: any[];
}

function loadFixture(name: string): Fixture {
  return require(`../fixtures/real-rooms/shard0-${name}.json`);
}

function mkRoomFromFixture(
  name: string,
  opts: {
    owned?: boolean;
    owner?: string;
    spawn?: { x: number; y: number; name: string };
    omitMineral?: boolean;
  } = {}
): any {
  const { terrain, objects } = loadFixture(name);
  const of = (type: string) => objects.filter((o: any) => o.type === type);
  const pos = (x: number, y: number) => ({
    x,
    y,
    roomName: name,
    inRangeTo: (ox: number, oy: number, r: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy)) <= r,
    getRangeTo: (ox: number, oy: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy))
  });
  const mkStore = (energy: number, free: number) => ({
    energy,
    energyCapacity: energy + free,
    [constants.RESOURCE_ENERGY]: energy,
    getUsedCapacity: (r?: string) => (r === undefined || r === "energy" ? energy : 0),
    getFreeCapacity: () => free
  });
  const [ctrlRaw] = of("controller");
  const ctrlObj = ctrlRaw
    ? {
        id: `ctrl_${name}`,
        my: opts.owned ?? false,
        owner: opts.owner ? { username: opts.owner } : opts.owned ? { username: "me" } : undefined,
        level: opts.owned ? 8 : 0,
        progress: 0,
        progressTotal: 1000,
        ticksToDowngrade: 20000,
        pos: pos(ctrlRaw.x, ctrlRaw.y)
      }
    : undefined;
  const spawnObj = opts.spawn
    ? {
        id: `sp_${opts.spawn.name}`,
        name: opts.spawn.name,
        owner: { username: "me" },
        structureType: "spawn",
        pos: pos(opts.spawn.x, opts.spawn.y),
        store: mkStore(300, 0),
        isActive: () => true,
        spawnCreep: () => -6,
        spawning: null
      }
    : undefined;
  const srcObjs = of("source").map((s: any, i: number) => ({
    id: `${name}_${i}`,
    pos: pos(s.x, s.y),
    energy: 3000,
    energyCapacity: 3000
  }));
  const minObjs = opts.omitMineral
    ? []
    : of("mineral").map((m: any, i: number) => ({
        id: `min_${name}_${i}`,
        pos: pos(m.x, m.y),
        mineralType: m.attributes.mineralType,
        density: m.attributes.density ?? 3,
        mineralAmount: constants.MINERAL_DENSITY[m.attributes.density ?? 3]
      }));
  const lairObjs = of("keeperLair").map((l: any) => ({
    structureType: constants.STRUCTURE_KEEPER_LAIR,
    pos: pos(l.x, l.y)
  }));
  const allStructures = [...(spawnObj ? [spawnObj] : []), ...lairObjs];
  const findMap: Record<number, any[]> = {
    [constants.FIND_SOURCES]: srcObjs,
    [constants.FIND_MY_SPAWNS]: spawnObj ? [spawnObj] : [],
    [constants.FIND_MY_STRUCTURES]: spawnObj ? [spawnObj] : [],
    [constants.FIND_STRUCTURES]: allStructures,
    [constants.FIND_DROPPED_RESOURCES]: [],
    [constants.FIND_MY_CONSTRUCTION_SITES]: [],
    [constants.FIND_HOSTILE_CREEPS]: [],
    [constants.FIND_MINERALS]: minObjs,
    [constants.FIND_MY_CREEPS]: [],
    [constants.FIND_TOMBSTONES]: []
  };
  return {
    name,
    controller: ctrlObj,
    energyAvailable: 300,
    energyCapacityAvailable: 300,
    storage: undefined,
    terminal: undefined,
    terrain,
    find: (type: number) => findMap[type] ?? [],
    lookForAt: () => [],
    getEventLog: () => [],
    createConstructionSite: () => 0
  };
}

function makeTerrain(names: string[]) {
  const grids: Record<string, number[]> = {};
  for (const name of names) {
    const { terrain } = loadFixture(name);
    const flat: number[] = [];
    for (const row of terrain) for (const ch of row) flat.push(TILE[ch] ?? 1);
    grids[name] = flat;
  }
  return (name: string) => ({
    get: (x: number, y: number) => {
      const g = grids[name];
      if (!g || x < 0 || y < 0 || x > 49 || y > 49) return 1;
      return g[y * 50 + x];
    }
  });
}

function seedMemoryFromRooms(rooms: Record<string, any>, time: number): any {
  const memory: any = { opsWorld: {}, opsRooms: {} };
  const terrainOf = makeTerrain(Object.keys(rooms));
  const g = global as any;
  g.Memory = memory;
  g.Game = {
    time,
    rooms,
    creeps: {},
    spawns: {},
    gcl: { level: 4, progress: 0, progressTotal: 1000 },
    shard: { name: "shard0" },
    cpu: { bucket: 10000, limit: 20, getUsed: () => 0 },
    market: { orders: {}, credits: 0, getAllOrders: () => [], getHistory: () => [] },
    map: {
      describeExits: () => ({}),
      getRoomStatus: () => ({ status: "normal" }),
      getRoomTerrain: terrainOf
    }
  };
  const { buildNodeGraph } = require("../../src/ops/nodes");
  const anchor = Object.values(rooms).find((r: any) => r.controller?.my) ?? Object.values(rooms)[0];
  buildNodeGraph(anchor);
  return memory;
}

describe("ROOM-RANK-2", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const savedKeys = [...Object.keys(constants), "Game", "Memory", "Creep"];

  before(() => {
    for (const k of savedKeys) saved[k] = g[k];
    Object.assign(g, constants);
  });

  after(() => {
    for (const k of savedKeys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  beforeEach(() => {
    limitRooms([], {});
  });

  it("lookAt records each visible room's mineral { x, y, type, density } and omits it when none exists", () => {
    const withMin = mkRoomFromFixture("W7S25", { owned: true, spawn: { x: 25, y: 25, name: "S1" } });
    const noMin = mkRoomFromFixture("W7S26", { omitMineral: true });
    const [rawMin] = loadFixture("W7S25").objects.filter((o: any) => o.type === "mineral");

    const memory = seedMemoryFromRooms({ W7S25: withMin, W7S26: noMin }, 100);

    assert.deepEqual(memory.opsRooms.W7S25.mineral, {
      x: rawMin.x,
      y: rawMin.y,
      type: rawMin.attributes.mineralType,
      density: rawMin.attributes.density ?? 3
    });
    assert.notProperty(memory.opsRooms.W7S26, "mineral");
  });

  it("tickRoomRanks ranks at most maxRooms per call, stores { alone, added, mean, at, ownerSig }, and respects budgetMs", () => {
    const rooms = Object.fromEntries(NAMES.map(n => [n, mkRoomFromFixture(n)]));
    const memory = seedMemoryFromRooms(rooms, 500);
    const { tickRoomRanks } = require("../../src/ops/roomRank");

    let used = 0;
    g.Game.cpu = { bucket: 10000, limit: 50, getUsed: () => used };

    const first = tickRoomRanks(50);
    assert.equal(first, 1);
    const rankedKeys = Object.keys(memory.roomRanks ?? {});
    assert.lengthOf(rankedKeys, 1);
    const entry = memory.roomRanks[rankedKeys[0]];
    assert.isNumber(entry.alone);
    assert.isNumber(entry.added);
    assert.isNumber(entry.mean);
    assert.closeTo(entry.mean, (entry.alone + entry.added) / 2, 1e-9);
    assert.equal(entry.at, 500);
    assert.isString(entry.ownerSig);
    assert.equal(entry.alone, entry.added);

    assert.equal(tickRoomRanks(0, 3), 0);
    assert.lengthOf(Object.keys(memory.roomRanks), 1);

    g.Game.time = 501;
    assert.equal(tickRoomRanks(50, 1), 1);
    assert.lengthOf(Object.keys(memory.roomRanks), 2);

    g.Game.cpu.getUsed = () => 0;
    g.Game.time = 502;
    const rest = tickRoomRanks(50, 5);
    assert.equal(rest, 2);
    assert.sameMembers(Object.keys(memory.roomRanks), NAMES);

    g.Game.time = 503;
    assert.equal(tickRoomRanks(50, 5), 0);
  });

  it("a ranking too dear for one tick is finished over several, with the same result", () => {
    const rooms = Object.fromEntries(NAMES.map(n => [n, mkRoomFromFixture(n)]));
    const memory = seedMemoryFromRooms(rooms, 600);
    const { tickRoomRanks } = require("../../src/ops/roomRank");
    g.Game.cpu = { bucket: 10000, limit: 50, getUsed: () => 0 };
    assert.equal(tickRoomRanks(50, 1), 1);
    const [[room, whole]] = Object.entries(memory.roomRanks) as [string, any][];

    delete memory.roomRanks;
    let used = 0;
    g.Game.cpu.getUsed = () => used++;
    let ticks = 0;
    for (let done = 0; done === 0 && ticks < 1000; ticks++) {
      g.Game.time++;
      used = 0;
      done = tickRoomRanks(3, 1);
      assert.isAtMost(used, 5, "went on after its budget was spent");
    }
    assert.isAbove(ticks, 1, "ranked a whole room in one tick, whatever the budget");
    assert.deepEqual(Object.keys(memory.roomRanks), [room]);
    assert.deepEqual({ ...memory.roomRanks[room], at: 0 }, { ...whole, at: 0 });
  });

  it("uses scouted mineral facts when ranking and preserves scores across global resets", () => {
    const rooms = {
      W7S25: mkRoomFromFixture("W7S25"),
      W7S26: mkRoomFromFixture("W7S26")
    };
    const memory = seedMemoryFromRooms(rooms, 200);
    const { tickRoomRanks } = require("../../src/ops/roomRank");
    g.Game.cpu = { bucket: 10000, limit: 50, getUsed: () => 0 };

    assert.equal(tickRoomRanks(50, 2), 2);
    const snapshot = JSON.parse(JSON.stringify(memory.roomRanks));

    const memNoMin = seedMemoryFromRooms(
      {
        W7S25: mkRoomFromFixture("W7S25", { omitMineral: true }),
        W7S26: mkRoomFromFixture("W7S26", { omitMineral: true })
      },
      200
    );
    assert.equal(tickRoomRanks(50, 2), 2);
    assert.isAbove(
      Math.max(snapshot.W7S25.alone - memNoMin.roomRanks.W7S25.alone, snapshot.W7S26.alone - memNoMin.roomRanks.W7S26.alone),
      0
    );

    const savedMemory = JSON.parse(JSON.stringify(memory));
    for (const key of Object.keys(require.cache)) {
      if (key.includes("/src/ops/roomRank") || key.includes("/src/ops/rooms") || key.includes("/src/ops/nodes")) {
        delete require.cache[key];
      }
    }
    g.Memory = savedMemory;
    g.Game = {
      time: 205,
      rooms,
      creeps: {},
      spawns: {},
      cpu: { bucket: 10000, limit: 50, getUsed: () => 0 },
      map: {
        describeExits: () => ({}),
        getRoomStatus: () => ({ status: "normal" }),
        getRoomTerrain: makeTerrain(Object.keys(rooms))
      }
    };
    const { tickRoomRanks: freshTick } = require("../../src/ops/roomRank");
    assert.equal(freshTick(50, 5), 0);
    assert.deepEqual(g.Memory.roomRanks, snapshot);
  });

  it("invalidates ownerSig and re-ranks when a neighbouring room changes hands", () => {
    const rooms = Object.fromEntries(NAMES.map(n => [n, mkRoomFromFixture(n)]));
    const memory = seedMemoryFromRooms(rooms, 100);
    const { tickRoomRanks } = require("../../src/ops/roomRank");
    g.Game.cpu = { bucket: 10000, limit: 50, getUsed: () => 0 };

    assert.equal(tickRoomRanks(50, 10), 4);
    const before = JSON.parse(JSON.stringify(memory.roomRanks));

    memory.opsWorld["ctrl:ctrl_W7S26"].owned = true;
    rooms.W7S26 = mkRoomFromFixture("W7S26", { owned: true });
    g.Game.rooms = rooms;
    g.Game.time = 101;

    assert.equal(tickRoomRanks(50, 1), 1);
    assert.notEqual(memory.roomRanks.W7S25.ownerSig, before.W7S25.ownerSig);
    assert.equal(memory.roomRanks.W7S25.at, 101);
    assert.equal(memory.roomRanks.W7S25.alone, before.W7S25.alone);
    assert.isBelow(memory.roomRanks.W7S25.added, before.W7S25.added);

    assert.equal(tickRoomRanks(50, 10), 2);
    assert.equal(memory.roomRanks.W8S25.at, 101);
    assert.equal(memory.roomRanks.W8S26.at, 101);
    assert.equal(memory.roomRanks.W7S26.at, 100);

    memory.opsWorld["ctrl:ctrl_W7S26"].owned = false;
    memory.opsWorld["ctrl:ctrl_W7S26"].taken = true;
    rooms.W7S26 = mkRoomFromFixture("W7S26", { owner: "foe" });
    g.Game.rooms = rooms;
    g.Game.time = 102;

    assert.equal(tickRoomRanks(50, 1), 1);
    assert.equal(memory.roomRanks.W7S25.at, 102);
    assert.notEqual(memory.roomRanks.W7S25.ownerSig, before.W7S25.ownerSig);
  });

  it("does not clobber live Game or limitRooms state", () => {
    const rooms = {
      W7S25: mkRoomFromFixture("W7S25"),
      W7S26: mkRoomFromFixture("W7S26")
    };
    seedMemoryFromRooms(rooms, 300);
    limitRooms(["W99N99"], { W98N98: [{ x: 10, y: 10 }] });
    const keyBefore = limitKey();
    const gameBefore = g.Game;
    const { tickRoomRanks } = require("../../src/ops/roomRank");

    assert.equal(tickRoomRanks(50, 1), 1);
    assert.strictEqual(g.Game, gameBefore);
    assert.equal(limitKey(), keyBefore);
  });

  it("a full bucket is spent down to 9000, but no tick comes near the server's cut-off", () => {
    const { spareCpu } = require("../../src/ops/roomRank");
    const cpu = (bucket: number, used: number, limit = 272) => ({ bucket, limit, tickLimit: 500, getUsed: () => used });
    assert.equal(spareCpu(cpu(8999, 0)), 0, "saving up");
    assert.equal(spareCpu(cpu(9000, 200)), 72, "only what the tick leaves over");
    assert.equal(spareCpu(cpu(9050, 200)), 122, "and what lies above 9000");
    assert.equal(spareCpu(cpu(10000, 200)), 150, "stops at 350 of 500");
    assert.equal(spareCpu(cpu(10000, 330)), 20);
    assert.equal(spareCpu(cpu(10000, 370)), 0);
    assert.equal(spareCpu(cpu(9000, 280)), 0);
  });

  it("a room Invaders reserved is ranked as free land, in sight or not; one a player reserved is not", () => {
    const reservedBy = (username: string) => {
      const room = mkRoomFromFixture("W7S26");
      room.controller.reservation = { username, ticksToEnd: 4000 };
      return room;
    };
    const ranksWith = (w7s26: any, isSeen: boolean): Record<string, any> => {
      const home = mkRoomFromFixture("W7S25", { owned: true, spawn: { x: 25, y: 25, name: "S1" } });
      const memory = seedMemoryFromRooms({ W7S25: home, W7S26: w7s26 }, 700);
      g.Game.spawns = { S1: home.find(constants.FIND_MY_SPAWNS)[0] };
      if (!isSeen) delete g.Game.rooms.W7S26;
      const { tickRoomRanks } = require("../../src/ops/roomRank");
      tickRoomRanks(50, 5);
      return memory.roomRanks;
    };
    const free = ranksWith(mkRoomFromFixture("W7S26"), true);
    assert.sameMembers(Object.keys(free), ["W7S25", "W7S26"]);
    for (const isSeen of [true, false]) {
      assert.deepEqual(ranksWith(reservedBy("Invader"), isSeen), free, `Invaders, in sight: ${isSeen}`);
      assert.sameMembers(Object.keys(ranksWith(reservedBy("foe"), isSeen)), ["W7S25"], `a player, in sight: ${isSeen}`);
    }
  });

  it("a record from before it was kept who holds a room: an invader core there tells", () => {
    const ranksBy = (core?: { x: number; y: number; hits: number }): string[] => {
      const home = mkRoomFromFixture("W7S25", { owned: true, spawn: { x: 25, y: 25, name: "S1" } });
      const memory = seedMemoryFromRooms({ W7S25: home, W7S26: mkRoomFromFixture("W7S26") }, 800);
      g.Game.spawns = { S1: home.find(constants.FIND_MY_SPAWNS)[0] };
      delete g.Game.rooms.W7S26;
      Object.assign(memory.opsWorld["ctrl:ctrl_W7S26"], { taken: true, takenUntil: 4800 });
      memory.opsRooms.W7S26.core = core;
      g.Game.time = 801;
      const { buildNodeGraph } = require("../../src/ops/nodes");
      const { tickRoomRanks } = require("../../src/ops/roomRank");
      buildNodeGraph(home);
      tickRoomRanks(50, 5);
      return Object.keys(memory.roomRanks);
    };
    assert.sameMembers(ranksBy({ x: 30, y: 30, hits: 100000 }), ["W7S25", "W7S26"]);
    assert.sameMembers(ranksBy(), ["W7S25"], "no core, so it may be a player");
  });

  it("main loop hook ranks with the CPU a tick leaves over, also when a big colony uses most of it, and only with a full bucket", () => {
    const rooms = {
      W7S25: mkRoomFromFixture("W7S25", { owned: true, spawn: { x: 25, y: 25, name: "S1" } }),
      W7S26: mkRoomFromFixture("W7S26")
    };
    const memory = seedMemoryFromRooms(rooms, 400);
    g.Game.spawns = { S1: rooms.W7S25.find(constants.FIND_MY_SPAWNS)[0] };
    g.Creep = { prototype: { move: () => 0 } };
    const { loop } = require("../../src/ops/main");

    g.Game.cpu = { bucket: 8999, limit: 100, getUsed: () => 0 };
    loop();
    assert.isUndefined(memory.roomRanks);

    g.Game.cpu = { bucket: 9500, limit: 272, getUsed: () => 272 };
    g.Game.time = 401;
    loop();
    assert.isUndefined(memory.roomRanks);

    g.Game.cpu = { bucket: 9000, limit: 272, getUsed: () => 200 };
    g.Game.time = 402;
    loop();
    assert.isDefined(memory.roomRanks);
    assert.lengthOf(Object.keys(memory.roomRanks), 1);
  });
});
