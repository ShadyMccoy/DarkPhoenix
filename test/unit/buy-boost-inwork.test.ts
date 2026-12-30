/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import type { OpOf } from "../../src/ops/contract";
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

const workBody = (count: number, extra: string[] = ["carry", "move"]): any[] => [
  ...Array.from({ length: count }, () => ({ type: "work", hits: 100 })),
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

const makeCreep = (id: string, job: string, body: any[], opts: { x?: number; y?: number } = {}): any => ({
  id,
  name: id,
  my: true,
  spawning: false,
  ticksToLive: 1000,
  fatigue: 0,
  memory: { job },
  pos: posAt(opts.x ?? 25, opts.y ?? 13),
  room: { name: ROOM, lookForAt: () => [], lookForAtArea: () => [] },
  body,
  store: makeStore({ energy: 50 }, 200),
  getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length,
  withdraw: () => C.OK,
  transfer: () => C.OK,
  upgradeController: () => C.OK,
  moveTo: () => C.OK
});

const makeLab = (id: string, x: number, y: number): any => ({
  id,
  pos: posAt(x, y),
  mineralType: null,
  store: makeStore({}, 5000),
  cooldown: 0,
  boostCreep: () => C.OK,
  runReaction: () => C.OK
});

function makeGraph({
  rcl = 6,
  budget = 2300,
  terminalStore,
  storageStore = { energy: 50000 },
  creeps,
  market
}: {
  rcl?: number;
  budget?: number;
  terminalStore: Record<string, number>;
  storageStore?: Record<string, number>;
  creeps: any[];
  market?: any;
}): any {
  const storage = {
    id: "storage:1",
    structureType: C.STRUCTURE_STORAGE,
    pos: posAt(25, 23),
    store: makeStore(storageStore)
  };
  const terminal = {
    id: "term:1",
    structureType: C.STRUCTURE_TERMINAL,
    pos: posAt(34, 29),
    store: makeStore(terminalStore, 300000)
  };
  const spawnNode: any = {
    id: `spawn:${ROOM}`,
    kind: "spawn",
    room: ROOM,
    x: 25,
    y: 25,
    spots: 8,
    edges: {
      [`ctrl:${ROOM}`]: { to: `ctrl:${ROOM}`, dist: 15, steps: 15 },
      "source:s0": { to: "source:s0", dist: 15, steps: 15 },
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
  const labs = [makeLab("l0", 33, 27), makeLab("l1", 34, 27), makeLab("l2", 33, 29)];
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

describe("FIX-BUY-BOOST-INWORK: boostState inWork partner gating", () => {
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

  const baseCreeps = () => [
    makeCreep("m1", "mine:source:s0", workBody(5, ["move"]), { x: 39, y: 25 }),
    makeCreep(
      "h1",
      `haul:source:s0->spawn:${ROOM}`,
      [...Array(6).fill({ type: "carry", hits: 100 }), ...Array(6).fill({ type: "move", hits: 100 })],
      { x: 32, y: 25 }
    ),
    makeCreep("u1", `upgrade:ctrl:${ROOM}`, workBody(15))
  ];

  it("uses ready GH for boosting when reactGoal is GH2O but partner OH is absent", () => {
    const plan = planRoom(
      makeGraph({
        creeps: baseCreeps(),
        terminalStore: { energy: 5000, GH: 1035, O: 1041, H: 1882 }
      })
    );
    const reactOp = plan.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    const upOp = plan.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
    assert.deepEqual(reactOp?.inputs.goal, { target: "GH2O", batch: 1000 });
    assert.equal(upOp?.inputs.boost?.mineral, "GH");
    assert.equal(reactOp?.inputs.boost?.mineral, "GH");
  });

  it("protects GH from boosting when OH is stocked to react GH2O", () => {
    const plan = planRoom(
      makeGraph({
        creeps: baseCreeps(),
        terminalStore: { energy: 5000, GH: 1000, OH: 1000 }
      })
    );
    const reactOp = plan.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    const upOp = plan.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
    assert.deepEqual(reactOp?.inputs.goal, { target: "GH2O", batch: 1000 });
    assert.isUndefined(upOp?.inputs.boost);
    assert.isUndefined(reactOp?.inputs.boost);
  });

  it("reserves only the GH that stocked OH can react and allows boosting surplus", () => {
    const tight = planRoom(
      makeGraph({
        creeps: baseCreeps(),
        terminalStore: { energy: 5000, GH: 1000, OH: 800, O: 200, H: 200 }
      })
    );
    const tightReact = tight.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    const tightUp = tight.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
    assert.deepEqual(tightReact?.inputs.goal, { target: "GH2O", batch: 1000 });
    assert.isUndefined(tightUp?.inputs.boost);
    assert.isUndefined(tightReact?.inputs.boost);

    const surplus = planRoom(
      makeGraph({
        creeps: baseCreeps(),
        terminalStore: { energy: 5000, GH: 1300, OH: 800, O: 200, H: 200 }
      })
    );
    const surplusReact = surplus.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    const surplusUp = surplus.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
    assert.deepEqual(surplusReact?.inputs.goal, { target: "GH2O", batch: 1000 });
    assert.equal(surplusUp?.inputs.boost?.mineral, "GH");
    assert.equal(surplusReact?.inputs.boost?.mineral, "GH");
  });

  it("tracks multi-step XGH2O demand: protects GH when OH is ready and frees surplus GH when GH2O is stocked or OH is absent", () => {
    const xgh2oMarket = {
      usual: (r: string) => (r === "energy" ? 1 : r === "XGH2O" ? 500 : null),
      bids: () => [],
      asks: () => [],
      credits: 0
    };
    const protectedGH = planRoom(
      makeGraph({
        creeps: baseCreeps(),
        terminalStore: { energy: 5000, X: 1000, GH: 1000, OH: 1000 },
        market: xgh2oMarket
      })
    );
    assert.deepEqual(protectedGH.ops.find((o): o is OpOf<"react"> => o.kind === "react")?.inputs.goal, {
      target: "XGH2O",
      batch: 1000
    });
    assert.isUndefined(protectedGH.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")?.inputs.boost);

    const missingOH = planRoom(
      makeGraph({
        creeps: baseCreeps(),
        terminalStore: { energy: 5000, X: 1000, GH: 1035, O: 1041, H: 1882 },
        market: xgh2oMarket
      })
    );
    assert.deepEqual(missingOH.ops.find((o): o is OpOf<"react"> => o.kind === "react")?.inputs.goal, {
      target: "XGH2O",
      batch: 1000
    });
    assert.equal(missingOH.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")?.inputs.boost?.mineral, "GH");

    const partialTight = planRoom(
      makeGraph({
        creeps: baseCreeps(),
        terminalStore: { energy: 5000, X: 1000, GH2O: 900, GH: 549, OH: 1000 },
        market: xgh2oMarket
      })
    );
    assert.deepEqual(partialTight.ops.find((o): o is OpOf<"react"> => o.kind === "react")?.inputs.goal, {
      target: "XGH2O",
      batch: 1000
    });
    assert.isUndefined(partialTight.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")?.inputs.boost);

    const partialSurplus = planRoom(
      makeGraph({
        creeps: baseCreeps(),
        terminalStore: { energy: 5000, X: 1000, GH2O: 900, GH: 550, OH: 1000 },
        market: xgh2oMarket
      })
    );
    assert.deepEqual(partialSurplus.ops.find((o): o is OpOf<"react"> => o.kind === "react")?.inputs.goal, {
      target: "XGH2O",
      batch: 1000
    });
    assert.equal(partialSurplus.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")?.inputs.boost?.mineral, "GH");
  });
});
