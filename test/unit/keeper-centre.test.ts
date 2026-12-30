/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph, huntWalk, pickKeeperRooms, scoreKeeperRooms } from "../../src/ops/nodes";
import { limitRooms } from "../../src/ops/paths";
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
  ATTACK: "attack",
  RANGED_ATTACK: "ranged_attack",
  HEAL: "heal",
  RANGED_ATTACK_POWER: 10,
  HEAL_POWER: 12,
  TOUGH: "tough"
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

function makeRoom(
  name: string,
  opts: {
    owned?: boolean;
    budget?: number;
    spawn?: { x: number; y: number; name: string };
    ctrl?: { id: string; x: number; y: number; my?: boolean; owner?: string; level?: number };
    sources?: { id: string; x: number; y: number; cap?: number }[];
    lairs?: { id: string; x: number; y: number }[];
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
          store: { energy: 300, getFreeCapacity: () => 0, getUsedCapacity: () => 300 },
          my: true,
          isActive: () => true
        }
      ]
    : [];
  const lairs = (opts.lairs ?? []).map(l => ({
    id: l.id,
    structureType: "keeperLair",
    pos: pos(l.x, l.y),
    ticksToSpawn: 100
  }));
  const allStructures = [...spawns, ...lairs];
  const myStructures = opts.owned ? [...spawns] : [];
  const controller = opts.ctrl
    ? {
        id: opts.ctrl.id,
        my: opts.ctrl.my ?? opts.owned,
        owner: opts.ctrl.owner ? { username: opts.ctrl.owner } : opts.owned ? { username: "me" } : undefined,
        level: opts.ctrl.level ?? (opts.owned ? 7 : 0),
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
    energyAvailable: opts.budget ?? 5600,
    energyCapacityAvailable: opts.budget ?? 5600,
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
    opsWorld: opts.opsWorld ?? {},
    opsPlans: opts.opsPlans ?? {}
  };
  (global as any).Game = {
    time: opts.time ?? 1000,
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

describe("keeper-centre scoring and selection", () => {
  const savedKeys = [...Object.keys(globals), "Game", "Memory"];
  let savedDescriptors: Record<string, PropertyDescriptor | undefined> = {};

  beforeEach(() => {
    savedDescriptors = {};
    for (const k of savedKeys) savedDescriptors[k] = Object.getOwnPropertyDescriptor(global, k);
  });

  afterEach(() => {
    for (const k of savedKeys) {
      const desc = savedDescriptors[k];
      if (desc) Object.defineProperty(global, k, desc);
      else delete (global as any)[k];
    }
    limitRooms([], {});
  });

  it("picks the centre-connected keeper room even when the dead-end keeper room is closer", () => {
    const home = "E13N15";
    const kCentre = "E14N15";
    const kDead = "E14N16";
    const centre = "E15N15";
    const terrains: Record<string, Paint> = {
      [home]: makeOpenTerrain({ right: true, top: true }),
      [kCentre]: makeOpenTerrain({ left: true, right: true, top: true }),
      [kDead]: makeOpenTerrain({ left: true, bottom: true }),
      [centre]: makeOpenTerrain({ left: true })
    };
    const exits: Record<string, Record<string, string>> = {
      [home]: { "3": kCentre },
      [kCentre]: { "7": home, "3": centre, "1": kDead },
      [kDead]: { "5": kCentre },
      [centre]: { "7": kCentre }
    };
    const sources: ObservedNode[] = [
      srcNode("src:kc1", kCentre, 38, 10),
      srcNode("src:kc2", kCentre, 40, 25),
      srcNode("src:kc3", kCentre, 38, 40),
      srcNode("src:kd1", kDead, 10, 40),
      srcNode("src:kd2", kDead, 12, 30),
      srcNode("src:kd3", kDead, 10, 20)
    ];
    const rooms: Record<string, ObservedRoom> = {
      [kCentre]: { seen: 900, guards: [{ x: 38, y: 10 }] },
      [kDead]: { seen: 900, guards: [{ x: 10, y: 40 }] }
    };
    const hub = { room: home, x: 25, y: 25 };
    installWorld({
      terrains,
      exits: {
        [home]: { "3": kCentre, "1": "E13N16" },
        E13N16: { "5": home, "3": kDead },
        [kCentre]: { "7": home, "3": centre },
        [kDead]: { "7": "E13N16" },
        [centre]: { "7": kCentre }
      },
      rooms: { [home]: makeRoom(home, { owned: true, spawn: { x: 25, y: 25, name: "S1" }, ctrl: { id: "c1", x: 10, y: 10 } }) },
      opsRooms: rooms
    });
    terrains.E13N16 = makeOpenTerrain({ bottom: true, right: true });
    terrains[kDead] = makeOpenTerrain({ left: true });
    exits[home] = { "3": kCentre, "1": "E13N16" };
    exits.E13N16 = { "5": home, "3": kDead };
    exits[kCentre] = { "7": home, "3": centre };
    exits[kDead] = { "7": "E13N16" };
    exits[centre] = { "7": kCentre };

    const shut = [kCentre, kDead];
    const hCentre = huntWalk(hub, kCentre, sources.filter(s => s.room === kCentre), shut)!;
    const hDead = huntWalk(hub, kDead, sources.filter(s => s.room === kDead), shut)!;
    assert.isBelow(hDead.walk, hCentre.walk, "setup: dead-end keeper room must be closer");

    const hunts = {
      [kCentre]: { ...hCentre, home },
      [kDead]: { ...hDead, home }
    };
    const scores = scoreKeeperRooms(hunts, sources, [hub], shut, rooms);
    assert.equal(scores[kCentre].centre, centre);
    assert.isAbove(scores[kCentre].centreEt, 0);
    assert.isUndefined(scores[kDead].centre);
    assert.equal(scores[kDead].centreEt, 0);
    assert.isAbove(scores[kCentre].totalEt, scores[kDead].totalEt);

    const picked = pickKeeperRooms(hunts, sources, [hub], shut, rooms);
    assert.deepEqual(Object.keys(picked), [kCentre]);
  });

  it("does not inflate score when the centre room is closed by a stronghold", () => {
    const home = "E23N15";
    const connector = "E23N16";
    const kCentre = "E24N15";
    const kDead = "E24N16";
    const centre = "E25N15";
    const terrains: Record<string, Paint> = {
      [home]: makeOpenTerrain({ right: true, top: true }),
      [connector]: makeOpenTerrain({ bottom: true, right: true }),
      [kCentre]: makeOpenTerrain({ left: true, right: true }),
      [kDead]: makeOpenTerrain({ left: true }),
      [centre]: makeOpenTerrain({ left: true })
    };
    const exits = {
      [home]: { "3": kCentre, "1": connector },
      [connector]: { "5": home, "3": kDead },
      [kCentre]: { "7": home, "3": centre },
      [kDead]: { "7": connector },
      [centre]: { "7": kCentre }
    };
    const sources: ObservedNode[] = [
      srcNode("src:2kc1", kCentre, 40, 10),
      srcNode("src:2kc2", kCentre, 42, 25),
      srcNode("src:2kc3", kCentre, 40, 40),
      srcNode("src:2kd1", kDead, 8, 25),
      srcNode("src:2kd2", kDead, 10, 30),
      srcNode("src:2kd3", kDead, 10, 20)
    ];
    const rooms: Record<string, ObservedRoom> = {
      [kCentre]: { seen: 900, guards: [{ x: 40, y: 10 }] },
      [kDead]: { seen: 900, guards: [{ x: 8, y: 25 }] },
      [centre]: { seen: 900, closedUntil: 50000 }
    };
    const hub = { room: home, x: 25, y: 25 };
    installWorld({
      time: 1000,
      terrains,
      exits,
      rooms: { [home]: makeRoom(home, { owned: true, spawn: { x: 25, y: 25, name: "S1" }, ctrl: { id: "c1", x: 10, y: 10 } }) },
      opsRooms: rooms
    });

    const shut = [kCentre, kDead, centre];
    const hunts = {
      [kCentre]: { ...huntWalk(hub, kCentre, sources.filter(s => s.room === kCentre), shut)!, home },
      [kDead]: { ...huntWalk(hub, kDead, sources.filter(s => s.room === kDead), shut)!, home }
    };
    const scores = scoreKeeperRooms(hunts, sources, [hub], shut, rooms);
    assert.equal(scores[kCentre].centreEt, 0);
    assert.equal(scores[kDead].centreEt, 0);
    assert.isAbove(scores[kDead].totalEt, scores[kCentre].totalEt);

    const picked = pickKeeperRooms(hunts, sources, [hub], shut, rooms);
    assert.deepEqual(Object.keys(picked).sort(), [kCentre, kDead].sort());
  });

  it("does not double-count a centre room shared by two keeper rooms", () => {
    const home = "E33N15";
    const north = "E33N16";
    const south = "E33N14";
    const kNorth = "E34N16";
    const kWest = "E34N15";
    const kEast = "E35N16";
    const centre = "E35N15";
    const terrains: Record<string, Paint> = {
      [home]: makeOpenTerrain({ right: true, top: true, bottom: true }),
      [north]: makeOpenTerrain({ bottom: true, right: true }),
      [south]: makeOpenTerrain({ top: true }),
      [kNorth]: makeOpenTerrain({ left: true, right: true }),
      [kEast]: makeOpenTerrain({ left: true, bottom: true }),
      [kWest]: makeOpenTerrain({ left: true, right: true }),
      [centre]: makeOpenTerrain({ left: true, top: true })
    };
    const exits = {
      [home]: { "3": kWest, "1": north, "5": south },
      [north]: { "5": home, "3": kNorth },
      [south]: { "1": home },
      [kNorth]: { "7": north, "3": kEast },
      [kEast]: { "7": kNorth, "5": centre },
      [kWest]: { "7": home, "3": centre },
      [centre]: { "7": kWest, "1": kEast }
    };
    const sources: ObservedNode[] = [
      srcNode("src:3kw1", kWest, 25, 25),
      srcNode("src:3kw2", kWest, 26, 20),
      srcNode("src:3kw3", kWest, 26, 30),
      srcNode("src:3ke1", kEast, 25, 25),
      srcNode("src:3ke2", kEast, 26, 20),
      srcNode("src:3ke3", kEast, 26, 30),
      srcNode("src:3c1", centre, 12, 25),
      srcNode("src:3c2", centre, 20, 25),
      srcNode("src:3c3", centre, 28, 25)
    ];
    const rooms: Record<string, ObservedRoom> = {
      [kWest]: { seen: 900, guards: [{ x: 25, y: 25 }] },
      [kEast]: { seen: 900, guards: [{ x: 25, y: 25 }] },
      [centre]: { seen: 900 }
    };
    const hub = { room: home, x: 25, y: 25 };
    installWorld({
      terrains,
      exits,
      rooms: { [home]: makeRoom(home, { owned: true, spawn: { x: 25, y: 25, name: "S1" }, ctrl: { id: "c1", x: 10, y: 10 } }) },
      opsRooms: rooms
    });

    const shut = [kWest, kEast];
    const hunts = {
      [kWest]: { ...huntWalk(hub, kWest, sources.filter(s => s.room === kWest), shut)!, home },
      [kEast]: { ...huntWalk(hub, kEast, sources.filter(s => s.room === kEast), shut)!, home }
    };
    const scores = scoreKeeperRooms(hunts, sources, [hub], shut, rooms);
    const credited = [kWest, kEast].filter(r => scores[r].centreEt > 0);
    assert.deepEqual(credited, [kWest]);
    assert.equal(scores[kEast].centreEt, 0);
    assert.isUndefined(scores[kEast].centre);
  });

  it("does not credit a centre room that is already reachable through another home's held keeper room", () => {
    const homeA = "E43N15";
    const homeB = "E47N15";
    const kA = "E44N15";
    const kB = "E46N15";
    const centre = "E45N15";
    const terrains: Record<string, Paint> = {
      [homeA]: makeOpenTerrain({ right: true }),
      [homeB]: makeOpenTerrain({ left: true }),
      [kA]: makeOpenTerrain({ left: true, right: true }),
      [kB]: makeOpenTerrain({ left: true, right: true }),
      [centre]: makeOpenTerrain({ left: true, right: true })
    };
    const exits = {
      [homeA]: { "3": kA },
      [homeB]: { "7": kB },
      [kA]: { "7": homeA, "3": centre },
      [kB]: { "7": centre, "3": homeB },
      [centre]: { "7": kA, "3": kB }
    };
    const sources: ObservedNode[] = [
      srcNode("src:4ka1", kA, 25, 25),
      srcNode("src:4kb1", kB, 25, 25),
      srcNode("src:4c1", centre, 25, 25)
    ];
    const rooms: Record<string, ObservedRoom> = {
      [kA]: { seen: 900, guards: [{ x: 25, y: 25 }] },
      [kB]: { seen: 900, guards: [{ x: 25, y: 25 }] },
      [centre]: { seen: 900 }
    };
    const hubA = { room: homeA, x: 25, y: 25 };
    const hubB = { room: homeB, x: 25, y: 25 };
    installWorld({
      terrains,
      exits,
      rooms: {
        [homeA]: makeRoom(homeA, { owned: true, spawn: { x: 25, y: 25, name: "SA" }, ctrl: { id: "ca", x: 10, y: 10 } }),
        [homeB]: makeRoom(homeB, { owned: true, spawn: { x: 25, y: 25, name: "SB" }, ctrl: { id: "cb", x: 40, y: 10 } })
      },
      opsRooms: rooms
    });

    const shut = [kA, kB];
    const hunts = {
      [kA]: { ...huntWalk(hubA, kA, sources.filter(s => s.room === kA), shut)!, home: homeA },
      [kB]: { ...huntWalk(hubB, kB, sources.filter(s => s.room === kB), shut)!, home: homeB }
    };
    const scores = scoreKeeperRooms(hunts, sources, [hubA, hubB], shut, rooms, new Set([kA]));
    assert.equal(scores[kB].centreEt, 0);
    assert.isUndefined(scores[kB].centre);
  });

  it("keeps both keeper rooms when neither has centre access, and leaves single keeper room unchanged", () => {
    const home = "E53N15";
    const k1 = "E54N16";
    const k2 = "E54N14";
    const north = "E53N16";
    const south = "E53N14";
    const terrains: Record<string, Paint> = {
      [home]: makeOpenTerrain({ top: true, bottom: true }),
      [north]: makeOpenTerrain({ bottom: true, right: true }),
      [south]: makeOpenTerrain({ top: true, right: true }),
      [k1]: makeOpenTerrain({ left: true }),
      [k2]: makeOpenTerrain({ left: true })
    };
    const exits = {
      [home]: { "1": north, "5": south },
      [north]: { "5": home, "3": k1 },
      [south]: { "1": home, "3": k2 },
      [k1]: { "7": north },
      [k2]: { "7": south }
    };
    const sources: ObservedNode[] = [
      srcNode("src:5k1", k1, 25, 25),
      srcNode("src:5k2", k2, 25, 25)
    ];
    const rooms: Record<string, ObservedRoom> = {
      [k1]: { seen: 900, guards: [{ x: 25, y: 25 }] },
      [k2]: { seen: 900, guards: [{ x: 25, y: 25 }] }
    };
    const hub = { room: home, x: 25, y: 25 };
    installWorld({
      terrains,
      exits,
      rooms: { [home]: makeRoom(home, { owned: true, spawn: { x: 25, y: 25, name: "S1" }, ctrl: { id: "c1", x: 10, y: 10 } }) },
      opsRooms: rooms
    });

    const shut = [k1, k2];
    const both = {
      [k1]: { ...huntWalk(hub, k1, sources.filter(s => s.room === k1), shut)!, home },
      [k2]: { ...huntWalk(hub, k2, sources.filter(s => s.room === k2), shut)!, home }
    };
    const pickedBoth = pickKeeperRooms(both, sources, [hub], shut, rooms);
    assert.deepEqual(Object.keys(pickedBoth).sort(), [k1, k2].sort());

    const single = { [k1]: both[k1] };
    const pickedSingle = pickKeeperRooms(single, sources, [hub], shut, rooms);
    assert.deepEqual(Object.keys(pickedSingle), [k1]);
  });

  it("buildNodeGraph selects the centre-connected keeper room over a closer dead-end keeper room", () => {
    const home = "E63N15";
    const connector = "E63N16";
    const kCentre = "E64N15";
    const kDead = "E64N16";
    const centre = "E65N15";
    const terrains: Record<string, Paint> = {
      [home]: makeOpenTerrain({ right: true, top: true }),
      [connector]: makeOpenTerrain({ bottom: true, right: true }),
      [kCentre]: makeOpenTerrain({ left: true, right: true }),
      [kDead]: makeOpenTerrain({ left: true }),
      [centre]: makeOpenTerrain({ left: true })
    };
    const exits = {
      [home]: { "3": kCentre, "1": connector },
      [connector]: { "5": home, "3": kDead },
      [kCentre]: { "7": home, "3": centre },
      [kDead]: { "7": connector },
      [centre]: { "7": kCentre }
    };
    const homeRoom = makeRoom(home, {
      owned: true,
      budget: 5600,
      spawn: { x: 25, y: 25, name: "S6" },
      ctrl: { id: "c6", x: 10, y: 10 },
      sources: [{ id: "hs6", x: 20, y: 25, cap: 3000 }]
    });
    const kCentreRoom = makeRoom(kCentre, {
      sources: [
        { id: "kc6_1", x: 40, y: 10 },
        { id: "kc6_2", x: 42, y: 25 },
        { id: "kc6_3", x: 40, y: 40 }
      ],
      lairs: [{ id: "lkc6", x: 38, y: 10 }]
    });
    const kDeadRoom = makeRoom(kDead, {
      sources: [
        { id: "kd6_1", x: 8, y: 25 },
        { id: "kd6_2", x: 10, y: 30 },
        { id: "kd6_3", x: 10, y: 20 }
      ],
      lairs: [{ id: "lkd6", x: 12, y: 25 }]
    });
    installWorld({
      time: 2000,
      terrains,
      exits,
      rooms: { [home]: homeRoom, [kCentre]: kCentreRoom, [kDead]: kDeadRoom }
    });

    const graph = buildNodeGraph(homeRoom as any);
    assert.deepEqual(Object.keys(graph.dens ?? {}), [kCentre]);
  });

  it("ignores a terrain-blocked centre exit and a seen centre with zero sources", () => {
    const home = "E73N15";
    const north = "E73N16";
    const kBlocked = "E74N15";
    const kEmpty = "E74N16";
    const kEmptyCard = "E75N16";
    const centre = "E75N15";
    const terrains: Record<string, Paint> = {
      [home]: makeOpenTerrain({ right: true, top: true }),
      [north]: makeOpenTerrain({ bottom: true, right: true }),
      [kBlocked]: makeOpenTerrain({ left: true }),
      [kEmpty]: makeOpenTerrain({ left: true, right: true }),
      [kEmptyCard]: makeOpenTerrain({ left: true, bottom: true }),
      [centre]: makeOpenTerrain({ left: true, top: true })
    };
    const exits = {
      [home]: { "3": kBlocked, "1": north },
      [north]: { "5": home, "3": kEmpty },
      [kBlocked]: { "7": home, "3": centre },
      [kEmpty]: { "7": north, "3": kEmptyCard },
      [kEmptyCard]: { "7": kEmpty, "5": centre },
      [centre]: { "7": kBlocked, "1": kEmptyCard }
    };
    const sources: ObservedNode[] = [
      srcNode("src:7kb1", kBlocked, 25, 25),
      srcNode("src:7ke1", kEmptyCard, 25, 25)
    ];
    const rooms: Record<string, ObservedRoom> = {
      [kBlocked]: { seen: 900, guards: [{ x: 25, y: 25 }] },
      [kEmptyCard]: { seen: 900, guards: [{ x: 25, y: 25 }] },
      [centre]: { seen: 900 }
    };
    const hub = { room: home, x: 25, y: 25 };
    installWorld({
      terrains,
      exits,
      rooms: { [home]: makeRoom(home, { owned: true, spawn: { x: 25, y: 25, name: "S7" }, ctrl: { id: "c7", x: 10, y: 10 } }) },
      opsRooms: rooms
    });

    const shut = [kBlocked, kEmptyCard];
    const hunts = {
      [kBlocked]: { ...huntWalk(hub, kBlocked, sources.filter(s => s.room === kBlocked), shut)!, home },
      [kEmptyCard]: { ...huntWalk(hub, kEmptyCard, sources.filter(s => s.room === kEmptyCard), shut)!, home }
    };
    const scores = scoreKeeperRooms(hunts, sources, [hub], shut, rooms);
    assert.equal(scores[kBlocked].centreEt, 0);
    assert.equal(scores[kEmptyCard].centreEt, 0);

    const roomsUnseen: Record<string, ObservedRoom> = {
      [kBlocked]: { seen: 900, guards: [{ x: 25, y: 25 }] }
    };
    const singleBlocked = { [kBlocked]: hunts[kBlocked] };
    const blockedScores = scoreKeeperRooms(singleBlocked, sources, [hub], [kBlocked], roomsUnseen);
    assert.equal(blockedScores[kBlocked].centreEt, 0);
  });

  it("does not credit a centre room reachable without holding any keeper room", () => {
    const home = "E83N15";
    const kCentre = "E84N15";
    const bypass = "E84N16";
    const bypassEast = "E85N16";
    const centre = "E85N15";
    const terrains: Record<string, Paint> = {
      [home]: makeOpenTerrain({ right: true, top: true }),
      E83N16: makeOpenTerrain({ bottom: true, right: true }),
      [kCentre]: makeOpenTerrain({ left: true, right: true }),
      [bypass]: makeOpenTerrain({ left: true, right: true }),
      [bypassEast]: makeOpenTerrain({ left: true, bottom: true }),
      [centre]: makeOpenTerrain({ left: true, top: true })
    };
    const exits = {
      [home]: { "3": kCentre, "1": "E83N16" },
      E83N16: { "5": home, "3": bypass },
      [kCentre]: { "7": home, "3": centre },
      [bypass]: { "7": "E83N16", "3": bypassEast },
      [bypassEast]: { "7": bypass, "5": centre },
      [centre]: { "7": kCentre, "1": bypassEast }
    };
    const sources: ObservedNode[] = [
      srcNode("src:8kc1", kCentre, 25, 25),
      srcNode("src:8c1", centre, 25, 25)
    ];
    const rooms: Record<string, ObservedRoom> = {
      [kCentre]: { seen: 900, guards: [{ x: 25, y: 25 }] },
      [centre]: { seen: 900 }
    };
    const hub = { room: home, x: 25, y: 25 };
    installWorld({
      terrains,
      exits,
      rooms: { [home]: makeRoom(home, { owned: true, spawn: { x: 25, y: 25, name: "S8" }, ctrl: { id: "c8", x: 10, y: 10 } }) },
      opsRooms: rooms
    });
    const shut = [kCentre];
    const hunts = {
      [kCentre]: { ...huntWalk(hub, kCentre, sources.filter(s => s.room === kCentre), shut)!, home }
    };
    const scores = scoreKeeperRooms(hunts, sources, [hub], shut, rooms);
    assert.equal(scores[kCentre].centreEt, 0);
    assert.isUndefined(scores[kCentre].centre);
  });

  it("picks W6S25 over closer W6S26 from W7S26 on captured shard0 fixtures", () => {
    const load = (r: string) => require(`../fixtures/real-rooms/shard0-${r}.json`);
    const names = ["W7S25", "W7S26", "W6S25", "W6S26", "W5S25"];
    const terrains: Record<string, Paint> = {};
    const data: Record<string, any> = {};
    for (const r of names) {
      data[r] = load(r);
      const rows: string[] = data[r].terrain;
      terrains[r] = (x, y) => (rows[y][x] === "#" ? 1 : rows[y][x] === "~" ? 2 : 0);
    }
    const exits = {
      W7S25: { "5": "W7S26", "3": "W6S25" },
      W7S26: { "1": "W7S25", "3": "W6S26" },
      W6S25: { "7": "W7S25", "5": "W6S26", "3": "W5S25" },
      W6S26: { "7": "W7S26", "1": "W6S25" },
      W5S25: { "7": "W6S25" }
    };
    const sources: ObservedNode[] = [];
    for (const r of ["W6S25", "W6S26"]) {
      data[r].objects
        .filter((o: any) => o.type === "source")
        .forEach((s: any, i: number) => sources.push(srcNode(`src:${r}_${i}`, r, s.x, s.y)));
    }
    const rooms: Record<string, ObservedRoom> = {
      W6S25: { seen: 900, guards: [{ x: 37, y: 44 }] },
      W6S26: { seen: 900, guards: [{ x: 39, y: 14 }] }
    };
    const home = "W7S26";
    const hub = { room: home, x: 25, y: 25 };
    installWorld({
      terrains,
      exits,
      rooms: { [home]: makeRoom(home, { owned: true, spawn: { x: 25, y: 25, name: "S9" }, ctrl: { id: "c9", x: 39, y: 37 } }) },
      opsRooms: rooms
    });
    const shut = ["W6S25", "W6S26"];
    const h25 = huntWalk(hub, "W6S25", sources.filter(s => s.room === "W6S25"), shut)!;
    const h26 = huntWalk(hub, "W6S26", sources.filter(s => s.room === "W6S26"), shut)!;
    assert.isBelow(h26.walk, h25.walk, "W6S26 is closer to W7S26 than W6S25");

    const hunts = { W6S25: { ...h25, home }, W6S26: { ...h26, home } };
    const scores = scoreKeeperRooms(hunts, sources, [hub], shut, rooms);
    assert.isAbove(scores.W6S26.ownEt, scores.W6S25.ownEt, "W6S26 beats W6S25 without centre pricing");
    assert.equal(scores.W6S25.centre, "W5S25");
    assert.isAbove(scores.W6S25.centreEt, 0);
    assert.equal(scores.W6S26.centreEt, 0);
    assert.isAbove(scores.W6S25.totalEt, scores.W6S26.totalEt);

    const picked = pickKeeperRooms(hunts, sources, [hub], shut, rooms);
    assert.deepEqual(Object.keys(picked), ["W6S25"]);
  });
});
