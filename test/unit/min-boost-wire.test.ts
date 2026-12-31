/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { OP_TYPES } from "../../src/ops/kinds";
import { planRoom } from "../../src/ops/planner";
import type { OpOf } from "../../src/ops/contract";
import type { BoostRequest } from "../../src/ops/labs";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";

const posAt = (x: number, y: number, roomName = ROOM): any => ({
  x,
  y,
  roomName,
  getRangeTo: (a: any, b?: number) =>
    Math.max(Math.abs(x - (typeof a === "number" ? a : a.x)), Math.abs(y - (typeof a === "number" ? b! : a.y))),
  inRangeTo: (a: any, r: number) => Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= r,
  isNearTo: (a: any) => Math.max(Math.abs(x - (a.pos ? a.pos.x : a.x)), Math.abs(y - (a.pos ? a.pos.y : a.y))) <= 1
});

const workBody = (count: number, boost?: string, extra: string[] = ["carry", "move"]): any[] => [
  ...Array.from({ length: count }, () => ({ type: "work", hits: 100, ...(boost ? { boost } : {}) })),
  ...extra.map(type => ({ type, hits: 100 }))
];

const makeStore = (contents: Record<string, number>, cap = 1000000): any => {
  const used = Object.values(contents).reduce((s, v) => s + (v || 0), 0);
  return {
    ...contents,
    getFreeCapacity: () => Math.max(0, cap - used),
    getCapacity: () => cap,
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : used)
  };
};

const makeCreep = (
  id: string,
  job: string,
  body: any[],
  opts: { x?: number; y?: number; ttl?: number; spawning?: boolean; energy?: number; moveTo?: () => number } = {}
): any => {
  const energy = opts.energy ?? 50;
  return {
    id,
    name: id,
    my: true,
    spawning: opts.spawning ?? false,
    ticksToLive: opts.ttl ?? 1000,
    fatigue: 0,
    memory: { job },
    pos: posAt(opts.x ?? 25, opts.y ?? 13),
    room: { name: ROOM, lookForAt: () => [], lookForAtArea: () => [] },
    body,
    store: makeStore({ energy }, 200),
    getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length,
    withdraw: () => C.OK,
    transfer: () => C.OK,
    upgradeController: () => C.OK,
    moveTo: opts.moveTo ?? (() => C.OK)
  };
};

const makeLab = (
  id: string,
  x: number,
  y: number,
  mineralType: string | null = null,
  store: Record<string, number> = {},
  onBoost?: (creep: any) => number
): any => ({
  id,
  pos: posAt(x, y),
  mineralType,
  store: makeStore(store, 5000),
  cooldown: 0,
  boostCreep: onBoost ?? (() => C.OK),
  runReaction: () => C.OK
});

function makeGraph({
  rcl = 6,
  budget = 2300,
  terminalStore = { energy: 5000 },
  storageStore = { energy: 50000 },
  labs = [makeLab("l0", 33, 27), makeLab("l1", 34, 27), makeLab("l2", 33, 29)],
  creeps = [],
  market
}: {
  rcl?: number;
  budget?: number;
  terminalStore?: Record<string, number>;
  storageStore?: Record<string, number>;
  labs?: any[];
  creeps?: any[];
  market?: any;
}): any {
  const storage = { id: "storage:1", structureType: C.STRUCTURE_STORAGE, pos: posAt(25, 23), store: makeStore(storageStore) };
  const terminal = { id: "term:1", structureType: C.STRUCTURE_TERMINAL, pos: posAt(34, 29), store: makeStore(terminalStore, 300000) };
  const spawnNode: any = {
    id: `spawn:${ROOM}`,
    kind: "spawn",
    room: ROOM,
    x: 25,
    y: 25,
    spots: 8,
    edges: {
      [`ctrl:${ROOM}`]: { to: `ctrl:${ROOM}`, dist: 15, steps: 15 },
      [`source:s0`]: { to: `source:s0`, dist: 15, steps: 15 },
      [`term:${ROOM}`]: { to: `term:${ROOM}`, dist: 9, steps: 9 },
      [`lab:${ROOM}`]: { to: `lab:${ROOM}`, dist: 8, steps: 8 }
    },
    bufferedEnergy: storageStore.energy ?? 0,
    live: true,
    stores: [storage],
    spawns: [{ id: "sp1", pos: posAt(25, 25), spawning: null, store: makeStore({ energy: 300 }, 300) }],
    walks: {
      sp1: {
        [`spawn:${ROOM}`]: 1,
        [`ctrl:${ROOM}`]: 15,
        "source:s0": 15,
        [`term:${ROOM}`]: 9,
        [`lab:${ROOM}`]: 8
      }
    },
    refills: []
  };
  const ctrlNode: any = {
    id: `ctrl:${ROOM}`,
    kind: "controller",
    room: ROOM,
    x: 25,
    y: 10,
    spots: 8,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 15, steps: 15 } },
    bufferedEnergy: 0,
    live: true,
    owned: true,
    controller: { id: "c1", level: rcl, my: true, ticksToDowngrade: 20000, pos: posAt(25, 10) }
  };
  const sourceNode: any = {
    id: "source:s0",
    kind: "source",
    room: ROOM,
    x: 40,
    y: 25,
    spots: 3,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 15, steps: 15 } },
    bufferedEnergy: 0,
    live: true,
    controllerNodeId: `ctrl:${ROOM}`,
    sourceCapEt: 10,
    source: { id: "s0", energyCapacity: 3000, pos: posAt(40, 25) }
  };
  const terminalNode: any = {
    id: `term:${ROOM}`,
    kind: "terminal",
    room: ROOM,
    x: 34,
    y: 29,
    spots: 8,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 9, steps: 9 } },
    bufferedEnergy: terminalStore.energy ?? 0,
    live: true,
    terminal
  };
  const labNode: any = {
    id: `lab:${ROOM}`,
    kind: "lab",
    room: ROOM,
    x: 33,
    y: 27,
    spots: 2,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 8, steps: 8 } },
    bufferedEnergy: 0,
    live: true,
    terminal,
    labs,
    posts: [
      { x: 33, y: 28 },
      { x: 34, y: 28 }
    ]
  };
  return {
    tick: 100,
    roomName: ROOM,
    miningRoomOf: { "source:s0": ROOM },
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    rooms: {
      [ROOM]: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        creeps
      }
    },
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [sourceNode.id]: sourceNode,
      [terminalNode.id]: terminalNode,
      [labNode.id]: labNode
    },
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [sourceNode],
    relayNodes: [],
    mineralNode: null,
    terminalNode,
    labNode,
    ...(market ? { market } : {}),
    openSites: [],
    sitesById: {},
    built: { spawn: 1, storage: 1, terminal: 1, lab: labs.length },
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
}

