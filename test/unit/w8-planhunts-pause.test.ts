/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { makeCrewedOp } from "../../src/ops/kinds";
import { Home, assignCreeps, bestAdoption, pickSpawn, raidedRoom } from "../../src/ops/planner";
import { NodeGraph, Op } from "../../src/ops/types";
import { opsBodyCost } from "../../src/ops/ops";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

const HOME = "W1N1";
const KEEPER = "W2N1";
const CENTRE = "W3N1";
const OTHER_HOME = "W1N2";

const HUNTER_BODY = { work: 0, carry: 0, move: 25, attack: 19, heal: 6 };

function makeCreep(
  name: string,
  parts: Record<string, number>,
  { ttl = 1000, job = "", room = HOME, spawning = false } = {}
): any {
  const body = Object.entries(parts).reduce<any[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n }, () => ({ type, hits: 100 }))),
    []
  );
  return {
    name,
    body,
    spawning,
    ticksToLive: ttl,
    memory: { job },
    pos: { x: 25, y: 25, roomName: room },
    room: { name: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 50 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length
  };
}

function makeGraph(opts: {
  room?: string;
  creeps?: any[];
  raids?: Record<string, any>;
  energyAvailable?: number;
  energyCapacityAvailable?: number;
}): NodeGraph {
  const room = opts.room ?? HOME;
  const hub: any = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 25,
    y: 25,
    edges: {},
    bufferedEnergy: 5000,
    spawns: [{ id: "sp1", name: "Spawn1", pos: { x: 25, y: 25, roomName: room }, store: { energy: 300 } }]
  };
  const ctrl: any = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 10,
    edges: {},
    bufferedEnergy: 0,
    controller: { ticksToDowngrade: 20000 }
  };
  const homeSrc: any = {
    id: `src:${room}:0`,
    kind: "source",
    room,
    x: 20,
    y: 25,
    edges: {},
    bufferedEnergy: 500
  };
  const keeperSrc: any = {
    id: `src:${KEEPER}:0`,
    kind: "source",
    room: KEEPER,
    x: 25,
    y: 25,
    edges: {},
    bufferedEnergy: 500
  };
  const centreSrc: any = {
    id: `src:${CENTRE}:0`,
    kind: "source",
    room: CENTRE,
    x: 25,
    y: 25,
    edges: {},
    bufferedEnergy: 500
  };
  return {
    tick: 100,
    roomName: room,
    nodes: {
      [hub.id]: hub,
      [ctrl.id]: ctrl,
      [homeSrc.id]: homeSrc,
      [keeperSrc.id]: keeperSrc,
      [centreSrc.id]: centreSrc
    },
    spawnNode: hub,
    controllerNode: ctrl,
    sourceNodes: [homeSrc, keeperSrc, centreSrc],
    relayNodes: [],
    damagedRoads: [],
    raids: opts.raids ?? {},
    miningRoomOf: {},
    rooms: {
      [room]: {
        creeps: opts.creeps ?? [],
        energyAvailable: opts.energyAvailable ?? 5600,
        energyCapacityAvailable: opts.energyCapacityAvailable ?? 5600,
        rcl: 7
      }
    }
  } as any;
}

function huntOp(room = HOME, targetRoom = KEEPER, replaceLead = 270): Op[] {
  return makeCrewedOp(
    "hunt",
    room,
    { spawnNodeId: `spawn:${room}`, room: targetRoom, lairs: 3, body: HUNTER_BODY, count: 1, walk: 30 },
    { priority: 380, replaceLead }
  );
}

function mineOp(room: string, sourceNodeId: string, priority: number, sourceRate = 10): Op[] {
  return makeCrewedOp(
    "mine",
    room,
    {
      spawnNodeId: `spawn:${room}`,
      sourceNodeId,
      body: { work: 5, carry: 0, move: 1 },
      count: 1,
      walk: 10,
      sourceRate
    },
    { priority, replaceLead: 20 }
  );
}

function upgradeOp(room: string): Op[] {
  return makeCrewedOp(
    "upgrade",
    room,
    {
      spawnNodeId: `spawn:${room}`,
      controllerNodeId: `ctrl:${room}`,
      supply: { good: "energy", at: `ctrl:${room}`, rate: 15 } as any,
      body: { work: 2, carry: 2, move: 2 },
      count: 1,
      walk: 10
    },
    { priority: 100, replaceLead: 20 }
  );
}

function makePlan(room: string, ops: Op[]): any {
  return { tick: 100, room, ops, expectedMinedEt: 10, expectedCpEt: 0, expectedSpawnLoad: 0, expectedCpuPerTick: 0, chains: [] };
}

