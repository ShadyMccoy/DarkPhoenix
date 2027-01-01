/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as path from "path";

describe("outposts.ts REBUILD-IDLE combat guards", () => {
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
    "ATTACK",
    "RANGED_ATTACK",
    "HEAL",
    "RESOURCE_ENERGY",
    "FIND_DROPPED_RESOURCES",
    "FIND_STRUCTURES",
    "FIND_RUINS",
    "FIND_MY_CREEPS",
    "FIND_HOSTILE_CREEPS",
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

  function makeStore(energy = 0, capacity = 0): any {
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
    hits?: number;
    hitsMax?: number;
    memory?: Record<string, any>;
  }): any {
    const calls: any[] = [];
    const parts = opts.parts;
    const hitsMax = opts.hitsMax ?? parts.length * 100;
    const hits = opts.hits ?? hitsMax;
    const carryCount = parts.filter(p => p === "carry").length;
    return {
      id: opts.name,
      name: opts.name,
      body: parts.map(type => ({ type })),
      room: opts.room,
      pos: new MockPos(opts.x ?? 25, opts.y ?? 25, opts.room.name),
      hits,
      hitsMax,
      memory: opts.memory ?? {},
      store: makeStore(0, carryCount * 50),
      calls,
      getActiveBodyparts: (type: string) => parts.filter(p => p === type).length,
      moveTo: (target: any, moveOpts?: any) => {
        calls.push({ fn: "moveTo", target, opts: moveOpts });
        return 0;
      },
      attack: (target: any) => {
        calls.push({ fn: "attack", target });
        return 0;
      },
      rangedAttack: (target: any) => {
        calls.push({ fn: "rangedAttack", target });
        return 0;
      },
      heal: (target: any) => {
        calls.push({ fn: "heal", target });
        return 0;
      },
      rangedHeal: (target: any) => {
        calls.push({ fn: "rangedHeal", target });
        return 0;
      }
    };
  }

  function makeRoom(name: string, objects: { creeps?: any[]; hostiles?: any[] } = {}): any {
    return {
      name,
      find: (type: number, opts?: { filter?: (x: any) => boolean }) => {
        const filter = opts?.filter ?? (() => true);
        if (type === g.FIND_MY_CREEPS) return (objects.creeps ?? []).filter(filter);
        if (type === g.FIND_HOSTILE_CREEPS) return (objects.hostiles ?? []).filter(filter);
        return [];
      }
    };
  }

  function makeBase(roomName: string, withSite = true): any {
    const base: any = {
      controller: { id: "ctrl:W1", kind: "controller", room: roomName, x: 30, y: 30, spots: 1 },
      sources: [{ id: "src:1", kind: "source", room: roomName, x: 10, y: 10, spots: 1 }],
      standing: false,
      rooms: 1
    };
    if (withSite) base.site = { id: "site:1", pos: new MockPos(20, 20, roomName) };
    return base;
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
    g.ATTACK = "attack";
    g.RANGED_ATTACK = "ranged_attack";
    g.HEAL = "heal";
    g.RESOURCE_ENERGY = "energy";
    g.FIND_DROPPED_RESOURCES = 106;
    g.FIND_STRUCTURES = 107;
    g.FIND_RUINS = 123;
    g.FIND_MY_CREEPS = 102;
    g.FIND_HOSTILE_CREEPS = 103;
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

  it("moves ATTACK, RANGED_ATTACK, and HEAL creeps from another room toward base.site.pos and sets opRoom", () => {
    const baseRoom = makeRoom("W1S32");
    const adjRoom = makeRoom("W2S32");
    const attacker = makeCreep({ name: "a1", parts: ["attack", "move"], room: adjRoom, x: 5, y: 25 });
    const ranger = makeCreep({ name: "r1", parts: ["ranged_attack", "move"], room: adjRoom, x: 6, y: 25 });
    const healer = makeCreep({ name: "h1", parts: ["heal", "move"], room: adjRoom, x: 7, y: 25 });
    const base = makeBase("W1S32", true);

    g.Game = {
      time: 1,
      spawns: {},
      creeps: { a1: attacker, r1: ranger, h1: healer },
      rooms: { W1S32: baseRoom, W2S32: adjRoom }
    };
    loadRunOutposts({ base })();

    for (const c of [attacker, ranger, healer]) {
      assert.equal(c.memory.opRoom, "W1S32");
      assert.equal(c.calls.length, 1);
      assert.equal(c.calls[0].fn, "moveTo");
      assert.equal(c.calls[0].target.roomName, "W1S32");
      assert.equal(c.calls[0].target.x, 20);
      assert.equal(c.calls[0].target.y, 20);
      assert.deepEqual(c.calls[0].opts, { reusePath: 5 });
    }
  });

  it("falls back to controller position when moving across rooms without base.site", () => {
    const baseRoom = makeRoom("W1S32");
    const adjRoom = makeRoom("W2S32");
    const guard = makeCreep({ name: "g1", parts: ["attack", "move"], room: adjRoom, x: 5, y: 25 });
    const base = makeBase("W1S32", false);

    g.Game = { time: 1, spawns: {}, creeps: { g1: guard }, rooms: { W1S32: baseRoom, W2S32: adjRoom } };
    loadRunOutposts({ base })();

    assert.equal(guard.memory.opRoom, "W1S32");
    assert.deepEqual(guard.calls[0].target, new MockPos(30, 30, "W1S32"));
    assert.deepEqual(guard.calls[0].opts, { reusePath: 5 });
  });

  it("attacks the nearest hostile (tie-breaking lowest hits) and closes in when out of melee range", () => {
    const hFar = makeCreep({ name: "hFar", parts: ["attack", "move"], room: { name: "W1S32" }, x: 40, y: 40, hits: 10 });
    const hNearHigh = makeCreep({
      name: "hNearHigh",
      parts: ["attack", "move"],
      room: { name: "W1S32" },
      x: 26,
      y: 25,
      hits: 200
    });
    const hNearLow = makeCreep({
      name: "hNearLow",
      parts: ["attack", "move"],
      room: { name: "W1S32" },
      x: 25,
      y: 26,
      hits: 80
    });
    const room = makeRoom("W1S32", { hostiles: [hFar, hNearHigh, hNearLow] });
    const melee = makeCreep({ name: "m1", parts: ["attack", "move"], room, x: 25, y: 25 });
    const farMelee = makeCreep({ name: "m2", parts: ["attack", "move"], room, x: 20, y: 25 });

    g.Game = { time: 1, spawns: {}, creeps: { m1: melee, m2: farMelee }, rooms: { W1S32: room } };
    loadRunOutposts({ base: makeBase("W1S32") })();

    assert.equal(melee.calls.length, 1);
    assert.equal(melee.calls[0].fn, "attack");
    assert.equal(melee.calls[0].target.name, "hNearLow");

    assert.equal(farMelee.calls.length, 1);
    assert.equal(farMelee.calls[0].fn, "moveTo");
    assert.equal(farMelee.calls[0].target.name, "hNearLow");
    assert.deepEqual(farMelee.calls[0].opts, { reusePath: 5 });
  });

  it("ranged-attacks hostiles within range 3 and moves toward hostiles beyond range 3", () => {
    const hInRange = makeCreep({
      name: "hIn",
      parts: ["attack", "move"],
      room: { name: "W1S32" },
      x: 28,
      y: 25,
      hits: 150
    });
    const room = makeRoom("W1S32", { hostiles: [hInRange] });
    const inRange = makeCreep({ name: "r1", parts: ["ranged_attack", "move"], room, x: 25, y: 25 });
    const outRange = makeCreep({ name: "r2", parts: ["ranged_attack", "move"], room, x: 20, y: 25 });

    g.Game = { time: 1, spawns: {}, creeps: { r1: inRange, r2: outRange }, rooms: { W1S32: room } };
    loadRunOutposts({ base: makeBase("W1S32") })();

    assert.equal(inRange.calls.length, 1);
    assert.equal(inRange.calls[0].fn, "rangedAttack");
    assert.equal(inRange.calls[0].target.name, "hIn");

    assert.equal(outRange.calls.length, 1);
    assert.equal(outRange.calls[0].fn, "moveTo");
    assert.equal(outRange.calls[0].target.name, "hIn");
    assert.deepEqual(outRange.calls[0].opts, { reusePath: 5 });
  });

  it("heals damaged pioneers with heal at range <= 1, rangedHeal + moveTo at range 2..3, and moveTo beyond 3", () => {
    const roomName = "W1S32";
    const pioAdj = makeCreep({ name: "pAdj", parts: ["work", "move"], room: { name: roomName }, x: 26, y: 25, hits: 100 });
    const pioMid = makeCreep({ name: "pMid", parts: ["work", "move"], room: { name: roomName }, x: 28, y: 25, hits: 80 });
    const pioFar = makeCreep({ name: "pFar", parts: ["work", "move"], room: { name: roomName }, x: 35, y: 25, hits: 50 });

    const roomAdj = makeRoom(roomName, { creeps: [pioAdj] });
    const hAdj = makeCreep({ name: "hAdj", parts: ["heal", "move"], room: roomAdj, x: 25, y: 25 });
    g.Game = { time: 1, spawns: {}, creeps: { hAdj }, rooms: { W1S32: roomAdj } };
    loadRunOutposts({ base: makeBase(roomName) })();
    assert.deepEqual(hAdj.calls.map((c: any) => c.fn), ["heal"]);
    assert.equal(hAdj.calls[0].target.name, "pAdj");

    const roomMid = makeRoom(roomName, { creeps: [pioMid] });
    const hMid = makeCreep({ name: "hMid", parts: ["heal", "move"], room: roomMid, x: 25, y: 25 });
    g.Game = { time: 1, spawns: {}, creeps: { hMid }, rooms: { W1S32: roomMid } };
    loadRunOutposts({ base: makeBase(roomName) })();
    assert.deepEqual(hMid.calls.map((c: any) => c.fn), ["rangedHeal", "moveTo"]);
    assert.equal(hMid.calls[0].target.name, "pMid");
    assert.equal(hMid.calls[1].target.name, "pMid");

    const roomFar = makeRoom(roomName, { creeps: [pioFar] });
    const hFar = makeCreep({ name: "hFar", parts: ["heal", "move"], room: roomFar, x: 25, y: 25 });
    g.Game = { time: 1, spawns: {}, creeps: { hFar }, rooms: { W1S32: roomFar } };
    loadRunOutposts({ base: makeBase(roomName) })();
    assert.deepEqual(hFar.calls.map((c: any) => c.fn), ["moveTo"]);
    assert.equal(hFar.calls[0].target.name, "pFar");
  });

  it("prefers self when critically low, otherwise heals lowest HP ratio friendly", () => {
    const roomName = "W1S32";
    const pioLowerRatio = makeCreep({
      name: "pLow",
      parts: ["work", "move"],
      room: { name: roomName },
      x: 26,
      y: 25,
      hits: 40,
      hitsMax: 200
    });
    const room = makeRoom(roomName, { creeps: [] });
    const medicCrit = makeCreep({
      name: "medCrit",
      parts: ["heal", "move"],
      room,
      x: 25,
      y: 25,
      hits: 80,
      hitsMax: 200
    });
    room.find = (type: number, opts?: { filter?: (x: any) => boolean }) => {
      if (type === g.FIND_MY_CREEPS) return [pioLowerRatio, medicCrit].filter(opts?.filter ?? (() => true));
      return [];
    };

    g.Game = { time: 1, spawns: {}, creeps: { medCrit: medicCrit }, rooms: { W1S32: room } };
    loadRunOutposts({ base: makeBase(roomName) })();
    assert.equal(medicCrit.calls[0].fn, "heal");
    assert.equal(medicCrit.calls[0].target.name, "medCrit");

    const medicHealthy = makeCreep({
      name: "medOk",
      parts: ["heal", "move"],
      room,
      x: 25,
      y: 25,
      hits: 150,
      hitsMax: 200
    });
    room.find = (type: number, opts?: { filter?: (x: any) => boolean }) => {
      if (type === g.FIND_MY_CREEPS) return [pioLowerRatio, medicHealthy].filter(opts?.filter ?? (() => true));
      return [];
    };
    g.Game = { time: 1, spawns: {}, creeps: { medOk: medicHealthy }, rooms: { W1S32: room } };
    loadRunOutposts({ base: makeBase(roomName) })();
    assert.equal(medicHealthy.calls[0].fn, "heal");
    assert.equal(medicHealthy.calls[0].target.name, "pLow");
  });

  it("rallies near base.site when room is clear and stays put within range 3", () => {
    const room = makeRoom("W1S32");
    const far = makeCreep({ name: "gFar", parts: ["attack", "move"], room, x: 10, y: 20 });
    const close = makeCreep({ name: "gClose", parts: ["attack", "move"], room, x: 23, y: 20 });

    g.Game = { time: 1, spawns: {}, creeps: { gFar: far, gClose: close }, rooms: { W1S32: room } };
    loadRunOutposts({ base: makeBase("W1S32", true) })();

    assert.equal(far.calls.length, 1);
    assert.equal(far.calls[0].fn, "moveTo");
    assert.equal(far.calls[0].target.x, 20);
    assert.equal(far.calls[0].target.y, 20);
    assert.deepEqual(far.calls[0].opts, { reusePath: 5 });

    assert.equal(close.calls.length, 0);
  });

  it("combines non-conflicting intents and avoids conflicting melee heal+attack and rangedHeal+rangedAttack", () => {
    const hostile = makeCreep({ name: "h1", parts: ["attack", "move"], room: { name: "W1S32" }, x: 26, y: 25 });
    const room = makeRoom("W1S32", { hostiles: [hostile] });
    const hybrid = makeCreep({
      name: "hyb",
      parts: ["attack", "ranged_attack", "heal", "move"],
      room,
      x: 25,
      y: 25,
      hits: 100,
      hitsMax: 400
    });
    room.find = (type: number, opts?: { filter?: (x: any) => boolean }) => {
      const filter = opts?.filter ?? (() => true);
      if (type === g.FIND_MY_CREEPS) return [hybrid].filter(filter);
      if (type === g.FIND_HOSTILE_CREEPS) return [hostile].filter(filter);
      return [];
    };

    g.Game = { time: 1, spawns: {}, creeps: { hyb: hybrid }, rooms: { W1S32: room } };
    loadRunOutposts({ base: makeBase("W1S32") })();

    assert.deepEqual(
      hybrid.calls.map((c: any) => c.fn),
      ["heal", "rangedAttack"]
    );
  });

  it("allows rangedAttack + moveTo toward melee range on a dual ATTACK/RANGED_ATTACK guard", () => {
    const hostile = makeCreep({ name: "h1", parts: ["attack", "move"], room: { name: "W1S32" }, x: 27, y: 25 });
    const room = makeRoom("W1S32", { hostiles: [hostile] });
    const bruiser = makeCreep({ name: "b1", parts: ["attack", "ranged_attack", "move"], room, x: 25, y: 25 });

    g.Game = { time: 1, spawns: {}, creeps: { b1: bruiser }, rooms: { W1S32: room } };
    loadRunOutposts({ base: makeBase("W1S32") })();

    assert.deepEqual(
      bruiser.calls.map((c: any) => c.fn),
      ["rangedAttack", "moveTo"]
    );
  });

  it("rallies a pure healer near base.site when nobody is hurt even if a hostile is in the room", () => {
    const hostile = makeCreep({ name: "h1", parts: ["attack", "move"], room: { name: "W1S32" }, x: 40, y: 40 });
    const room = makeRoom("W1S32", { hostiles: [hostile] });
    const healer = makeCreep({ name: "med", parts: ["heal", "move"], room, x: 5, y: 5 });

    g.Game = { time: 1, spawns: {}, creeps: { med: healer }, rooms: { W1S32: room } };
    loadRunOutposts({ base: makeBase("W1S32", true) })();

    assert.equal(healer.calls.length, 1);
    assert.equal(healer.calls[0].fn, "moveTo");
    assert.equal(healer.calls[0].target.x, 20);
    assert.equal(healer.calls[0].target.y, 20);
  });

  it("does not touch WORK pioneers, CARRY haulers, MOVE-only scouts, or CLAIM creeps", () => {
    const scouted: string[] = [];
    const pioneered: string[] = [];
    const hostile = makeCreep({ name: "h1", parts: ["attack", "move"], room: { name: "W1S32" }, x: 25, y: 26 });
    const room = makeRoom("W1S32", { hostiles: [hostile] });
    const pioneer = makeCreep({ name: "p1", parts: ["work", "attack", "move"], room, x: 25, y: 25 });
    const hauler = makeCreep({ name: "ha1", parts: ["carry", "heal", "move"], room, x: 25, y: 25 });
    const scout = makeCreep({ name: "s1", parts: ["move"], room, x: 25, y: 25 });
    const claimer = makeCreep({ name: "c1", parts: ["claim", "attack", "move"], room, x: 25, y: 25 });

    g.Game = {
      time: 1,
      spawns: {},
      creeps: { p1: pioneer, ha1: hauler, s1: scout, c1: claimer },
      rooms: { W1S32: room }
    };
    loadRunOutposts({
      base: makeBase("W1S32"),
      outposts: [{ gate: { room: "W1S32" }, unseen: ["W2S32"], beyond: [] }],
      ops: {
        runScout: (_home: string, _unseen: string[], c: any) => scouted.push(c.name),
        runPioneer: (_src: any, _site: any, c: any) => pioneered.push(c.name)
      }
    })();

    assert.deepEqual(pioneered, ["p1"]);
    assert.deepEqual(scouted, ["s1"]);
    assert.equal(pioneer.calls.length, 0);
    assert.equal(hauler.calls.length, 0);
    assert.equal(scout.calls.length, 0);
    assert.equal(claimer.calls.length, 0);
  });

  it("does nothing when base is absent or spawns exist", () => {
    const room = makeRoom("W1S32");
    const guard = makeCreep({ name: "g1", parts: ["attack", "move"], room, x: 5, y: 5 });

    g.Game = { time: 1, spawns: {}, creeps: { g1: guard }, rooms: { W1S32: room } };
    loadRunOutposts({ base: null })();
    assert.equal(guard.calls.length, 0);

    g.Game = { time: 1, spawns: { Spawn1: {} }, creeps: { g1: guard }, rooms: { W1S32: room } };
    loadRunOutposts({ base: makeBase("W1S32") })();
    assert.equal(guard.calls.length, 0);
  });
});
