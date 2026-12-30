/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
import { Flood, limitRooms } from "../../src/ops/paths";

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

function mkStore(energy = 0, free = 10000) {
  return {
    energy,
    [globals.RESOURCE_ENERGY]: energy,
    getFreeCapacity: () => free,
    getUsedCapacity: () => energy
  };
}

function mkRoom(
  name: string,
  opts: {
    owned: boolean;
    spawn?: { x: number; y: number; name: string };
    storage?: { id: string; x: number; y: number };
    terminal?: { id: string; x: number; y: number };
    ctrl: { id: string; x: number; y: number; my?: boolean; owner?: string; level?: number };
    sources: { id: string; x: number; y: number }[];
    portals?: { x: number; y: number; to: { roomName: string; x: number; y: number } }[];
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
          store: mkStore(300, 0),
          my: true,
          isActive: () => true
        }
      ]
    : [];
  const storage = opts.storage
    ? {
        id: opts.storage.id,
        structureType: "storage",
        pos: pos(opts.storage.x, opts.storage.y),
        store: mkStore(100000, 900000),
        my: opts.owned,
        isActive: () => true
      }
    : undefined;
  const terminal = opts.terminal
    ? {
        id: opts.terminal.id,
        structureType: "terminal",
        pos: pos(opts.terminal.x, opts.terminal.y),
        store: mkStore(20000, 280000),
        my: opts.owned,
        isActive: () => true
      }
    : undefined;
  const ctrlObj = {
    id: opts.ctrl.id,
    my: opts.ctrl.my ?? opts.owned,
    owner: opts.ctrl.owner ? { username: opts.ctrl.owner } : opts.owned ? { username: "me" } : undefined,
    level: opts.ctrl.level ?? (opts.owned ? 6 : 0),
    progress: 0,
    progressTotal: 1000,
    pos: pos(opts.ctrl.x, opts.ctrl.y)
  };
  const srcObjs = opts.sources.map(s => ({ id: s.id, pos: pos(s.x, s.y), energyCapacity: 3000 }));
  const portalObjs = (opts.portals ?? []).map((p, i) => ({
    id: `pt_${name}_${i}`,
    structureType: "portal",
    pos: pos(p.x, p.y),
    destination: p.to
  }));
  const myStructures = [...spawns, ...(storage ? [storage] : []), ...(terminal ? [terminal] : [])];
  const allStructures = [...myStructures, ...portalObjs];
  return {
    name,
    controller: ctrlObj,
    storage,
    terminal,
    energyAvailable: 300,
    energyCapacityAvailable: 2300,
    find: (type: number) => {
      if (type === globals.FIND_SOURCES) return srcObjs;
      if (type === globals.FIND_MY_SPAWNS) return spawns;
      if (type === globals.FIND_MY_STRUCTURES) return myStructures;
      if (type === globals.FIND_STRUCTURES) return allStructures;
      return [];
    },
    lookForAt: () => []
  };
}

function installWorld(
  rooms: Record<string, any>,
  tick: number,
  terrainAt: (room: string, x: number, y: number) => number = () => 0
) {
  for (const [k, v] of Object.entries(globals)) (global as any)[k] = v;
  const exits: Record<string, Record<string, string>> = {};
  const names = Object.keys(rooms);
  const xy = (n: string) => {
    const m = /^([WE])(\d+)([NS])(\d+)$/.exec(n)!;
    return { x: m[1] === "E" ? +m[2] : -+m[2] - 1, y: m[3] === "S" ? +m[4] : -+m[4] - 1 };
  };
  for (const a of names) {
    exits[a] = {};
    const pa = xy(a);
    for (const b of names) {
      if (a === b) continue;
      const pb = xy(b);
      if (pb.x === pa.x && pb.y === pa.y - 1) exits[a][globals.FIND_EXIT_TOP] = b;
      if (pb.x === pa.x && pb.y === pa.y + 1) exits[a][globals.FIND_EXIT_BOTTOM] = b;
      if (pb.x === pa.x - 1 && pb.y === pa.y) exits[a][globals.FIND_EXIT_LEFT] = b;
      if (pb.x === pa.x + 1 && pb.y === pa.y) exits[a][globals.FIND_EXIT_RIGHT] = b;
    }
  }
  (global as any).Memory = {};
  (global as any).Game = {
    time: tick,
    rooms,
    creeps: {},
    spawns: {},
    gcl: { level: 3 },
    cpu: { getUsed: () => 0, limit: 500, bucket: 10000 },
    market: { orders: {}, getAllOrders: () => [] },
    map: {
      describeExits: (r: string) => exits[r] ?? null,
      getRoomStatus: () => ({ status: "normal" }),
      getRoomTerrain: (r: string) => ({ get: (x: number, y: number) => terrainAt(r, x, y) })
    }
  };
}

function spyFloodWalks(
  fn: () => void
): { startRoom: string; toRoom: string; toX: number; toY: number; range: number }[] {
  const calls: { startRoom: string; toRoom: string; toX: number; toY: number; range: number }[] = [];
  const orig = Flood.prototype.walk;
  Flood.prototype.walk = function (this: any, to: any, range: number, patient = false) {
    calls.push({ startRoom: this.sheets[0].middle, toRoom: to.room, toX: to.x, toY: to.y, range });
    return orig.call(this, to, range, patient);
  };
  try {
    fn();
  } finally {
    Flood.prototype.walk = orig;
  }
  return calls;
}

