import { assert } from "chai";
import { pickSpawn, planRoom } from "../../src/ops/planner";
import type { NodeEdge, NodeGraph, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, MOVE, WORK, RESOURCE_ENERGY, STRUCTURE_CONTAINER, STRUCTURE_STORAGE } = constants;

const HOME = "W4S27";
const SRC_ID = "src:55db32c0efa8e3fe66e053dc";
const JOB_ROAD = `roadHaul:${SRC_ID}->spawn:${HOME}`;
const JOB_HAUL = `haul:${SRC_ID}->spawn:${HOME}`;

function makeCreep(
  name: string,
  job: string,
  shape: { work?: number; carry?: number; move?: number },
  ttl = 1300,
  spawning = false
): Creep {
  const work = shape.work ?? 0;
  const carry = shape.carry ?? 0;
  const move = shape.move ?? 0;
  const body = [
    ...Array.from({ length: work }, () => ({ type: WORK, hits: 100 })),
    ...Array.from({ length: carry }, () => ({ type: CARRY, hits: 100 })),
    ...Array.from({ length: move }, () => ({ type: MOVE, hits: 100 }))
  ];
  return {
    name,
    room: { name: HOME },
    pos: { x: 25, y: 25, roomName: HOME },
    body,
    store: { [RESOURCE_ENERGY]: 0, getUsedCapacity: () => 0, getFreeCapacity: () => carry * 50 },
    spawning,
    ticksToLive: ttl,
    getActiveBodyparts: (t: BodyPartConstant) => (t === WORK ? work : t === CARRY ? carry : t === MOVE ? move : 0),
    memory: { job, opRoom: HOME }
  } as unknown as Creep;
}

function makeGraph(opts: {
  cap: number;
  avail: number;
  rcl: number;
  creeps: Creep[];
  roaded?: boolean;
  dist?: number;
}): NodeGraph {
  const dist = opts.dist ?? 49;
  const roaded = opts.roaded ?? true;
  const spawn = {
    id: `spawn:${HOME}`,
    kind: "spawn",
    room: HOME,
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    spawns: [{ pos: { x: 25, y: 25 } }],
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 25, y: 26 },
        store: { [RESOURCE_ENERGY]: 20000, getFreeCapacity: () => 980000 }
      }
    ],
    bufferedEnergy: 20000,
    walks: { Spawn1: {} }
  } as unknown as WorldNode;
  const ctrl = {
    id: `ctrl:${HOME}`,
    kind: "controller",
    room: HOME,
    x: 24,
    y: 9,
    spots: 8,
    edges: {},
    owned: true,
    bufferedEnergy: 0,
    controller: { level: opts.rcl, ticksToDowngrade: 50000 }
  } as unknown as WorldNode;
  const src = {
    id: SRC_ID,
    kind: "source",
    room: HOME,
    x: 43,
    y: 23,
    spots: 3,
    edges: {},
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    bufferedEnergy: 500,
    stores: [
      {
        structureType: STRUCTURE_CONTAINER,
        pos: { x: 42, y: 23 },
        store: { [RESOURCE_ENERGY]: 500, getFreeCapacity: () => 1500 }
      }
    ]
  } as unknown as WorldNode;

  const edge: NodeEdge = { to: src.id, dist, steps: dist, roaded, roadCoverage: roaded ? 1 : 0, swampTiles: 0 };
  spawn.edges[src.id] = edge;
  src.edges[spawn.id] = { ...edge, to: spawn.id };
  spawn.edges[ctrl.id] = { to: ctrl.id, dist: 16, steps: 16, roaded: true, roadCoverage: 1, swampTiles: 0 };
  ctrl.edges[spawn.id] = { to: spawn.id, dist: 16, steps: 16, roaded: true, roadCoverage: 1, swampTiles: 0 };
  src.edges[ctrl.id] = {
    to: ctrl.id,
    dist: dist + 16,
    steps: dist + 16,
    roaded,
    roadCoverage: roaded ? 1 : 0,
    swampTiles: 0
  };
  spawn.walks!.Spawn1[src.id] = dist;
  spawn.walks!.Spawn1[ctrl.id] = 16;

  return {
    tick: 1000,
    roomName: HOME,
    nodes: { [spawn.id]: spawn, [ctrl.id]: ctrl, [src.id]: src },
    spawnNode: spawn,
    controllerNode: ctrl,
    sourceNodes: [src],
    controllerNodes: [ctrl],
    mineralNode: null,
    relayNodes: [],
    terminalNode: null,
    labNode: null,
    banks: [],
    terminalTargets: [],
    openSites: [],
    sitesById: {},
    built: { extension: 30, storage: 1 },
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: [],
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [src.id]: HOME },
    rooms: {
      [HOME]: {
        name: HOME,
        rcl: opts.rcl,
        energyAvailable: opts.avail,
        energyCapacityAvailable: opts.cap,
        creeps: opts.creeps
      }
    }
  } as unknown as NodeGraph;
}

