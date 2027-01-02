/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as path from "path";

type Paint = (x: number, y: number) => number;

const GLOBALS: Record<string, any> = {
  FIND_SOURCES: 105,
  FIND_MY_SPAWNS: 112,
  FIND_MY_STRUCTURES: 108,
  FIND_STRUCTURES: 107,
  FIND_DROPPED_RESOURCES: 106,
  FIND_MY_CONSTRUCTION_SITES: 114,
  FIND_HOSTILE_CREEPS: 103,
  FIND_MINERALS: 109,
  FIND_MY_CREEPS: 102,
  FIND_TOMBSTONES: 121,
  FIND_RUINS: 123,
  FIND_EXIT_LEFT: 7,
  FIND_EXIT_RIGHT: 3,
  FIND_EXIT_TOP: 1,
  FIND_EXIT_BOTTOM: 5,
  ERR_NO_PATH: -2,
  ERR_INVALID_ARGS: -10,
  RESOURCE_ENERGY: "energy",
  STRUCTURE_SPAWN: "spawn",
  STRUCTURE_EXTENSION: "extension",
  STRUCTURE_CONTAINER: "container",
  STRUCTURE_STORAGE: "storage",
  STRUCTURE_LINK: "link",
  STRUCTURE_ROAD: "road",
  STRUCTURE_RAMPART: "rampart",
  STRUCTURE_WALL: "constructedWall",
  STRUCTURE_LAB: "lab",
  STRUCTURE_TERMINAL: "terminal",
  STRUCTURE_TOWER: "tower",
  STRUCTURE_KEEPER_LAIR: "keeperLair",
  STRUCTURE_PORTAL: "portal",
  STRUCTURE_INVADER_CORE: "invaderCore",
  TERRAIN_MASK_WALL: 1,
  TERRAIN_MASK_SWAMP: 2,
  CREEP_LIFE_TIME: 1500,
  CREEP_CLAIM_LIFE_TIME: 600,
  TOWER_CAPACITY: 1000,
  WORK: "work",
  CARRY: "carry",
  MOVE: "move",
  CLAIM: "claim",
  ATTACK: "attack",
  RANGED_ATTACK: "ranged_attack",
  HEAL: "heal",
  RANGED_ATTACK_POWER: 10,
  HEAL_POWER: 12,
  TOUGH: "tough"
};

interface RoomSpec {
  my?: boolean;
  level?: number;
  budget?: number;
  spawn?: boolean;
  sources?: { id?: string; x: number; y: number }[];
  walls?: { x: number; y: number; hits?: number }[];
  storageEnergy?: number;
  terminalEnergy?: number;
  containerEnergy?: number;
  ruinEnergy?: number;
  droppedEnergy?: number;
  spawnSites?: { id?: string; progress: number; x?: number; y?: number }[];
  creeps?: { name: string; parts: string[]; energy?: number; x?: number; y?: number }[];
  hostiles?: { id?: string; owner: string; parts?: string[]; hits?: number; ticksToLive?: number }[];
}

function makePos(roomName: string, x: number, y: number): any {
  return {
    x,
    y,
    roomName,
    inRangeTo(ox: number | { x: number; y: number }, oy?: number, range?: number) {
      if (typeof ox === "object") {
        const r = oy ?? 1;
        return Math.max(Math.abs(x - ox.x), Math.abs(y - ox.y)) <= r;
      }
      return Math.max(Math.abs(x - ox), Math.abs(y - (oy ?? 0))) <= (range ?? 1);
    },
    getRangeTo(ox: number | { pos?: { x: number; y: number }; x?: number; y?: number }, oy?: number) {
      if (typeof ox === "object") {
        const p = ox.pos ?? ox;
        return Math.max(Math.abs(x - (p.x ?? 0)), Math.abs(y - (p.y ?? 0)));
      }
      return Math.max(Math.abs(x - ox), Math.abs(y - (oy ?? 0)));
    }
  };
}

