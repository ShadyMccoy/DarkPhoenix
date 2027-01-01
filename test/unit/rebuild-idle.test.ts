/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as path from "path";

describe("outposts.ts REBUILD-IDLE haulers", () => {
  const srcDir = path.resolve(__dirname, "../../src/ops");
  const outpostsPath = require.resolve(path.join(srcDir, "outposts"));
  const nodesPath = require.resolve(path.join(srcDir, "nodes"));
  const opsPath = require.resolve(path.join(srcDir, "ops"));
  const placementPath = require.resolve(path.join(srcDir, "placement"));
  const shardsPath = require.resolve(path.join(srcDir, "shards"));
  const sitesPath = require.resolve(path.join(srcDir, "sites"));

  const g = global as any;
  let savedGlobals: Record<string, any> = {};
  let savedModules: Map<string, NodeModule | undefined>;

  const globalKeys = [
    "Game",
    "RoomPosition",
    "WORK",
    "MOVE",
    "CARRY",
    "CLAIM",
    "RESOURCE_ENERGY",
    "FIND_DROPPED_RESOURCES",
    "FIND_STRUCTURES",
    "FIND_RUINS",
    "FIND_MY_CREEPS",
    "STRUCTURE_STORAGE",
    "STRUCTURE_TERMINAL",
    "STRUCTURE_CONTAINER",
    "ERR_NOT_IN_RANGE",
    "OK"
  ];

  class MockPos {
    public x: number;
    public y: number;
    public roomName: string;
    public constructor(x: number, y: number, roomName: string) {
      this.x = x;
      this.y = y;
      this.roomName = roomName;
    }
    public getRangeTo(target: any): number {
      const pos = target.pos ?? target;
      if (pos.roomName && pos.roomName !== this.roomName) return Infinity;
      return Math.max(Math.abs(this.x - pos.x), Math.abs(this.y - pos.y));
    }
  }

  const stub = (id: string, exports: any): void => {
    require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
  };

  function makeStore(energy: number, capacity: number): any {
    return {
      getUsedCapacity: (r: string) => (r === "energy" ? energy : 0),
      getFreeCapacity: (r: string) => (r === "energy" ? capacity - energy : 0)
    };
  }

  function makeCreep(opts: {
    name: string;
    parts: string[];
    room: any;
    x?: number;
    y?: number;
    energy?: number;
    capacity?: number;
    memory?: Record<string, any>;
    transferResult?: number;
    pickupResult?: number;
    withdrawResult?: number;
  }): any {
    const calls: any[] = [];
    const parts = opts.parts;
    const capacity = opts.capacity ?? parts.filter(p => p === "carry").length * 50;
    const energy = opts.energy ?? 0;
    const creep: any = {
      id: opts.name,
      name: opts.name,
      body: parts.map(type => ({ type })),
      room: opts.room,
      pos: new MockPos(opts.x ?? 25, opts.y ?? 25, opts.room.name),
      memory: opts.memory ?? {},
      store: makeStore(energy, capacity),
      calls,
      getActiveBodyparts: (type: string) => parts.filter(p => p === type).length,
      moveTo: (target: any, moveOpts?: any) => {
        calls.push({ fn: "moveTo", target, opts: moveOpts });
        return 0;
      },
      transfer: (target: any, resource: string) => {
        calls.push({ fn: "transfer", target, resource });
        return opts.transferResult ?? 0;
      },
      pickup: (target: any) => {
        calls.push({ fn: "pickup", target });
        return opts.pickupResult ?? 0;
      },
      withdraw: (target: any, resource: string) => {
        calls.push({ fn: "withdraw", target, resource });
        return opts.withdrawResult ?? 0;
      },
      drop: (resource: string) => {
        calls.push({ fn: "drop", resource });
        return 0;
      }
    };
    return creep;
  }

  function makeRoom(
    name: string,
    objects: { drops?: any[]; structures?: any[]; ruins?: any[]; creeps?: any[] } = {}
  ): any {
    return {
      name,
      find: (type: number, opts?: { filter?: (x: any) => boolean }) => {
        const filter = opts?.filter ?? (() => true);
        if (type === g.FIND_DROPPED_RESOURCES) return (objects.drops ?? []).filter(filter);
        if (type === g.FIND_STRUCTURES) return (objects.structures ?? []).filter(filter);
        if (type === g.FIND_RUINS) return (objects.ruins ?? []).filter(filter);
        if (type === g.FIND_MY_CREEPS) return (objects.creeps ?? []).filter(filter);
        return [];
      }
    };
  }

  function loadRunOutposts(opts: {
    base?: any;
    outposts?: any[];
    ops?: Partial<Record<"runClaim" | "runPioneer" | "runScout" | "runUnclaim", (...args: any[]) => any>>;
  }): () => void {
    stub(nodesPath, {
      bestLand: () => ({ id: "ctrl:land" }),
      newsOf: () => ({}),
      readBase: () => opts.base ?? null,
      lostRooms: () => [],
      readOutposts: () => opts.outposts ?? []
    });
    stub(opsPath, {
      runClaim: opts.ops?.runClaim ?? (() => {}),
      runPioneer: opts.ops?.runPioneer ?? (() => {}),
      runScout: opts.ops?.runScout ?? (() => {}),
      runUnclaim: opts.ops?.runUnclaim ?? (() => {})
    });
    stub(placementPath, { planSpawnSpot: () => null });
    stub(shardsPath, { NEWS_EVERY: 50, splitCpu: () => {}, tellNews: () => {} });
    stub(sitesPath, { markFirstSpawn: () => {} });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(outpostsPath).runOutposts;
  }

  beforeEach(() => {
    savedGlobals = {};
    for (const k of globalKeys) savedGlobals[k] = g[k];

    g.RoomPosition = MockPos;
    g.WORK = "work";
    g.MOVE = "move";
    g.CARRY = "carry";
    g.CLAIM = "claim";
    g.RESOURCE_ENERGY = "energy";
    g.FIND_DROPPED_RESOURCES = 106;
    g.FIND_STRUCTURES = 107;
    g.FIND_RUINS = 123;
    g.FIND_MY_CREEPS = 102;
    g.STRUCTURE_STORAGE = "storage";
    g.STRUCTURE_TERMINAL = "terminal";
    g.STRUCTURE_CONTAINER = "container";
    g.ERR_NOT_IN_RANGE = -9;
    g.OK = 0;

    const paths = [outpostsPath, nodesPath, opsPath, placementPath, shardsPath, sitesPath];
    savedModules = new Map(paths.map(p => [p, require.cache[p]]));
    delete require.cache[outpostsPath];
  });

  afterEach(() => {
    for (const [p, mod] of savedModules.entries()) {
      if (mod) require.cache[p] = mod;
      else delete require.cache[p];
    }
    for (const k of globalKeys) {
      if (savedGlobals[k] === undefined) delete g[k];
      else g[k] = savedGlobals[k];
    }
  });

  it("moves a hauler from an adjacent room into base.controller.room and sets opRoom", () => {
    const baseRoom = makeRoom("W1S32");
    const adjRoom = makeRoom("W2S32");
    const site = { id: "site:1", pos: new MockPos(20, 20, "W1S32") };
    const hauler = makeCreep({ name: "h1", parts: ["carry", "move"], room: adjRoom, x: 5, y: 25 });
    const base = {
      controller: { id: "ctrl:W1", kind: "controller", room: "W1S32", x: 30, y: 30, spots: 1 },
      sources: [],
      site,
      standing: false,
      rooms: 1
    };

    g.Game = { time: 1, spawns: {}, creeps: { h1: hauler }, rooms: { W1S32: baseRoom, W2S32: adjRoom } };
    loadRunOutposts({ base })();

    assert.equal(hauler.memory.opRoom, "W1S32");
    assert.equal(hauler.calls.length, 1);
    assert.equal(hauler.calls[0].fn, "moveTo");
    assert.equal(hauler.calls[0].target.roomName, "W1S32");
    assert.deepEqual(hauler.calls[0].opts, { reusePath: 5 });
  });

  it("picks up the largest dropped energy pile (tie-breaking closest) and moves on ERR_NOT_IN_RANGE", () => {
    const small = { id: "d1", resourceType: "energy", amount: 50, pos: new MockPos(26, 25, "W1S32") };
    const bigFar = { id: "d2", resourceType: "energy", amount: 200, pos: new MockPos(10, 10, "W1S32") };
    const bigNear = { id: "d3", resourceType: "energy", amount: 200, pos: new MockPos(20, 25, "W1S32") };
    const mineral = { id: "d4", resourceType: "H", amount: 900, pos: new MockPos(25, 25, "W1S32") };
    const room = makeRoom("W1S32", { drops: [small, bigFar, bigNear, mineral] });
    const hauler = makeCreep({
      name: "h1",
      parts: ["carry", "move"],
      room,
      x: 25,
      y: 25,
      energy: 0,
      pickupResult: g.ERR_NOT_IN_RANGE
    });
    const base = {
      controller: { id: "ctrl:W1", kind: "controller", room: "W1S32", x: 30, y: 30, spots: 1 },
      sources: [],
      standing: false,
      rooms: 1
    };

    g.Game = { time: 1, spawns: {}, creeps: { h1: hauler }, rooms: { W1S32: room } };
    loadRunOutposts({ base })();

    assert.equal(hauler.memory.opRoom, "W1S32");
    assert.equal(hauler.calls[0].fn, "pickup");
    assert.equal(hauler.calls[0].target.id, "d3");
    assert.equal(hauler.calls[1].fn, "moveTo");
    assert.equal(hauler.calls[1].target.id, "d3");
    assert.deepEqual(hauler.calls[1].opts, { reusePath: 5 });
  });

  it("withdraws energy from container/storage/terminal/ruin when no drops exist and never withdraws from pioneers", () => {
    const pioneer = makeCreep({
      name: "p1",
      parts: ["work", "carry", "move"],
      room: { name: "W1S32" },
      x: 25,
      y: 25,
      energy: 50
    });
    const container = {
      id: "c1",
      structureType: "container",
      pos: new MockPos(10, 10, "W1S32"),
      store: makeStore(150, 2000)
    };
    const storage = {
      id: "s1",
      structureType: "storage",
      pos: new MockPos(40, 40, "W1S32"),
      store: makeStore(600, 1000000)
    };
    const room = makeRoom("W1S32", { structures: [container, storage], creeps: [pioneer] });
    const hauler = makeCreep({
      name: "h1",
      parts: ["carry", "move"],
      room,
      x: 25,
      y: 25,
      energy: 0,
      withdrawResult: g.ERR_NOT_IN_RANGE
    });
    pioneer.room = room;
    const base = {
      controller: { id: "ctrl:W1", kind: "controller", room: "W1S32", x: 30, y: 30, spots: 1 },
      sources: [],
      standing: false,
      rooms: 1
    };

    g.Game = { time: 1, spawns: {}, creeps: { h1: hauler, p1: pioneer }, rooms: { W1S32: room } };
    loadRunOutposts({ base })();

    assert.equal(hauler.calls[0].fn, "withdraw");
    assert.equal(hauler.calls[0].target.id, "s1");
    assert.equal(hauler.calls[0].resource, "energy");
    assert.equal(hauler.calls[1].fn, "moveTo");
    assert.equal(hauler.calls[1].target.id, "s1");
    assert.deepEqual(hauler.calls[1].opts, { reusePath: 5 });
  });

  it("withdraws from ruins with energy when no drops or energy structures exist", () => {
    const ruin = {
      id: "r1",
      pos: new MockPos(12, 12, "W1S32"),
      store: makeStore(300, 1000)
    };
    const room = makeRoom("W1S32", { ruins: [ruin] });
    const hauler = makeCreep({
      name: "h1",
      parts: ["carry", "move"],
      room,
      x: 12,
      y: 13,
      energy: 0
    });
    const base = {
      controller: { id: "ctrl:W1", kind: "controller", room: "W1S32", x: 30, y: 30, spots: 1 },
      sources: [],
      standing: false,
      rooms: 1
    };

    g.Game = { time: 1, spawns: {}, creeps: { h1: hauler }, rooms: { W1S32: room } };
    loadRunOutposts({ base })();

    assert.equal(hauler.calls.length, 1);
    assert.equal(hauler.calls[0].fn, "withdraw");
    assert.equal(hauler.calls[0].target.id, "r1");
    assert.equal(hauler.calls[0].resource, "energy");
  });

  it("transfers energy to a WORK pioneer with free capacity nearest base.site", () => {
    const site = { id: "site:1", pos: new MockPos(20, 20, "W1S32") };
    const room = makeRoom("W1S32");
    const pioAtSource = makeCreep({ name: "pSrc", parts: ["work", "carry", "move"], room, x: 5, y: 5, energy: 0 });
    const pioAtSite = makeCreep({ name: "pSite", parts: ["work", "carry", "move"], room, x: 21, y: 20, energy: 20 });
    const pioFull = makeCreep({ name: "pFull", parts: ["work", "carry", "move"], room, x: 20, y: 20, energy: 50 });
    room.find = (type: number, opts?: { filter?: (x: any) => boolean }) => {
      if (type === g.FIND_MY_CREEPS) return [pioAtSource, pioAtSite, pioFull].filter(opts?.filter ?? (() => true));
      return [];
    };
    const hauler = makeCreep({
      name: "h1",
      parts: ["carry", "carry", "move"],
      room,
      x: 15,
      y: 20,
      energy: 100,
      transferResult: g.ERR_NOT_IN_RANGE
    });
    const base = {
      controller: { id: "ctrl:W1", kind: "controller", room: "W1S32", x: 30, y: 30, spots: 1 },
      sources: [],
      site,
      standing: false,
      rooms: 1
    };

    g.Game = {
      time: 1,
      spawns: {},
      creeps: { h1: hauler, pSrc: pioAtSource, pSite: pioAtSite, pFull: pioFull },
      rooms: { W1S32: room }
    };
    loadRunOutposts({ base })();

    assert.equal(hauler.memory.d, true);
    assert.equal(hauler.calls[0].fn, "transfer");
    assert.equal(hauler.calls[0].target.name, "pSite");
    assert.equal(hauler.calls[0].resource, "energy");
    assert.equal(hauler.calls[1].fn, "moveTo");
    assert.equal(hauler.calls[1].target.name, "pSite");
    assert.deepEqual(hauler.calls[1].opts, { reusePath: 5 });
  });

  it("drops near base.site when no pioneer has free capacity and moves to range 1 first", () => {
    const site = { id: "site:1", pos: new MockPos(20, 20, "W1S32") };
    const room = makeRoom("W1S32");
    const pioFull = makeCreep({ name: "pFull", parts: ["work", "carry", "move"], room, x: 20, y: 21, energy: 50 });
    room.find = (type: number, opts?: { filter?: (x: any) => boolean }) => {
      if (type === g.FIND_MY_CREEPS) return [pioFull].filter(opts?.filter ?? (() => true));
      return [];
    };
    const farHauler = makeCreep({
      name: "hFar",
      parts: ["carry", "move"],
      room,
      x: 10,
      y: 20,
      energy: 50
    });
    const nearHauler = makeCreep({
      name: "hNear",
      parts: ["carry", "move"],
      room,
      x: 21,
      y: 20,
      energy: 50
    });
    const base = {
      controller: { id: "ctrl:W1", kind: "controller", room: "W1S32", x: 30, y: 30, spots: 1 },
      sources: [],
      site,
      standing: false,
      rooms: 1
    };

    g.Game = {
      time: 1,
      spawns: {},
      creeps: { hFar: farHauler, hNear: nearHauler, pFull: pioFull },
      rooms: { W1S32: room }
    };
    loadRunOutposts({ base })();

    assert.equal(farHauler.calls.length, 1);
    assert.equal(farHauler.calls[0].fn, "moveTo");
    assert.equal(farHauler.calls[0].target.id, "site:1");
    assert.deepEqual(farHauler.calls[0].opts, { reusePath: 5 });

    assert.equal(nearHauler.calls.length, 1);
    assert.equal(nearHauler.calls[0].fn, "drop");
    assert.equal(nearHauler.calls[0].resource, "energy");
  });

  it("ignores dropped energy right at base.site when no pioneer needs energy to avoid drop/pickup loops", () => {
    const site = { id: "site:1", pos: new MockPos(20, 20, "W1S32") };
    const siteDrop = { id: "dSite", resourceType: "energy", amount: 500, pos: new MockPos(20, 21, "W1S32") };
    const sourceContainer = {
      id: "cSrc",
      structureType: "container",
      pos: new MockPos(5, 5, "W1S32"),
      store: makeStore(100, 2000)
    };
    const room = makeRoom("W1S32", { drops: [siteDrop], structures: [sourceContainer] });
    const pioFull = makeCreep({ name: "pFull", parts: ["work", "carry", "move"], room, x: 19, y: 20, energy: 50 });
    room.find = (type: number, opts?: { filter?: (x: any) => boolean }) => {
      const filter = opts?.filter ?? (() => true);
      if (type === g.FIND_DROPPED_RESOURCES) return [siteDrop].filter(filter);
      if (type === g.FIND_STRUCTURES) return [sourceContainer].filter(filter);
      if (type === g.FIND_MY_CREEPS) return [pioFull].filter(filter);
      return [];
    };
    const hauler = makeCreep({ name: "h1", parts: ["carry", "move"], room, x: 21, y: 20, energy: 0 });
    const base = {
      controller: { id: "ctrl:W1", kind: "controller", room: "W1S32", x: 30, y: 30, spots: 1 },
      sources: [],
      site,
      standing: false,
      rooms: 1
    };

    g.Game = { time: 1, spawns: {}, creeps: { h1: hauler, pFull: pioFull }, rooms: { W1S32: room } };
    loadRunOutposts({ base })();

    assert.equal(hauler.calls[0].fn, "withdraw");
    assert.equal(hauler.calls[0].target.id, "cSrc");
  });

  it("delivers partial energy when no pickup source remains and resets d when empty", () => {
    const room = makeRoom("W1S32");
    const pio = makeCreep({ name: "p1", parts: ["work", "carry", "move"], room, x: 25, y: 26, energy: 0 });
    room.find = (type: number, opts?: { filter?: (x: any) => boolean }) => {
      if (type === g.FIND_MY_CREEPS) return [pio].filter(opts?.filter ?? (() => true));
      return [];
    };
    const partial = makeCreep({
      name: "hPartial",
      parts: ["carry", "carry", "move"],
      room,
      x: 25,
      y: 25,
      energy: 40,
      memory: { d: false }
    });
    const emptyWasDelivering = makeCreep({
      name: "hEmpty",
      parts: ["carry", "move"],
      room,
      x: 25,
      y: 25,
      energy: 0,
      memory: { d: true }
    });
    const base = {
      controller: { id: "ctrl:W1", kind: "controller", room: "W1S32", x: 30, y: 30, spots: 1 },
      sources: [],
      standing: false,
      rooms: 1
    };

    g.Game = {
      time: 1,
      spawns: {},
      creeps: { hPartial: partial, hEmpty: emptyWasDelivering, p1: pio },
      rooms: { W1S32: room }
    };
    loadRunOutposts({ base })();

    assert.equal(partial.calls.length, 1);
    assert.equal(partial.calls[0].fn, "transfer");
    assert.equal(partial.calls[0].target.name, "p1");
    assert.equal(emptyWasDelivering.memory.d, false);
    assert.equal(emptyWasDelivering.calls.length, 0);
  });

  it("leaves MOVE-only scouts, CLAIM creeps (even with CARRY), and WORK pioneers out of runRebuildHauler", () => {
    const scouted: string[] = [];
    const pioneered: string[] = [];
    const room = makeRoom("W1S32", {
      drops: [{ id: "d1", resourceType: "energy", amount: 500, pos: new MockPos(20, 20, "W1S32") }]
    });
    const scout = makeCreep({ name: "s1", parts: ["move"], room });
    const claimerWithCarry = makeCreep({ name: "c1", parts: ["claim", "carry", "move"], room });
    const pioneer = makeCreep({ name: "p1", parts: ["work", "carry", "move"], room });
    const base = {
      controller: { id: "ctrl:W1", kind: "controller", room: "W1S32", x: 30, y: 30, spots: 1 },
      sources: [{ id: "src:1", kind: "source", room: "W1S32", x: 10, y: 10, spots: 1 }],
      standing: false,
      rooms: 1
    };

    g.Game = {
      time: 1,
      spawns: {},
      creeps: { s1: scout, c1: claimerWithCarry, p1: pioneer },
      rooms: { W1S32: room }
    };
    loadRunOutposts({
      base,
      outposts: [{ gate: { room: "W1S32" }, unseen: ["W2S32"], beyond: [] }],
      ops: {
        runScout: (_home: string, _unseen: string[], c: any) => scouted.push(c.name),
        runPioneer: (_src: any, _site: any, c: any) => pioneered.push(c.name)
      }
    })();

    assert.deepEqual(scouted, ["s1"]);
    assert.deepEqual(pioneered, ["p1"]);
    assert.equal(scout.calls.length, 0);
    assert.equal(claimerWithCarry.calls.length, 0);
    assert.equal(pioneer.calls.length, 0);
  });
});
