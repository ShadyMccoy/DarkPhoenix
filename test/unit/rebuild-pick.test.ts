/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { readBase } from "../../src/ops/nodes";

describe("nodes.ts REBUILD-PICK readBase()", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const extraKeys = [
    "Game",
    "Memory",
    "FIND_EXIT_LEFT",
    "FIND_EXIT_RIGHT",
    "FIND_EXIT_TOP",
    "FIND_EXIT_BOTTOM",
    "ERR_INVALID_ARGS",
    "STRUCTURE_PORTAL",
    "STRUCTURE_KEEPER_LAIR",
    "CREEP_LIFE_TIME",
    "CREEP_CLAIM_LIFE_TIME",
    "TOWER_CAPACITY",
    "RANGED_ATTACK_POWER",
    "HEAL_POWER"
  ];

  let nextTick = 100;

  before(() => {
    for (const k of extraKeys) saved[k] = g[k];
    g.FIND_EXIT_LEFT = 7;
    g.FIND_EXIT_RIGHT = 3;
    g.FIND_EXIT_TOP = 1;
    g.FIND_EXIT_BOTTOM = 5;
    g.ERR_INVALID_ARGS = -10;
    g.STRUCTURE_PORTAL = "portal";
    g.STRUCTURE_KEEPER_LAIR = "keeperLair";
    g.CREEP_LIFE_TIME = 1500;
    g.CREEP_CLAIM_LIFE_TIME = 600;
    g.TOWER_CAPACITY = 1000;
    g.RANGED_ATTACK_POWER = 10;
    g.HEAL_POWER = 12;
  });

  after(() => {
    for (const k of extraKeys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  interface RoomOpts {
    sources?: number;
    level?: number;
    spawnSites?: { id?: string; progress: number; progressTotal?: number; x?: number; y?: number }[];
    spawn?: boolean;
    storageEnergy?: number;
    terminalEnergy?: number;
    terminalActive?: boolean;
    containerEnergy?: number[];
    ruinEnergy?: number[];
    hostiles?: { owner?: string; parts?: string[]; hits?: number; ticksToLive?: number }[];
  }

  function makeStore(energy: number, capacity = 1000000): any {
    return {
      energy,
      getUsedCapacity: (r: string) => (r === "energy" ? energy : 0),
      getFreeCapacity: (r: string) => (r === "energy" ? capacity - energy : 0)
    };
  }

  function makeRoom(name: string, opts: RoomOpts = {}): any {
    const pos = (x: number, y: number) => ({
      x,
      y,
      roomName: name,
      inRangeTo: (ox: number | { x: number; y: number }, oy?: number, range?: number) => {
        if (typeof ox === "object") {
          const r = oy ?? 1;
          return Math.max(Math.abs(x - ox.x), Math.abs(y - ox.y)) <= r;
        }
        return Math.max(Math.abs(x - ox), Math.abs(y - (oy ?? 0))) <= (range ?? 1);
      },
      getRangeTo: (ox: number | { pos?: { x: number; y: number }; x?: number; y?: number }, oy?: number) => {
        if (typeof ox === "object") {
          const p = ox.pos ?? ox;
          return Math.max(Math.abs(x - (p.x ?? 0)), Math.abs(y - (p.y ?? 0)));
        }
        return Math.max(Math.abs(x - ox), Math.abs(y - (oy ?? 0)));
      }
    });

    const controller = {
      id: `ctrl_${name}`,
      my: true,
      owner: { username: "me" },
      level: opts.level ?? 2,
      progress: 0,
      progressTotal: 1000,
      pos: pos(25, 25)
    };

    const sourceCount = opts.sources ?? 1;
    const sources = Array.from({ length: sourceCount }, (_, i) => ({
      id: `src_${name}_${i}`,
      pos: pos(10 + i * 10, 20),
      energyCapacity: 3000
    }));

    const sites = (opts.spawnSites ?? []).map((s, i) => ({
      id: s.id ?? `site_${name}_${i}`,
      structureType: "spawn",
      progress: s.progress,
      progressTotal: s.progressTotal ?? 15000,
      pos: pos(s.x ?? 20 + i, s.y ?? 20)
    }));

    const allStructures: any[] = [];
    const myStructures: any[] = [];
    const mySpawns: any[] = [];

    if (opts.spawn) {
      const sp = {
        id: `sp_${name}`,
        name: `Spawn_${name}`,
        owner: { username: "me" },
        structureType: "spawn",
        pos: pos(24, 24),
        store: makeStore(300, 300),
        isActive: () => true
      };
      allStructures.push(sp);
      myStructures.push(sp);
      mySpawns.push(sp);
    }

    if (opts.storageEnergy !== undefined) {
      const st = {
        id: `st_${name}`,
        owner: { username: "me" },
        structureType: "storage",
        pos: pos(26, 25),
        store: makeStore(opts.storageEnergy, 1000000),
        isActive: () => true
      };
      allStructures.push(st);
      myStructures.push(st);
    }

    if (opts.terminalEnergy !== undefined) {
      const active = opts.terminalActive ?? true;
      const term = {
        id: `term_${name}`,
        owner: { username: "me" },
        structureType: "terminal",
        pos: pos(27, 25),
        store: makeStore(opts.terminalEnergy, 300000),
        isActive: () => active
      };
      allStructures.push(term);
      myStructures.push(term);
    }

    for (const [i, e] of (opts.containerEnergy ?? []).entries()) {
      allStructures.push({
        id: `cont_${name}_${i}`,
        structureType: "container",
        pos: pos(12 + i, 22),
        store: makeStore(e, 2000)
      });
    }

    const ruins = (opts.ruinEnergy ?? []).map((e, i) => ({
      id: `ruin_${name}_${i}`,
      pos: pos(30 + i, 30),
      store: makeStore(e, 100000)
    }));

    const hostiles = (opts.hostiles ?? []).map((h, i) => {
      const parts = h.parts ?? ["attack"];
      return {
        id: `host_${name}_${i}`,
        owner: { username: h.owner ?? "Invader" },
        body: parts.map(type => ({ type, hits: 100 })),
        hits: h.hits ?? parts.length * 100,
        hitsMax: parts.length * 100,
        ticksToLive: h.ticksToLive ?? 500,
        pos: pos(5 + i, 5),
        getActiveBodyparts: (type: string) => parts.filter(p => p === type).length
      };
    });

    return {
      name,
      energyAvailable: 300,
      energyCapacityAvailable: 300,
      controller,
      storage: allStructures.find(s => s.structureType === "storage"),
      terminal: allStructures.find(s => s.structureType === "terminal"),
      find(type: number, findOpts?: { filter?: (o: any) => boolean }) {
        let list: any[] = [];
        if (type === g.FIND_SOURCES) list = sources;
        else if (type === g.FIND_MY_SPAWNS) list = mySpawns;
        else if (type === g.FIND_MY_STRUCTURES) list = myStructures;
        else if (type === g.FIND_STRUCTURES) list = allStructures;
        else if (type === g.FIND_MY_CONSTRUCTION_SITES) list = sites;
        else if (type === g.FIND_RUINS) list = ruins;
        else if (type === g.FIND_DROPPED_RESOURCES) list = [];
        else if (type === g.FIND_HOSTILE_CREEPS) list = hostiles;
        else if (type === g.FIND_MINERALS) list = [];
        else if (type === g.FIND_MY_CREEPS) list = [];
        else if (type === g.FIND_TOMBSTONES) list = [];
        return findOpts?.filter ? list.filter(findOpts.filter) : list;
      }
    };
  }

  function setWorld(specs: Record<string, RoomOpts>): void {
    nextTick += 10;
    const rooms: Record<string, any> = {};
    for (const [name, opts] of Object.entries(specs)) {
      rooms[name] = makeRoom(name, opts);
    }
    g.Memory = { creeps: {}, rooms: {}, opsRooms: {}, opsWorld: {} };
    g.Game = {
      time: nextTick,
      gcl: { level: 10 },
      rooms,
      creeps: {},
      spawns: {},
      map: {
        getRoomTerrain: () => ({ get: () => 0 }),
        describeExits: () => ({})
      },
      getObjectById: () => null,
      cpu: { getUsed: () => 0 }
    };
  }

  it("prefers unraided rooms over raided rooms even if the raided room is otherwise better", () => {
    setWorld({
      W1S32: {
        sources: 2,
        level: 8,
        spawnSites: [{ progress: 12000 }],
        storageEnergy: 500000,
        hostiles: [{ owner: "Invader", parts: ["attack"], ticksToLive: 500 }]
      },
      W9S39: {
        sources: 1,
        level: 1
      }
    });
    const base = readBase();
    assert.isNotNull(base);
    assert.equal(base!.controller.room, "W9S39");
    assert.equal(base!.standing, false);
    assert.equal(base!.rooms, 2);
  });

  it("treats an expired raid as unraided", () => {
    setWorld({
      W1S32: {
        sources: 2,
        level: 5,
        hostiles: [{ owner: "Invader", parts: ["attack"], ticksToLive: 0 }]
      },
      W9S39: {
        sources: 1,
        level: 1
      }
    });
    const base = readBase();
    assert.isNotNull(base);
    assert.equal(base!.controller.room, "W1S32");
  });

  it("prefers a spawn ConstructionSite with progress > 0 over a fresh room with more sources/RCL/energy", () => {
    setWorld({
      W1S33: {
        sources: 2,
        level: 6,
        storageEnergy: 200000,
        spawnSites: [{ progress: 0 }]
      },
      W1S32: {
        sources: 1,
        level: 2,
        spawnSites: [{ id: "active_site", progress: 1 }]
      }
    });
    const base = readBase();
    assert.isNotNull(base);
    assert.equal(base!.controller.room, "W1S32");
    assert.equal(base!.site?.id, "active_site");
  });

  it("prefers a 2-source room over a 1-source room (live W1S32 vs W1S33/W5S32 case)", () => {
    setWorld({
      W1S32: { sources: 1, level: 7, storageEnergy: 500000 },
      W5S32: { sources: 2, level: 2 }
    });
    const base = readBase();
    assert.isNotNull(base);
    assert.equal(base!.controller.room, "W5S32");
    assert.equal(base!.sources.length, 2);
  });

  it("prefers higher controller level when raid, progress, and sources tie", () => {
    setWorld({
      W1S33: { sources: 2, level: 3, storageEnergy: 900000 },
      W5S32: { sources: 2, level: 4, storageEnergy: 0 }
    });
    const base = readBase();
    assert.isNotNull(base);
    assert.equal(base!.controller.room, "W5S32");
  });

  it("breaks ties by total stored energy across storage, terminal, containers, and ruins", () => {
    setWorld({
      W1S33: {
        sources: 2,
        level: 4,
        storageEnergy: 10000
      },
      W5S32: {
        sources: 2,
        level: 4,
        storageEnergy: 2000,
        terminalEnergy: 3000,
        terminalActive: false,
        containerEnergy: [1500, 1000],
        ruinEnergy: [2501]
      }
    });
    const base = readBase();
    assert.isNotNull(base);
    assert.equal(base!.controller.room, "W5S32");
  });

  it("breaks exact ties deterministically by room name regardless of insertion order", () => {
    setWorld({
      W5S32: { sources: 2, level: 3, storageEnergy: 5000 },
      W1S33: { sources: 2, level: 3, storageEnergy: 5000 },
      W3S32: { sources: 2, level: 3, storageEnergy: 5000 }
    });
    const base = readBase();
    assert.isNotNull(base);
    assert.equal(base!.controller.room, "W1S33");
  });

  it("keeps hub room selection unchanged when a spawn exists", () => {
    setWorld({
      W1S33: { sources: 2, level: 8, storageEnergy: 500000 },
      W5S32: { sources: 1, level: 2, spawn: true }
    });
    const base = readBase();
    assert.isNotNull(base);
    assert.equal(base!.controller.room, "W5S32");
    assert.equal(base!.standing, true);
    assert.equal(base!.rooms, 2);
  });

  it("returns null when we own no rooms", () => {
    setWorld({});
    assert.isNull(readBase());
  });
});
