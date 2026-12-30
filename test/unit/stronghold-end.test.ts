/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";

const globals: Record<string, any> = {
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
  STRUCTURE_LAB: "lab",
  STRUCTURE_TERMINAL: "terminal",
  STRUCTURE_TOWER: "tower",
  STRUCTURE_KEEPER_LAIR: "keeperLair",
  STRUCTURE_PORTAL: "portal",
  STRUCTURE_INVADER_CORE: "invaderCore",
  STRUCTURE_WALL: "constructedWall",
  EFFECT_INVULNERABILITY: 1001,
  EFFECT_COLLAPSE_TIMER: 1002,
  TERRAIN_MASK_WALL: 1,
  TERRAIN_MASK_SWAMP: 2,
  CREEP_LIFE_TIME: 1500,
  CREEP_CLAIM_LIFE_TIME: 600,
  TOWER_CAPACITY: 1000,
  ATTACK: "attack",
  RANGED_ATTACK: "ranged_attack",
  HEAL: "heal",
  RANGED_ATTACK_POWER: 10,
  HEAL_POWER: 12,
  TOUGH: "tough"
};

const CLOSED_FOR_GOOD = 1e9;
const CLOSED_BY_PLAYER = 20000;

function mkRoom(
  name: string,
  opts: {
    owned?: boolean;
    spawn?: { x: number; y: number; name: string };
    ctrl?: { id: string; x: number; y: number; my?: boolean; owner?: string };
    sources?: { id: string; x: number; y: number }[];
    structures?: any[];
  } = {}
): any {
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
    [globals.RESOURCE_ENERGY]: energy,
    getUsedCapacity: (r?: string) => (r === undefined || r === "energy" ? energy : 0),
    getFreeCapacity: () => free
  });
  const spawnObj = opts.spawn
    ? {
        id: `sp_${opts.spawn.name}`,
        name: opts.spawn.name,
        owner: { username: "me" },
        structureType: "spawn",
        pos: pos(opts.spawn.x, opts.spawn.y),
        store: mkStore(300, 0),
        isActive: () => true
      }
    : undefined;
  const ctrlObj = opts.ctrl
    ? {
        id: opts.ctrl.id,
        my: opts.ctrl.my ?? opts.owned ?? false,
        owner: opts.ctrl.owner ? { username: opts.ctrl.owner } : opts.owned ? { username: "me" } : undefined,
        level: opts.owned ? 4 : 0,
        progress: 0,
        progressTotal: 1000,
        pos: pos(opts.ctrl.x, opts.ctrl.y)
      }
    : undefined;
  const srcObjs = (opts.sources ?? []).map(s => ({ id: s.id, pos: pos(s.x, s.y), energyCapacity: 3000 }));
  const allStructures = [
    ...(spawnObj ? [spawnObj] : []),
    ...(opts.structures ?? []).map(s => ({ ...s, pos: pos(s.x ?? 25, s.y ?? 25) }))
  ];
  const findMap: Record<number, any[]> = {
    [globals.FIND_SOURCES]: srcObjs,
    [globals.FIND_MY_SPAWNS]: spawnObj ? [spawnObj] : [],
    [globals.FIND_MY_STRUCTURES]: spawnObj ? [spawnObj] : [],
    [globals.FIND_STRUCTURES]: allStructures,
    [globals.FIND_DROPPED_RESOURCES]: [],
    [globals.FIND_MY_CONSTRUCTION_SITES]: [],
    [globals.FIND_HOSTILE_CREEPS]: [],
    [globals.FIND_MINERALS]: [],
    [globals.FIND_MY_CREEPS]: [],
    [globals.FIND_TOMBSTONES]: []
  };
  return {
    name,
    controller: ctrlObj,
    energyAvailable: 300,
    energyCapacityAvailable: 300,
    storage: undefined,
    terminal: undefined,
    find: (type: number) => findMap[type] ?? []
  };
}

function makeExits(neighbors: Record<string, Record<number, string>>) {
  return (room: string): Record<string, string> => {
    const raw = neighbors[room] ?? {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) out[k] = v;
    return out;
  };
}

