/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { boostMinTtl, boostWalkLoss, reactOp, stepBoost } from "../../src/ops/defs/react";
import { planRoom } from "../../src/ops/planner";
import type { OpOf } from "../../src/ops/contract";
import type { WorldNode } from "../../src/ops/types";
import type { Market } from "../../src/ops/worth";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM = "W1N0";

const posAt = (x: number, y: number, roomName = ROOM): any => ({
  x,
  y,
  roomName,
  getRangeTo: (a: any, b?: number) =>
    Math.max(Math.abs(x - (typeof a === "number" ? a : a.x)), Math.abs(y - (typeof a === "number" ? b! : a.y))),
  inRangeTo: (a: any, r: number) => Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= r,
  isNearTo: (a: any) => Math.max(Math.abs(x - (a.pos ? a.pos.x : a.x)), Math.abs(y - (a.pos ? a.pos.y : a.y))) <= 1
});

const makeStore = (contents: Record<string, number>, cap = 5000): any => {
  const used = Object.values(contents).reduce((s, v) => s + (v || 0), 0);
  return {
    ...contents,
    getFreeCapacity: () => Math.max(0, cap - used),
    getCapacity: () => cap,
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : used)
  };
};

const makeWorkBody = (work: number, carry: number, move: number, boostedWork = 0, moveBoost?: string): any[] => [
  ...Array.from({ length: work }, (_, i) => ({
    type: C.WORK,
    hits: 100,
    ...(i < boostedWork ? { boost: "GH" } : {})
  })),
  ...Array.from({ length: carry }, () => ({ type: C.CARRY, hits: 100 })),
  ...Array.from({ length: move }, () => ({
    type: C.MOVE,
    hits: 100,
    ...(moveBoost ? { boost: moveBoost } : {})
  }))
];

const makeLab = (
  id: string,
  x: number,
  y: number,
  mineralType: string | null = null,
  amount = 0,
  energy = 0
): any => {
  const store: Record<string, number> = { energy };
  if (mineralType && amount > 0) store[mineralType] = amount;
  return {
    id,
    structureType: C.STRUCTURE_LAB,
    pos: posAt(x, y),
    mineralType,
    cooldown: 0,
    store: makeStore(store, 5000),
    boostCreep: () => C.OK,
    runReaction: () => C.OK
  };
};

const makeCreep = (
  id: string,
  job: string,
  body: any[],
  opts: { x?: number; y?: number; ttl?: number; arrived?: boolean; spawning?: boolean } = {}
): any => {
  let moved = 0;
  return {
    id,
    name: id,
    my: true,
    spawning: opts.spawning ?? false,
    ticksToLive: opts.spawning ? undefined : opts.ttl ?? 1000,
    fatigue: 0,
    memory: { job, ...(opts.arrived ? { arrived: true } : {}) },
    pos: posAt(opts.x ?? 27, opts.y ?? 36),
    room: {
      name: ROOM,
      lookForAt: () => [],
      lookForAtArea: () => [],
      getTerrain: () => ({ get: () => 0 })
    },
    body,
    store: makeStore({}, 1000),
    getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length,
    moveTo: () => {
      moved++;
      return C.OK;
    },
    get moved(): number {
      return moved;
    }
  };
};

const cheapMarket: Market = {
  credits: 1_000_000,
  usual: good => (good === "energy" ? 148 : 1),
  bids: good => {
    if (good === "energy") return [{ id: "e-bid", price: 148, amount: 100_000, range: 34 }];
    const prices: Record<string, number> = {
      H: 3.54,
      K: 0.8,
      U: 0.6,
      L: 0.18,
      Z: 0.035,
      O: 2.21,
      X: 7.0
    };
    const p = prices[good];
    return p ? [{ id: `b-${good}`, price: p, amount: 100_000, range: 20 }] : [];
  },
  asks: good => {
    const prices: Record<string, number> = {
      H: 4.81,
      K: 0.66,
      U: 0.58,
      L: 4.66,
      Z: 0.014,
      O: 3.05,
      X: 10.96
    };
    const p = prices[good];
    return p ? [{ id: `a-${good}`, price: p, amount: 100_000, range: 20 }] : [];
  }
};

