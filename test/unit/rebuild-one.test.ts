/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as path from "path";

describe("outposts.ts REBUILD-ONE", () => {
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
    "Memory",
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
    "FIND_MY_CONSTRUCTION_SITES",
    "STRUCTURE_SPAWN",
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

  function makeStore(energy = 0, capacity = 50): any {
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
    memory?: Record<string, any>;
  }): any {
    const calls: any[] = [];
    const parts = opts.parts;
    const carryCount = parts.filter(p => p === "carry").length;
    return {
      id: opts.name,
      name: opts.name,
      body: parts.map(type => ({ type })),
      room: opts.room,
      pos: new MockPos(opts.x ?? 25, opts.y ?? 25, opts.room.name),
      hits: parts.length * 100,
      hitsMax: parts.length * 100,
      memory: opts.memory ?? {},
      store: makeStore(opts.energy ?? 0, carryCount * 50),
      calls,
      getActiveBodyparts: (type: string) => parts.filter(p => p === type).length,
      moveTo: (target: any, moveOpts?: any) => {
        calls.push({ fn: "moveTo", target, opts: moveOpts });
        return 0;
      },
      transfer: (target: any, resource: string) => {
        calls.push({ fn: "transfer", target, resource });
        return 0;
      },
      pickup: (target: any) => {
        calls.push({ fn: "pickup", target });
        return 0;
      },
      withdraw: (target: any, resource: string) => {
        calls.push({ fn: "withdraw", target, resource });
        return 0;
      },
      drop: (resource: string) => {
        calls.push({ fn: "drop", resource });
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

  function makeRoom(
    name: string,
    opts: {
      my?: boolean;
      sites?: any[];
      drops?: any[];
      structures?: any[];
      ruins?: any[];
      creeps?: any[];
      hostiles?: any[];
    } = {}
  ): any {
    const my = opts.my ?? true;
    return {
      name,
      controller: my ? { id: `ctrl:${name}`, my: true, pos: new MockPos(25, 25, name) } : undefined,
      find: (type: number, findOpts?: { filter?: (x: any) => boolean }) => {
        const filter = findOpts?.filter ?? (() => true);
        if (type === g.FIND_MY_CONSTRUCTION_SITES) return (opts.sites ?? []).filter(filter);
        if (type === g.FIND_DROPPED_RESOURCES) return (opts.drops ?? []).filter(filter);
        if (type === g.FIND_STRUCTURES) return (opts.structures ?? []).filter(filter);
        if (type === g.FIND_RUINS) return (opts.ruins ?? []).filter(filter);
        if (type === g.FIND_MY_CREEPS) return (opts.creeps ?? []).filter(filter);
        if (type === g.FIND_HOSTILE_CREEPS) return (opts.hostiles ?? []).filter(filter);
        return [];
      }
    };
  }

  function loadRunOutposts(opts: {
    base?: any;
    nodes?: Record<string, any>;
    outposts?: any[];
    lost?: any[];
    planSpot?: (room: string) => { x: number; y: number } | null;
    onMarkFirstSpawn?: (room: any, spot: { x: number; y: number }) => void;
    onPioneer?: (source: any, site: any, creep: any) => void;
    onUnclaim?: (ctrl: any) => void;
  }): { runOutposts: () => void; worldNodesCalls: () => number } {
    let worldNodesCalls = 0;
    stub(nodesPath, {
      bestLand: () => null,
      newsOf: () => ({}),
      readBase: () => opts.base ?? null,
      lostRooms: () => opts.lost ?? [],
      readOutposts: () => opts.outposts ?? [],
      worldNodes: () => {
        worldNodesCalls++;
        return opts.nodes ?? {};
      }
    });
    stub(opsPath, {
      runClaim: () => {},
      runPioneer: opts.onPioneer ?? (() => {}),
      runScout: () => {},
      runUnclaim: opts.onUnclaim ?? (() => {})
    });
    stub(placementPath, {
      planSpawnSpot: (room: string) => (opts.planSpot ? opts.planSpot(room) : { x: 20, y: 20 })
    });
    stub(shardsPath, { NEWS_EVERY: 50, splitCpu: () => {}, tellNews: () => {} });
    stub(sitesPath, {
      markFirstSpawn: opts.onMarkFirstSpawn ?? (() => {})
    });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return { runOutposts: require(outpostsPath).runOutposts, worldNodesCalls: () => worldNodesCalls };
  }

  function ctrlNode(room: string): any {
    return { id: `ctrl:${room}`, kind: "controller", room, x: 25, y: 25, spots: 3 };
  }

  function srcNode(room: string, idx = 0): any {
    return { id: `src:${room}:${idx}`, kind: "source", room, x: 10 + idx * 5, y: 10, spots: 2 };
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
    g.FIND_MY_CONSTRUCTION_SITES = 114;
    g.STRUCTURE_SPAWN = "spawn";
    g.STRUCTURE_STORAGE = "storage";
    g.STRUCTURE_TERMINAL = "terminal";
    g.STRUCTURE_CONTAINER = "container";
    g.ERR_NOT_IN_RANGE = -9;
    g.OK = 0;
    g.Memory = { opsRooms: {}, opsWorld: {}, creeps: {}, rooms: {} };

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

  it("places spawn sites in both unraided spawnless owned rooms and assigns local pioneers, haulers, and guards to their own room", () => {
    const r1 = makeRoom("W1S32");
    const r2 = makeRoom("W2S32");
    const p1 = makeCreep({ name: "p1", parts: ["work", "carry", "move"], room: r1 });
    const p2 = makeCreep({ name: "p2", parts: ["work", "carry", "move"], room: r2 });
    const h2 = makeCreep({ name: "h2", parts: ["carry", "move"], room: r2, x: 5, y: 5 });
    const g2 = makeCreep({ name: "g2", parts: ["attack", "move"], room: r2, x: 5, y: 5 });
    const marked: { room: string; x: number; y: number }[] = [];
    const pioneered: { creep: string; source: string; site?: string }[] = [];
    const unclaimed: any[] = [];

    const base = {
      controller: ctrlNode("W1S32"),
      sources: [srcNode("W1S32", 0), srcNode("W1S32", 1)],
      site: undefined,
      standing: false,
      rooms: 2
    };
    const nodes = {
      "ctrl:W1S32": base.controller,
      "src:W1S32:0": base.sources[0],
      "src:W1S32:1": base.sources[1],
      "ctrl:W2S32": ctrlNode("W2S32"),
      "src:W2S32:0": srcNode("W2S32", 0)
    };

    g.Game = {
      time: 10,
      spawns: {},
      rooms: { W1S32: r1, W2S32: r2 },
      creeps: { p1, p2, h2, g2 }
    };

    loadRunOutposts({
      base,
      nodes,
      planSpot: room => (room === "W1S32" ? { x: 18, y: 18 } : { x: 22, y: 24 }),
      onMarkFirstSpawn: (room, spot) => marked.push({ room: room.name, ...spot }),
      onPioneer: (source, site, creep) => pioneered.push({ creep: creep.name, source: source.id, site: site?.id }),
      onUnclaim: ctrl => unclaimed.push(ctrl)
    }).runOutposts();

    assert.deepEqual(marked, [
      { room: "W1S32", x: 18, y: 18 },
      { room: "W2S32", x: 22, y: 24 }
    ]);
    assert.deepEqual(pioneered, [
      { creep: "p1", source: "src:W1S32:0", site: undefined },
      { creep: "p2", source: "src:W2S32:0", site: undefined }
    ]);
    assert.equal(p1.memory.opRoom, "W1S32");
    assert.equal(p2.memory.opRoom, "W2S32");
    assert.equal(h2.memory.opRoom, "W2S32");
    assert.equal(g2.memory.opRoom, "W2S32");
    assert.deepEqual(unclaimed, []);
  });

  it("uses each room's own spawn construction site (preferring progress > 0) and skips replanning when a site exists", () => {
    const r1Site = { id: "site:W1", structureType: "spawn", progress: 500, pos: new MockPos(18, 18, "W1S32") };
    const r2Fresh = { id: "site:W2:0", structureType: "spawn", progress: 0, pos: new MockPos(19, 19, "W2S32") };
    const r2Active = { id: "site:W2:1", structureType: "spawn", progress: 1200, pos: new MockPos(22, 22, "W2S32") };
    const r2Other = { id: "site:W2:ext", structureType: "extension", progress: 200, pos: new MockPos(15, 15, "W2S32") };
    const r1 = makeRoom("W1S32", { sites: [r1Site] });
    const r2 = makeRoom("W2S32", { sites: [r2Fresh, r2Other, r2Active] });
    const p1 = makeCreep({ name: "p1", parts: ["work", "carry", "move"], room: r1 });
    const p2 = makeCreep({ name: "p2", parts: ["work", "carry", "move"], room: r2 });
    const marked: string[] = [];
    const pioneered: { creep: string; site?: string }[] = [];

    const base = {
      controller: ctrlNode("W1S32"),
      sources: [srcNode("W1S32", 0)],
      site: r1Site,
      standing: false,
      rooms: 2
    };
    const nodes = {
      "ctrl:W1S32": base.controller,
      "src:W1S32:0": base.sources[0],
      "ctrl:W2S32": ctrlNode("W2S32"),
      "src:W2S32:0": srcNode("W2S32", 0)
    };

    g.Game = {
      time: 10,
      spawns: {},
      rooms: { W1S32: r1, W2S32: r2 },
      creeps: { p1, p2 }
    };

    loadRunOutposts({
      base,
      nodes,
      onMarkFirstSpawn: room => marked.push(room.name),
      onPioneer: (_source, site, creep) => pioneered.push({ creep: creep.name, site: site?.id })
    }).runOutposts();

    assert.deepEqual(marked, []);
    assert.deepEqual(pioneered, [
      { creep: "p1", site: "site:W1" },
      { creep: "p2", site: "site:W2:1" }
    ]);
  });

  it("does NOT place a spawn site or assign creeps to a raided second room and redirects its creeps to base", () => {
    const r1 = makeRoom("W1S32");
    const r2 = makeRoom("W2S32");
    const p1 = makeCreep({ name: "p1", parts: ["work", "carry", "move"], room: r1 });
    const p2 = makeCreep({ name: "p2", parts: ["work", "carry", "move"], room: r2, memory: { opRoom: "W2S32" } });
    const h2 = makeCreep({ name: "h2", parts: ["carry", "move"], room: r2, memory: { opRoom: "W2S32" } });
    const g2 = makeCreep({ name: "g2", parts: ["attack", "move"], room: r2, memory: { opRoom: "W2S32" } });
    const marked: string[] = [];
    const pioneered: { creep: string; source: string }[] = [];

    g.Memory.opsRooms = {
      W2S32: { raid: { until: 50, hits: 500, shots: 10, heal: 0, npc: true } }
    };

    const base = {
      controller: ctrlNode("W1S32"),
      sources: [srcNode("W1S32", 0)],
      site: undefined,
      standing: false,
      rooms: 2
    };
    const nodes = {
      "ctrl:W1S32": base.controller,
      "src:W1S32:0": base.sources[0],
      "ctrl:W2S32": ctrlNode("W2S32"),
      "src:W2S32:0": srcNode("W2S32", 0)
    };

    g.Game = {
      time: 10,
      spawns: {},
      rooms: { W1S32: r1, W2S32: r2 },
      creeps: { p1, p2, h2, g2 }
    };

    loadRunOutposts({
      base,
      nodes,
      onMarkFirstSpawn: room => marked.push(room.name),
      onPioneer: (source, _site, creep) => pioneered.push({ creep: creep.name, source: source.id })
    }).runOutposts();

    assert.deepEqual(marked, ["W1S32"]);
    assert.deepEqual(pioneered, [
      { creep: "p1", source: "src:W1S32:0" },
      { creep: "p2", source: "src:W1S32:0" }
    ]);
    assert.equal(p2.memory.opRoom, "W1S32");
    assert.equal(h2.memory.opRoom, "W1S32");
    assert.equal(g2.memory.opRoom, "W1S32");
  });

  it("rebuilds a second room whose raid has expired", () => {
    const r1 = makeRoom("W1S32");
    const r2 = makeRoom("W2S32");
    const p2 = makeCreep({ name: "p2", parts: ["work", "carry", "move"], room: r2 });
    const marked: string[] = [];

    g.Memory.opsRooms = {
      W2S32: { raid: { until: 10, hits: 500, shots: 10, heal: 0, npc: true } }
    };

    const base = {
      controller: ctrlNode("W1S32"),
      sources: [srcNode("W1S32", 0)],
      site: undefined,
      standing: false,
      rooms: 2
    };
    const nodes = {
      "ctrl:W1S32": base.controller,
      "src:W1S32:0": base.sources[0],
      "ctrl:W2S32": ctrlNode("W2S32"),
      "src:W2S32:0": srcNode("W2S32", 0)
    };

    g.Game = {
      time: 10,
      spawns: {},
      rooms: { W1S32: r1, W2S32: r2 },
      creeps: { p2 }
    };

    loadRunOutposts({
      base,
      nodes,
      onMarkFirstSpawn: room => marked.push(room.name)
    }).runOutposts();

    assert.deepEqual(marked, ["W1S32", "W2S32"]);
    assert.equal(p2.memory.opRoom, "W2S32");
  });

  it("sends roaming/homeless creeps from non-owned or dead rooms to base while keeping local remote-room creeps on their assigned unraided room", () => {
    const r1 = makeRoom("W1S32");
    const r2 = makeRoom("W2S32");
    const dead = makeRoom("W9S9", { my: false });
    const adj = makeRoom("W2S33", { my: false });
    const roamPio = makeCreep({ name: "rp", parts: ["work", "carry", "move"], room: dead });
    const roamHaul = makeCreep({ name: "rh", parts: ["carry", "move"], room: dead, memory: { opRoom: "W9S9" } });
    const roamGuard = makeCreep({ name: "rg", parts: ["attack", "move"], room: dead, memory: { opRoom: "W3S32" } });
    const localRemote = makeCreep({ name: "lr", parts: ["work", "carry", "move"], room: adj, memory: { opRoom: "W2S32" } });

    const base = {
      controller: ctrlNode("W1S32"),
      sources: [srcNode("W1S32", 0)],
      site: undefined,
      standing: false,
      rooms: 2
    };
    const nodes = {
      "ctrl:W1S32": base.controller,
      "src:W1S32:0": base.sources[0],
      "ctrl:W2S32": ctrlNode("W2S32"),
      "src:W2S32:0": srcNode("W2S32", 0)
    };

    g.Game = {
      time: 10,
      spawns: {},
      rooms: { W1S32: r1, W2S32: r2, W9S9: dead, W2S33: adj },
      creeps: { rp: roamPio, rh: roamHaul, rg: roamGuard, lr: localRemote }
    };

    loadRunOutposts({ base, nodes }).runOutposts();

    assert.equal(roamPio.memory.opRoom, "W1S32");
    assert.equal(roamHaul.memory.opRoom, "W1S32");
    assert.equal(roamGuard.memory.opRoom, "W1S32");
    assert.equal(localRemote.memory.opRoom, "W2S32");
  });

  it("keeps single-room base rebuild identical without scanning worldNodes", () => {
    const r1 = makeRoom("W1S32");
    const p1 = makeCreep({ name: "p1", parts: ["work", "carry", "move"], room: r1 });
    const marked: string[] = [];
    const pioneered: { creep: string; source: string }[] = [];

    const base = {
      controller: ctrlNode("W1S32"),
      sources: [srcNode("W1S32", 0)],
      site: undefined,
      standing: false,
      rooms: 1
    };

    g.Game = {
      time: 10,
      spawns: {},
      rooms: { W1S32: r1 },
      creeps: { p1 }
    };

    const { runOutposts, worldNodesCalls } = loadRunOutposts({
      base,
      onMarkFirstSpawn: room => marked.push(room.name),
      onPioneer: (source, _site, creep) => pioneered.push({ creep: creep.name, source: source.id })
    });
    runOutposts();

    assert.equal(worldNodesCalls(), 0);
    assert.deepEqual(marked, ["W1S32"]);
    assert.deepEqual(pioneered, [{ creep: "p1", source: "src:W1S32:0" }]);
    assert.equal(p1.memory.opRoom, "W1S32");
  });
});