function setupGame(
  time: number,
  rooms: Record<string, any>,
  neighbors: Record<string, Record<number, string>>,
  memory: Record<string, any> = {}
) {
  const g = global as any;
  const terrainFor = (room: string) => ({
    get: (x: number, y: number) => {
      const exits = neighbors[room] ?? {};
      if (x === 0) return exits[globals.FIND_EXIT_LEFT] && y >= 20 && y <= 30 ? 0 : 1;
      if (x === 49) return exits[globals.FIND_EXIT_RIGHT] && y >= 20 && y <= 30 ? 0 : 1;
      if (y === 0) return exits[globals.FIND_EXIT_TOP] && x >= 20 && x <= 30 ? 0 : 1;
      if (y === 49) return exits[globals.FIND_EXIT_BOTTOM] && x >= 20 && x <= 30 ? 0 : 1;
      return 0;
    }
  });
  g.Memory = memory;
  g.Game = {
    time,
    rooms,
    creeps: {},
    spawns: {},
    gcl: { level: 2, progress: 0, progressTotal: 1000 },
    shard: { name: "shard0" },
    map: {
      describeExits: makeExits(neighbors),
      getRoomStatus: () => ({ status: "normal" }),
      getRoomTerrain: (name: string) => terrainFor(name)
    }
  };
}

