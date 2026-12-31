/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
import { limitRooms } from "../../src/ops/paths";

type Paint = (x: number, y: number) => number;

const openAll: Paint = () => 0;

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

function mkRoom(
  name: string,
  opts: {
    owned?: boolean;
    budget?: number;
    spawns?: { x: number; y: number; name: string }[];
    ctrl?: {
      id: string;
      x: number;
      y: number;
      my?: boolean;
      owner?: string;
      reservation?: { username: string; ticksToEnd: number };
    };
    sources?: { id: string; x: number; y: number }[];
    structures?: any[];
    hostiles?: any[];
  } = {}
) {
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
    getUsedCapacity: () => energy,
    getFreeCapacity: () => free
  });
  const spawnObjs = (opts.spawns ?? []).map(s => ({
    id: `sp_${s.name}`,
    name: s.name,
    owner: { username: "me" },
    structureType: "spawn",
    pos: pos(s.x, s.y),
    store: mkStore(300, 0),
    my: true,
    isActive: () => true
  }));
  const ctrlObj = opts.ctrl
    ? {
        id: opts.ctrl.id,
        my: opts.ctrl.my ?? opts.owned ?? false,
        owner: opts.ctrl.owner ? { username: opts.ctrl.owner } : opts.owned ? { username: "me" } : undefined,
        reservation: opts.ctrl.reservation,
        level: opts.owned ? 4 : 0,
        progress: 0,
        progressTotal: 1000,
        pos: pos(opts.ctrl.x, opts.ctrl.y)
      }
    : undefined;
  const srcObjs = (opts.sources ?? []).map(s => ({ id: s.id, pos: pos(s.x, s.y), energyCapacity: 3000 }));
  const extraStructs = (opts.structures ?? []).map(s => ({ ...s, pos: pos(s.x ?? 25, s.y ?? 25) }));
  const allStructures = [...spawnObjs, ...extraStructs];
  return {
    name,
    controller: ctrlObj,
    energyAvailable: opts.budget ?? 800,
    energyCapacityAvailable: opts.budget ?? 800,
    getEventLog: () => [],
    find(type: number) {
      if (type === globals.FIND_MY_SPAWNS) return spawnObjs;
      if (type === globals.FIND_MY_STRUCTURES) return spawnObjs;
      if (type === globals.FIND_STRUCTURES) return allStructures;
      if (type === globals.FIND_SOURCES) return srcObjs;
      if (type === globals.FIND_HOSTILE_CREEPS) return opts.hostiles ?? [];
      return [];
    }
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

describe("CORE-CLEAR (buildNodeGraph & readRealm)", () => {
  const g = global as any;
  const saved: Record<string, any> = {};

  beforeEach(() => {
    for (const k of Object.keys(globals)) {
      saved[k] = g[k];
      g[k] = globals[k];
    }
    saved.Game = g.Game;
    saved.Memory = g.Memory;
    g.Memory = { opsWorld: {}, opsRooms: {}, opsPlans: {} };
  });

  afterEach(() => {
    for (const k of Object.keys(globals)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
    if (saved.Game === undefined) delete g.Game;
    else g.Game = saved.Game;
    if (saved.Memory === undefined) delete g.Memory;
    else g.Memory = saved.Memory;
    limitRooms([], {});
  });

  function setupGame(
    rooms: Record<string, any>,
    gclLevel: number,
    time = 100,
    neighbors: Record<string, Record<number, string>> = {},
    creeps: Record<string, any> = {},
    terrainFor: (name: string) => Paint = () => openAll
  ) {
    const spawns: Record<string, any> = {};
    for (const r of Object.values(rooms)) {
      for (const s of r.find(globals.FIND_MY_SPAWNS)) spawns[s.name] = s;
    }
    g.Game = {
      time,
      rooms,
      creeps,
      spawns,
      gcl: { level: gclLevel },
      map: {
        getRoomTerrain: (name: string) => ({ get: terrainFor(name) }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: makeExits(neighbors),
        findRoute: () => []
      },
      market: {
        getHistory: () => [],
        getAllOrders: () => []
      }
    };
  }

  it("puts an open claim-worthy room with info.core in graph.cores for its sponsoring able home only (even behind a keeper room / beyond lookout)", () => {
    const farHome = mkRoom("W64N11", {
      owned: true,
      budget: 1300,
      spawns: [
        { name: "FarA", x: 25, y: 25 },
        { name: "FarB", x: 28, y: 25 }
      ],
      ctrl: { id: "cW64N11", x: 25, y: 15 },
      sources: [{ id: "sW64N11", x: 15, y: 25 }]
    });
    const nearWeakHome = mkRoom("W62N11", {
      owned: true,
      budget: 300,
      spawns: [{ name: "NearA", x: 25, y: 25 }],
      ctrl: { id: "cW62N11", x: 25, y: 15 },
      sources: [{ id: "sW62N11", x: 15, y: 25 }]
    });
    const target = mkRoom("W60N11", {
      ctrl: {
        id: "cW60N11",
        x: 25,
        y: 25,
        reservation: { username: "Invader", ticksToEnd: 2000 }
      },
      sources: [
        { id: "sW60N11a", x: 20, y: 20 },
        { id: "sW60N11b", x: 30, y: 30 }
      ],
      structures: [{ structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 27, y: 12, hits: 100000 }]
    });
    const neighbors = {
      W64N11: { [globals.FIND_EXIT_RIGHT]: "W63N11" },
      W63N11: { [globals.FIND_EXIT_LEFT]: "W64N11", [globals.FIND_EXIT_RIGHT]: "W62N11" },
      W62N11: { [globals.FIND_EXIT_LEFT]: "W63N11", [globals.FIND_EXIT_RIGHT]: "W61N11" },
      W61N11: { [globals.FIND_EXIT_LEFT]: "W62N11", [globals.FIND_EXIT_RIGHT]: "W60N11" },
      W60N11: { [globals.FIND_EXIT_LEFT]: "W61N11" }
    };
    g.Memory.opsRooms.W63N11 = { seen: 50, guards: [{ x: 25, y: 2 }] };
    const band = (k: number) => k >= 23 && k <= 27;
    const terrainFor = (name: string): Paint => (x, y) => {
      const ex = neighbors[name as keyof typeof neighbors] ?? {};
      if (x === 0) return ex[globals.FIND_EXIT_LEFT] && band(y) ? 0 : 1;
      if (x === 49) return ex[globals.FIND_EXIT_RIGHT] && band(y) ? 0 : 1;
      if (y === 0) return ex[globals.FIND_EXIT_TOP] && band(x) ? 0 : 1;
      if (y === 49) return ex[globals.FIND_EXIT_BOTTOM] && band(x) ? 0 : 1;
      return 0;
    };

    setupGame({ W64N11: farHome, W62N11: nearWeakHome, W60N11: target }, 3, 100, neighbors, {}, terrainFor);

    const farGraph = buildNodeGraph(farHome as any);
    const nearGraph = buildNodeGraph(nearWeakHome as any);

    assert.deepEqual(farGraph.cores.W60N11, { x: 27, y: 12, hits: 100000 });
    assert.isUndefined(nearGraph.cores.W60N11);
    assert.isDefined(farGraph.spawnNode?.walks?.FarB?.["ctrl:cW60N11"], "secondary spawn walks must include core-clear target controller");

    const coreless = mkRoom("W60N11", {
      ctrl: { id: "cW60N11", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [
        { id: "sW60N11a", x: 20, y: 20 },
        { id: "sW60N11b", x: 30, y: 30 }
      ]
    });
    setupGame({ W64N11: farHome, W62N11: nearWeakHome, W60N11: coreless }, 3, 101, neighbors, {}, terrainFor);
    const heldGraph = buildNodeGraph(farHome as any);
    assert.isFalse(heldGraph.sourceNodes.some(n => n.room === "W60N11"), "its miners do not cross the keeper room");
    assert.deepEqual(heldGraph.claimMine, [{ room: "W60N11", controllerNodeId: "ctrl:cW60N11", sources: 2 }]);
  });

  it("assigns a core-blocked room only to the nearer able home, not another able home", () => {
    const homeClose = mkRoom("W61N15", {
      owned: true,
      budget: 800,
      spawns: [{ name: "CloseSp", x: 25, y: 25 }],
      ctrl: { id: "cW61N15", x: 25, y: 15 },
      sources: [{ id: "sW61N15", x: 15, y: 25 }]
    });
    const homeFar = mkRoom("W63N15", {
      owned: true,
      budget: 800,
      spawns: [{ name: "FarSp", x: 25, y: 25 }],
      ctrl: { id: "cW63N15", x: 25, y: 15 },
      sources: [{ id: "sW63N15", x: 15, y: 25 }]
    });
    const target = mkRoom("W60N15", {
      ctrl: {
        id: "cW60N15",
        x: 25,
        y: 25,
        reservation: { username: "Invader", ticksToEnd: 2000 }
      },
      sources: [
        { id: "sW60N15a", x: 20, y: 20 },
        { id: "sW60N15b", x: 30, y: 30 }
      ],
      structures: [{ structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 26, y: 26, hits: 100000 }]
    });
    setupGame({ W61N15: homeClose, W63N15: homeFar, W60N15: target }, 3, 200);

    assert.deepEqual(buildNodeGraph(homeClose as any).cores.W60N15, { x: 26, y: 26, hits: 100000 });
    assert.isUndefined(buildNodeGraph(homeFar as any).cores.W60N15);
  });

  it("excludes closed/stronghold rooms, player-owned rooms, player-reserved rooms, sealed rooms, raided rooms, and 0-source rooms", () => {
    const home = mkRoom("W65N25", {
      owned: true,
      budget: 800,
      spawns: [{ name: "Sp", x: 25, y: 25 }],
      ctrl: { id: "cHome", x: 25, y: 15 },
      sources: [{ id: "sHome", x: 15, y: 25 }]
    });
    const stronghold = mkRoom("W65N26", {
      ctrl: { id: "cSh", x: 25, y: 25, owner: "Invader" },
      sources: [{ id: "sSh", x: 20, y: 20 }],
      structures: [
        {
          structureType: globals.STRUCTURE_INVADER_CORE,
          level: 2,
          x: 25,
          y: 20,
          hits: 100000,
          effects: [{ effect: globals.EFFECT_COLLAPSE_TIMER, ticksRemaining: 1000 }]
        },
        { structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 26, y: 20, hits: 100000 }
      ]
    });
    const playerOwned = mkRoom("W66N25", {
      ctrl: { id: "cFoe", x: 25, y: 25, owner: "Alice" },
      sources: [{ id: "sFoe", x: 20, y: 20 }],
      structures: [{ structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 26, y: 20, hits: 100000 }]
    });
    const playerReserved = mkRoom("W64N25", {
      ctrl: { id: "cRes", x: 25, y: 25, reservation: { username: "Alice", ticksToEnd: 3000 } },
      sources: [{ id: "sRes", x: 20, y: 20 }],
      structures: [{ structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 26, y: 20, hits: 100000 }]
    });
    const sealed = mkRoom("W65N24", {
      ctrl: { id: "cSeal", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [{ id: "sSeal", x: 20, y: 20 }],
      structures: [
        { structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 26, y: 20, hits: 100000 },
        ...[
          [24, 24], [25, 24], [26, 24],
          [24, 25],           [26, 25],
          [24, 26], [25, 26], [26, 26]
        ].map(([x, y]) => ({ structureType: globals.STRUCTURE_WALL, x, y }))
      ]
    });
    const raided = mkRoom("W66N26", {
      ctrl: { id: "cRaid", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [{ id: "sRaid", x: 20, y: 20 }],
      structures: [{ structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 26, y: 20, hits: 100000 }],
      hostiles: [
        {
          id: "inv",
          owner: { username: "Invader" },
          hits: 500,
          ticksToLive: 500,
          body: [],
          getActiveBodyparts: (p: string) => (p === globals.RANGED_ATTACK ? 2 : 0)
        }
      ]
    });
    const sourceless = mkRoom("W64N26", {
      ctrl: { id: "cNoSrc", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [],
      structures: [{ structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 26, y: 20, hits: 100000 }]
    });

    setupGame(
      {
        W65N25: home,
        W65N26: stronghold,
        W66N25: playerOwned,
        W64N25: playerReserved,
        W65N24: sealed,
        W66N26: raided,
        W64N26: sourceless
      },
      5,
      300
    );

    const graph = buildNodeGraph(home as any);
    assert.deepEqual(graph.cores, {});

    g.Memory.opsWorld["ctrl:cFogFoe"] = {
      id: "ctrl:cFogFoe",
      kind: "controller",
      room: "W66N24",
      x: 25,
      y: 25,
      spots: 4,
      owned: false,
      taken: true
    };
    g.Memory.opsWorld["src:sFogFoe"] = {
      id: "src:sFogFoe",
      kind: "source",
      room: "W66N24",
      x: 20,
      y: 20,
      spots: 4,
      controllerNodeId: "ctrl:cFogFoe",
      energyCapacity: 3000
    };
    g.Memory.opsRooms.W66N24 = { seen: 1, core: { x: 26, y: 20, hits: 100000 } };
    setupGame({ W65N25: home }, 5, 301);
    assert.isUndefined(buildNodeGraph(home as any).cores.W66N24, "fogged player-owned room must not be cleared");
  });

  it("clears a profitable unmined remote core without a GCL slot or claimRooms, but not when home cannot afford a claimer", () => {
    const home = mkRoom("W61N31", {
      owned: true,
      budget: 800,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cW61N31", x: 25, y: 15 },
      sources: [{ id: "sW61N31", x: 15, y: 25 }]
    });
    const coreRoom = mkRoom("W61N32", {
      ctrl: { id: "cW61N32", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [
        { id: "sW61N32a", x: 20, y: 20 },
        { id: "sW61N32b", x: 30, y: 30 }
      ],
      structures: [{ structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 27, y: 12, hits: 100000 }]
    });

    setupGame({ W61N31: home, W61N32: coreRoom }, 1, 400);
    const noGcl = buildNodeGraph(home as any);
    assert.isUndefined(noGcl.colony, "no GCL slot");
    assert.deepEqual(noGcl.claimMine ?? [], [], "no claimMine without GCL slot");
    assert.deepEqual(noGcl.cores.W61N32, { x: 27, y: 12, hits: 100000 }, "cleared as held remote");

    g.Memory.claimRooms = false;
    setupGame({ W61N31: home, W61N32: coreRoom }, 3, 401);
    const noClaim = buildNodeGraph(home as any);
    assert.isUndefined(noClaim.colony, "claimRooms disabled");
    assert.deepEqual(noClaim.claimMine ?? [], [], "no claimMine when claimRooms disabled");
    assert.deepEqual(noClaim.cores.W61N32, { x: 27, y: 12, hits: 100000 }, "cleared as held remote");

    delete g.Memory.claimRooms;
    const poorHome = mkRoom("W61N31", {
      owned: true,
      budget: 300,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cW61N31", x: 25, y: 15 },
      sources: [{ id: "sW61N31", x: 15, y: 25 }]
    });
    setupGame({ W61N31: poorHome, W61N32: coreRoom }, 3, 402);
    assert.isUndefined(buildNodeGraph(poorHome as any).cores.W61N32, "home cannot afford claimer");
  });

  it("lets a better open room take the last GCL slot while clearing a worse adjacent remote core without claiming it", () => {
    const home = mkRoom("W61N41", {
      owned: true,
      budget: 800,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cW61N41", x: 25, y: 15 },
      sources: [{ id: "sW61N41", x: 15, y: 25 }]
    });
    const bestOpen = mkRoom("W61N42", {
      ctrl: { id: "cW61N42", x: 25, y: 25 },
      sources: [
        { id: "sW61N42a", x: 20, y: 20 },
        { id: "sW61N42b", x: 30, y: 30 }
      ]
    });
    const worseCore = mkRoom("W60N41", {
      ctrl: { id: "cW60N41", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [{ id: "sW60N41a", x: 20, y: 20 }],
      structures: [{ structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 27, y: 12, hits: 100000 }]
    });
    g.Memory.roomRanks = {
      W61N42: { alone: 100, added: 100, mean: 100, at: 1, ownerSig: "W61N41" },
      W60N41: { alone: 30, added: 30, mean: 30, at: 1, ownerSig: "W61N41" }
    };

    setupGame({ W61N41: home, W61N42: bestOpen, W60N41: worseCore }, 2, 500);
    const graph = buildNodeGraph(home as any);
    assert.equal(graph.colony?.room, "W61N42");
    assert.deepEqual(graph.claimMine ?? [], []);
    assert.deepEqual(graph.cores.W60N41, { x: 27, y: 12, hits: 100000 });
  });

  it("clears a better core-blocked room and holds the last GCL slot instead of claiming a worse open room, including while Invader reservation decays", () => {
    const home = mkRoom("W61N51", {
      owned: true,
      budget: 800,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cW61N51", x: 25, y: 15 },
      sources: [{ id: "sW61N51", x: 15, y: 25 }]
    });
    const worseOpen = mkRoom("W61N52", {
      ctrl: { id: "cW61N52", x: 25, y: 40 },
      sources: [{ id: "sW61N52a", x: 20, y: 20 }]
    });
    const bestCore = mkRoom("W60N51", {
      ctrl: { id: "cW60N51", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [
        { id: "sW60N51a", x: 20, y: 20 },
        { id: "sW60N51b", x: 30, y: 30 }
      ],
      structures: [{ structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 27, y: 12, hits: 100000 }]
    });
    g.Memory.roomRanks = {
      W61N52: { alone: 30, added: 30, mean: 30, at: 1, ownerSig: "W61N51" },
      W60N51: { alone: 120, added: 120, mean: 120, at: 1, ownerSig: "W61N51" }
    };

    setupGame({ W61N51: home, W61N52: worseOpen, W60N51: bestCore }, 2, 600);
    const duringCore = buildNodeGraph(home as any);
    assert.deepEqual(duringCore.cores.W60N51, { x: 27, y: 12, hits: 100000 });
    assert.isUndefined(duringCore.colony, "must hold last GCL slot for better core-blocked room");
    assert.deepEqual(duringCore.claimMine ?? [], [], "no claimer while the core still stands");

    const bestDecay = mkRoom("W60N51", {
      ctrl: { id: "cW60N51", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 500 } },
      sources: [
        { id: "sW60N51a", x: 20, y: 20 },
        { id: "sW60N51b", x: 30, y: 30 }
      ],
      structures: []
    });
    setupGame({ W61N51: home, W61N52: worseOpen, W60N51: bestDecay }, 2, 700);
    const duringDecay = buildNodeGraph(home as any);
    assert.isUndefined(duringDecay.cores.W60N51, "core is dead, do not spawn another coreBuster");
    assert.isUndefined(duringDecay.colony, "must still hold last GCL slot while Invader reservation decays");
    assert.deepEqual(duringDecay.claimMine?.map(t => t.room), ["W60N51"], "sends a claimer to wear the reservation down");
    assert.equal(duringDecay.nodes["ctrl:cW60N51"].heldUntil, 1200);

    for (const [time, when] of [[701, "while it is held"], [1201, "once it has run out"]] as const) {
      setupGame({ W61N51: home, W61N52: worseOpen }, 2, time);
      const unseen = buildNodeGraph(home as any);
      assert.isUndefined(unseen.colony, `out of sight the slot is still kept, ${when}`);
      assert.deepEqual(unseen.claimMine?.map(t => t.room), ["W60N51"], when);
    }

    const bestOpen = mkRoom("W60N51", {
      ctrl: { id: "cW60N51", x: 25, y: 25 },
      sources: [
        { id: "sW60N51a", x: 20, y: 20 },
        { id: "sW60N51b", x: 30, y: 30 }
      ],
      structures: []
    });
    setupGame({ W61N51: home, W61N52: worseOpen, W60N51: bestOpen }, 2, 1201);
    const afterExpiry = buildNodeGraph(home as any);
    assert.equal(afterExpiry.colony?.room, "W60N51", "immediately claims best room once reservation expires");
  });

  it("still clears a level-0 core in an actively mined remote room even with claimRooms = false", () => {
    const home = mkRoom("W61N61", {
      owned: true,
      budget: 800,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cW61N61", x: 25, y: 15 },
      sources: [{ id: "sW61N61", x: 15, y: 25 }]
    });
    const remote = mkRoom("W62N61", {
      ctrl: { id: "cW62N61", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [{ id: "sW62N61a", x: 20, y: 20 }],
      structures: [{ structureType: globals.STRUCTURE_INVADER_CORE, level: 0, x: 27, y: 12, hits: 100000 }]
    });
    const neighbors = {
      W61N61: { [globals.FIND_EXIT_LEFT]: "W62N61" },
      W62N61: { [globals.FIND_EXIT_RIGHT]: "W61N61" }
    };
    g.Memory.claimRooms = false;
    const creeps = { m1: { name: "m1", room: remote, pos: { x: 20, y: 21, roomName: "W62N61" }, memory: { job: "mine:src:sW62N61a", opRoom: "W61N61" } } };
    setupGame({ W61N61: home, W62N61: remote }, 1, 1300, neighbors, creeps);
    assert.deepEqual(buildNodeGraph(home as any).cores.W62N61, { x: 27, y: 12, hits: 100000 });
  });

  it("skips Invader-reserved rooms held longer than the 5000-tick reserve cap so a free room can be claimed", () => {
    const home = mkRoom("W4S27", {
      owned: true,
      budget: 800,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cHome", x: 25, y: 15 },
      sources: [{ id: "sHome", x: 15, y: 25 }]
    });
    const foreverHeld = mkRoom("W3S26", {
      ctrl: { id: "cHeld", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 1e6 - 100 } },
      sources: [
        { id: "sHeld1", x: 20, y: 20 },
        { id: "sHeld2", x: 30, y: 30 }
      ]
    });
    const freeRoom = mkRoom("W3S27", {
      ctrl: { id: "cFree", x: 25, y: 40 },
      sources: [{ id: "sFree", x: 20, y: 20 }]
    });

    setupGame({ W4S27: home, W3S26: foreverHeld, W3S27: freeRoom }, 2, 100);
    const liveGraph = buildNodeGraph(home as any);
    assert.equal(liveGraph.colony?.room, "W3S27");
    assert.deepEqual(liveGraph.claimMine ?? [], []);

    setupGame({ W4S27: home, W3S27: freeRoom }, 2, 101);
    const fogGraph = buildNodeGraph(home as any);
    assert.equal(fogGraph.colony?.room, "W3S27");
    assert.deepEqual(fogGraph.claimMine ?? [], []);
  });
});
