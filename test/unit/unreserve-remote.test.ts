/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
import { limitRooms } from "../../src/ops/paths";
import { planRoom } from "../../src/ops/planner";
import { runReserve } from "../../src/ops/defs/reserve";

Object.assign(global, require("@screeps/common/lib/constants"));

describe("reserver at a controller others hold", () => {
  const g = global as any;
  const { Game: savedGame } = g;
  before(() => (g.Game = { time: 1, cpu: { getUsed: () => 0 } }));
  after(() => (g.Game = savedGame));

  const at = (username?: string) => {
    const done: string[] = [];
    const controller = { id: "c", ...(username ? { reservation: { username, ticksToEnd: 900 } } : {}) };
    const creep = {
      room: { name: "W0N1" },
      pos: { x: 24, y: 25, roomName: "W0N1" },
      owner: { username: "me" },
      memory: { arrived: true },
      ticksToLive: 400,
      getActiveBodyparts: () => 2,
      attackController: () => (done.push("attack"), OK),
      reserveController: () => (done.push("reserve"), OK)
    };
    const node = { id: "ctrl:c", kind: "controller", room: "W0N1", x: 25, y: 25, controller };
    const report = runReserve(node as any, creep as any);
    return { done, gave: report.gave[0].amount };
  };

  it("takes the Invaders' reservation down, and counts the CLAIM as given", () => {
    assert.deepEqual(at("Invader"), { done: ["attack"], gave: 2 });
  });

  it("reserves a free controller and our own", () => {
    assert.deepEqual(at(), { done: ["reserve"], gave: 2 });
    assert.deepEqual(at("me"), { done: ["reserve"], gave: 2 });
  });

  it("does not attack another player's reservation", () => {
    assert.notInclude(at("someone").done, "attack");
  });
});

