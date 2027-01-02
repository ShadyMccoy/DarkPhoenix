/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph, scoreKeeperRooms } from "../../src/ops/nodes";
import { limitRooms } from "../../src/ops/paths";
import { CREEP_LIFE } from "../../src/primitives";
import { hunterBody } from "../../src/sizing";
import type { ObservedNode, ObservedRoom } from "../../src/ops/ambient";

type Paint = (x: number, y: number) => number;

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
  EFFECT_COLLAPSE_TIMER: 1002,
  TERRAIN_MASK_WALL: 1,
  TERRAIN_MASK_SWAMP: 2,
  CREEP_LIFE_TIME: 1500,
  CREEP_CLAIM_LIFE_TIME: 600,
  TOWER_CAPACITY: 1000,
  LAB_BOOST_MINERAL: 30,
  LAB_BOOST_ENERGY: 20,
  ATTACK: "attack",
  RANGED_ATTACK: "ranged_attack",
  HEAL: "heal",
  RANGED_ATTACK_POWER: 10,
  HEAL_POWER: 12,
  TOUGH: "tough",
  CARRY: "carry",
  MOVE: "move"
};

function makeOpenTerrain(exits: { top?: boolean; right?: boolean; bottom?: boolean; left?: boolean }): Paint {
  return (x, y) => {
    if (y === 0) return exits.top && x >= 15 && x <= 35 ? 0 : 1;
    if (y === 49) return exits.bottom && x >= 15 && x <= 35 ? 0 : 1;
    if (x === 0) return exits.left && y >= 15 && y <= 35 ? 0 : 1;
    if (x === 49) return exits.right && y >= 15 && y <= 35 ? 0 : 1;
    return 0;
  };
}

function makeStore(contents: Record<string, number>) {
  return {
    ...contents,
    getFreeCapacity: () => 50000,
    getUsedCapacity: (r?: string) =>
      r ? contents[r] ?? 0 : Object.values(contents).reduce((s, n) => s + n, 0)
  };
}

function makeRoom(
  name: string,
  opts: {
    owned?: boolean;
    budget?: number;
    level?: number;
    spawn?: { x: number; y: number; name: string };
    ctrl?: { id: string; x: number; y: number; my?: boolean; owner?: string; level?: number };
    sources?: { id: string; x: number; y: number; cap?: number }[];
    lairs?: { id: string; x: number; y: number }[];
    terminal?: { x: number; y: number; store?: Record<string, number>; active?: boolean };
    storage?: { x: number; y: number; store?: Record<string, number>; active?: boolean };
    labs?: { id: string; x: number; y: number; store?: Record<string, number>; mineralType?: string; active?: boolean }[];
  }
) {
  const pos = (x: number, y: number) => ({ x, y, roomName: name });
  const spawns = opts.spawn
    ? [
        {
          id: `sp_${opts.spawn.name}`,
          name: opts.spawn.name,
          owner: { username: "me" },
          structureType: "spawn",
          pos: pos(opts.spawn.x, opts.spawn.y),
          store: makeStore({ energy: 300 }),
          my: true,
          isActive: () => true
        }
      ]
    : [];
  const terminal = opts.terminal
    ? {
        id: `term_${name}`,
        structureType: "terminal",
        pos: pos(opts.terminal.x, opts.terminal.y),
        store: makeStore(opts.terminal.store ?? {}),
        my: opts.owned ?? true,
        isActive: () => opts.terminal!.active ?? true
      }
    : undefined;
  const storage = opts.storage
    ? {
        id: `stor_${name}`,
        structureType: "storage",
        pos: pos(opts.storage.x, opts.storage.y),
        store: makeStore(opts.storage.store ?? {}),
        my: opts.owned ?? true,
        isActive: () => opts.storage!.active ?? true
      }
    : undefined;
  const labs = (opts.labs ?? []).map(l => {
    const store = l.store ?? {};
    const mineralType = l.mineralType ?? Object.keys(store).find(k => k !== "energy");
    return {
      id: l.id,
      structureType: "lab",
      pos: pos(l.x, l.y),
      store: makeStore(store),
      mineralType,
      my: opts.owned ?? true,
      isActive: () => l.active ?? true
    };
  });
  const lairs = (opts.lairs ?? []).map(l => ({
    id: l.id,
    structureType: "keeperLair",
    pos: pos(l.x, l.y),
    ticksToSpawn: 100
  }));
  const ownedStructs = [
    ...spawns,
    ...(terminal ? [terminal] : []),
    ...(storage ? [storage] : []),
    ...labs
  ];
  const allStructures = [...ownedStructs, ...lairs];
  const myStructures = opts.owned ? ownedStructs : [];
  const controller = opts.ctrl
    ? {
        id: opts.ctrl.id,
        my: opts.ctrl.my ?? opts.owned,
        owner: opts.ctrl.owner ? { username: opts.ctrl.owner } : opts.owned ? { username: "me" } : undefined,
        level: opts.ctrl.level ?? opts.level ?? (opts.owned ? 6 : 0),
        progress: 0,
        progressTotal: 1000,
        pos: pos(opts.ctrl.x, opts.ctrl.y)
      }
    : undefined;
  const sources = (opts.sources ?? []).map(s => ({
    id: s.id,
    pos: pos(s.x, s.y),
    energyCapacity: s.cap ?? 4000,
    energy: s.cap ?? 4000
  }));
  return {
    name,
    controller,
    terminal,
    storage,
    energyAvailable: opts.budget ?? 2300,
    energyCapacityAvailable: opts.budget ?? 2300,
    find(type: number) {
      if (type === globals.FIND_MY_SPAWNS) return spawns;
      if (type === globals.FIND_MY_STRUCTURES) return myStructures;
      if (type === globals.FIND_STRUCTURES) return allStructures;
      if (type === globals.FIND_SOURCES) return sources;
      return [];
    },
    getEventLog: () => []
  };
}

