/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { scoreBuild } from "../../src/ops/defs/build";
import { scoreSpawn } from "../../src/ops/ops";
import type { OpOf, OpPlan } from "../../src/ops/contract";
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

const bodyOf = (parts: Record<string, number>, boostMap: Record<string, string> = {}): any[] => {
  const out: any[] = [];
  for (const [type, count] of Object.entries(parts)) {
    for (let i = 0; i < count; i++) {
      out.push({ type, hits: 100, ...(boostMap[type] ? { boost: boostMap[type] } : {}) });
    }
  }
  return out;
};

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
  opts: { x?: number; y?: number; roomName?: string; ttl?: number; spawning?: boolean; energy?: number } = {}
): any => {
  const roomName = opts.roomName ?? ROOM;
  const energy = opts.energy ?? 50;
  return {
    id,
    name: id,
    my: true,
    spawning: opts.spawning ?? false,
    ticksToLive: opts.ttl ?? 1200,
    fatigue: 0,
    memory: { job },
    pos: posAt(opts.x ?? 25, opts.y ?? 20, roomName),
    room: { name: roomName, lookForAt: () => [], lookForAtArea: () => [] },
    body,
    store: makeStore({ energy }, 200),
    getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length,
    withdraw: () => C.OK,
    transfer: () => C.OK,
    upgradeController: () => C.OK,
    build: () => C.OK,
    moveTo: () => C.OK
  };
};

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
  rcl = 7,
  budget = 5600,
  spawns = 2,
  terminalStore = { energy: 5000 },
  storageStore = { energy: 50000 },
  creeps = [],
  sourceDist = 15,
  sourceCapEt = 10,
  openSites = [],
  prior
}: {
  rcl?: number;
  budget?: number;
  spawns?: number;
  terminalStore?: Record<string, number>;
  storageStore?: Record<string, number>;
  creeps?: any[];
  sourceDist?: number;
  sourceCapEt?: number;
  openSites?: any[];
  prior?: OpPlan;
} = {}): any {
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
  const labs = [makeLab("l0", 33, 27), makeLab("l1", 34, 27), makeLab("l2", 33, 29)];
  const spawnList = Array.from({ length: spawns }, (_, i) => ({
    id: `sp${i + 1}`,
    pos: posAt(25 - i * 2, 25),
    spawning: null,
    store: makeStore({ energy: 300 }, 300)
  }));
  const walks: Record<string, Record<string, number>> = {};
  for (const sp of spawnList) {
    walks[sp.id] = {
      [`spawn:${ROOM}`]: 1,
      [`ctrl:${ROOM}`]: 15,
      "source:s0": sourceDist,
      [`term:${ROOM}`]: 9,
      [`lab:${ROOM}`]: 8
    };
  }
  const spawnEdges: Record<string, any> = {
    [`ctrl:${ROOM}`]: { to: `ctrl:${ROOM}`, dist: 15, steps: 15 },
    "source:s0": { to: "source:s0", dist: sourceDist, steps: sourceDist },
    [`term:${ROOM}`]: { to: `term:${ROOM}`, dist: 9, steps: 9 },
    [`lab:${ROOM}`]: { to: `lab:${ROOM}`, dist: 8, steps: 8 }
  };
  const spawnNode: any = {
    id: `spawn:${ROOM}`,
    kind: "spawn",
    room: ROOM,
    x: 25,
    y: 25,
    spots: 8,
    edges: spawnEdges,
    bufferedEnergy: storageStore.energy ?? 0,
    live: true,
    stores: [storage],
    spawns: spawnList,
    walks,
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
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: sourceDist, steps: sourceDist } },
    bufferedEnergy: 0,
    live: true,
    controllerNodeId: `ctrl:${ROOM}`,
    sourceCapEt,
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
    openSites,
    sitesById: {},
    built: { spawn: spawns, storage: 1, terminal: 1, lab: labs.length },
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: [],
    prior
  };
}

