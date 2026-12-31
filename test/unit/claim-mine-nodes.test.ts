/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";

type Paint = (x: number, y: number) => number;

const openAll: Paint = (x, y) => {
  if (x === 0 || x === 49 || y === 0 || y === 49) return 0;
  return 0;
};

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

function mkRoom(
  name: string,
  opts: {
    owned: boolean;
    budget?: number;
    spawn?: { x: number; y: number; name: string };
    ctrl: { id: string; x: number; y: number; my?: boolean; owner?: string };
    sources: { id: string; x: number; y: number }[];
    sites?: { id: string; structureType: string; x: number; y: number }[];
    hostiles?: any[];
    portals?: { x: number; y: number; to: { roomName: string; x: number; y: number }; ticksToDecay?: number }[];
  }
) {
  const pos = (x: number, y: number) => ({ x, y, roomName: name });
  const mkStore = (energy: number, free: number) => ({
    energy,
    [globals.RESOURCE_ENERGY]: energy,
    getFreeCapacity: () => free
  });
  const spawnObj = opts.spawn
    ? {
        id: `sp_${opts.spawn.name}`,
        name: opts.spawn.name,
        owner: { username: "me" },
        structureType: "spawn",
        pos: pos(opts.spawn.x, opts.spawn.y),
        store: mkStore(300, 0)
      }
    : undefined;
  const ctrlObj = {
    id: opts.ctrl.id,
    my: opts.ctrl.my ?? opts.owned,
    owner: opts.ctrl.owner ? { username: opts.ctrl.owner } : opts.owned ? { username: "me" } : undefined,
    level: opts.owned ? 4 : 0,
    progress: 0,
    progressTotal: 1000,
    pos: pos(opts.ctrl.x, opts.ctrl.y)
  };
  const srcObjs = opts.sources.map(s => ({ id: s.id, pos: pos(s.x, s.y), energyCapacity: 3000 }));
  const siteObjs = (opts.sites ?? []).map(s => ({
    id: s.id,
    structureType: s.structureType,
    pos: pos(s.x, s.y)
  }));
  const portalObjs = (opts.portals ?? []).map((p, i) => ({
    id: `portal_${name}_${i}`,
    structureType: "portal",
    pos: pos(p.x, p.y),
    destination: p.to,
    ticksToDecay: p.ticksToDecay
  }));
  const allStructures = [...(spawnObj ? [spawnObj] : []), ...portalObjs];
  const myStructures = spawnObj ? [spawnObj] : [];
  return {
    name,
    controller: ctrlObj,
    energyAvailable: opts.budget ?? 800,
    energyCapacityAvailable: opts.budget ?? 800,
    getEventLog: () => [],
    find(type: number) {
      if (type === globals.FIND_MY_SPAWNS) return spawnObj ? [spawnObj] : [];
      if (type === globals.FIND_MY_STRUCTURES) return myStructures;
      if (type === globals.FIND_STRUCTURES) return allStructures;
      if (type === globals.FIND_SOURCES) return srcObjs;
      if (type === globals.FIND_MY_CONSTRUCTION_SITES) return siteObjs;
      if (type === globals.FIND_HOSTILE_CREEPS) return opts.hostiles ?? [];
      return [];
    }
  };
}