describe("min-boost wiring (MIN-BOOST PR2b-wire)", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const constantKeys = Object.keys(C);

  before(() => {
    for (const k of constantKeys) saved[k] = g[k];
    saved.Game = g.Game;
  });

  beforeEach(() => {
    Object.assign(g, C);
    g.Game = {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: {},
      map: {
        getRoomTerrain: () => ({ get: () => 0 }),
        findRoute: () => []
      }
    };
  });

  afterEach(() => {
    for (const k of constantKeys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
    if (saved.Game === undefined) delete g.Game;
    else g.Game = saved.Game;
  });

  const staffed = () => [
    makeCreep("m1", "mine:source:s0", workBody(5, undefined, ["move"]), { x: 39, y: 25 }),
    makeCreep(
      "h1",
      `haul:source:s0->spawn:${ROOM}`,
      [...Array(6).fill({ type: "carry", hits: 100 }), ...Array(6).fill({ type: "move", hits: 100 })],
      { x: 32, y: 25 }
    )
  ];

  it("emits no boost or react tender when no GH/GH2O/XGH2O compound is stocked", () => {
    const up = makeCreep("u1", `upgrade:ctrl:${ROOM}`, workBody(15));
    const plan = planRoom(makeGraph({ creeps: [...staffed(), up], terminalStore: { energy: 5000 } }));
    const upOp = plan.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
    const reactOp = plan.ops.find(o => o.kind === "react");
    assert.isDefined(upOp);
    assert.isUndefined(upOp!.inputs.boost);
    assert.isUndefined(reactOp);
  });

  it("prefers XGH2O > GH2O > GH when multiple tiers are stocked and falls back when higher tier is short", () => {
    const up = makeCreep("u1", `upgrade:ctrl:${ROOM}`, workBody(15));

    const allThree = planRoom(
      makeGraph({ creeps: [...staffed(), up], terminalStore: { energy: 5000, GH: 1000, GH2O: 1000, XGH2O: 1000 } })
    );
    assert.equal(allThree.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")?.inputs.boost?.mineral, "XGH2O");
    assert.equal(allThree.ops.find((o): o is OpOf<"react"> => o.kind === "react")?.inputs.boost?.mineral, "XGH2O");

    const midOnly = planRoom(
      makeGraph({ creeps: [...staffed(), up], terminalStore: { energy: 5000, GH: 1000, GH2O: 500, XGH2O: 449 } })
    );
    assert.equal(midOnly.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")?.inputs.boost?.mineral, "GH2O");
    assert.equal(midOnly.ops.find((o): o is OpOf<"react"> => o.kind === "react")?.inputs.boost?.mineral, "GH2O");

    const lowOnly = planRoom(
      makeGraph({ creeps: [...staffed(), up], terminalStore: { energy: 5000, GH: 450, GH2O: 100 } })
    );
    assert.equal(lowOnly.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")?.inputs.boost?.mineral, "GH");
  });

  it("boosts at RCL8 too: the cap there is on energy, and a boost adds points on top", () => {
    const up = makeCreep("u1", `upgrade:ctrl:${ROOM}`, workBody(15));
    const plan = planRoom(
      makeGraph({ rcl: 8, budget: 5600, creeps: [...staffed(), up], terminalStore: { energy: 5000, XGH2O: 3000 } })
    );
    assert.equal(plan.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")?.inputs.boost?.mineral, "XGH2O");
    assert.isOk(plan.ops.find(o => o.kind === "react"));
  });

  it("omits boostRequest when all upgraders are already boosted or dying, and emits for spawning upgraders", () => {
    const boosted = makeCreep("u1", `upgrade:ctrl:${ROOM}`, workBody(15, "GH"));
    const planBoosted = planRoom(
      makeGraph({ creeps: [...staffed(), boosted], terminalStore: { energy: 5000, GH: 3000 } })
    );
    assert.isUndefined(planBoosted.ops.find(o => o.kind === "react"));

    const dying = makeCreep("u2", `upgrade:ctrl:${ROOM}`, workBody(15), { ttl: 100 });
    const planDying = planRoom(
      makeGraph({ creeps: [...staffed(), dying], terminalStore: { energy: 5000, GH: 3000 } })
    );
    assert.isUndefined(planDying.ops.find(o => o.kind === "react"));

    const spawning = makeCreep("u3", `upgrade:ctrl:${ROOM}`, workBody(15), { spawning: true, ttl: undefined });
    const planSpawning = planRoom(
      makeGraph({ creeps: [...staffed(), spawning], terminalStore: { energy: 5000, GH: 3000 } })
    );
    const reactOp = planSpawning.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.isDefined(reactOp);
    assert.deepEqual(reactOp!.inputs.boost, { mineral: "GH", parts: 15 });
  });

  it("hauls stored GH and boost energy via minHaul when missing from terminal and labs", () => {
    const up = makeCreep("u1", `upgrade:ctrl:${ROOM}`, workBody(15));
    const plan = planRoom(
      makeGraph({
        creeps: [...staffed(), up],
        terminalStore: {},
        storageStore: { energy: 50000, GH: 1000 }
      })
    );
    const mh = plan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    assert.isDefined(mh);
    assert.include(mh!.inputs.resources, "GH");
    assert.equal(mh!.inputs.fuel, 3000);

    const deskFull = planRoom(
      makeGraph({
        creeps: [...staffed(), up],
        terminalStore: { energy: 5000 },
        storageStore: { energy: 50000, GH: 1000 }
      })
    );
    const mhNoFuel = deskFull.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    assert.isDefined(mhNoFuel);
    assert.include(mhNoFuel!.inputs.resources, "GH");
    assert.equal(mhNoFuel!.inputs.fuel, 3000);
  });

  it("detours unboosted upgrader toward ready boost lab and skips boostRequest in react.prepare once boosted", () => {
    let moved = 0;
    const lab = makeLab("l0", 33, 27, "GH", { GH: 300, energy: 200 });
    const unboosted = makeCreep("u1", `upgrade:ctrl:${ROOM}`, workBody(10), {
      x: 25,
      y: 13,
      moveTo: () => {
        moved++;
        return C.OK;
      }
    });
    const graph = makeGraph({ creeps: [unboosted], labs: [lab], terminalStore: { energy: 5000, GH: 3000 } });
    graph.labNode.labPlan = { make: null, reactions: [], orders: [], boostLab: "l0", boostReady: true };

    const ctx: any = { graph, sacs: [], onStation: new Map() };
    (OP_TYPES.upgrade as any).run(
      ctx,
      {
        supply: { good: "energy", at: `ctrl:${ROOM}`, rate: 10 },
        controllerNodeId: `ctrl:${ROOM}`,
        eachCap: 100,
        dist: 0,
        crew: { good: "crew", at: `ctrl:${ROOM}`, rate: 1, body: { work: 10, carry: 1, move: 1 }, walk: 15, arrivalTtl: 1400, deliveryTicks: 40, spawnNodeId: `spawn:${ROOM}` },
        boost: { mineral: "GH", labNodeId: `lab:${ROOM}` }
      },
      unboosted
    );
    assert.equal(moved, 1);

    const boosted = makeCreep("u1", `upgrade:ctrl:${ROOM}`, workBody(10, "GH"), { x: 33, y: 28 });
    const reactGraph = makeGraph({
      creeps: [boosted],
      labs: [
        makeLab("l0", 33, 27, "O", { O: 500 }),
        makeLab("l1", 34, 27, "H", { H: 500 }),
        makeLab("l2", 33, 29, "GH", { GH: 300, energy: 200 })
      ],
      terminalStore: { O: 1000, H: 1000, GH: 1000, energy: 5000 }
    });
    const req: BoostRequest = { mineral: "GH", parts: 10 };
    (OP_TYPES.react as any).prepare(
      { graph: reactGraph, sacs: [], onStation: new Map() },
      { labNodeId: `lab:${ROOM}`, goal: { target: "OH", batch: 1000 }, rate: 1, boost: req }
    );
    assert.notProperty(reactGraph.labNode.labPlan, "boostLab");
    assert.equal(reactGraph.labNode.labPlan.make, "OH");
  });
});