describe("RESET-CPU edge symmetry and connect loop", () => {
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

  function setupRooms(withPortal: boolean) {
    const portals = withPortal ? [{ x: 30, y: 25, to: { roomName: "E65S65", x: 10, y: 10 } }] : [];
    const rHome = mkRoom("E61S61", {
      owned: true,
      spawn: { x: 25, y: 25, name: "Home1" },
      storage: { id: "st_home", x: 24, y: 25 },
      terminal: { id: "tm_home", x: 23, y: 25 },
      ctrl: { id: "c_home", x: 25, y: 35 },
      sources: [{ id: "s_home", x: 15, y: 25 }],
      portals
    });
    const rOther = mkRoom("E62S61", {
      owned: true,
      spawn: { x: 25, y: 25, name: "Other1" },
      storage: { id: "st_other", x: 24, y: 25 },
      terminal: { id: "tm_other", x: 23, y: 25 },
      ctrl: { id: "c_other", x: 25, y: 35 },
      sources: [{ id: "s_other", x: 15, y: 25 }]
    });
    const rFar = mkRoom("E63S61", {
      owned: false,
      ctrl: { id: "c_far", x: 20, y: 20 },
      sources: [{ id: "s_far", x: 10, y: 20 }]
    });
    return { E61S61: rHome, E62S61: rOther, E63S61: rFar };
  }

  it("reuses reverse range===1 edges without flooding from remote nodes when !hasDoors()", () => {
    const rooms = setupRooms(false);
    installWorld(rooms, 100);
    let graph!: ReturnType<typeof buildNodeGraph>;
    const calls = spyFloodWalks(() => {
      graph = buildNodeGraph(rooms.E61S61 as any);
    });

    const spawn = graph.spawnNode!;
    const remoteBank = graph.banks.find(b => b.room === "E62S61")!;
    const remoteTerm = graph.terminalTargets.find(t => t.room === "E62S61")!;
    const otherSrc = graph.sourceNodes.find(s => s.id === "src:s_other")!;
    const farSrc = graph.sourceNodes.find(s => s.id === "src:s_far")!;
    const farCtrl = graph.controllerNodes.find(c => c.id === "ctrl:c_far")!;
    const otherCtrl = graph.controllerNodes.find(c => c.id === "ctrl:c_other")!;

    assert.isOk(remoteBank && remoteTerm && otherSrc && farSrc && farCtrl && otherCtrl);
    assert.isOk(spawn.edges[remoteBank.id]);
    assert.isOk(remoteBank.edges[spawn.id]);
    assert.equal(remoteBank.edges[spawn.id].steps, spawn.edges[remoteBank.id].steps);
    assert.equal(remoteBank.edges[spawn.id].dist, spawn.edges[remoteBank.id].dist);

    assert.isOk(spawn.edges[remoteTerm.id]);
    assert.isOk(remoteTerm.edges[spawn.id]);
    assert.equal(remoteTerm.edges[spawn.id].steps, spawn.edges[remoteTerm.id].steps);

    assert.isOk(spawn.edges[otherSrc.id]);
    assert.isOk(otherSrc.edges[spawn.id]);
    assert.equal(otherSrc.edges[spawn.id].steps, spawn.edges[otherSrc.id].steps);

    assert.isOk(spawn.edges[farSrc.id]);
    assert.isOk(farSrc.edges[spawn.id]);
    assert.isOk(spawn.edges[farCtrl.id]);
    assert.isOk(spawn.edges[otherCtrl.id]);

    const remoteToHome = calls.filter(
      c => c.range === 1 && (c.startRoom === "E62S61" || c.startRoom === "E63S61") && c.toRoom === "E61S61"
    );
    assert.lengthOf(remoteToHome, 0, `expected zero remote->home floods, got ${JSON.stringify(remoteToHome)}`);

    const firstToOtherBank = calls.findIndex(c => c.toRoom === "E62S61" && c.toX === 24 && c.toY === 25);
    assert.isAtLeast(firstToOtherBank, 0);
    assert.equal(calls[firstToOtherBank].startRoom, "E61S61");
  });

  it("disables reverse symmetry reuse when hasDoors() is true", () => {
    const rooms = setupRooms(true);
    installWorld(rooms, 200);
    let graph!: ReturnType<typeof buildNodeGraph>;
    const calls = spyFloodWalks(() => {
      graph = buildNodeGraph(rooms.E61S61 as any);
    });

    const spawn = graph.spawnNode!;
    const otherCtrl = graph.controllerNodes.find(c => c.id === "ctrl:c_other")!;
    const remoteBank = graph.banks.find(b => b.room === "E62S61")!;
    assert.isOk(spawn.edges[remoteBank.id]);
    assert.isOk(remoteBank.edges[spawn.id]);
    assert.isOk(otherCtrl.edges[spawn.id]);

    const fromOther = calls.filter(c => c.startRoom === "E62S61" && c.toRoom === "E61S61");
    assert.isAbove(fromOther.length, 0, "expected reverse Flood.walk calls when portals exist");
  });

  it("does not apply reverse symmetry to range===3 controller nodes", () => {
    const rooms = setupRooms(false);
    installWorld(rooms, 300);
    let graph!: ReturnType<typeof buildNodeGraph>;
    const calls = spyFloodWalks(() => {
      graph = buildNodeGraph(rooms.E61S61 as any);
    });

    const spawn = graph.spawnNode!;
    const farCtrl = graph.controllerNodes.find(c => c.id === "ctrl:c_far")!;
    assert.isOk(spawn.edges[farCtrl.id]);
    assert.isUndefined(farCtrl.edges[spawn.id]);
    assert.isEmpty(calls.filter(c => c.startRoom === "E63S61" && c.toRoom === "E61S61"));
  });
});