function makeGraph({
  rcl = 6,
  budget = 2300,
  labCount = 3,
  terminalStore = { energy: 5000 } as Record<string, number>,
  storageStore = { energy: 50000 } as Record<string, number>,
  creeps = [] as any[],
  sourceDist = 15,
  market,
  labX = 39,
  labY = 23
}: {
  rcl?: number;
  budget?: number;
  labCount?: number;
  terminalStore?: Record<string, number>;
  storageStore?: Record<string, number>;
  creeps?: any[];
  sourceDist?: number;
  market?: Market;
  labX?: number;
  labY?: number;
} = {}): any {
  const allCreeps = [
    makeCreep("m0", "mine:source:s0", makeWorkBody(5, 0, 1), { x: 15, y: 17, ttl: 1200, arrived: true }),
    makeCreep("h0", `haul:source:s0->spawn:${ROOM}`, makeWorkBody(0, 7, 7), { x: 20, y: 20, ttl: 1200, arrived: true }),
    ...creeps
  ];
  const storage = {
    id: "storage:1",
    structureType: C.STRUCTURE_STORAGE,
    pos: posAt(29, 31),
    store: makeStore(storageStore, 1_000_000)
  };
  const terminal = {
    id: "term:1",
    structureType: C.STRUCTURE_TERMINAL,
    pos: posAt(labX, labY + 1),
    store: makeStore(terminalStore, 300_000)
  };
  const labs = Array.from({ length: labCount }, (_, i) =>
    makeLab(`l${i}`, labX - (i % 3), labY + Math.floor(i / 3))
  );
  const spawn = {
    id: "sp1",
    pos: posAt(29, 31),
    spawning: null,
    store: makeStore({ energy: 300 }, 300)
  };
  const spawnNode: any = {
    id: `spawn:${ROOM}`,
    kind: "spawn",
    room: ROOM,
    x: 29,
    y: 31,
    spots: 1,
    edges: {
      [`ctrl:${ROOM}`]: { to: `ctrl:${ROOM}`, dist: 5, steps: 5 },
      "source:s0": { to: "source:s0", dist: sourceDist, steps: sourceDist },
      [`term:${ROOM}`]: { to: `term:${ROOM}`, dist: 10, steps: 10 },
      [`lab:${ROOM}`]: { to: `lab:${ROOM}`, dist: 10, steps: 10 }
    },
    bufferedEnergy: storageStore.energy ?? 0,
    live: true,
    spawns: [spawn],
    storage,
    walks: {
      sp1: {
        [`spawn:${ROOM}`]: 1,
        [`ctrl:${ROOM}`]: 5,
        "source:s0": sourceDist,
        [`term:${ROOM}`]: 10,
        [`lab:${ROOM}`]: 10
      }
    }
  };
  const ctrlNode: any = {
    id: `ctrl:${ROOM}`,
    kind: "controller",
    room: ROOM,
    x: 27,
    y: 36,
    spots: 4,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 5, steps: 5 } },
    bufferedEnergy: 0,
    live: true
  };
  const sourceNode: any = {
    id: "source:s0",
    kind: "source",
    room: ROOM,
    x: 15,
    y: 17,
    spots: 1,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: sourceDist, steps: sourceDist } },
    bufferedEnergy: 0,
    live: true,
    energyCapacity: 3000
  };
  const terminalNode: any = {
    id: `term:${ROOM}`,
    kind: "terminal",
    room: ROOM,
    x: labX,
    y: labY + 1,
    spots: 1,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 10, steps: 10 } },
    bufferedEnergy: terminalStore.energy ?? 0,
    live: true,
    terminal
  };
  const labNode: any = {
    id: `lab:${ROOM}`,
    kind: "lab",
    room: ROOM,
    x: labX,
    y: labY,
    spots: 2,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 10, steps: 10 } },
    bufferedEnergy: 0,
    live: true,
    terminal,
    labs,
    posts: [
      { x: labX - 1, y: labY + 1 },
      { x: labX, y: labY + 2 }
    ]
  };
  const nodes: Record<string, any> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode,
    [sourceNode.id]: sourceNode,
    [terminalNode.id]: terminalNode,
    [labNode.id]: labNode
  };
  return {
    tick: 100,
    roomName: ROOM,
    miningRoomOf: { "source:s0": ROOM },
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    market,
    rooms: {
      [ROOM]: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: 3_645_000,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        creeps: allCreeps
      }
    },
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [sourceNode],
    relayNodes: [],
    mineralNode: null,
    terminalNode,
    labNode,
    openSites: [],
    sitesById: {},
    built: { spawn: 1, storage: 1, terminal: 1, lab: labCount },
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
}