describe("CLAIM-MINE-NODES (buildNodeGraph & readRealm wiring)", () => {
  const saved: Record<string, any> = {};

  beforeEach(() => {
    for (const k of Object.keys(globals)) {
      saved[k] = (global as any)[k];
      (global as any)[k] = globals[k];
    }
    saved.Game = (global as any).Game;
    saved.Memory = (global as any).Memory;
    (global as any).Memory = { opsWorld: {}, opsRooms: {} };
  });

  afterEach(() => {
    for (const k of Object.keys(globals)) {
      if (saved[k] === undefined) delete (global as any)[k];
      else (global as any)[k] = saved[k];
    }
    if (saved.Game === undefined) delete (global as any).Game;
    else (global as any).Game = saved.Game;
    if (saved.Memory === undefined) delete (global as any).Memory;
    else (global as any).Memory = saved.Memory;
  });

  function setupGame(
    rooms: Record<string, any>,
    gclLevel: number,
    time = 100,
    creeps: Record<string, any> = {},
    terrainFor: (name: string) => Paint = () => openAll
  ) {
    const spawns: Record<string, any> = {};
    for (const r of Object.values(rooms)) {
      for (const s of r.find(globals.FIND_MY_SPAWNS)) spawns[s.name] = s;
    }
    (global as any).Game = {
      time,
      rooms,
      creeps,
      spawns,
      gcl: { level: gclLevel },
      map: {
        getRoomTerrain: (name: string) => ({ get: terrainFor(name) }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: () => ({}),
        findRoute: () => []
      },
      market: {
        getHistory: () => [],
        getAllOrders: () => []
      }
    };
  }

  it("populates graph.claimMine without disturbing graph.colony or graph.shed (GCL3, 1 owned spawnless)", () => {
    const home = mkRoom("W1N1", {
      owned: true,
      budget: 800,
      spawn: { name: "Sp1", x: 25, y: 25 },
      ctrl: { id: "cW1N1", x: 25, y: 15 },
      sources: [{ id: "sW1N1", x: 25, y: 30 }]
    });
    const ownedSpawnless = mkRoom("W0N1", {
      owned: true,
      ctrl: { id: "cW0N1", x: 25, y: 25, my: true },
      sources: [
        { id: "sW0N1a", x: 20, y: 20 },
        { id: "sW0N1b", x: 30, y: 30 }
      ]
    });
    const open = mkRoom("W1N2", {
      owned: false,
      ctrl: { id: "cW1N2", x: 25, y: 25 },
      sources: [
        { id: "sW1N2a", x: 20, y: 20 },
        { id: "sW1N2b", x: 30, y: 30 }
      ]
    });
    setupGame({ W1N1: home, W0N1: ownedSpawnless, W1N2: open }, 3);

    const g = buildNodeGraph(home as any);
    assert.equal(g.colony?.room, "W0N1");
    assert.isUndefined(g.shed);
    assert.deepEqual(g.claimMine, [{ room: "W1N2", controllerNodeId: "ctrl:cW1N2", sources: 2 }]);
  });

  it("leaves graph.claimMine undefined when Memory.claimRooms === false or slots <= 0", () => {
    const home = mkRoom("W1N1", {
      owned: true,
      budget: 800,
      spawn: { name: "Sp1", x: 25, y: 25 },
      ctrl: { id: "cW1N1", x: 25, y: 15 },
      sources: [{ id: "sW1N1", x: 25, y: 30 }]
    });
    const open = mkRoom("W1N2", {
      owned: false,
      ctrl: { id: "cW1N2", x: 25, y: 25 },
      sources: [{ id: "sW1N2a", x: 20, y: 20 }]
    });

    (global as any).Memory.claimRooms = false;
    setupGame({ W1N1: home, W1N2: open }, 3);
    assert.isUndefined(buildNodeGraph(home as any).claimMine);

    delete (global as any).Memory.claimRooms;
    setupGame({ W1N1: home, W1N2: open }, 1, 101);
    assert.isUndefined(buildNodeGraph(home as any).claimMine);
  });

  it("leaves graph.claimMine undefined when the only free slot is reserved by an unowned colony", () => {
    const home = mkRoom("W1N1", {
      owned: true,
      budget: 800,
      spawn: { name: "Sp1", x: 25, y: 25 },
      ctrl: { id: "cW1N1", x: 25, y: 15 },
      sources: [{ id: "sW1N1", x: 25, y: 30 }]
    });
    const openA = mkRoom("W1N2", {
      owned: false,
      ctrl: { id: "cW1N2", x: 25, y: 25 },
      sources: [
        { id: "sW1N2a", x: 20, y: 20 },
        { id: "sW1N2b", x: 30, y: 30 }
      ]
    });
    const openB = mkRoom("W0N1", {
      owned: false,
      ctrl: { id: "cW0N1", x: 25, y: 35 },
      sources: [{ id: "sW0N1a", x: 20, y: 20 }]
    });
    setupGame({ W1N1: home, W1N2: openA, W0N1: openB }, 2, 102);

    const g2 = buildNodeGraph(home as any);
    assert.equal(g2.colony?.room, "W1N2");
    assert.isUndefined(g2.claimMine);

    // At GCL 3 (slots=2, 1 reserved by colony W1N2), W0N1 becomes the claimMine target.
    setupGame({ W1N1: home, W1N2: openA, W0N1: openB }, 3, 103);
    const g3 = buildNodeGraph(home as any);
    assert.equal(g3.colony?.room, "W1N2");
    assert.deepEqual(g3.claimMine, [{ room: "W0N1", controllerNodeId: "ctrl:cW0N1", sources: 1 }]);
  });

  it("excludes raided unowned rooms and prefers mined remote rooms from miningRoomOf", () => {
    const home = mkRoom("W3N5", {
      owned: true,
      budget: 800,
      spawn: { name: "Sp35", x: 25, y: 25 },
      ctrl: { id: "cW3N5", x: 25, y: 15 },
      sources: [{ id: "sW3N5", x: 25, y: 30 }]
    });
    const colony = mkRoom("W3N6", {
      owned: true,
      ctrl: { id: "cW3N6", x: 25, y: 25, my: true },
      sources: [{ id: "sW3N6", x: 20, y: 20 }]
    });
    const raided = mkRoom("W4N5", {
      owned: false,
      ctrl: { id: "cW4N5", x: 25, y: 25 },
      sources: [
        { id: "sW4N5a", x: 20, y: 20 },
        { id: "sW4N5b", x: 30, y: 30 }
      ],
      hostiles: [
        {
          id: "inv1",
          owner: { username: "Invader" },
          hits: 500,
          ticksToLive: 1000,
          body: [],
          getActiveBodyparts: (p: string) => (p === "ranged_attack" ? 2 : 0)
        }
      ]
    });
    // Directly adjacent and mined by W3N5, lower landWorth (1 source, farther y).
    const minedRemote = mkRoom("W3N4", {
      owned: false,
      ctrl: { id: "cW3N4", x: 25, y: 46 },
      sources: [{ id: "sW3N4", x: 25, y: 46 }]
    });
    // Guarded transit room W2N5 blocks trade walk (miningOwners) to W1N5 while trailOf passes y=25.
    (global as any).Memory.opsRooms.W2N5 = { seen: 1, guards: [{ x: 25, y: 2 }] };
    const unminedHigherWorth = mkRoom("W1N5", {
      owned: false,
      ctrl: { id: "cW1N5", x: 25, y: 25 },
      sources: [
        { id: "sW1N5a", x: 20, y: 20 },
        { id: "sW1N5b", x: 30, y: 30 }
      ]
    });
    const band = (k: number) => k >= 23 && k <= 27;
    const exits: Record<string, Paint> = {
      W3N5: (x, y) => {
        if (y === 0 && band(x)) return 0; // N -> W3N6
        if (y === 49 && band(x)) return 0; // S -> W3N4
        if (x === 0 && band(y)) return 0; // W -> W4N5
        if (x === 49 && band(y)) return 0; // E -> W2N5
        return x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0;
      },
      W3N6: (x, y) => (y === 49 && band(x) ? 0 : x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0),
      W3N4: (x, y) => (y === 0 && band(x) ? 0 : x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0),
      W4N5: (x, y) => (x === 49 && band(y) ? 0 : x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0),
      W2N5: (x, y) => ((x === 0 || x === 49) && band(y) ? 0 : x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0),
      W1N5: (x, y) => (x === 0 && band(y) ? 0 : x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
    };
    const terrainFor = (name: string): Paint => exits[name] ?? (() => 1);

    setupGame(
      { W3N5: home, W3N6: colony, W4N5: raided, W3N4: minedRemote, W1N5: unminedHigherWorth },
      3,
      200,
      {},
      terrainFor
    );
    const g = buildNodeGraph(home as any);
    assert.equal(g.colony?.room, "W3N6");
    assert.equal(g.miningRoomOf["src:sW3N4"], "W3N5");
    assert.isUndefined(g.miningRoomOf["src:sW1N5a"]);
    assert.deepEqual(g.claimMine, [{ room: "W3N4", controllerNodeId: "ctrl:cW3N4", sources: 1 }]);
  });

  it("leaves graph.claimMine undefined when home cannot afford a claimer", () => {
    const home = mkRoom("W1N1", {
      owned: true,
      budget: 300,
      spawn: { name: "Sp1", x: 25, y: 25 },
      ctrl: { id: "cW1N1", x: 25, y: 15 },
      sources: [{ id: "sW1N1", x: 25, y: 30 }]
    });
    const open = mkRoom("W1N2", {
      owned: false,
      ctrl: { id: "cW1N2", x: 25, y: 25 },
      sources: [{ id: "sW1N2a", x: 20, y: 20 }]
    });
    setupGame({ W1N1: home, W1N2: open }, 3, 300);
    assert.isUndefined(buildNodeGraph(home as any).claimMine);
  });

  it("keeps shedColony behavior intact when slots===0 and a better room clears hysteresis", () => {
    const home = mkRoom("W1N1", {
      owned: true,
      budget: 800,
      spawn: { name: "Sp1", x: 25, y: 25 },
      ctrl: { id: "cW1N1", x: 25, y: 15 },
      sources: [{ id: "sW1N1", x: 25, y: 30 }]
    });
    const farOwned = mkRoom("W3N1", {
      owned: true,
      ctrl: { id: "cW3N1", x: 25, y: 25, my: true },
      sources: [{ id: "sW3N1", x: 20, y: 20 }]
    });
    const nearOpen = mkRoom("W1N2", {
      owned: false,
      ctrl: { id: "cW1N2", x: 25, y: 35 },
      sources: [
        { id: "sW1N2a", x: 20, y: 20 },
        { id: "sW1N2b", x: 30, y: 30 }
      ]
    });
    setupGame({ W1N1: home, W3N1: farOwned, W1N2: nearOpen }, 2, 400);
    const g = buildNodeGraph(home as any);
    assert.deepEqual(g.shed, {
      room: "W3N1",
      controllerNodeId: "ctrl:cW3N1",
      targetRoom: "W1N2",
      targetControllerNodeId: "ctrl:cW1N2"
    });
    assert.deepEqual(g.colony, { room: "W1N2", controllerNodeId: "ctrl:cW1N2", owned: false, site: undefined });
    assert.isUndefined(g.claimMine);
  });
});
