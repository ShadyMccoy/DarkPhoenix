/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { boostMult } from "../../src/sizing";
import { planRoom } from "../../src/ops/planner";
import type { OpOf } from "../../src/ops/contract";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";
const REMOTE = "W1N0";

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
    pos: posAt(opts.x ?? 25, opts.y ?? 13, roomName),
    room: { name: roomName, lookForAt: () => [], lookForAtArea: () => [] },
    body,
    store: makeStore({ energy }, 200),
    getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length,
    withdraw: () => C.OK,
    transfer: () => C.OK,
    upgradeController: () => C.OK,
    moveTo: () => C.OK
  };
};

const makeLab = (
  id: string,
  x: number,
  y: number,
  mineralType: string | null = null,
  store: Record<string, number> = {}
): any => ({
  id,
  pos: posAt(x, y),
  mineralType,
  store: makeStore(store, 5000),
  cooldown: 0,
  boostCreep: () => C.OK,
  runReaction: () => C.OK
});

function makeGraph({
  rcl = 7,
  budget = 5600,
  spawns = 2,
  withLabs = true,
  terminalStore = { energy: 5000 },
  storageStore = { energy: 50000 },
  creeps = [],
  sourceDist = 15,
  sourceRoom = ROOM,
  sourceCapEt = 10,
  roaded = false,
  swampTiles = 0,
  dens,
  openSites = [],
  prior
}: {
  rcl?: number;
  budget?: number;
  spawns?: number;
  withLabs?: boolean;
  terminalStore?: Record<string, number>;
  storageStore?: Record<string, number>;
  creeps?: any[];
  sourceDist?: number;
  sourceRoom?: string;
  sourceCapEt?: number;
  roaded?: boolean;
  swampTiles?: number;
  dens?: Record<string, { sources: number; lap: number; walk: number }>;
  openSites?: any[];
  prior?: any;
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
  const labs = withLabs
    ? [
        makeLab("l0", 33, 27),
        makeLab("l1", 34, 27),
        makeLab("l2", 33, 29),
        makeLab("l3", 32, 27),
        makeLab("l4", 32, 28),
        makeLab("l5", 32, 29)
      ]
    : [];
  const spawnList = Array.from({ length: spawns }, (_, i) => ({
    id: `sp${i + 1}`,
    pos: posAt(25 - i * 2, 25),
    spawning: null,
    store: makeStore({ energy: 300 }, 300)
  }));
  const hasHome = sourceRoom !== ROOM;
  const walks: Record<string, Record<string, number>> = {};
  for (const sp of spawnList) {
    walks[sp.id] = {
      [`spawn:${ROOM}`]: 1,
      [`ctrl:${ROOM}`]: 15,
      "source:s0": sourceDist,
      ...(hasHome ? { "source:h0": 10 } : {}),
      [`term:${ROOM}`]: 9,
      [`lab:${ROOM}`]: 8
    };
  }
  const spawnEdges: Record<string, any> = {
    [`ctrl:${ROOM}`]: { to: `ctrl:${ROOM}`, dist: 15, steps: 15 },
    "source:s0": { to: "source:s0", dist: sourceDist, steps: sourceDist, roaded, swampTiles },
    [`term:${ROOM}`]: { to: `term:${ROOM}`, dist: 9, steps: 9 },
    [`lab:${ROOM}`]: { to: `lab:${ROOM}`, dist: 8, steps: 8 }
  };
  if (hasHome) spawnEdges["source:h0"] = { to: "source:h0", dist: 10, steps: 10 };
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
    room: sourceRoom,
    x: 40,
    y: 25,
    spots: 3,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: sourceDist, steps: sourceDist, roaded, swampTiles } },
    bufferedEnergy: 0,
    live: true,
    controllerNodeId: sourceRoom === ROOM ? `ctrl:${ROOM}` : undefined,
    sourceCapEt,
    source: { id: "s0", energyCapacity: sourceCapEt > 10 ? 4000 : 3000, pos: posAt(40, 25, sourceRoom) }
  };
  const homeSource: any = {
    id: "source:h0",
    kind: "source",
    room: ROOM,
    x: 15,
    y: 25,
    spots: 3,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 10, steps: 10 } },
    bufferedEnergy: 0,
    live: true,
    controllerNodeId: `ctrl:${ROOM}`,
    sourceCapEt: 10,
    source: { id: "h0", energyCapacity: 3000, pos: posAt(15, 25, ROOM) }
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
  const nodes: Record<string, any> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode,
    [sourceNode.id]: sourceNode,
    [terminalNode.id]: terminalNode
  };
  const sourceNodes = [sourceNode];
  const miningRoomOf: Record<string, string> = { "source:s0": ROOM };
  if (hasHome) {
    nodes[homeSource.id] = homeSource;
    sourceNodes.unshift(homeSource);
    miningRoomOf["source:h0"] = ROOM;
  }
  if (withLabs) nodes[labNode.id] = labNode;
  return {
    tick: 100,
    roomName: ROOM,
    miningRoomOf,
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    ...(dens ? { dens } : {}),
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
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes,
    relayNodes: [],
    mineralNode: null,
    terminalNode,
    labNode: withLabs ? labNode : null,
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

describe("boost-wire-planner (Slice 4b)", () => {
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

  const staffed = (minerWork = 5, haulerCarry = 6, haulerMove = 6, home = false) => [
    ...(home
      ? [
          makeCreep("mh0", "mine:source:h0", bodyOf({ work: 5, move: 1 }), { x: 16, y: 25 }),
          makeCreep("hh0", `haul:source:h0->spawn:${ROOM}`, bodyOf({ carry: 4, move: 4 }), { x: 20, y: 25 })
        ]
      : []),
    makeCreep("m1", "mine:source:s0", bodyOf({ work: minerWork, move: 1 }), { x: 39, y: 25 }),
    makeCreep("h1", `haul:source:s0->spawn:${ROOM}`, bodyOf({ carry: haulerCarry, move: haulerMove }), { x: 32, y: 25 })
  ];

  it("leaves all ops unboosted when the room has no labs", () => {
    const plan = planRoom(
      makeGraph({
        withLabs: false,
        sourceDist: 80,
        sourceRoom: REMOTE,
        creeps: staffed(5, 20, 20, true),
        terminalStore: { energy: 5000, GH: 3000, UO: 3000, KH: 3000, ZO: 3000, UH: 3000, LH: 3000 }
      })
    );
    for (const op of plan.ops) {
      assert.isUndefined((op.inputs as any).boost, `expected no boost on ${op.id}`);
    }
  });

  it("trims GH-boosted upgraders to even WORK count (15W -> 14W) and keeps odd WORK for GH2O", () => {
    const ghPlan = planRoom(
      makeGraph({
        rcl: 8,
        budget: 5600,
        spawns: 3,
        creeps: staffed(),
        terminalStore: { energy: 5000, GH: 3000 }
      })
    );
    const ghUp = ghPlan.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
    assert.isDefined(ghUp);
    assert.equal(ghUp!.inputs.boost?.mineral, "GH");
    assert.equal(ghUp!.body.work, 14);

    const gh2oPlan = planRoom(
      makeGraph({
        rcl: 8,
        budget: 5600,
        spawns: 3,
        creeps: staffed(),
        terminalStore: { energy: 5000, GH2O: 3000 }
      })
    );
    const gh2oUp = gh2oPlan.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
    assert.isDefined(gh2oUp);
    assert.equal(gh2oUp!.inputs.boost?.mineral, "GH2O");
    assert.equal(gh2oUp!.body.work, 15);
  });

  it("boosts remote miners with UO and long/swamp haulers with KH+ZO", () => {
    const plan = planRoom(
      makeGraph({
        rcl: 7,
        budget: 5600,
        sourceDist: 100,
        sourceRoom: REMOTE,
        swampTiles: 20,
        creeps: staffed(5, 20, 20, true),
        storageStore: { energy: 5000 },
        terminalStore: { energy: 5000, UO: 3000, KH: 3000, ZO: 3000 }
      })
    );
    const mine = plan.ops.find((o): o is OpOf<"mine"> => o.kind === "mine" && o.inputs.sourceNodeId === "source:s0");
    const haul = plan.ops.find((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.supply.at === "source:s0");
    assert.isDefined(mine);
    assert.isDefined(haul);
    assert.deepEqual((mine!.inputs as any).boost, { minerals: ["UO"], labNodeId: `lab:${ROOM}` });
    assert.isBelow(mine!.body.work, 5);
    assert.deepEqual((haul!.inputs as any).boost, { minerals: ["KH", "ZO"], labNodeId: `lab:${ROOM}` });
    assert.isBelow(haul!.target * haul!.body.carry, 40);
    assert.isBelow(haul!.target * haul!.body.move, 40);
  });

  it("skips KH/ZO boosts on very short plain hauls", () => {
    const plan = planRoom(
      makeGraph({
        rcl: 7,
        budget: 5600,
        sourceDist: 5,
        creeps: staffed(),
        terminalStore: { energy: 5000, KH: 3000, ZO: 3000 }
      })
    );
    const haul = plan.ops.find((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.supply.at === "source:s0");
    assert.isDefined(haul);
    assert.isUndefined((haul!.inputs as any).boost);
  });

  it("allows ZO on boosted roadHaul ops while obeying <= 2 * moveMult ratio", () => {
    const plan = planRoom(
      makeGraph({
        rcl: 7,
        budget: 5600,
        sourceDist: 80,
        sourceRoom: REMOTE,
        roaded: true,
        creeps: staffed(5, 20, 10, true),
        storageStore: { energy: 5000 },
        terminalStore: { energy: 5000, KH: 3000, ZO: 3000 }
      })
    );
    const roadHaul = plan.ops.find((o): o is OpOf<"roadHaul"> => o.kind === "roadHaul");
    assert.isDefined(roadHaul);
    assert.deepEqual((roadHaul!.inputs as any).boost, { minerals: ["KH", "ZO"], labNodeId: `lab:${ROOM}` });
    assert.isAtMost(roadHaul!.body.carry, roadHaul!.body.move * 2 * boostMult("move", "ZO"));
  });

  it("enables RCL6 keeper hunting when UH is stocked", () => {
    const dens = { [REMOTE]: { sources: 3, lap: 144, walk: 60 } };
    const plainPlan = planRoom(
      makeGraph({
        rcl: 6,
        budget: 2300,
        spawns: 1,
        sourceDist: 60,
        sourceRoom: REMOTE,
        sourceCapEt: 4000 / 300,
        dens,
        creeps: staffed(5, 6, 6, true),
        storageStore: { energy: 5000 },
        terminalStore: { energy: 5000 }
      })
    );
    assert.isUndefined(plainPlan.ops.find(o => o.kind === "hunt"));

    const boostedPlan = planRoom(
      makeGraph({
        rcl: 6,
        budget: 2300,
        spawns: 1,
        sourceDist: 60,
        sourceRoom: REMOTE,
        sourceCapEt: 4000 / 300,
        dens,
        creeps: staffed(5, 6, 6, true),
        storageStore: { energy: 5000 },
        terminalStore: { energy: 5000, UH: 3000 }
      })
    );
    const hunt = boostedPlan.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt");
    assert.isDefined(hunt);
    assert.deepEqual((hunt!.inputs as any).boost, { minerals: ["UH"], labNodeId: `lab:${ROOM}` });
  });

  it("boosts builders with LH on sustained build bursts", () => {
    const site = {
      id: "site:1",
      pos: posAt(26, 20),
      room: { name: ROOM },
      structureType: C.STRUCTURE_STORAGE,
      progress: 0,
      progressTotal: 30000
    };
    const plan = planRoom(
      makeGraph({
        rcl: 6,
        budget: 2300,
        spawns: 1,
        creeps: staffed(),
        terminalStore: { energy: 5000, LH: 3000 },
        openSites: [site]
      })
    );
    const build = plan.ops.find((o): o is OpOf<"build"> => o.kind === "build");
    assert.isDefined(build);
    assert.deepEqual((build!.inputs as any).boost, { minerals: ["LH"], labNodeId: `lab:${ROOM}` });
  });

  it("schedules KH then ZO sequentially in boostState for a remote hauler and hauls missing boost minerals from storage", () => {
    const haulerUnboosted = makeCreep(
      "hRemote",
      `haul:source:s0->spawn:${ROOM}`,
      bodyOf({ carry: 20, move: 10 }),
      { x: 33, y: 28, ttl: 1400 }
    );
    const planKh = planRoom(
      makeGraph({
        rcl: 7,
        budget: 5600,
        sourceDist: 100,
        sourceRoom: REMOTE,
        creeps: [
          makeCreep("mh0", "mine:source:h0", bodyOf({ work: 2, move: 1 }, { work: "UO" }), { x: 16, y: 25 }),
          makeCreep("hh0", `haul:source:h0->spawn:${ROOM}`, bodyOf({ carry: 3, move: 2 }, { carry: "KH", move: "ZO" }), { x: 20, y: 25 }),
          makeCreep("m1", "mine:source:s0", bodyOf({ work: 2, move: 1 }, { work: "UO" }), { x: 39, y: 25 }),
          haulerUnboosted
        ],
        terminalStore: { energy: 5000, UO: 3000 },
        storageStore: { energy: 5000, KH: 3000, ZO: 3000 }
      })
    );
    const reactKh = planKh.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    const minHaul = planKh.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    assert.isDefined(reactKh);
    assert.deepEqual(reactKh!.inputs.boost, { mineral: "KH", parts: 20 });
    assert.isDefined(minHaul);
    assert.includeMembers(minHaul!.inputs.resources, ["KH", "ZO"]);

    const haulerKh = makeCreep(
      "hRemote",
      `haul:source:s0->spawn:${ROOM}`,
      bodyOf({ carry: 20, move: 10 }, { carry: "KH" }),
      { x: 33, y: 28, ttl: 1390 }
    );
    const planZo = planRoom(
      makeGraph({
        rcl: 7,
        budget: 5600,
        sourceDist: 100,
        sourceRoom: REMOTE,
        creeps: [
          makeCreep("mh0", "mine:source:h0", bodyOf({ work: 2, move: 1 }, { work: "UO" }), { x: 16, y: 25 }),
          makeCreep("hh0", `haul:source:h0->spawn:${ROOM}`, bodyOf({ carry: 3, move: 2 }, { carry: "KH", move: "ZO" }), { x: 20, y: 25 }),
          makeCreep("m1", "mine:source:s0", bodyOf({ work: 2, move: 1 }, { work: "UO" }), { x: 39, y: 25 }),
          haulerKh
        ],
        storageStore: { energy: 5000 },
        terminalStore: { energy: 5000, UO: 3000, KH: 3000, ZO: 3000 }
      })
    );
    const reactZo = planZo.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.isDefined(reactZo);
    assert.deepEqual(reactZo!.inputs.boost, { mineral: "ZO", parts: 10 });
  });
});