function makeStore(energy: number, capacity = 1000000): any {
  return {
    energy,
    getUsedCapacity: (r: string) => (r === "energy" ? energy : 0),
    getFreeCapacity: (r: string) => (r === "energy" ? Math.max(0, capacity - energy) : 0)
  };
}

function makeRoom(name: string, spec: RoomSpec): any {
  const my = spec.my ?? true;
  const ctrl: any = {
    id: `c_${name}`,
    my,
    owner: my ? { username: "me" } : undefined,
    level: spec.level ?? (my ? 4 : 0),
    progress: 0,
    progressTotal: 1000,
    pos: makePos(name, 25, 15),
    room: undefined as any
  };
  const allStructures: any[] = [];
  const myStructures: any[] = [];
  const mySpawns: any[] = [];
  if (spec.spawn) {
    const sp = {
      id: `sp_${name}`,
      name: `Sp_${name}`,
      my: true,
      owner: { username: "me" },
      structureType: "spawn",
      pos: makePos(name, 25, 25),
      store: makeStore(300, 300),
      isActive: () => true
    };
    allStructures.push(sp);
    myStructures.push(sp);
    mySpawns.push(sp);
  }
  if (spec.storageEnergy !== undefined) {
    const st = {
      id: `st_${name}`,
      my: true,
      owner: { username: "me" },
      structureType: "storage",
      pos: makePos(name, 26, 25),
      store: makeStore(spec.storageEnergy, 1000000),
      isActive: () => true
    };
    allStructures.push(st);
    myStructures.push(st);
  }
  if (spec.terminalEnergy !== undefined) {
    const term = {
      id: `term_${name}`,
      my: true,
      owner: { username: "me" },
      structureType: "terminal",
      pos: makePos(name, 27, 25),
      store: makeStore(spec.terminalEnergy, 300000),
      isActive: () => true
    };
    allStructures.push(term);
    myStructures.push(term);
  }
  if (spec.containerEnergy !== undefined) {
    allStructures.push({
      id: `cont_${name}`,
      structureType: "container",
      pos: makePos(name, 20, 20),
      store: makeStore(spec.containerEnergy, 2000)
    });
  }
  for (const [i, w] of (spec.walls ?? []).entries()) {
    allStructures.push({
      id: `wall_${name}_${i}`,
      structureType: "constructedWall",
      hits: w.hits ?? 10000,
      hitsMax: 300000000,
      pos: makePos(name, w.x, w.y)
    });
  }
  const sources = (spec.sources ?? []).map((s, i) => ({
    id: s.id ?? `s_${name}_${i}`,
    pos: makePos(name, s.x, s.y),
    energyCapacity: 3000
  }));
  const sites = (spec.spawnSites ?? []).map((s, i) => ({
    id: s.id ?? `site_${name}_${i}`,
    structureType: "spawn",
    progress: s.progress,
    progressTotal: 15000,
    pos: makePos(name, s.x ?? 22 + i, s.y ?? 22)
  }));
  const drops =
    spec.droppedEnergy !== undefined
      ? [{ id: `drop_${name}`, resourceType: "energy", amount: spec.droppedEnergy, pos: makePos(name, 24, 24) }]
      : [];
  const ruins =
    spec.ruinEnergy !== undefined
      ? [{ id: `ruin_${name}`, pos: makePos(name, 23, 23), store: makeStore(spec.ruinEnergy, 100000) }]
      : [];
  const myCreeps = (spec.creeps ?? []).map(c => ({
    id: c.name,
    name: c.name,
    my: true,
    body: c.parts.map(type => ({ type, hits: 100 })),
    hits: c.parts.length * 100,
    hitsMax: c.parts.length * 100,
    ticksToLive: 1000,
    memory: {},
    pos: makePos(name, c.x ?? 25, c.y ?? 25),
    store: makeStore(c.energy ?? 0, c.parts.filter(p => p === "carry").length * 50),
    getActiveBodyparts: (type: string) => c.parts.filter(p => p === type).length
  }));
  const hostiles = (spec.hostiles ?? []).map((h, i) => {
    const parts = h.parts ?? ["attack"];
    return {
      id: h.id ?? `foe_${name}_${i}`,
      owner: { username: h.owner },
      body: parts.map(type => ({ type, hits: 100 })),
      hits: h.hits ?? parts.length * 100,
      hitsMax: parts.length * 100,
      ticksToLive: h.ticksToLive ?? 300,
      pos: makePos(name, 10 + i, 10),
      getActiveBodyparts: (type: string) => parts.filter(p => p === type).length
    };
  });
  const room: any = {
    name,
    controller: ctrl,
    storage: allStructures.find(s => s.structureType === "storage"),
    terminal: allStructures.find(s => s.structureType === "terminal"),
    energyAvailable: spec.budget ?? 800,
    energyCapacityAvailable: spec.budget ?? 800,
    getEventLog: () => [],
    find(type: number, opts?: { filter?: (x: any) => boolean }) {
      let list: any[] = [];
      if (type === GLOBALS.FIND_MY_SPAWNS) list = mySpawns;
      else if (type === GLOBALS.FIND_MY_STRUCTURES) list = myStructures;
      else if (type === GLOBALS.FIND_STRUCTURES) list = allStructures;
      else if (type === GLOBALS.FIND_SOURCES) list = sources;
      else if (type === GLOBALS.FIND_MY_CONSTRUCTION_SITES) list = sites;
      else if (type === GLOBALS.FIND_DROPPED_RESOURCES) list = drops;
      else if (type === GLOBALS.FIND_RUINS) list = ruins;
      else if (type === GLOBALS.FIND_MY_CREEPS) list = myCreeps;
      else if (type === GLOBALS.FIND_HOSTILE_CREEPS) list = hostiles;
      else if (type === GLOBALS.FIND_TOMBSTONES) list = [];
      else if (type === GLOBALS.FIND_MINERALS) list = [];
      return opts?.filter ? list.filter(opts.filter) : list;
    }
  };
  ctrl.room = room;
  for (const c of myCreeps) (c as any).room = room;
  return room;
}