describe("builder-boost planner fixes", () => {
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
    makeCreep("m1", "mine:source:s0", bodyOf({ work: 5, move: 1 }), { x: 39, y: 25 }),
    makeCreep("h1", `haul:source:s0->spawn:${ROOM}`, bodyOf({ carry: 6, move: 6 }), { x: 32, y: 25 })
  ];

  it("does not assign LH boost to a 15k spawn site even when remProg / buildEnergyEt >= 200", () => {
    const spawnSite = {
      id: "site:spawn",
      pos: posAt(26, 20),
      room: { name: ROOM },
      structureType: C.STRUCTURE_SPAWN,
      progress: 0,
      progressTotal: 15000
    };
    const plan = planRoom(
      makeGraph({
        rcl: 6,
        budget: 2300,
        spawns: 1,
        creeps: staffed(),
        storageStore: { energy: 50000 },
        terminalStore: { energy: 5000, LH: 3000 },
        openSites: [spawnSite]
      })
    );
    const build = plan.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    assert.isDefined(build);
    assert.isAtLeast(15000 / Math.max(1, build!.inputs.supply.rate), 200);
    assert.isUndefined((build!.inputs as any).boost);
  });

  it("requires mineral stock for candTarget * candBody.work instead of a single builder", () => {
    const labSite = {
      id: "site:lab",
      pos: posAt(26, 20),
      room: { name: ROOM },
      structureType: C.STRUCTURE_LAB,
      progress: 0,
      progressTotal: 50000
    };
    const full = planRoom(
      makeGraph({
        rcl: 7,
        budget: 5600,
        spawns: 2,
        creeps: staffed(),
        storageStore: { energy: 120000 },
        terminalStore: { energy: 5000, LH: 3000 },
        openSites: [labSite]
      })
    );
    const fullBuild = full.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    assert.isDefined(fullBuild);
    assert.deepEqual((fullBuild!.inputs as any).boost, { minerals: ["LH"], labNodeId: `lab:${ROOM}` });
    assert.isAtLeast(fullBuild!.target, 2, "expected fixture to require >= 2 boosted builders");

    const oneBuilderStock = fullBuild!.body.work * C.LAB_BOOST_MINERAL;
    const neededStock = fullBuild!.target * fullBuild!.body.work * C.LAB_BOOST_MINERAL;
    assert.isBelow(oneBuilderStock, neededStock);

    const shortPlan = planRoom(
      makeGraph({
        rcl: 7,
        budget: 5600,
        spawns: 2,
        creeps: staffed(),
        storageStore: { energy: 120000 },
        terminalStore: { energy: 5000, LH: oneBuilderStock },
        openSites: [labSite]
      })
    );
    const shortBuild = shortPlan.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    assert.isDefined(shortBuild);
    if ((shortBuild!.inputs as any).boost) {
      assert.isAtMost(
        shortBuild!.target * shortBuild!.body.work * C.LAB_BOOST_MINERAL,
        oneBuilderStock,
        "must not emit boosted builders requiring more LH than stocked"
      );
    }

    const almostPlan = planRoom(
      makeGraph({
        rcl: 7,
        budget: 5600,
        spawns: 2,
        creeps: staffed(),
        storageStore: { energy: 120000 },
        terminalStore: { energy: 5000, LH: neededStock - 1 },
        openSites: [labSite]
      })
    );
    const almostBuild = almostPlan.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    assert.isDefined(almostBuild);
    assert.isUndefined((almostBuild!.inputs as any).boost);
  });

  it("uses the winning boosted cb score for the emitted build chain and spawn accounting", () => {
    const labSite = {
      id: "site:lab",
      pos: posAt(26, 20),
      room: { name: ROOM },
      structureType: C.STRUCTURE_LAB,
      progress: 0,
      progressTotal: 50000
    };
    const plainPlan = planRoom(
      makeGraph({
        rcl: 6,
        budget: 2300,
        spawns: 1,
        creeps: staffed(),
        storageStore: { energy: 50000 },
        terminalStore: { energy: 5000 },
        openSites: [labSite]
      })
    );
    const boostedPlan = planRoom(
      makeGraph({
        rcl: 6,
        budget: 2300,
        spawns: 1,
        creeps: staffed(),
        storageStore: { energy: 50000 },
        terminalStore: { energy: 5000, XLH2O: 3000 },
        openSites: [labSite]
      })
    );
    const plainBuild = plainPlan.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    const boostedBuild = boostedPlan.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    assert.isDefined(plainBuild);
    assert.isDefined(boostedBuild);
    assert.deepEqual((boostedBuild!.inputs as any).boost, { minerals: ["XLH2O"], labNodeId: `lab:${ROOM}` });

    const cs = scoreSpawn(boostedBuild!.body, boostedBuild!.inputs.crew.walk);
    const cb = scoreBuild(
      boostedBuild!.body,
      boostedBuild!.inputs.dist,
      cs.arrivalTtl ?? 0,
      boostedBuild!.inputs.supply.rate,
      { mineral: "XLH2O" }
    );
    const buildChain = boostedPlan.chains.find(c => c.startsWith("build: "));
    assert.isDefined(buildChain);
    const expectedPrefix = `build: ${boostedBuild!.target}xB(${boostedBuild!.body.work}W${boostedBuild!.body.carry}C)`;
    const expectedRate = `~${(boostedBuild!.target * cb.outputEt).toFixed(1)} p/t`;
    assert.include(buildChain!, expectedPrefix);
    assert.include(buildChain!, expectedRate);

    const plainChain = plainPlan.chains.find(c => c.startsWith("build: "));
    assert.notEqual(buildChain, plainChain);
  });

  it("does not inherit a dropped build boost from prior.ops into react when the current plan has an unboosted build op for the same id", () => {
    const spawnSite = {
      id: "site:spawn",
      pos: posAt(26, 20),
      room: { name: ROOM },
      structureType: C.STRUCTURE_SPAWN,
      progress: 0,
      progressTotal: 15000
    };
    const first = planRoom(
      makeGraph({
        rcl: 6,
        budget: 2300,
        spawns: 1,
        creeps: staffed(),
        storageStore: { energy: 50000 },
        terminalStore: { energy: 5000, LH: 3000 },
        openSites: [spawnSite]
      })
    );
    const origBuild = first.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    assert.isDefined(origBuild);
    const boostedPriorBuild = {
      ...origBuild!,
      inputs: {
        ...origBuild!.inputs,
        boost: { minerals: ["LH"], labNodeId: `lab:${ROOM}` }
      }
    };
    const prior: OpPlan = {
      ...first,
      ops: first.ops.map(o => (o.id === origBuild!.id ? (boostedPriorBuild as any) : o))
    };

    const builderWaiting = makeCreep(
      "b1",
      origBuild!.id,
      bodyOf({ work: 6, carry: 4, move: 5 }),
      { x: 33, y: 28, ttl: 1400 }
    );
    const liveTender = makeCreep("t0", `react:lab:${ROOM}`, bodyOf({ carry: 4, move: 4 }), { x: 33, y: 28, ttl: 1200 });
    const planRequest = planRoom(
      makeGraph({
        rcl: 6,
        budget: 2300,
        spawns: 1,
        creeps: [...staffed(), builderWaiting, liveTender],
        storageStore: { energy: 50000 },
        terminalStore: { energy: 5000, LH: 3000 },
        openSites: [spawnSite],
        prior
      })
    );
    const buildAfter = planRequest.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    assert.isDefined(buildAfter);
    assert.equal(buildAfter!.id, origBuild!.id);
    assert.isUndefined((buildAfter!.inputs as any).boost);
    assert.isUndefined(planRequest.ops.find(o => o.kind === "react"));

    const builderSpawning = makeCreep(
      "b2",
      origBuild!.id,
      bodyOf({ work: 6, carry: 4, move: 5 }),
      { x: 25, y: 25, spawning: true }
    );
    const tender = makeCreep("t1", `react:lab:${ROOM}`, bodyOf({ carry: 4, move: 4 }), { x: 33, y: 28, ttl: 1200 });
    const planKeep = planRoom(
      makeGraph({
        rcl: 6,
        budget: 2300,
        spawns: 1,
        creeps: [...staffed(), builderSpawning, tender],
        storageStore: { energy: 50000 },
        terminalStore: { energy: 5000, LH: 3000 },
        openSites: [spawnSite],
        prior
      })
    );
    const buildKeepAfter = planKeep.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    assert.isDefined(buildKeepAfter);
    assert.isUndefined((buildKeepAfter!.inputs as any).boost);
    assert.isUndefined(planKeep.ops.find(o => o.kind === "react"));
  });
});