describe("STRONGHOLD-END", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const savedKeys = [...Object.keys(globals), "Game", "Memory"];

  before(() => {
    for (const k of savedKeys) saved[k] = g[k];
    for (const [k, v] of Object.entries(globals)) g[k] = v;
  });

  after(() => {
    for (const k of savedKeys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  const homeOf = (name: string) =>
    mkRoom(name, {
      owned: true,
      spawn: { x: 25, y: 25, name: `Spawn_${name}` },
      ctrl: { id: `ctrl_${name}`, x: 25, y: 10, my: true, owner: "me" },
      sources: [{ id: `src_${name}`, x: 15, y: 25 }]
    });

  it("closes a stronghold room until Game.time + ticksRemaining, skips it while closed, and reopens it at closedUntil", () => {
    const HOME = "W21N21";
    const SH = "W22N21";
    const neighbors = {
      [HOME]: { [globals.FIND_EXIT_LEFT]: SH },
      [SH]: { [globals.FIND_EXIT_RIGHT]: HOME }
    };
    const memory: Record<string, any> = {};
    const home = homeOf(HOME);
    const shRoom = mkRoom(SH, {
      ctrl: { id: `ctrl_${SH}`, x: 25, y: 10, my: false, owner: "Invader" },
      sources: [{ id: `src_${SH}`, x: 25, y: 25 }],
      structures: [
        {
          structureType: globals.STRUCTURE_INVADER_CORE,
          level: 2,
          hits: 100000,
          effects: [
            { effect: globals.EFFECT_INVULNERABILITY, ticksRemaining: 200 },
            { effect: globals.EFFECT_COLLAPSE_TIMER, ticksRemaining: 1200 }
          ]
        }
      ]
    });

    setupGame(1000, { [HOME]: home, [SH]: shRoom }, neighbors, memory);
    buildNodeGraph(home);
    assert.equal(memory.opsRooms?.[SH]?.closedUntil, 2200);

    setupGame(1500, { [HOME]: home }, neighbors, memory);
    assert.notInclude(buildNodeGraph(home).unseen, SH);

    setupGame(2199, { [HOME]: home }, neighbors, memory);
    assert.notInclude(buildNodeGraph(home).unseen, SH);

    setupGame(2200, { [HOME]: home }, neighbors, memory);
    assert.include(buildNodeGraph(home).unseen, SH);

    const clearedSh = mkRoom(SH, {
      ctrl: { id: `ctrl_${SH}`, x: 25, y: 10, my: false },
      sources: [{ id: `src_${SH}`, x: 25, y: 25 }],
      structures: []
    });
    setupGame(2210, { [HOME]: home, [SH]: clearedSh }, neighbors, memory);
    buildNodeGraph(home);
    assert.isUndefined(memory.opsRooms?.[SH]?.closedUntil);
    assert.isFalse(memory.opsWorld?.[`ctrl:ctrl_${SH}`]?.taken);

    setupGame(2211, { [HOME]: home }, neighbors, memory);
    assert.notInclude(buildNodeGraph(home).unseen, SH);
  });

  it("falls back to CLOSED_FOR_GOOD when a stronghold has no positive EFFECT_COLLAPSE_TIMER", () => {
    const HOME = "W21N23";
    const cases: { name: string; exit: number; back: number; effects?: any[] }[] = [
      { name: "W22N23", exit: globals.FIND_EXIT_LEFT, back: globals.FIND_EXIT_RIGHT },
      {
        name: "W20N23",
        exit: globals.FIND_EXIT_RIGHT,
        back: globals.FIND_EXIT_LEFT,
        effects: [{ effect: globals.EFFECT_INVULNERABILITY, ticksRemaining: 500 }]
      },
      {
        name: "W21N24",
        exit: globals.FIND_EXIT_TOP,
        back: globals.FIND_EXIT_BOTTOM,
        effects: [{ effect: globals.EFFECT_COLLAPSE_TIMER, ticksRemaining: 0 }]
      },
      {
        name: "W21N22",
        exit: globals.FIND_EXIT_BOTTOM,
        back: globals.FIND_EXIT_TOP,
        effects: [{ effect: globals.EFFECT_COLLAPSE_TIMER }]
      }
    ];
    for (const c of cases) {
      const neighbors = {
        [HOME]: { [c.exit]: c.name },
        [c.name]: { [c.back]: HOME }
      };
      const memory: Record<string, any> = {};
      const home = homeOf(HOME);
      const shRoom = mkRoom(c.name, {
        ctrl: { id: `ctrl_${c.name}`, x: 25, y: 10, my: false, owner: "Invader" },
        structures: [
          {
            structureType: globals.STRUCTURE_INVADER_CORE,
            level: 3,
            hits: 100000,
            ...(c.effects ? { effects: c.effects } : {})
          }
        ]
      });
      setupGame(500, { [HOME]: home, [c.name]: shRoom }, neighbors, memory);
      buildNodeGraph(home);
      assert.equal(memory.opsRooms?.[c.name]?.closedUntil, 500 + CLOSED_FOR_GOOD, c.name);

      setupGame(6000, { [HOME]: home }, neighbors, memory);
      assert.notInclude(buildNodeGraph(home).unseen, c.name, c.name);
    }
  });

  it("leaves non-stronghold player-owned room closure unchanged", () => {
    const HOME = "W21N27";
    const FOE = "W22N27";
    const neighbors = {
      [HOME]: { [globals.FIND_EXIT_LEFT]: FOE },
      [FOE]: { [globals.FIND_EXIT_RIGHT]: HOME }
    };
    const memory: Record<string, any> = {};
    const home = homeOf(HOME);
    const foeRoom = mkRoom(FOE, {
      ctrl: { id: `ctrl_${FOE}`, x: 25, y: 10, my: false, owner: "someoneElse" }
    });
    setupGame(1000, { [HOME]: home, [FOE]: foeRoom }, neighbors, memory);
    buildNodeGraph(home);
    assert.equal(memory.opsRooms?.[FOE]?.closedUntil, 1000 + CLOSED_BY_PLAYER);
  });

  it("reopens a controllerless keeper-room stronghold and surfaces its den and core once closedUntil passes", () => {
    const HOME = "W23N24";
    const SK = "W24N24";
    const neighbors = {
      [HOME]: { [globals.FIND_EXIT_LEFT]: SK },
      [SK]: { [globals.FIND_EXIT_RIGHT]: HOME }
    };
    const memory: Record<string, any> = {};
    const home = homeOf(HOME);
    home.controller.level = 7;
    home.energyCapacityAvailable = 5600;
    const skRoom = mkRoom(SK, {
      sources: [{ id: `src_${SK}`, x: 25, y: 25 }],
      structures: [
        { structureType: globals.STRUCTURE_KEEPER_LAIR, x: 27, y: 25 },
        {
          structureType: globals.STRUCTURE_INVADER_CORE,
          level: 2,
          hits: 100000,
          effects: [{ effect: globals.EFFECT_COLLAPSE_TIMER, ticksRemaining: 800 }]
        }
      ]
    });

    setupGame(1000, { [HOME]: home, [SK]: skRoom }, neighbors, memory);
    buildNodeGraph(home);
    assert.equal(memory.opsRooms?.[SK]?.closedUntil, 1800);

    memory.opsRooms[SK].core = { x: 20, y: 20, hits: 10000 };
    setupGame(1799, { [HOME]: home }, neighbors, memory);
    const closedGraph = buildNodeGraph(home);
    assert.notInclude(closedGraph.unseen, SK);
    assert.notProperty(closedGraph.dens, SK);
    assert.notProperty(closedGraph.cores, SK);

    setupGame(1800, { [HOME]: home }, neighbors, memory);
    const openGraph = buildNodeGraph(home);
    assert.include(openGraph.unseen, SK);
    assert.property(openGraph.dens, SK);
    assert.deepEqual(openGraph.cores[SK], { x: 20, y: 20, hits: 10000 });
  });
});