describe("level-0 core in candidate held remotes", () => {
  const g = global as any;
  const openAll = () => 0;
  let savedGame: any;
  let savedMemory: any;

  beforeEach(() => {
    savedGame = g.Game;
    savedMemory = g.Memory;
    g.Memory = { opsWorld: {}, opsRooms: {}, opsPlans: {} };
  });

  afterEach(() => {
    if (savedGame === undefined) delete g.Game;
    else g.Game = savedGame;
    if (savedMemory === undefined) delete g.Memory;
    else g.Memory = savedMemory;
    limitRooms([], {});
  });

  const pos = (roomName: string, x: number, y: number) => ({
    x,
    y,
    roomName,
    inRangeTo: (ox: number, oy: number, r: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy)) <= r,
    getRangeTo: (ox: number, oy: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy))
  });

  const mkStore = (energy: number, free: number) => ({
    energy,
    energyCapacity: energy + free,
    [RESOURCE_ENERGY]: energy,
    getUsedCapacity: (r?: string) => (r && r !== RESOURCE_ENERGY ? 0 : energy),
    getFreeCapacity: () => free
  });

  function mkRoom(
    name: string,
    opts: {
      owned?: boolean;
      level?: number;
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
    const level = opts.level ?? (opts.owned ? 4 : 0);
    const spawnObjs = (opts.spawns ?? []).map(s => ({
      id: `sp_${s.name}`,
      name: s.name,
      owner: { username: "me" },
      structureType: STRUCTURE_SPAWN,
      pos: pos(name, s.x, s.y),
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
          level,
          progress: 0,
          progressTotal: 1000,
          pos: pos(name, opts.ctrl.x, opts.ctrl.y)
        }
      : undefined;
    const srcObjs = (opts.sources ?? []).map(s => ({
      id: s.id,
      pos: pos(name, s.x, s.y),
      energyCapacity: 3000,
      energy: 3000
    }));
    const extraStructs = (opts.structures ?? []).map(s => ({ ...s, pos: pos(name, s.x ?? 25, s.y ?? 25) }));
    const allStructures = [...spawnObjs, ...extraStructs];
    return {
      name,
      controller: ctrlObj,
      energyAvailable: opts.budget ?? 1300,
      energyCapacityAvailable: opts.budget ?? 1300,
      getEventLog: () => [],
      find(type: number) {
        if (type === FIND_MY_SPAWNS) return spawnObjs;
        if (type === FIND_MY_STRUCTURES) return spawnObjs;
        if (type === FIND_STRUCTURES) return allStructures;
        if (type === FIND_SOURCES) return srcObjs;
        if (type === FIND_HOSTILE_CREEPS) return opts.hostiles ?? [];
        return [];
      }
    };
  }

  function setupGame(
    rooms: Record<string, any>,
    gclLevel: number,
    time = 100,
    creeps: Record<string, any> = {},
    neighbors: Record<string, Record<number, string>> = {}
  ) {
    const spawns: Record<string, any> = {};
    for (const r of Object.values(rooms)) {
      for (const s of r.find(FIND_MY_SPAWNS)) spawns[s.name] = s;
    }
    g.Game = {
      time,
      rooms,
      creeps,
      spawns,
      gcl: { level: gclLevel },
      cpu: { getUsed: () => 0, tickLimit: 500, limit: 20 },
      map: {
        getRoomTerrain: () => ({ get: openAll }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: (room: string) => neighbors[room] ?? {}
      },
      market: {
        getHistory: () => [],
        getAllOrders: () => []
      }
    };
  }

  it("emits clearCore (and not reserve) for a level-0 core in a profitable unmined adjacent remote", () => {
    const home = mkRoom("W71N11", {
      owned: true,
      budget: 1300,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cW71N11", x: 25, y: 15 },
      sources: [{ id: "sW71N11", x: 15, y: 25 }]
    });
    const remote = mkRoom("W70N11", {
      ctrl: { id: "cW70N11", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 3000 } },
      sources: [
        { id: "sW70N11a", x: 12, y: 20 },
        { id: "sW70N11b", x: 12, y: 30 }
      ],
      structures: [{ structureType: STRUCTURE_INVADER_CORE, level: 0, x: 27, y: 12, hits: 100000 }]
    });
    g.Memory.claimRooms = false;
    setupGame({ W71N11: home, W70N11: remote }, 1, 100);
    const graph = buildNodeGraph(home as any);
    assert.deepEqual(graph.cores?.W70N11, { x: 27, y: 12, hits: 100000 });
    const plan = planRoom(graph);
    assert.isTrue(plan.ops.some(op => op.id === "clearCore:W70N11" && op.target === 1));
    assert.isFalse(plan.ops.some(op => op.id === "reserve:ctrl:cW70N11" && op.target > 0));
  });

  it("does not emit clearCore for strongholds, keeper rooms, barred rooms, out-of-reach rooms, or unprofitable far rooms", () => {
    const home = mkRoom("W75N25", {
      owned: true,
      budget: 1300,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cHome75", x: 25, y: 15 },
      sources: [{ id: "sHome75", x: 15, y: 25 }]
    });
    const stronghold = mkRoom("W75N26", {
      ctrl: { id: "cSh75", x: 25, y: 25, owner: "Invader" },
      sources: [{ id: "sSh75", x: 20, y: 20 }],
      structures: [
        {
          structureType: STRUCTURE_INVADER_CORE,
          level: 2,
          x: 25,
          y: 20,
          hits: 100000,
          effects: [{ effect: EFFECT_COLLAPSE_TIMER, ticksRemaining: 1000 }]
        },
        { structureType: STRUCTURE_INVADER_CORE, level: 0, x: 26, y: 20, hits: 100000 }
      ]
    });
    const keeper = mkRoom("W76N25", {
      ctrl: { id: "cKeep75", x: 25, y: 25 },
      sources: [{ id: "sKeep75", x: 20, y: 20 }],
      structures: [
        { structureType: STRUCTURE_KEEPER_LAIR, x: 20, y: 22 },
        { structureType: STRUCTURE_INVADER_CORE, level: 0, x: 26, y: 20, hits: 100000 }
      ]
    });
    const barred = mkRoom("W74N25", {
      ctrl: { id: "cBar75", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [{ id: "sBar75", x: 20, y: 20 }],
      structures: [
        { structureType: STRUCTURE_INVADER_CORE, level: 0, x: 26, y: 20, hits: 100000 },
        ...[
          [24, 24],
          [25, 24],
          [26, 24],
          [24, 25],
          [26, 25],
          [24, 26],
          [25, 26],
          [26, 26]
        ].map(([x, y]) => ({ structureType: STRUCTURE_WALL, x, y }))
      ]
    });
    const outOfReach = mkRoom("W79N25", {
      ctrl: { id: "cFarOut75", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [{ id: "sFarOut75", x: 20, y: 20 }],
      structures: [{ structureType: STRUCTURE_INVADER_CORE, level: 0, x: 26, y: 20, hits: 100000 }]
    });
    const unprofitableFar = mkRoom("W75N22", {
      ctrl: { id: "cUnprof75", x: 25, y: 45, reservation: { username: "Invader", ticksToEnd: 3000 } },
      sources: [{ id: "sUnprof75", x: 25, y: 48 }],
      structures: [{ structureType: STRUCTURE_INVADER_CORE, level: 0, x: 24, y: 48, hits: 100000 }]
    });
    const openMid1 = mkRoom("W75N24", {});
    const openMid2 = mkRoom("W75N23", {});
    g.Memory.claimRooms = false;
    setupGame(
      {
        W75N25: home,
        W75N26: stronghold,
        W76N25: keeper,
        W74N25: barred,
        W79N25: outOfReach,
        W75N24: openMid1,
        W75N23: openMid2,
        W75N22: unprofitableFar
      },
      1,
      200
    );
    const graph = buildNodeGraph(home as any);
    assert.isUndefined(graph.cores?.W75N26, "stronghold excluded");
    assert.isUndefined(graph.cores?.W76N25, "keeper excluded");
    assert.isUndefined(graph.cores?.W74N25, "barred excluded");
    assert.isUndefined(graph.cores?.W79N25, "out of reach excluded");
    assert.isTrue((graph.heldRemotes ?? []).some(h => h.room === "W75N22"), "unprofitable far room is reachable");
    const plan = planRoom(graph);
    for (const r of ["W75N26", "W76N25", "W74N25", "W79N25", "W75N22"]) {
      assert.isFalse(
        plan.ops.some(op => op.id === `clearCore:${r}` && op.target > 0),
        `should not clear ${r}`
      );
    }
  });

  it("keeps actively mined and claim-worthy core clearing unchanged", () => {
    const home = mkRoom("W72N31", {
      owned: true,
      budget: 300,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cW72N31", x: 25, y: 15 },
      sources: [{ id: "sW72N31", x: 15, y: 25 }]
    });
    const minedRemote = mkRoom("W73N31", {
      ctrl: { id: "cW73N31", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [{ id: "sW73N31a", x: 20, y: 20 }],
      structures: [{ structureType: STRUCTURE_INVADER_CORE, level: 0, x: 27, y: 12, hits: 100000 }]
    });
    g.Memory.claimRooms = false;
    const creeps = {
      m1: {
        name: "m1",
        room: minedRemote,
        pos: pos("W73N31", 20, 21),
        memory: { job: "mine:src:sW73N31a", opRoom: "W72N31" }
      }
    };
    const neighbors = {
      W72N31: { [FIND_EXIT_RIGHT]: "W73N31" },
      W73N31: { [FIND_EXIT_LEFT]: "W72N31" }
    };
    setupGame({ W72N31: home, W73N31: minedRemote }, 1, 300, creeps, neighbors);
    assert.deepEqual(buildNodeGraph(home as any).cores?.W73N31, { x: 27, y: 12, hits: 100000 });

    delete g.Memory.claimRooms;
    const claimHome = mkRoom("W72N41", {
      owned: true,
      budget: 800,
      spawns: [{ name: "Sp2", x: 25, y: 25 }],
      ctrl: { id: "cW72N41", x: 25, y: 15 },
      sources: [{ id: "sW72N41", x: 15, y: 25 }]
    });
    const claimTarget = mkRoom("W71N41", {
      ctrl: { id: "cW71N41", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 2000 } },
      sources: [
        { id: "sW71N41a", x: 20, y: 20 },
        { id: "sW71N41b", x: 30, y: 30 }
      ],
      structures: [{ structureType: STRUCTURE_INVADER_CORE, level: 0, x: 27, y: 12, hits: 100000 }]
    });
    setupGame({ W72N41: claimHome, W71N41: claimTarget }, 2, 301);
    const claimGraph = buildNodeGraph(claimHome as any);
    assert.deepEqual(claimGraph.cores?.W71N41, { x: 27, y: 12, hits: 100000 });
    assert.isTrue(planRoom(claimGraph).ops.some(op => op.id === "clearCore:W71N41" && op.target === 1));
  });
});

describe("multi-claimer unreserve for invader-held remotes", () => {
  const g = global as any;
  const openAll = () => 0;
  let savedGame: any;
  let savedMemory: any;

  beforeEach(() => {
    savedGame = g.Game;
    savedMemory = g.Memory;
    g.Memory = { opsWorld: {}, opsRooms: {}, opsPlans: {}, claimRooms: false };
  });

  afterEach(() => {
    if (savedGame === undefined) delete g.Game;
    else g.Game = savedGame;
    if (savedMemory === undefined) delete g.Memory;
    else g.Memory = savedMemory;
    limitRooms([], {});
  });

  const pos = (roomName: string, x: number, y: number) => ({
    x,
    y,
    roomName,
    inRangeTo: (ox: number, oy: number, r: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy)) <= r,
    getRangeTo: (ox: number, oy: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy))
  });

  const mkStore = (energy: number, free: number) => ({
    energy,
    energyCapacity: energy + free,
    [RESOURCE_ENERGY]: energy,
    getUsedCapacity: (r?: string) => (r && r !== RESOURCE_ENERGY ? 0 : energy),
    getFreeCapacity: () => free
  });

  function mkRoom(
    name: string,
    opts: {
      owned?: boolean;
      level?: number;
      budget?: number;
      spawns?: { x: number; y: number; name: string }[];
      ctrl?: {
        id: string;
        x: number;
        y: number;
        my?: boolean;
        reservation?: { username: string; ticksToEnd: number };
      };
      sources?: { id: string; x: number; y: number }[];
      structures?: any[];
    } = {}
  ) {
    const level = opts.level ?? (opts.owned ? 4 : 0);
    const spawnObjs = (opts.spawns ?? []).map(s => ({
      id: `sp_${s.name}`,
      name: s.name,
      owner: { username: "me" },
      structureType: STRUCTURE_SPAWN,
      pos: pos(name, s.x, s.y),
      store: mkStore(300, 0),
      my: true,
      isActive: () => true
    }));
    const ctrlObj = opts.ctrl
      ? {
          id: opts.ctrl.id,
          my: opts.ctrl.my ?? opts.owned ?? false,
          owner: opts.owned ? { username: "me" } : undefined,
          reservation: opts.ctrl.reservation,
          level,
          progress: 0,
          progressTotal: 1000,
          pos: pos(name, opts.ctrl.x, opts.ctrl.y)
        }
      : undefined;
    const srcObjs = (opts.sources ?? []).map(s => ({
      id: s.id,
      pos: pos(name, s.x, s.y),
      energyCapacity: 3000,
      energy: 3000
    }));
    const extraStructs = (opts.structures ?? []).map(s => ({ ...s, pos: pos(name, s.x, s.y) }));
    const allStructures = [...spawnObjs, ...extraStructs];
    return {
      name,
      controller: ctrlObj,
      energyAvailable: opts.budget ?? 1300,
      energyCapacityAvailable: opts.budget ?? 1300,
      getEventLog: () => [],
      find(type: number) {
        if (type === FIND_MY_SPAWNS) return spawnObjs;
        if (type === FIND_MY_STRUCTURES) return spawnObjs;
        if (type === FIND_STRUCTURES) return allStructures;
        if (type === FIND_SOURCES) return srcObjs;
        return [];
      }
    };
  }

  function setup(
    rooms: Record<string, any>,
    creeps: Record<string, any> = {},
    terrainAt: (room: string, x: number, y: number) => number = openAll,
    time = 100
  ) {
    const spawns: Record<string, any> = {};
    for (const r of Object.values(rooms)) {
      for (const s of r.find(FIND_MY_SPAWNS)) spawns[s.name] = s;
    }
    g.Game = {
      time,
      rooms,
      creeps,
      spawns,
      gcl: { level: 1 },
      cpu: { getUsed: () => 0, tickLimit: 500, limit: 20 },
      map: {
        getRoomTerrain: (room: string) => ({ get: (x: number, y: number) => terrainAt(room, x, y) }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: () => ({})
      },
      market: { getHistory: () => [], getAllOrders: () => [] }
    };
  }

  function reserveTarget(plan: ReturnType<typeof planRoom>, ctrlId: string): number {
    const op = plan.ops.find(o => o.id === `reserve:ctrl:${ctrlId}`);
    return op ? op.target : 0;
  }

  it("plans more than 1 claimer when an invader-held remote controller has >=2 open spots and payback improves", () => {
    const home = mkRoom("W81N11", {
      owned: true,
      budget: 1300,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cHome81", x: 25, y: 15 },
      sources: [{ id: "sHome81", x: 15, y: 25 }]
    });
    const remote = mkRoom("W80N11", {
      ctrl: { id: "cRem80", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 3000 } },
      sources: [
        { id: "sRem80a", x: 12, y: 20 },
        { id: "sRem80b", x: 12, y: 30 }
      ]
    });
    const wallsFor3Spots = [
      [24, 24],
      [25, 24],
      [26, 24],
      [24, 25],
      [26, 25]
    ];
    setup({ W81N11: home, W80N11: remote }, {}, (room, x, y) =>
      room === "W80N11" && wallsFor3Spots.some(([wx, wy]) => wx === x && wy === y) ? TERRAIN_MASK_WALL : 0
    );
    const graph = buildNodeGraph(home as any);
    assert.equal(graph.nodes["ctrl:cRem80"].spots, 3);
    const plan = planRoom(graph);
    const target = reserveTarget(plan, "cRem80");
    assert.isAbove(target, 1, "expected >1 claimer for 3-spot invader-held controller");
    assert.isAtMost(target, 3, "must not exceed open controller spots");
  });

  it("caps claimers at 1 when the invader-held remote controller has only 1 open spot", () => {
    const home = mkRoom("W82N11", {
      owned: true,
      budget: 1300,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cHome82", x: 25, y: 15 },
      sources: [{ id: "sHome82", x: 15, y: 25 }]
    });
    const remote = mkRoom("W83N11", {
      ctrl: { id: "cRem83", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 3000 } },
      sources: [
        { id: "sRem83a", x: 12, y: 20 },
        { id: "sRem83b", x: 12, y: 30 }
      ]
    });
    const wallsFor1Spot = [
      [24, 24],
      [25, 24],
      [26, 24],
      [24, 25],
      [26, 25],
      [24, 26],
      [26, 26]
    ];
    setup({ W82N11: home, W83N11: remote }, {}, (room, x, y) =>
      room === "W83N11" && wallsFor1Spot.some(([wx, wy]) => wx === x && wy === y) ? TERRAIN_MASK_WALL : 0
    );
    const graph = buildNodeGraph(home as any);
    assert.equal(graph.nodes["ctrl:cRem83"].spots, 1);
    const plan = planRoom(graph);
    assert.equal(reserveTarget(plan, "cRem83"), 1);
  });

  it("keeps target > 1 after the first claimer spawns so the parallel partner is still hired", () => {
    const home = mkRoom("W84N11", {
      owned: true,
      budget: 1300,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cHome84", x: 25, y: 15 },
      sources: [{ id: "sHome84", x: 15, y: 25 }]
    });
    const remote = mkRoom("W85N11", {
      ctrl: { id: "cRem85", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 3000 } },
      sources: [
        { id: "sRem85a", x: 12, y: 20 },
        { id: "sRem85b", x: 12, y: 30 }
      ]
    });
    const wallsFor2Spots = [
      [24, 24],
      [25, 24],
      [26, 24],
      [24, 25],
      [26, 25],
      [24, 26]
    ];
    const creeps = {
      res1: {
        name: "res1",
        room: home,
        pos: pos("W84N11", 25, 26),
        spawning: false,
        ticksToLive: 590,
        body: [
          { type: MOVE, hits: 100 },
          { type: MOVE, hits: 100 },
          { type: CLAIM, hits: 100 },
          { type: CLAIM, hits: 100 }
        ],
        getActiveBodyparts: (p: string) => (p === CLAIM || p === MOVE ? 2 : 0),
        memory: { job: "reserve:ctrl:cRem85", opRoom: "W84N11" }
      }
    };
    setup({ W84N11: home, W85N11: remote }, creeps, (room, x, y) =>
      room === "W85N11" && wallsFor2Spots.some(([wx, wy]) => wx === x && wy === y) ? TERRAIN_MASK_WALL : 0
    );
    const graph = buildNodeGraph(home as any);
    assert.equal(graph.nodes["ctrl:cRem85"].spots, 2);
    const plan = planRoom(graph);
    assert.equal(reserveTarget(plan, "cRem85"), 2);
  });

  it("stays at 1 claimer when reservation remaining is short enough that a 2nd creep does not pay back", () => {
    const home = mkRoom("W86N11", {
      owned: true,
      budget: 1300,
      spawns: [{ name: "Sp1", x: 25, y: 25 }],
      ctrl: { id: "cHome86", x: 25, y: 15 },
      sources: [{ id: "sHome86", x: 15, y: 25 }]
    });
    const remote = mkRoom("W87N11", {
      ctrl: { id: "cRem87", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 250 } },
      sources: [{ id: "sRem87a", x: 12, y: 20 }]
    });
    setup({ W86N11: home, W87N11: remote });
    const graph = buildNodeGraph(home as any);
    const plan = planRoom(graph);
    assert.isAtMost(reserveTarget(plan, "cRem87"), 1);
  });
});