function srcNode(id: string, room: string, x: number, y: number, energyCapacity = 4000): ObservedNode {
  return { id, kind: "source", room, x, y, spots: 8, energyCapacity };
}

function threeLabs(extraStore: Record<string, number> = {}, active = true) {
  return [
    { id: "lab1", x: 26, y: 24, store: extraStore, active },
    { id: "lab2", x: 27, y: 24, store: {}, active },
    { id: "lab3", x: 27, y: 25, store: {}, active }
  ];
}

function installWorld(opts: {
  time?: number;
  terrains: Record<string, Paint>;
  exits: Record<string, Record<string, string>>;
  rooms: Record<string, any>;
  opsRooms?: Record<string, ObservedRoom>;
  opsWorld?: Record<string, ObservedNode>;
  opsPlans?: Record<string, any>;
  creeps?: Record<string, any>;
}) {
  Object.assign(global as any, globals);
  (global as any).Memory = {
    opsRooms: opts.opsRooms ?? {},
    opsWorld: opts.opsWorld ?? {}
  };
  const { getOpsPlans, resetEphemeralMemory } = require("../../src/ops/ambient");
  resetEphemeralMemory();
  Object.assign(getOpsPlans(), opts.opsPlans ?? {});
  (global as any).Game = {
    time: opts.time ?? 1000,
    cpu: { bucket: 10000 },
    gcl: { level: 3 },
    spawns: Object.values(opts.rooms).reduce<Record<string, any>>((acc, r: any) => {
      for (const s of r.find(globals.FIND_MY_SPAWNS)) acc[s.name] = s;
      return acc;
    }, {}),
    creeps: opts.creeps ?? {},
    rooms: opts.rooms,
    map: {
      describeExits: (name: string) => opts.exits[name] ?? null,
      getRoomTerrain: (name: string) => ({
        get: (x: number, y: number) => (opts.terrains[name] ? opts.terrains[name](x, y) : 1)
      }),
      getRoomStatus: () => ({ status: "normal" }),
      getRoomLinearDistance: () => 1
    },
    market: { orders: {}, getAllOrders: () => [] }
  };
  limitRooms([], {});
}