describe("REBUILD-HOPELESS lostRooms()", () => {
  const srcDir = path.resolve(__dirname, "../../src/ops");
  const modPaths = ["nodes", "rooms", "farWalk", "paths"].map(m => require.resolve(path.join(srcDir, m)));
  const g = global as any;
  const saved: Record<string, any> = {};
  let savedModules: Map<string, NodeModule | undefined>;
  let nextTick = 2000;

  beforeEach(() => {
    for (const k of Object.keys(GLOBALS)) {
      saved[k] = g[k];
      g[k] = GLOBALS[k];
    }
    saved.Game = g.Game;
    saved.Memory = g.Memory;
    savedModules = new Map(modPaths.map(p => [p, require.cache[p]]));
    for (const p of modPaths) delete require.cache[p];
  });

  afterEach(() => {
    for (const [p, mod] of savedModules.entries()) {
      if (mod) require.cache[p] = mod;
      else delete require.cache[p];
    }
    for (const k of Object.keys(GLOBALS)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
    if (saved.Game === undefined) delete g.Game;
    else g.Game = saved.Game;
    if (saved.Memory === undefined) delete g.Memory;
    else g.Memory = saved.Memory;
  });

  function setup(opts: {
    rooms: Record<string, RoomSpec>;
    exits?: Record<string, Record<string, string>>;
    gclLevel?: number | null;
    opsPlans?: Record<string, any>;
    opsRooms?: Record<string, any>;
    opsFoes?: Record<string, any>;
    terrain?: Record<string, Paint>;
  }): void {
    for (const p of modPaths) delete require.cache[p];
    nextTick += 10;
    const rooms: Record<string, any> = {};
    const spawns: Record<string, any> = {};
    const creeps: Record<string, any> = {};
    for (const [name, spec] of Object.entries(opts.rooms)) {
      const room = makeRoom(name, spec);
      rooms[name] = room;
      for (const s of room.find(GLOBALS.FIND_MY_SPAWNS)) spawns[s.name] = s;
      for (const c of room.find(GLOBALS.FIND_MY_CREEPS)) creeps[c.name] = c;
    }
    g.Memory = {
      opsWorld: {},
      opsRooms: opts.opsRooms ?? {},
      ...(opts.opsFoes ? { opsFoes: opts.opsFoes } : {})
    };
    const { getOpsPlans, resetEphemeralMemory } = require("../../src/ops/ambient");
    resetEphemeralMemory();
    Object.assign(getOpsPlans(), opts.opsPlans ?? {});
    const dirFor = (x: number, y: number): string | null =>
      y === 0 ? "1" : x === 49 ? "3" : y === 49 ? "5" : x === 0 ? "7" : null;
    const roomTerrain = (name: string): Paint => {
      const custom = opts.terrain?.[name];
      if (custom) return custom;
      if (!opts.rooms[name]) return () => 1;
      const roomExits = opts.exits?.[name] ?? {};
      return (x: number, y: number): number => {
        const dir = dirFor(x, y);
        if (!dir) return 0;
        return roomExits[dir] ? 0 : 1;
      };
    };
    g.Game = {
      time: nextTick,
      rooms,
      spawns,
      creeps,
      gcl: { level: opts.gclLevel ?? 2 },
      map: {
        getRoomTerrain: (name: string) => ({ get: roomTerrain(name) }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: (name: string) => opts.exits?.[name] ?? {}
      },
      market: { getHistory: () => [], getAllOrders: () => [] },
      getObjectById: () => null,
      cpu: { getUsed: () => 0 }
    };
  }

  function lostNames(): string[] {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { lostRooms } = require(modPaths[0]);
    return lostRooms()
      .map((c: any) => c.room.name)
      .sort();
  }

  it("unclaims a hopeless 0-source spawnless room at GCL limit even when adjacent to a standing home", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, sources: [{ x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [] }
      },
      exits: { W1N1: { "7": "W2N1" }, W2N1: { "3": "W1N1" } },
      gclLevel: 2
    });
    assert.deepEqual(lostNames(), ["W2N1"]);
  });

  it("unclaims an unreachable spawnless room with sources at GCL limit when no local rebuild exists", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, sources: [{ x: 10, y: 10 }] },
        W5N5: { spawn: false, sources: [{ x: 20, y: 20 }], spawnSites: [{ progress: 0 }] }
      },
      exits: {},
      gclLevel: 2
    });
    assert.deepEqual(lostNames(), ["W5N5"]);
  });

  it("keeps a hopeless spawnless room when below GCL limit", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, sources: [{ x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [] }
      },
      exits: {},
      gclLevel: 3
    });
    assert.deepEqual(lostNames(), []);
  });

  it("keeps a hopeless spawnless room when Game.gcl.level is 0", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, sources: [{ x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [] }
      },
      exits: {},
      gclLevel: 0
    });
    assert.deepEqual(lostNames(), []);
  });

  it("never drops the last owned room", () => {
    setup({
      rooms: {
        W1N1: { spawn: false, sources: [] }
      },
      exits: {},
      gclLevel: 1
    });
    assert.deepEqual(lostNames(), []);
  });

  it("never drops a room that has a standing spawn", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, sources: [] },
        W2N1: { spawn: true, sources: [] }
      },
      exits: {},
      gclLevel: 2
    });
    assert.deepEqual(lostNames(), []);
  });

  it("keeps a spawnless room when a reachable standing home sponsors it via colony or active ops", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, budget: 300, sources: [{ x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [{ x: 20, y: 20 }] }
      },
      exits: { W1N1: { "7": "W2N1" }, W2N1: { "3": "W1N1" } },
      gclLevel: 2,
      opsPlans: {
        W1N1: { tick: 1, room: "W1N1", colony: "W2N1", ops: [], chains: [] }
      }
    });
    assert.deepEqual(lostNames(), []);

    setup({
      rooms: {
        W1N1: { spawn: true, budget: 300, sources: [{ x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [] }
      },
      exits: { W1N1: { "7": "W2N1" }, W2N1: { "3": "W1N1" } },
      gclLevel: 2,
      opsPlans: {
        W1N1: {
          tick: 1,
          room: "W1N1",
          ops: [
            { kind: "build", inputs: { site: { room: "W2N1", structureType: "spawn" } } }
          ],
          chains: []
        }
      }
    });
    assert.deepEqual(lostNames(), []);

    setup({
      rooms: {
        W1N1: { spawn: true, budget: 300, sources: [{ x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [] }
      },
      exits: { W1N1: { "7": "W2N1" }, W2N1: { "3": "W1N1" } },
      gclLevel: 2,
      opsPlans: {
        W1N1: {
          tick: 1,
          room: "W1N1",
          ops: [
            { kind: "work", inputs: { controllerNodeId: "ctrl:c_W2N1" } }
          ],
          chains: []
        }
      }
    });
    assert.deepEqual(lostNames(), []);

    setup({
      rooms: {
        W1N1: { spawn: true, budget: 300, sources: [{ x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [] }
      },
      exits: { W1N1: { "7": "W2N1" }, W2N1: { "3": "W1N1" } },
      gclLevel: 2,
      opsPlans: {
        W1N1: {
          tick: 1,
          room: "W1N1",
          ops: [
            { kind: "claim", inputs: { controllerNodeId: "ctrl:c_W2N1" } }
          ],
          chains: []
        }
      }
    });
    assert.deepEqual(lostNames(), []);
  });

  it("ignores retiring ops, non-spawn build ops, unreachable plans, and 0-source colony entries", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, budget: 300, sources: [{ x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [] },
        W3N1: { spawn: false, sources: [] },
        W4N4: { spawn: false, sources: [{ x: 20, y: 20 }] }
      },
      exits: { W1N1: { "7": "W2N1" }, W2N1: { "3": "W1N1", "7": "W3N1" }, W3N1: { "3": "W2N1" } },
      gclLevel: 4,
      opsPlans: {
        W1N1: {
          tick: 1,
          room: "W1N1",
          colony: "W2N1",
          ops: [
            { kind: "build", retiring: true, inputs: { site: { room: "W2N1", structureType: "spawn" } } },
            { kind: "build", inputs: { site: { room: "W3N1", structureType: "road" } } },
            { kind: "build", inputs: { site: { room: "W4N4", structureType: "spawn" } } }
          ],
          chains: []
        }
      }
    });
    assert.deepEqual(lostNames(), ["W2N1", "W3N1", "W4N4"]);
  });

  it("keeps a spawnless room when a standing home can sponsor its unsealed source via readRealm even without Memory.opsPlans", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, budget: 800, sources: [{ x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [{ x: 20, y: 20 }] }
      },
      exits: { W1N1: { "7": "W2N1" }, W2N1: { "3": "W1N1" } },
      gclLevel: 2
    });
    assert.deepEqual(lostNames(), []);
  });

  it("unclaims a spawnless room whose only source is walled shut when unsponsored and without pioneers", () => {
    const walls = [
      { x: 19, y: 19 },
      { x: 20, y: 19 },
      { x: 21, y: 19 },
      { x: 19, y: 20 },
      { x: 21, y: 20 },
      { x: 19, y: 21 },
      { x: 20, y: 21 },
      { x: 21, y: 21 }
    ];
    setup({
      rooms: {
        W1N1: { spawn: true, budget: 800, sources: [{ x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [{ x: 20, y: 20 }], walls }
      },
      exits: { W1N1: { "7": "W2N1" }, W2N1: { "3": "W1N1" } },
      gclLevel: 2
    });
    assert.deepEqual(lostNames(), ["W2N1"]);
  });

  it("keeps a spawnless room with a spawn construction site progress > 0", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, sources: [{ x: 10, y: 10 }] },
        W5N5: { spawn: false, sources: [], spawnSites: [{ progress: 1 }] }
      },
      exits: {},
      gclLevel: 2
    });
    assert.deepEqual(lostNames(), []);
  });

  it("keeps a spawnless room with a local WORK pioneer and reachable source or usable energy, and drops it without either", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, sources: [{ x: 10, y: 10 }] },
        W5N5: {
          spawn: false,
          sources: [{ x: 20, y: 20 }],
          creeps: [{ name: "p1", parts: ["work", "carry", "move"] }]
        },
        W6N6: {
          spawn: false,
          sources: [],
          droppedEnergy: 200,
          creeps: [{ name: "p2", parts: ["work", "carry", "move"] }]
        },
        W7N7: {
          spawn: false,
          sources: [],
          creeps: [{ name: "p3", parts: ["work", "carry", "move"], energy: 50 }]
        },
        W8N8: {
          spawn: false,
          sources: [],
          containerEnergy: 500,
          creeps: [{ name: "p4", parts: ["work", "carry", "move"] }]
        },
        W9N9: {
          spawn: false,
          sources: [],
          creeps: [{ name: "p5", parts: ["work", "carry", "move"], energy: 0 }]
        }
      },
      exits: {},
      gclLevel: 6
    });
    assert.deepEqual(lostNames(), ["W9N9"]);
  });

  it("preserves raided-bare unclaim even below GCL limit and even with pioneers or progress", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, sources: [{ x: 10, y: 10 }] },
        W2N1: {
          spawn: false,
          sources: [{ x: 20, y: 20 }],
          spawnSites: [{ progress: 5000 }],
          creeps: [{ name: "p1", parts: ["work", "carry", "move"], energy: 50 }],
          hostiles: [{ owner: "enemy", parts: ["attack"] }]
        }
      },
      exits: { W1N1: { "7": "W2N1" }, W2N1: { "3": "W1N1" } },
      gclLevel: 5,
      opsFoes: { enemy: 1 }
    });
    assert.deepEqual(lostNames(), ["W2N1"]);
  });

  it("during a shard-wide spawnless wipe at GCL limit, keeps base and rooms with WORK pioneers while dropping dead rooms including bare/storage rooms", () => {
    setup({
      rooms: {
        W1S32: {
          spawn: false,
          sources: [{ x: 20, y: 20 }],
          spawnSites: [{ progress: 4000 }],
          creeps: [{ name: "p1", parts: ["work", "carry", "move"] }]
        },
        W2S32: {
          spawn: false,
          sources: [{ x: 20, y: 20 }],
          creeps: [{ name: "p2", parts: ["work", "carry", "move"] }]
        },
        W3S32: { spawn: false, sources: [{ x: 20, y: 20 }] },
        W4S32: { spawn: false, sources: [], storageEnergy: 50000, terminalEnergy: 10000 }
      },
      exits: {},
      gclLevel: 4
    });
    assert.deepEqual(lostNames(), ["W3S32", "W4S32"]);
  });

  it("during a shard-wide wipe with zero pioneers and zero progress, keeps the chosen base room instead of dropping all rooms", () => {
    setup({
      rooms: {
        W1S32: { spawn: false, sources: [{ x: 20, y: 20 }] },
        W2S32: {
          spawn: false,
          sources: [
            { x: 15, y: 20 },
            { x: 35, y: 20 }
          ]
        }
      },
      exits: {},
      gclLevel: 2
    });
    assert.deepEqual(lostNames(), ["W1S32"]);
  });

  it("keeps owned spawnless rooms targeted by active mine, haul, or roadHaul ops while unclaiming an unmined hopeless room at GCL limit", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, budget: 300, sources: [{ id: "srcHome", x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [{ id: "srcMine", x: 20, y: 20 }] },
        W1N2: { spawn: false, sources: [{ id: "srcHaul", x: 20, y: 20 }] },
        W0N1: { spawn: false, sources: [{ id: "srcRoad", x: 20, y: 20 }] },
        W1N0: { spawn: false, sources: [{ id: "srcIdle", x: 20, y: 20 }] }
      },
      exits: {
        W1N1: { "7": "W2N1", "1": "W1N2", "3": "W0N1", "5": "W1N0" },
        W2N1: { "3": "W1N1" },
        W1N2: { "5": "W1N1" },
        W0N1: { "7": "W1N1" },
        W1N0: { "1": "W1N1" }
      },
      gclLevel: 5,
      opsPlans: {
        W1N1: {
          tick: 1,
          room: "W1N1",
          ops: [
            { kind: "mine", inputs: { sourceNodeId: "src:srcMine" } },
            { kind: "haul", inputs: { supply: { at: "src:srcHaul" }, toNodeId: "bank:W1N1" } },
            { kind: "roadHaul", inputs: { supply: { at: "src:srcRoad" }, toNodeId: "bank:W1N1" } }
          ],
          chains: []
        }
      }
    });
    assert.deepEqual(lostNames(), ["W1N0"]);
  });

  it("ignores retiring or unreachable mine, haul, and roadHaul ops", () => {
    setup({
      rooms: {
        W1N1: { spawn: true, budget: 300, sources: [{ id: "srcHome", x: 10, y: 10 }] },
        W2N1: { spawn: false, sources: [{ id: "srcRetMine", x: 20, y: 20 }] },
        W1N2: { spawn: false, sources: [{ id: "srcRetHaul", x: 20, y: 20 }] },
        W0N1: { spawn: false, sources: [{ id: "srcRetRoad", x: 20, y: 20 }] },
        W6N6: { spawn: false, sources: [{ id: "srcFarMine", x: 20, y: 20 }] }
      },
      exits: {
        W1N1: { "7": "W2N1", "1": "W1N2", "3": "W0N1" },
        W2N1: { "3": "W1N1" },
        W1N2: { "5": "W1N1" },
        W0N1: { "7": "W1N1" }
      },
      gclLevel: 5,
      opsPlans: {
        W1N1: {
          tick: 1,
          room: "W1N1",
          ops: [
            { kind: "mine", retiring: true, inputs: { sourceNodeId: "src:srcRetMine" } },
            { kind: "haul", retiring: true, inputs: { supply: { at: "src:srcRetHaul" }, toNodeId: "bank:W1N1" } },
            { kind: "roadHaul", retiring: true, inputs: { supply: { at: "src:srcRetRoad" }, toNodeId: "bank:W1N1" } },
            { kind: "mine", inputs: { sourceNodeId: "src:srcFarMine" } }
          ],
          chains: []
        }
      }
    });
    assert.deepEqual(lostNames(), ["W0N1", "W1N2", "W2N1", "W6N6"]);
  });

  it("keeps an owned spawnless room listed in realm.claimMine at GCL limit when reachable from a standing hub", () => {
    const coloniesPath = require.resolve(path.join(srcDir, "colonies"));
    const savedColonies = require.cache[coloniesPath];
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const realColonies = require(coloniesPath);
      require.cache[coloniesPath] = {
        ...(savedColonies as NodeModule),
        id: coloniesPath,
        filename: coloniesPath,
        loaded: true,
        exports: {
          ...realColonies,
          claimMineTargets: () => ({
            W1N1: [{ room: "W2N1", controllerNodeId: "ctrl:c_W2N1", sources: 1, owned: true }]
          })
        }
      } as NodeModule;
      setup({
        rooms: {
          W1N1: { spawn: true, budget: 300, sources: [{ x: 10, y: 10 }] },
          W2N1: { spawn: false, sources: [{ x: 20, y: 20 }] },
          W3N1: { spawn: false, sources: [{ x: 20, y: 20 }] }
        },
        exits: {
          W1N1: { "7": "W2N1", "3": "W3N1" },
          W2N1: { "3": "W1N1" },
          W3N1: { "7": "W1N1" }
        },
        gclLevel: 3
      });
      assert.deepEqual(lostNames(), ["W3N1"]);
    } finally {
      if (savedColonies) require.cache[coloniesPath] = savedColonies;
      else delete require.cache[coloniesPath];
    }
  });
});

