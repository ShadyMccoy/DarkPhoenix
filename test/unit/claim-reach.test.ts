/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph, hasReachableHub } from "../../src/ops/nodes";
import { limitRooms } from "../../src/ops/paths";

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

function rowNames(row: number): string[] {
  return [`W4N${row}`, `W3N${row}`, `W2N${row}`, `W1N${row}`, `W0N${row}`];
}

function openCorridorTerrain(
  names: string[],
  swampRooms: Set<string> = new Set(),
  blockedRooms: Set<string> = new Set()
) {
  const openRooms = new Set(names);
  const idx = new Map(names.map((r, i) => [r, i]));
  return (name: string) => {
    if (!openRooms.has(name)) return undefined;
    const i = idx.get(name);
    const isSwamp = swampRooms.has(name);
    const isBlocked = blockedRooms.has(name);
    return (x: number, y: number) => {
      if (isBlocked) return 1;
      if (y === 0 || y === 49) return 1;
      if (x === 0) {
        if (i !== undefined && i > 0 && openRooms.has(names[i - 1]) && !blockedRooms.has(names[i - 1]) && y >= 20 && y <= 30) {
          return 0;
        }
        return 1;
      }
      if (x === 49) {
        if (i !== undefined && i < names.length - 1 && openRooms.has(names[i + 1]) && !blockedRooms.has(names[i + 1]) && y >= 20 && y <= 30) {
          return 0;
        }
        return 1;
      }
      return isSwamp ? 2 : 0;
    };
  };
}

function mkRoom(
  name: string,
  opts: {
    owned: boolean;
    budget?: number;
    spawn?: { x: number; y: number; name: string };
    ctrl: { id: string; x: number; y: number; my?: boolean; owner?: string };
    sources: { id: string; x: number; y: number }[];
  }
) {
  const pos = (x: number, y: number) => ({ x, y, roomName: name });
  const mkStore = (energy: number, free: number) => ({
    energy,
    [globals.RESOURCE_ENERGY]: energy,
    getFreeCapacity: () => free,
    getUsedCapacity: () => energy
  });
  const spawnObj = opts.spawn
    ? {
        id: `sp_${opts.spawn.name}`,
        name: opts.spawn.name,
        owner: { username: "me" },
        structureType: "spawn",
        pos: pos(opts.spawn.x, opts.spawn.y),
        store: mkStore(300, 0),
        my: true,
        isActive: () => true
      }
    : undefined;
  const ctrlObj = {
    id: opts.ctrl.id,
    my: opts.ctrl.my ?? opts.owned,
    owner: opts.ctrl.owner ? { username: opts.ctrl.owner } : opts.owned ? { username: "me" } : undefined,
    level: opts.owned ? ((opts.budget ?? 800) >= 650 ? 3 : 2) : 0,
    progress: 0,
    progressTotal: 1000,
    pos: pos(opts.ctrl.x, opts.ctrl.y)
  };
  const srcObjs = opts.sources.map(s => ({ id: s.id, pos: pos(s.x, s.y), energyCapacity: 3000 }));
  const allStructures = spawnObj ? [spawnObj] : [];
  return {
    name,
    controller: ctrlObj,
    energyAvailable: opts.budget ?? 800,
    energyCapacityAvailable: opts.budget ?? 800,
    getEventLog: () => [],
    find(type: number) {
      if (type === globals.FIND_MY_SPAWNS) return spawnObj ? [spawnObj] : [];
      if (type === globals.FIND_MY_STRUCTURES) return allStructures;
      if (type === globals.FIND_STRUCTURES) return allStructures;
      if (type === globals.FIND_SOURCES) return srcObjs;
      if (type === globals.FIND_MY_CONSTRUCTION_SITES) return [];
      if (type === globals.FIND_DROPPED_RESOURCES) return [];
      if (type === globals.FIND_HOSTILE_CREEPS) return [];
      if (type === globals.FIND_MINERALS) return [];
      if (type === globals.FIND_MY_CREEPS) return [];
      if (type === globals.FIND_TOMBSTONES) return [];
      return [];
    },
    lookForAt: () => []
  };
}