describe("ROADHAUL-MULTI-SPAWN: mixed/oversized live haulers saturate downscaled fleets", () => {
  let prevGame: unknown;

  beforeEach(() => {
    const g = global as unknown as Record<string, unknown>;
    Object.assign(g, constants);
    prevGame = g.Game;
    g.Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      rooms: {},
      map: { getRoomTerrain: () => ({ get: () => 0 }) }
    };
  });

  afterEach(() => {
    (global as unknown as Record<string, unknown>).Game = prevGame;
  });

  it("does not spawn duplicate roadHaul when budget drops (miner spawning) while a healthy 22C:11M is alive", () => {
    const f0 = makeCreep("f0", `fill:spawn:${HOME}`, { carry: 8, move: 8 }, 1400);
    const mSpawning = makeCreep("m0", `mine:${SRC_ID}`, { work: 5, move: 1 }, 1500, true);
    const h1 = makeCreep("h1", JOB_ROAD, { carry: 22, move: 11 }, 1300);

    for (const avail of [300, 550, 800, 1300]) {
      const g = makeGraph({ cap: 1800, avail, rcl: 5, creeps: [f0, mSpawning, h1] });
      const plan = planRoom(g);
      const rh = plan.ops.find((o): o is OpOf<"roadHaul"> => o.id === JOB_ROAD);
      assert.isDefined(rh, `avail=${avail}: expected roadHaul op`);
      assert.isAbove(rh!.target, 1, `avail=${avail}: expected downscaled multi-hauler target`);
      const pick = pickSpawn(g, plan);
      assert.notEqual(
        pick?.op?.id,
        JOB_ROAD,
        `avail=${avail}: healthy 22C:11M already covers 11 e/t >= 10 e/t, must not spawn ${rh!.body.carry}C:${rh!.body.move}M (rule=${pick?.rule})`
      );
    }
  });

  it("counts the spawning creep's actual body when budget drops mid-spawn", () => {
    const f0 = makeCreep("f0", `fill:spawn:${HOME}`, { carry: 8, move: 8 }, 1400);
    const mSpawning = makeCreep("m0", `mine:${SRC_ID}`, { work: 5, move: 1 }, 1500, true);
    const hSpawning = makeCreep("h1", JOB_ROAD, { carry: 22, move: 11 }, 1500, true);
    const g = makeGraph({ cap: 1800, avail: 300, rcl: 5, creeps: [f0, mSpawning, hSpawning] });
    const plan = planRoom(g);
    const rh = plan.ops.find((o): o is OpOf<"roadHaul"> => o.id === JOB_ROAD)!;
    assert.equal(rh.target, 5);
    assert.equal(rh.body.carry, 4);
    const pick = pickSpawn(g, plan);
    assert.notEqual(
      pick?.op?.id,
      JOB_ROAD,
      `spawning 22C:11M must not trigger extra 4C:2M roadHaul spawns (got rule=${pick?.rule})`
    );
  });

  it("does not spawn duplicate roadHaul when 2x 12C:6M are alive and budget drops to 300/550", () => {
    const f0 = makeCreep("f0", `fill:spawn:${HOME}`, { carry: 8, move: 8 }, 1400);
    const mSpawning = makeCreep("m0", `mine:${SRC_ID}`, { work: 5, move: 1 }, 1500, true);
    const h1 = makeCreep("h1", JOB_ROAD, { carry: 12, move: 6 }, 1300);
    const h2 = makeCreep("h2", JOB_ROAD, { carry: 12, move: 6 }, 1100);
    for (const avail of [300, 550]) {
      const g = makeGraph({ cap: 1800, avail, rcl: 5, creeps: [f0, mSpawning, h1, h2] });
      const plan = planRoom(g);
      const pick = pickSpawn(g, plan);
      assert.notEqual(
        pick?.op?.id,
        JOB_ROAD,
        `avail=${avail}: 2x 12C:6M (24C) already covers 10 e/t, must not spawn more roadHaul`
      );
    }
  });

  it("still spawns to cover shortfall when one larger creep is below need, then stops once saturated", () => {
    const f0 = makeCreep("f0", `fill:spawn:${HOME}`, { carry: 8, move: 8 }, 1400);
    const mSpawning = makeCreep("m0", `mine:${SRC_ID}`, { work: 5, move: 1 }, 1500, true);
    const h1 = makeCreep("h1", JOB_ROAD, { carry: 12, move: 6 }, 1300);
    const gShort = makeGraph({ cap: 1800, avail: 300, rcl: 5, creeps: [f0, mSpawning, h1] });
    const planShort = planRoom(gShort);
    assert.equal(pickSpawn(gShort, planShort)?.op?.id, JOB_ROAD, "12C alone only hauls 6 e/t < 10 e/t");

    const h2 = makeCreep("h2", JOB_ROAD, { carry: 4, move: 2 }, 1400);
    const h3 = makeCreep("h3", JOB_ROAD, { carry: 4, move: 2 }, 1400);
    const gFull = makeGraph({ cap: 1800, avail: 300, rcl: 5, creeps: [f0, mSpawning, h1, h2, h3] });
    const planFull = planRoom(gFull);
    assert.notEqual(pickSpawn(gFull, planFull)?.op?.id, JOB_ROAD, "12C + 2x4C = 20C covers 10 e/t at d=50");
  });

  it("derates an oversized 2C:1M creep on an unroaded haul op and stops once effective carry covers need", () => {
    const f0 = makeCreep("f0", `fill:spawn:${HOME}`, { carry: 8, move: 8 }, 1400);
    const mSpawning = makeCreep("m0", `mine:${SRC_ID}`, { work: 5, move: 1 }, 1500, true);
    const h1 = makeCreep("h1", JOB_HAUL, { carry: 22, move: 11 }, 1300);
    const gShort = makeGraph({ cap: 1800, avail: 300, rcl: 5, creeps: [f0, mSpawning, h1], roaded: false });
    const planShort = planRoom(gShort);
    assert.equal(
      pickSpawn(gShort, planShort)?.op?.id,
      JOB_HAUL,
      "22C:11M off-road moves at pace 2 (14.67C eff < 20C)"
    );

    const extras = [1, 2, 3].map(i => makeCreep(`e${i}`, JOB_HAUL, { carry: 2, move: 2 }, 1400));
    const gFull = makeGraph({ cap: 1800, avail: 300, rcl: 5, creeps: [f0, mSpawning, h1, ...extras], roaded: false });
    const planFull = planRoom(gFull);
    assert.notEqual(
      pickSpawn(gFull, planFull)?.op?.id,
      JOB_HAUL,
      "14.67C + 6C = 20.67C covers 10 e/t at d=50"
    );
  });

  it("does not spawn a duplicate roadHaul on RCL5 step-up when 2x 12C:6M are healthy", () => {
    const f0 = makeCreep("f0", `fill:spawn:${HOME}`, { carry: 8, move: 8 }, 1400);
    const m0 = makeCreep("m0", `mine:${SRC_ID}`, { work: 5, move: 1 }, 1400);
    const h1 = makeCreep("h1", JOB_ROAD, { carry: 12, move: 6 }, 1200);
    const h2 = makeCreep("h2", JOB_ROAD, { carry: 12, move: 6 }, 1000);
    const g = makeGraph({ cap: 1800, avail: 1800, rcl: 5, creeps: [f0, m0, h1, h2] });
    const plan = planRoom(g);
    const rh = plan.ops.find((o): o is OpOf<"roadHaul"> => o.id === JOB_ROAD)!;
    assert.equal(rh.target, 1);
    assert.equal(rh.body.carry, 22);
    assert.equal(rh.replaceLead, 158);
    assert.notEqual(pickSpawn(g, plan)?.op?.id, JOB_ROAD);
  });

  it("ignores zero-move creeps when checking haul saturation", () => {
    const f0 = makeCreep("f0", `fill:spawn:${HOME}`, { carry: 8, move: 8 }, 1400);
    const mSpawning = makeCreep("m0", `mine:${SRC_ID}`, { work: 5, move: 1 }, 1500, true);
    const immobile = makeCreep("t0", JOB_ROAD, { carry: 22, move: 0 }, 1300);
    const g = makeGraph({ cap: 1800, avail: 300, rcl: 5, creeps: [f0, mSpawning, immobile] });
    const plan = planRoom(g);
    assert.equal(pickSpawn(g, plan)?.op?.id, JOB_ROAD, "zero-move creep cannot saturate a roadHaul route");
  });
});