describe("boost-grid-regression", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const constantKeys = Object.keys(C);

  beforeEach(() => {
    for (const k of constantKeys) {
      saved[k] = g[k];
      g[k] = C[k];
    }
    saved.Game = g.Game;
    g.Game = {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: {},
      map: {
        getRoomTerrain: () => ({ get: () => 0 }),
        getRoomLinearDistance: () => 0
      },
      market: { calcTransactionCost: () => 0 }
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

  it("computes round-trip walkLoss for arrived 1M creep and skips boosting at ttl=580", () => {
    const lab = makeLab("l0", 39, 23, "GH", 450, 300);
    const labNode: any = {
      id: `lab:${ROOM}`,
      room: ROOM,
      x: 39,
      y: 23,
      labs: [lab],
      terminal: { store: makeStore({ energy: 1000, GH: 450 }, 300_000) },
      labPlan: { boostLab: "l0", boostReady: true, boostFor: "u1" }
    };
    const arrivedFar = makeCreep("u1", `upgrade:ctrl:${ROOM}`, makeWorkBody(15, 1, 1), {
      x: 27,
      y: 36,
      ttl: 580,
      arrived: true
    });
    const lossFar = boostWalkLoss(arrivedFar, lab.pos);
    assert.equal(lossFar, 2 * 13 * 15);
    assert.isFalse(stepBoost(arrivedFar, { mineral: "GH", labNode }, [lab], []));
    assert.equal(arrivedFar.moved, 0);

    const zoCreep = makeCreep("u-zo", `upgrade:ctrl:${ROOM}`, makeWorkBody(15, 1, 1, 0, "ZO"), {
      x: 27,
      y: 36,
      ttl: 580,
      arrived: true
    });
    assert.equal(boostWalkLoss(zoCreep, lab.pos), 2 * 13 * 8);

    const emptyHauler = makeCreep("h-empty", "haul:src:a->spawn:W1N0", makeWorkBody(0, 2, 1), {
      x: 29,
      y: 23,
      ttl: 1000,
      arrived: true
    });
    assert.equal(boostWalkLoss(emptyHauler, lab.pos), 2 * 10 * 1);
    emptyHauler.store = makeStore({ energy: 100 }, 100);
    assert.equal(boostWalkLoss(emptyHauler, lab.pos), 2 * 10 * 2);
    assert.equal(boostWalkLoss(emptyHauler, { x: 39, y: 23, roomName: "W9N9" }), 0);

    const freshNear = makeCreep("u-fresh", `upgrade:ctrl:${ROOM}`, makeWorkBody(15, 1, 1), {
      x: 37,
      y: 24,
      ttl: 1490,
      arrived: false
    });
    assert.equal(boostWalkLoss(freshNear, lab.pos), 1 * 2 * 15);
    labNode.labPlan.boostFor = "u-fresh";
    assert.isTrue(stepBoost(freshNear, { mineral: "GH", labNode }, [lab], []));
    assert.equal(freshNear.moved, 1);
  });

  it("does not pull a second arrived upgrader off-station when plan.boostFor targets another creep", () => {
    const lab = makeLab("l0", 39, 23, "GH", 450, 300);
    const labNode: any = {
      id: `lab:${ROOM}`,
      room: ROOM,
      x: 39,
      y: 23,
      labs: [lab],
      terminal: { store: makeStore({ energy: 1000, GH: 450 }, 300_000) },
      labPlan: { boostLab: "l0", boostReady: true, boostFor: "winner" }
    };
    const loser = makeCreep("loser", `upgrade:ctrl:${ROOM}`, makeWorkBody(15, 1, 1), {
      x: 27,
      y: 36,
      ttl: 1200,
      arrived: true
    });
    assert.isFalse(stepBoost(loser, { mineral: "GH", labNode }, [lab], []));
    assert.equal(loser.moved, 0);

    const freshLoser = makeCreep("fresh-loser", `upgrade:ctrl:${ROOM}`, makeWorkBody(15, 1, 1), {
      x: 29,
      y: 31,
      ttl: 1480,
      arrived: false
    });
    assert.isTrue(stepBoost(freshLoser, { mineral: "GH", labNode }, [lab], []));
  });

  it("prevents fallbackMatch in reactOp.prepare from triggering GH:1", () => {
    let boosted = 0;
    const lab = makeLab("l0", 39, 23, "GH", 30, 20);
    lab.boostCreep = () => {
      boosted++;
      return C.OK;
    };
    const expiredPinned = makeCreep("pinned", `upgrade:ctrl:${ROOM}`, makeWorkBody(15, 1, 1, 14), {
      x: 38,
      y: 23,
      ttl: boostMinTtl("GH") - 10
    });
    const other = makeCreep("other", `upgrade:ctrl:${ROOM}`, makeWorkBody(14, 1, 1, 0), {
      x: 38,
      y: 23,
      ttl: 1200
    });
    const node: WorldNode = {
      id: `lab:${ROOM}`,
      kind: "lab",
      room: ROOM,
      x: 39,
      y: 23,
      spots: 2,
      edges: {},
      bufferedEnergy: 0,
      live: true,
      labs: [lab],
      terminal: { id: "t1", pos: posAt(39, 24), store: makeStore({ energy: 1000 }, 300_000) } as any,
      posts: [{ x: 39, y: 24 }]
    };
    const graph: any = {
      roomName: ROOM,
      controllerNode: { id: `ctrl:${ROOM}` },
      nodes: { [node.id]: node },
      rooms: { [ROOM]: { creeps: [expiredPinned, other] } }
    };
    const tailOther = makeCreep("tail-other", `upgrade:ctrl:${ROOM}`, makeWorkBody(14, 1, 1, 13), {
      x: 38,
      y: 23,
      ttl: 1200
    });
    graph.rooms[ROOM].creeps = [expiredPinned, tailOther];
    reactOp.prepare(
      { graph } as any,
      {
        labNodeId: node.id,
        goal: null,
        rate: 0,
        boost: { mineral: "GH", creepId: "pinned", parts: 1 },
        crew: {} as any
      } as any
    );
    assert.isUndefined(node.labPlan?.boostLab);
    assert.equal(boosted, 0);

    graph.rooms[ROOM].creeps = [expiredPinned, other];
    reactOp.prepare(
      { graph } as any,
      {
        labNodeId: node.id,
        goal: null,
        rate: 0,
        boost: { mineral: "GH", creepId: "pinned", parts: 1 },
        crew: {} as any
      } as any
    );
    assert.equal(node.labPlan?.boostLab, "l0");
    assert.isUndefined(node.labPlan?.boostFor);
    assert.equal(boosted, 0);
  });

  it("does not flush GH batch early at 150 G, and only flushes when ready >= needOne - haveTarget", () => {
    const graphSmall = makeGraph({
      budget: 2300,
      terminalStore: { energy: 5000, GH: 10, G: 150, H: 1000, Z: 1000, K: 1000, L: 1000, U: 1000 },
      market: cheapMarket
    });
    const planSmall = planRoom(graphSmall);
    const reactSmall = planSmall.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.ok(reactSmall, `chains=${planSmall.chains.join(" ; ")}`);
    assert.deepEqual(reactSmall!.inputs.goal, { target: "GH", batch: 1000 });

    const graphReady = makeGraph({
      budget: 2300,
      terminalStore: { energy: 5000, GH: 10, G: 440, H: 1000, Z: 1000, K: 1000, L: 1000, U: 1000 },
      market: cheapMarket
    });
    const planReady = planRoom(graphReady);
    const reactReady = planReady.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.ok(reactReady, `chains=${planReady.chains.join(" ; ")}`);
    assert.equal(reactReady!.inputs.goal?.target, "GH");
    assert.equal(reactReady!.inputs.goal?.batch, 440);

    const graphTinyShort = makeGraph({
      budget: 2300,
      terminalStore: { energy: 5000, GH: 360, G: 200, H: 1000, Z: 1000, K: 1000, L: 1000, U: 1000 },
      market: cheapMarket
    });
    const planTinyShort = planRoom(graphTinyShort);
    const reactTinyShort = planTinyShort.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.ok(reactTinyShort, `chains=${planTinyShort.chains.join(" ; ")}`);
    assert.deepEqual(reactTinyShort!.inputs.goal, { target: "GH", batch: 1000 });
  });

  it("ignores 1-part GH residual tails in boostState and applies walkLoss TTL guard", () => {
    const tail = makeCreep("tail", `upgrade:ctrl:${ROOM}`, makeWorkBody(15, 1, 1, 14), {
      x: 38,
      y: 23,
      ttl: 1200
    });
    const unboosted = makeCreep("fresh", `upgrade:ctrl:${ROOM}`, makeWorkBody(14, 1, 1, 0), {
      x: 38,
      y: 23,
      ttl: 1200
    });
    const graphTail = makeGraph({
      budget: 2300,
      terminalStore: { energy: 5000, GH: 30 },
      creeps: [tail, unboosted]
    });
    const planTail = planRoom(graphTail);
    const reactTail = planTail.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.isUndefined(reactTail?.inputs.boost);
    const upTail = planTail.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
    assert.isUndefined(upTail?.inputs.boost);

    const arrivedFar = makeCreep("far", `upgrade:ctrl:${ROOM}`, makeWorkBody(15, 1, 1), {
      x: 27,
      y: 36,
      ttl: 580,
      arrived: true
    });
    const graphFar = makeGraph({
      budget: 2300,
      terminalStore: { energy: 5000, GH: 450 },
      creeps: [arrivedFar]
    });
    const planFar = planRoom(graphFar);
    const reactFar = planFar.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.isUndefined(reactFar?.inputs.boost);

    const freshNear = makeCreep("near", `upgrade:ctrl:${ROOM}`, makeWorkBody(15, 1, 1), {
      x: 38,
      y: 24,
      ttl: 1400,
      arrived: false
    });
    const graphNear = makeGraph({
      budget: 2300,
      terminalStore: { energy: 5000, GH: 450 },
      creeps: [freshNear]
    });
    const planNear = planRoom(graphNear);
    const reactNear = planNear.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.equal(reactNear?.inputs.boost?.mineral, "GH");
    assert.equal(reactNear?.inputs.boost?.parts, 15);
  });

  it("focuses 3-lab RCL6 rooms on GH before UO/UHO2 while allowing pre-stocked secondary boosts", () => {
    const graphRcl6 = makeGraph({
      rcl: 6,
      budget: 2300,
      labCount: 3,
      terminalStore: { energy: 5000, Z: 1000, K: 1000, L: 1000, U: 1000, O: 1000 },
      sourceDist: 20,
      market: cheapMarket
    });
    const planRcl6 = planRoom(graphRcl6);
    const bidsRcl6 = planRcl6.ops.filter((o): o is OpOf<"bid"> => o.kind === "bid").map(o => o.inputs.resource);
    assert.notInclude(bidsRcl6, "O");
    assert.include(bidsRcl6, "H");
    const reactRcl6 = planRcl6.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.isUndefined(reactRcl6?.inputs.goal);

    const graphWithH = makeGraph({
      rcl: 6,
      budget: 2300,
      labCount: 3,
      terminalStore: { energy: 5000, Z: 1000, K: 1000, L: 1000, U: 1000, H: 1000, O: 1000 },
      sourceDist: 20,
      market: cheapMarket
    });
    const planWithH = planRoom(graphWithH);
    const reactWithH = planWithH.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.equal(reactWithH?.inputs.goal?.target, "GH");

    const graphPrestocked = makeGraph({
      rcl: 6,
      budget: 2300,
      labCount: 3,
      terminalStore: { energy: 5000, UO: 200 },
      sourceDist: 20,
      market: cheapMarket
    });
    const planPrestocked = planRoom(graphPrestocked);
    const mine = planPrestocked.ops.find((o): o is OpOf<"mine"> => o.kind === "mine");
    assert.ok(mine);
    assert.deepEqual((mine!.inputs as any).boost?.minerals, ["UO"]);
  });
});