function setupWorld(opts: {
  row: number;
  time: number;
  gclLevel: number;
  farBudget: number;
  nearBudget?: number;
  swampOffsets?: number[];
  blockedOffsets?: number[];
  opsWorldExtra?: Record<string, any>;
  opsRoomsExtra?: Record<string, any>;
  creeps?: Record<string, any>;
  extraTerrain?: (name: string) => ((x: number, y: number) => number) | undefined;
}) {
  const names = rowNames(opts.row);
  const [farName, , nearName, , targetName] = names;
  const swampRooms = new Set((opts.swampOffsets ?? []).map(i => names[i]));
  const blockedRooms = new Set((opts.blockedOffsets ?? []).map(i => names[i]));
  const terrainFor = openCorridorTerrain(names, swampRooms, blockedRooms);

  const farHome = mkRoom(farName, {
    owned: true,
    budget: opts.farBudget,
    spawn: { x: 25, y: 25, name: `FarSpawn_${opts.row}` },
    ctrl: { id: `c_${farName}`, x: 25, y: 10 },
    sources: [{ id: `s_${farName}`, x: 15, y: 25 }]
  });
  const rooms: Record<string, any> = { [farName]: farHome };
  const spawns: Record<string, any> = { [`FarSpawn_${opts.row}`]: { name: `FarSpawn_${opts.row}`, owner: { username: "me" } } };
  if (opts.nearBudget !== undefined) {
    rooms[nearName] = mkRoom(nearName, {
      owned: true,
      budget: opts.nearBudget,
      spawn: { x: 25, y: 25, name: `NearSpawn_${opts.row}` },
      ctrl: { id: `c_${nearName}`, x: 25, y: 10 },
      sources: [{ id: `s_${nearName}`, x: 15, y: 25 }]
    });
    spawns[`NearSpawn_${opts.row}`] = { name: `NearSpawn_${opts.row}`, owner: { username: "me" } };
  }

  const targetCtrlId = `ctrl:c_${targetName}`;
  const opsWorld: Record<string, any> = {
    [targetCtrlId]: {
      id: targetCtrlId,
      kind: "controller",
      room: targetName,
      x: 25,
      y: 25,
      spots: 8,
      owned: false,
      taken: false
    },
    [`src:s_${targetName}_1`]: {
      id: `src:s_${targetName}_1`,
      kind: "source",
      room: targetName,
      x: 15,
      y: 25,
      spots: 6,
      controllerNodeId: targetCtrlId,
      energyCapacity: 3000
    },
    [`src:s_${targetName}_2`]: {
      id: `src:s_${targetName}_2`,
      kind: "source",
      room: targetName,
      x: 35,
      y: 25,
      spots: 6,
      controllerNodeId: targetCtrlId,
      energyCapacity: 3000
    },
    ...(opts.opsWorldExtra ?? {})
  };

  const opsRooms: Record<string, any> = {};
  for (const r of names) {
    opsRooms[r] = { seen: opts.time, ...(opts.opsRoomsExtra?.[r] ?? {}) };
  }

  (global as any).Game = {
    time: opts.time,
    gcl: { level: opts.gclLevel },
    rooms,
    spawns,
    creeps: opts.creeps ?? {},
    market: { orders: {}, credits: 0, getAllOrders: () => [], getHistory: () => [] },
    map: {
      getRoomTerrain: (name: string) => {
        const fn = terrainFor(name) ?? opts.extraTerrain?.(name);
        if (!fn) throw new Error(`no terrain for ${name}`);
        return { get: fn };
      },
      getRoomStatus: () => ({ status: "normal" }),
      describeExits: () => ({}),
      getRoomLinearDistance: () => 4
    }
  };
  (global as any).Memory = { opsWorld, opsRooms, opsPlans: {} };
  return { rooms, names, farName, nearName, targetName, targetCtrlId };
}