describe("boost-rcl6-keeper", () => {
  const savedKeys = [...Object.keys(globals), "Game", "Memory"];
  let savedDescriptors: Record<string, PropertyDescriptor | undefined> = {};
  let nextTick = 2000;

  beforeEach(() => {
    savedDescriptors = {};
    for (const k of savedKeys) savedDescriptors[k] = Object.getOwnPropertyDescriptor(global, k);
    nextTick += 10;
  });

  afterEach(() => {
    for (const k of savedKeys) {
      const desc = savedDescriptors[k];
      if (desc) Object.defineProperty(global, k, desc);
      else delete (global as any)[k];
    }
    limitRooms([], {});
  });

  const HOME = "W3S5";
  const KEEPER = "W4S5";

  function setupKeeperScenario(hubOpts: Parameters<typeof makeRoom>[1]) {
    const hubRoom = makeRoom(HOME, {
      owned: true,
      budget: 2300,
      level: 6,
      spawn: { x: 20, y: 25, name: "Spawn1" },
      ctrl: { id: "ctrl_home", x: 15, y: 25, my: true, level: 6 },
      sources: [{ id: "src_home", x: 18, y: 22, cap: 3000 }],
      ...hubOpts
    });
    const keeperRoom = makeRoom(KEEPER, {
      owned: false,
      sources: [
        { id: "k1", x: 20, y: 20, cap: 4000 },
        { id: "k2", x: 30, y: 20, cap: 4000 },
        { id: "k3", x: 25, y: 30, cap: 4000 }
      ],
      lairs: [
        { id: "l1", x: 21, y: 20 },
        { id: "l2", x: 31, y: 20 },
        { id: "l3", x: 26, y: 30 }
      ]
    });
    const opsWorld: Record<string, ObservedNode> = {
      "src:k1": srcNode("src:k1", KEEPER, 20, 20),
      "src:k2": srcNode("src:k2", KEEPER, 30, 20),
      "src:k3": srcNode("src:k3", KEEPER, 25, 30)
    };
    const opsRooms: Record<string, ObservedRoom> = {
      [HOME]: { seen: nextTick },
      [KEEPER]: { seen: nextTick, guards: 3 }
    };
    installWorld({
      time: nextTick,
      terrains: {
        [HOME]: makeOpenTerrain({ left: true }),
        [KEEPER]: makeOpenTerrain({ right: true })
      },
      exits: {
        [HOME]: { "7": KEEPER },
        [KEEPER]: { "3": HOME }
      },
      rooms: { [HOME]: hubRoom, [KEEPER]: keeperRoom },
      opsRooms,
      opsWorld
    });
    return { hubRoom, opsWorld, opsRooms };
  }

  it("admits keeper room at RCL6 (2300e) with 3 active labs, terminal, stocked UH, and boost energy", () => {
    const uhBody = hunterBody(2300, 3, 0, { attack: "UH" })!;
    assert.isNull(hunterBody(2300, 3, 0));
    assert.isOk(uhBody);
    const { hubRoom, opsWorld, opsRooms } = setupKeeperScenario({
      terminal: { x: 25, y: 25, store: { energy: 5000, UH: uhBody.attack * 30 } },
      labs: threeLabs()
    });
    const graph = buildNodeGraph(hubRoom as any);
    assert.property(graph.dens, KEEPER);
    assert.equal(graph.dens![KEEPER].sources, 3);

    const sources = Object.values(opsWorld);
    const hub = { room: HOME, x: 20, y: 25 };
    const hunt = { walk: graph.dens![KEEPER].walk, lap: graph.dens![KEEPER].lap, home: HOME };
    const rawScore = scoreKeeperRooms({ [KEEPER]: hunt }, sources, [hub], [], opsRooms)[KEEPER];
    const uhLapBody = hunterBody(2300, 3, hunt.lap, { attack: "UH" })!;
    const expectedHunterEt = (uhLapBody.move * 50 + uhLapBody.attack * 80 + uhLapBody.heal * 250) / CREEP_LIFE;

    const plainHub = makeRoom(HOME, {
      owned: true,
      budget: 2300,
      level: 6,
      spawn: { x: 20, y: 25, name: "Spawn1" },
      ctrl: { id: "ctrl_home", x: 15, y: 25, my: true, level: 6 },
      sources: [{ id: "src_home", x: 18, y: 22, cap: 3000 }]
    });
    (global as any).Game.rooms[HOME] = plainHub;
    const noBoostScore = scoreKeeperRooms({ [KEEPER]: hunt }, sources, [hub], [], opsRooms)[KEEPER];
    assert.closeTo(noBoostScore.ownEt - rawScore.ownEt, expectedHunterEt, 1e-6);
  });

  it("admits keeper room when UH stock and energy are split across terminal, storage, and labs", () => {
    const uhBody = hunterBody(2300, 3, 0, { attack: "UH" })!;
    const needMin = uhBody.attack * 30;
    const needEn = uhBody.attack * 20;
    const { hubRoom } = setupKeeperScenario({
      terminal: { x: 25, y: 25, store: { energy: Math.floor(needEn / 3), UH: Math.floor(needMin / 3) } },
      storage: { x: 24, y: 25, store: { energy: Math.floor(needEn / 3), UH: Math.floor(needMin / 3) } },
      labs: threeLabs({
        energy: needEn - 2 * Math.floor(needEn / 3),
        UH: needMin - 2 * Math.floor(needMin / 3)
      })
    });
    const graph = buildNodeGraph(hubRoom as any);
    assert.property(graph.dens, KEEPER);
  });

  it("admits keeper room at 2000e when higher-tier UH2O/XUH2O is stocked", () => {
    const xuhBody = hunterBody(2000, 3, 0, { attack: "XUH2O" });
    const uh2oBody = hunterBody(2000, 3, 0, { attack: "UH2O" });
    const tier = xuhBody ? "XUH2O" : "UH2O";
    const body = (xuhBody ?? uh2oBody)!;
    assert.isNull(hunterBody(2000, 3, 0, { attack: "UH" }));
    assert.isOk(body);
    const { hubRoom } = setupKeeperScenario({
      budget: 2000,
      terminal: { x: 25, y: 25, store: { energy: 5000, [tier]: body.attack * 30 } },
      labs: threeLabs()
    });
    const graph = buildNodeGraph(hubRoom as any);
    assert.property(graph.dens, KEEPER);
  });

  it("skips keeper room at RCL6 without labs", () => {
    const { hubRoom } = setupKeeperScenario({
      terminal: { x: 25, y: 25, store: { energy: 5000, UH: 5000 } }
    });
    const graph = buildNodeGraph(hubRoom as any);
    assert.notProperty(graph.dens, KEEPER);
  });

  it("skips keeper room at RCL6 with fewer than 3 active labs", () => {
    const { hubRoom: twoLabs } = setupKeeperScenario({
      terminal: { x: 25, y: 25, store: { energy: 5000, UH: 5000 } },
      labs: [
        { id: "lab1", x: 26, y: 24, store: {}, active: true },
        { id: "lab2", x: 27, y: 24, store: {}, active: true }
      ]
    });
    assert.notProperty(buildNodeGraph(twoLabs as any).dens, KEEPER);

    nextTick += 10;
    const { hubRoom: oneInactive } = setupKeeperScenario({
      terminal: { x: 25, y: 25, store: { energy: 5000, UH: 5000 } },
      labs: [
        { id: "lab1_i", x: 26, y: 26, store: {}, active: true },
        { id: "lab2_i", x: 27, y: 26, store: {}, active: true },
        { id: "lab3_i", x: 27, y: 27, store: {}, active: false }
      ]
    });
    assert.notProperty(buildNodeGraph(oneInactive as any).dens, KEEPER);
  });

  it("skips keeper room at RCL6 without active terminal", () => {
    const { hubRoom } = setupKeeperScenario({
      storage: { x: 24, y: 25, store: { energy: 5000, UH: 5000 } },
      labs: threeLabs()
    });
    const graph = buildNodeGraph(hubRoom as any);
    assert.notProperty(graph.dens, KEEPER);
  });

  it("skips keeper room at RCL6 when lab posts cannot reach all labs", () => {
    const { hubRoom } = setupKeeperScenario({
      terminal: { x: 25, y: 25, store: { energy: 5000, UH: 5000 } },
      labs: [
        { id: "lab1", x: 26, y: 24, store: {}, active: true },
        { id: "lab2", x: 27, y: 24, store: {}, active: true },
        { id: "lab3", x: 40, y: 40, store: {}, active: true }
      ]
    });
    const graph = buildNodeGraph(hubRoom as any);
    assert.notProperty(graph.dens, KEEPER);
  });

  it("skips keeper room at RCL6 without stocked attack boost or with only raw U+H", () => {
    const uhBody = hunterBody(2300, 3, 0, { attack: "UH" })!;
    const { hubRoom: shortUh } = setupKeeperScenario({
      terminal: { x: 25, y: 25, store: { energy: 5000, UH: uhBody.attack * 30 - 1 } },
      labs: threeLabs()
    });
    assert.notProperty(buildNodeGraph(shortUh as any).dens, KEEPER);

    nextTick += 10;
    const { hubRoom: rawOnly } = setupKeeperScenario({
      terminal: { x: 25, y: 25, store: { energy: 5000, U: 5000, H: 5000 } },
      labs: threeLabs()
    });
    assert.notProperty(buildNodeGraph(rawOnly as any).dens, KEEPER);
  });

  it("skips keeper room at RCL6 when boost energy is below LAB_BOOST_ENERGY * attack", () => {
    const uhBody = hunterBody(2300, 3, 0, { attack: "UH" })!;
    const { hubRoom } = setupKeeperScenario({
      terminal: { x: 25, y: 25, store: { energy: uhBody.attack * 20 - 1, UH: uhBody.attack * 30 } },
      labs: threeLabs()
    });
    const graph = buildNodeGraph(hubRoom as any);
    assert.notProperty(graph.dens, KEEPER);
  });

  it("sentIn ignores mineral send ops while keeping energy send ops", () => {
    const FROM = "W1S1";
    const TO = "W2S1";
    const fromRoom = makeRoom(FROM, {
      owned: true,
      budget: 2300,
      level: 6,
      spawn: { x: 20, y: 25, name: "SpawnFrom" },
      ctrl: { id: "ctrl_from", x: 15, y: 25, my: true, level: 6 },
      sources: [{ id: "src_from", x: 18, y: 22, cap: 3000 }],
      terminal: { x: 25, y: 25, store: { energy: 5000, GH: 2000 } }
    });
    const toRoom = makeRoom(TO, {
      owned: true,
      budget: 2300,
      level: 6,
      spawn: { x: 20, y: 25, name: "SpawnTo" },
      ctrl: { id: "ctrl_to", x: 15, y: 25, my: true, level: 6 },
      sources: [{ id: "src_to", x: 18, y: 22, cap: 3000 }],
      terminal: { x: 25, y: 25, store: { energy: 5000 } }
    });
    const makeSendOp = (id: string, rate: number, resource?: string) => ({
      id,
      kind: "send",
      home: FROM,
      target: 1,
      priority: 100,
      inputs: {
        terminalNodeId: `terminal:term_${FROM}`,
        toRoom: TO,
        amount: 500,
        cost: 100,
        range: 1,
        ...(resource !== undefined ? { resource } : {})
      },
      score: {
        ok: true,
        gives: [{ good: resource && resource !== "energy" ? "compound" : "energy", at: TO, rate }],
        takes: [],
        consumes: { energyEt: 1, spawnTicksPerLife: 0 },
        valueEt: rate
      }
    });
    installWorld({
      time: nextTick,
      terrains: {
        [FROM]: makeOpenTerrain({ right: true }),
        [TO]: makeOpenTerrain({ left: true })
      },
      exits: {
        [FROM]: { "3": TO },
        [TO]: { "7": FROM }
      },
      rooms: { [FROM]: fromRoom, [TO]: toRoom },
      opsRooms: { [FROM]: { seen: nextTick }, [TO]: { seen: nextTick } },
      opsPlans: {
        [FROM]: {
          tick: nextTick,
          room: FROM,
          ops: [
            makeSendOp(`send:${TO}:GH`, 50, "GH"),
            makeSendOp(`send:${TO}`, 12),
            makeSendOp(`send:${TO}:energy`, 8, "energy")
          ]
        }
      }
    });
    const graph = buildNodeGraph(toRoom as any);
    const spawnNode = Object.values(graph.nodes).find(n => n.kind === "spawn")!;
    assert.closeTo(spawnNode.inflowEt ?? 0, 20, 1e-6);
  });
});