describe("outposts.ts runOutposts() skips newly unclaimed rooms", () => {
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
  const keys = [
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

  beforeEach(() => {
    savedGlobals = {};
    for (const k of keys) savedGlobals[k] = g[k];
    g.RoomPosition = class {
      public constructor(public x: number, public y: number, public roomName: string) {}
      public getRangeTo(): number {
        return 1;
      }
    };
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
    for (const k of keys) {
      if (savedGlobals[k] === undefined) delete g[k];
      else g[k] = savedGlobals[k];
    }
  });

  it("does not place a spawn site on a room unclaimed earlier in the same tick", () => {
    const r1: any = { name: "W1S32", controller: { id: "c1", my: true }, find: () => [] };
    const r2: any = { name: "W2S32", controller: { id: "c2", my: true }, find: () => [] };
    r1.controller.room = r1;
    r2.controller.room = r2;
    const creep: any = {
      id: "p1",
      name: "p1",
      body: [{ type: "work" }, { type: "carry" }, { type: "move" }],
      room: r1,
      memory: {},
      getActiveBodyparts: (t: string) => (t === "work" || t === "carry" || t === "move" ? 1 : 0)
    };
    const marked: string[] = [];
    const unclaimed: string[] = [];
    g.Game = { time: 10, spawns: {}, rooms: { W1S32: r1, W2S32: r2 }, creeps: { p1: creep } };
    const stub = (id: string, exports: any): void => {
      require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
    };
    stub(nodesPath, {
      bestLand: () => null,
      newsOf: () => ({}),
      readBase: () => ({
        controller: { id: "ctrl:W1S32", kind: "controller", room: "W1S32", x: 25, y: 25, spots: 3 },
        sources: [{ id: "src:W1S32:0", kind: "source", room: "W1S32", x: 10, y: 10, spots: 2 }],
        site: undefined,
        standing: false,
        rooms: 2
      }),
      lostRooms: () => [r2.controller],
      readOutposts: () => [],
      worldNodes: () => ({
        "ctrl:W1S32": { id: "ctrl:W1S32", kind: "controller", room: "W1S32", x: 25, y: 25, spots: 3 },
        "src:W1S32:0": { id: "src:W1S32:0", kind: "source", room: "W1S32", x: 10, y: 10, spots: 2 },
        "ctrl:W2S32": { id: "ctrl:W2S32", kind: "controller", room: "W2S32", x: 25, y: 25, spots: 3 },
        "src:W2S32:0": { id: "src:W2S32:0", kind: "source", room: "W2S32", x: 10, y: 10, spots: 2 }
      })
    });
    stub(opsPath, {
      runClaim: () => {},
      runPioneer: () => {},
      runScout: () => {},
      runUnclaim: (ctrl: any) => {
        unclaimed.push(ctrl.room.name);
        return true;
      }
    });
    stub(placementPath, { planSpawnSpot: () => ({ x: 20, y: 20 }) });
    stub(shardsPath, { NEWS_EVERY: 50, splitCpu: () => {}, tellNews: () => {} });
    stub(sitesPath, { markFirstSpawn: (room: any) => marked.push(room.name) });

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require(outpostsPath).runOutposts();
    assert.deepEqual(unclaimed, ["W2S32"]);
    assert.deepEqual(marked, ["W1S32"]);
  });
});