describe("w8 planHunts pause during active raids", () => {
  it("raidedRoom leaves hunt ops to runHunting (self-healing retreat) and pickSpawn pauses only when the hunt room is raided", () => {
    const hunt = huntOp(HOME, KEEPER);
    const [, huntBodyOp] = hunt;
    assert.isUndefined(raidedRoom(makeGraph({ raids: {} }), huntBodyOp));
    assert.isUndefined(raidedRoom(makeGraph({ raids: { [KEEPER]: { until: 500 } } }), huntBodyOp));
    assert.isUndefined(raidedRoom(makeGraph({ raids: { [HOME]: { until: 500 } } }), huntBodyOp));
    assert.isUndefined(raidedRoom(makeGraph({ raids: { [CENTRE]: { until: 500 } } }), huntBodyOp));

    const plan = makePlan(HOME, hunt);
    assert.equal(pickSpawn(makeGraph({ raids: { [HOME]: { until: 500 } } }), plan)?.op?.id, `hunt:${KEEPER}`);
    assert.equal(pickSpawn(makeGraph({ raids: { [CENTRE]: { until: 500 } } }), plan)?.op?.id, `hunt:${KEEPER}`);
    assert.isNull(pickSpawn(makeGraph({ raids: { [KEEPER]: { until: 500 } } }), plan));

    const homeHunt = huntOp(HOME, HOME);
    assert.equal(
      pickSpawn(makeGraph({ raids: { [HOME]: { until: 500 } } }), makePlan(HOME, homeHunt))?.op?.id,
      `hunt:${HOME}`
    );
  });

  it("pickSpawn skips missing replacement hunter and does not reserve energy while keeper room is raided", () => {
    const keeperMine = mineOp(HOME, `src:${KEEPER}:0`, 480, 13.3);
    const hunt = huntOp(HOME, KEEPER);
    const up = upgradeOp(HOME);
    const ops = [...hunt, ...keeperMine, ...up];
    const keeperMiner = makeCreep("km1", { work: 5, move: 1 }, { job: `mine:src:${KEEPER}:0`, ttl: 1000 });
    const plan = makePlan(HOME, ops);

    const raidedGraph = makeGraph({
      creeps: [keeperMiner],
      raids: { [KEEPER]: { until: 500 } },
      energyAvailable: 400,
      energyCapacityAvailable: 5600
    });
    const raidedPick = pickSpawn(raidedGraph, plan);
    assert.isNotNull(raidedPick);
    assert.notEqual(raidedPick?.op?.id, `hunt:${KEEPER}`);
    assert.equal(raidedPick?.op?.id, `upgrade:ctrl:${HOME}`);
    assert.isTrue(raidedPick?.ready);
    assert.equal(raidedPick?.savings, 0);

    const clearGraph = makeGraph({
      creeps: [keeperMiner],
      raids: {},
      energyAvailable: opsBodyCost(HUNTER_BODY),
      energyCapacityAvailable: 5600
    });
    const clearPick = pickSpawn(clearGraph, plan);
    assert.equal(clearPick?.op?.id, `hunt:${KEEPER}`);
    assert.isTrue(clearPick?.ready);
    assert.equal(clearPick?.rule, "keep-producers-alive");
  });

  it("pickSpawn skips replacing an expiring hunter during a raid and resumes once clear", () => {
    const hunt = huntOp(HOME, KEEPER, 270);
    const plan = makePlan(HOME, hunt);
    const expiringHunter = makeCreep(
      "h1",
      { move: 25, attack: 19, heal: 6 },
      { job: `hunt:${KEEPER}`, ttl: 100 }
    );

    const raidedGraph = makeGraph({ creeps: [expiringHunter], raids: { [KEEPER]: { until: 500 } } });
    assert.isNull(pickSpawn(raidedGraph, plan));

    const clearGraph = makeGraph({ creeps: [expiringHunter], raids: {} });
    assert.equal(pickSpawn(clearGraph, plan)?.op?.id, `hunt:${KEEPER}`);
  });

  it("assignCreeps keeps a living hunter on hunt:<room> during a raid", () => {
    const hunt = huntOp(HOME, KEEPER);
    const up = upgradeOp(HOME);
    const hunter = makeCreep(
      "h_live",
      { move: 25, attack: 19, heal: 6 },
      { job: `hunt:${KEEPER}`, ttl: 900, room: HOME }
    );
    const graph = makeGraph({ creeps: [hunter], raids: { [KEEPER]: { until: 500 } } });
    const plan = makePlan(HOME, [...hunt, ...up]);
    const idle: Creep[] = [];

    const moves = assignCreeps(graph, plan, idle);
    assert.isUndefined(moves.get(hunter));
    assert.deepEqual(idle, []);
  });

  it("bestAdoption skips adopting an idle hunter into a raided keeper room (and never adopts without a node)", () => {
    const spare = makeCreep(
      "spare_hunter",
      { move: 25, attack: 19, heal: 6 },
      { job: "hunt:W9N9", ttl: 1000, room: OTHER_HOME }
    );
    const from: Home = {
      graph: makeGraph({ room: OTHER_HOME, creeps: [spare] }),
      plan: makePlan(OTHER_HOME, []),
      idle: [spare]
    };
    const hunt = huntOp(HOME, KEEPER);

    const toRaided: Home = {
      graph: makeGraph({ room: HOME, raids: { [KEEPER]: { until: 500 } } }),
      plan: makePlan(HOME, hunt),
      idle: []
    };
    assert.isUndefined(bestAdoption([from, toRaided], () => 20));

    const toClear: Home = {
      graph: makeGraph({ room: HOME, raids: {} }),
      plan: makePlan(HOME, hunt),
      idle: []
    };
    assert.isUndefined(bestAdoption([from, toClear], () => 20));
  });
});