describe("CLAIM-REACH: sponsoring and walking claims 4+ rooms away", () => {
  const saved: Record<string, any> = {};
  let tick = 2000;

  before(() => {
    for (const [k, v] of Object.entries(globals)) {
      saved[k] = (global as any)[k];
      (global as any)[k] = v;
    }
    saved.Game = (global as any).Game;
    saved.Memory = (global as any).Memory;
    limitRooms([], {}, []);
  });

  after(() => {
    limitRooms([], {}, []);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete (global as any)[k];
      else (global as any)[k] = v;
    }
  });

  afterEach(() => {
    limitRooms([], {}, []);
  });

  it("far RCL3+ home (>= 650) sponsors and wires an open room 4 rooms away while near RCL2 home (< 650) does not", () => {
    const { rooms, farName, nearName, targetName, targetCtrlId } = setupWorld({
      row: 11,
      time: ++tick,
      gclLevel: 3,
      farBudget: 800,
      nearBudget: 550
    });
    const nearGraph = buildNodeGraph(rooms[nearName]);
    const farGraph = buildNodeGraph(rooms[farName]);
    assert.isUndefined(nearGraph.colony, "RCL2 home (< 650) must not sponsor");
    assert.equal(farGraph.colony?.room, targetName, "RCL3+ home (>= 650) 4 rooms away must sponsor target");
    assert.isDefined(
      farGraph.spawnNode?.edges[targetCtrlId],
      "spawnNode must have an edge to the far colony controller so planner can compute walk and keep node"
    );
    assert.isBelow(farGraph.spawnNode!.edges[targetCtrlId].dist, globals.CREEP_CLAIM_LIFE_TIME);
    assert.equal(farGraph.spawnNode!.walks?.[`FarSpawn_11`]?.[targetCtrlId], farGraph.spawnNode!.edges[targetCtrlId].dist);
  });

  it("hasReachableHub returns true for a 4-room colony with only the far home present", () => {
    const { rooms, farName, targetName } = setupWorld({
      row: 12,
      time: ++tick,
      gclLevel: 2,
      farBudget: 800
    });
    const farGraph = buildNodeGraph(rooms[farName]);
    assert.equal(farGraph.colony?.room, targetName);
    assert.isTrue(hasReachableHub(targetName));
  });

  it("far home below CLAIMER_COST (< 650) does not sponsor 4 rooms away", () => {
    const { rooms, farName } = setupWorld({
      row: 13,
      time: ++tick,
      gclLevel: 3,
      farBudget: 550,
      nearBudget: 550
    });
    const farGraph = buildNodeGraph(rooms[farName]);
    assert.isUndefined(farGraph.colony);
  });

  it("respects CREEP_CLAIM_LIFE_TIME when a 4-room route exceeds 600 ticks due to swamps", () => {
    const { rooms, farName } = setupWorld({
      row: 14,
      time: ++tick,
      gclLevel: 3,
      farBudget: 800,
      nearBudget: 550,
      swampOffsets: [1, 2, 3]
    });
    const farGraph = buildNodeGraph(rooms[farName]);
    assert.isUndefined(farGraph.colony, "must not sponsor when weighted walk >= CREEP_CLAIM_LIFE_TIME");
  });

  it("respects danger/claimWorth <= 0 at 4 rooms away", () => {
    const targetName = rowNames(15)[4];
    const { rooms, farName } = setupWorld({
      row: 15,
      time: ++tick,
      gclLevel: 3,
      farBudget: 800,
      nearBudget: 550,
      opsRoomsExtra: { [targetName]: { foeAt: tick } }
    });
    const farGraph = buildNodeGraph(rooms[farName]);
    assert.isUndefined(farGraph.colony, "must not sponsor a recently attacked room 4 rooms away");
  });

  it("does not sponsor when the 4-room corridor is blocked by walls", () => {
    const { rooms, farName } = setupWorld({
      row: 16,
      time: ++tick,
      gclLevel: 3,
      farBudget: 800,
      nearBudget: 550,
      blockedOffsets: [3]
    });
    const farGraph = buildNodeGraph(rooms[farName]);
    assert.isUndefined(farGraph.colony, "must not sponsor when no open border path connects home and target");
  });

  it("keeps claimer owned by the far home (homeOf) once it enters the 4-room-away target", () => {
    const names = rowNames(17);
    const farName = names[0];
    const targetName = names[4];
    const claimer = {
      name: "farClaimer",
      room: { name: targetName },
      pos: { x: 25, y: 24, roomName: targetName },
      memory: { job: `claim:ctrl:c_${targetName}`, opRoom: farName },
      ticksToLive: 350
    };
    const { rooms } = setupWorld({
      row: 17,
      time: ++tick,
      gclLevel: 3,
      farBudget: 800,
      nearBudget: 550,
      creeps: { farClaimer: claimer }
    });
    const farGraph = buildNodeGraph(rooms[farName]);
    const assigned = farGraph.rooms[farName].creeps.map((c: any) => c.name);
    assert.include(assigned, "farClaimer", "far home must keep owning its claimer in the target 4 rooms away");
  });

  it("still sponsors 4 rooms overland when an unrelated portal exists elsewhere on the shard", () => {
    const { rooms, farName, targetName, targetCtrlId } = setupWorld({
      row: 18,
      time: ++tick,
      gclLevel: 3,
      farBudget: 800,
      nearBudget: 550,
      opsRoomsExtra: {
        E40N40: {
          seen: tick,
          portals: [{ x: 10, y: 10, to: { room: "E41N41", x: 10, y: 10 } }]
        }
      }
    });
    const farGraph = buildNodeGraph(rooms[farName]);
    assert.equal(farGraph.colony?.room, targetName);
    assert.isDefined(farGraph.spawnNode?.edges[targetCtrlId]);
  });

  it("still isolates a truly cut-off room with no connecting borders (SPLIT-1)", () => {
    const names = rowNames(19);
    const farName = names[0];
    const targetName = names[4];
    const { rooms } = setupWorld({
      row: 19,
      time: ++tick,
      gclLevel: 2,
      farBudget: 800,
      blockedOffsets: [2]
    });
    buildNodeGraph(rooms[farName]);
    assert.isFalse(hasReachableHub(targetName));
  });
});
