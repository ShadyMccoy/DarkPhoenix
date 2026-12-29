import { assert } from "chai";
import { creepFit, creepWalkPace, creepWalkTicks, idleWorth, matchIdleCreeps, pickSpawn } from "../../src/ops/planner";
import type { NodeGraph, Op, OpPlan } from "../../src/ops/types";

type Shape = {
  work?: number;
  carry?: number;
  move?: number;
  claim?: number;
  attack?: number;
  ranged_attack?: number;
  heal?: number;
};

function makeCreep(
  name: string,
  shape: Shape,
  opts: {
    room?: string;
    x?: number;
    y?: number;
    ttl?: number;
    energy?: number;
    fatigue?: number;
    job?: string;
    opRoom?: string;
    spawning?: boolean;
  } = {}
): any {
  const body: { type: string; hits: number }[] = [];
  for (const [type, count] of Object.entries(shape)) {
    for (let i = 0; i < (count ?? 0); i++) body.push({ type, hits: 100 });
  }
  const energy = opts.energy ?? 0;
  return {
    name,
    body,
    spawning: opts.spawning ?? false,
    ticksToLive: opts.ttl ?? 1000,
    fatigue: opts.fatigue ?? 0,
    pos: { roomName: opts.room ?? "W2N1", x: opts.x ?? 25, y: opts.y ?? 25 },
    room: { name: opts.room ?? "W2N1" },
    memory: { job: opts.job, opRoom: opts.opRoom ?? opts.room ?? "W2N1" },
    store: {
      energy,
      getUsedCapacity: () => energy,
      getFreeCapacity: () => Math.max(0, (shape.carry ?? 0) * 50 - energy)
    },
    getActiveBodyparts: (type: string) => (shape as Record<string, number>)[type] ?? 0
  };
}

function makeBuildOp(
  room: string,
  siteId: string,
  body: Shape,
  opts: {
    x?: number;
    y?: number;
    target?: number;
    arrivalTtl?: number;
    replaceLead?: number;
    priority?: number;
    retiring?: boolean;
    supplyAt?: string;
  } = {}
): Op {
  const work = body.work ?? 0;
  const carry = body.carry ?? 0;
  const move = body.move ?? 0;
  return {
    id: `build:${siteId}`,
    kind: "build",
    room,
    body: { work, carry, move },
    target: opts.target ?? 1,
    priority: opts.priority ?? 200,
    replaceLead: opts.replaceLead ?? 50,
    retiring: opts.retiring,
    inputs: {
      crew: {
        good: "crew",
        at: siteId,
        rate: opts.target ?? 1,
        body: { work, carry, move },
        walk: 10,
        arrivalTtl: opts.arrivalTtl ?? 1380,
        deliveryTicks: 120,
        spawnNodeId: `spawn:${room}`
      },
      supply: { good: "energy", at: opts.supplyAt ?? `spawn:${room}`, rate: 10 },
      dist: 10,
      site: {
        id: siteId,
        room,
        structureType: "container",
        x: opts.x ?? 25,
        y: opts.y ?? 15,
        forNodeId: `spawn:${room}`,
        cost: 5000,
        gainEt: 1,
        why: "test"
      }
    },
    score: { gives: [{ good: "progress", at: siteId, rate: 10 }], energyEt: 0.5, spawnPartsEt: 0.01, cpuPerBody: 0.2 }
  } as unknown as Op;
}

function makeGraph(room: string, creeps: any[], energyAvailable = 1300): NodeGraph {
  return {
    tick: 100,
    roomName: room,
    miningRoomOf: {},
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    rooms: {
      [room]: {
        rcl: 3,
        rclProgress: 0,
        rclProgressTotal: 10000,
        energyAvailable,
        energyCapacityAvailable: 1300,
        creeps
      }
    },
    nodes: {
      [`spawn:${room}`]: { id: `spawn:${room}`, kind: "spawn", room, x: 25, y: 25, spots: 8, edges: {}, bufferedEnergy: 1000 },
      [`ctrl:${room}`]: {
        id: `ctrl:${room}`,
        kind: "controller",
        room,
        x: 25,
        y: 10,
        spots: 8,
        edges: {},
        bufferedEnergy: 0,
        owned: true,
        controller: { level: 3, ticksToDowngrade: 20000 }
      }
    },
    spawnNode: { id: `spawn:${room}`, kind: "spawn", room, x: 25, y: 25, spots: 8, edges: {}, bufferedEnergy: 1000 },
    controllerNode: {
      id: `ctrl:${room}`,
      kind: "controller",
      room,
      x: 25,
      y: 10,
      spots: 8,
      edges: {},
      bufferedEnergy: 0,
      owned: true,
      controller: { level: 3, ticksToDowngrade: 20000 }
    },
    controllerNodes: [],
    sourceNodes: [],
    relayNodes: [],
    mineralNode: null,
    terminalNode: null,
    labNode: null,
    openSites: [],
    sitesById: {},
    built: { extension: 10 },
    hasStorage: false,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  } as unknown as NodeGraph;
}

describe("CREW-RULE-2: fill open jobs from idle creeps before spawning", () => {
  const BUILDER: Shape = { work: 2, carry: 5, move: 4 };

  it("times walk pace and ticks for the creep's own body loaded as it is", () => {
    const empty = makeCreep("e", BUILDER, { energy: 0 });
    const partial = makeCreep("p", BUILDER, { energy: 100 });
    const full = makeCreep("f", BUILDER, { energy: 250 });
    const immobile = makeCreep("i", { work: 2, carry: 5, move: 0 });

    assert.equal(creepWalkPace(empty), 1);
    assert.equal(creepWalkPace(partial), 1);
    assert.equal(creepWalkPace(full), 2);
    assert.equal(creepWalkPace(immobile), Infinity);

    assert.equal(creepWalkTicks(empty, 50), 50);
    assert.equal(creepWalkTicks(full, 50), 100);
    assert.equal(creepWalkTicks(empty, 10, 50), 30);
    assert.equal(creepWalkTicks(immobile, 10), Infinity);
    assert.equal(creepWalkTicks(empty, 10, 10), 10);
  });

  it("computes fit capped at 1 and rejects mismatched or immobile bodies", () => {
    const build = makeBuildOp("W1N1", "W1N1:25,15:container", BUILDER);
    assert.equal(creepFit(makeCreep("exact", BUILDER), build), 1);
    assert.equal(creepFit(makeCreep("big", { work: 4, carry: 8, move: 6 }), build), 1);
    assert.closeTo(creepFit(makeCreep("weak", { work: 1, carry: 2, move: 2 }), build), 0.4, 1e-9);
    assert.equal(creepFit(makeCreep("hauler", { carry: 5, move: 5 }), build), 0);
    assert.equal(creepFit(makeCreep("immobile", { work: 2, carry: 5, move: 0 }), build), 0);
  });

  it("computes worth matching the docs/CREW_RULES.md example", () => {
    const build = makeBuildOp("W1N1", "W1N1:25,15:container", BUILDER, { arrivalTtl: 1380 });
    assert.closeTo(idleWorth(makeCreep("a", BUILDER, { ttl: 699 }), build, 0), 329.24, 0.1);
    assert.closeTo(idleWorth(makeCreep("b", BUILDER, { ttl: 770 }), build, 0), 362.68, 0.1);
    assert.closeTo(idleWorth(makeCreep("c", BUILDER, { ttl: 815 }), build, 0), 383.88, 0.1);
    assert.equal(idleWorth(makeCreep("short", BUILDER, { ttl: 50 }), build, 50), 0);
    assert.equal(idleWorth(makeCreep("dead", BUILDER, { ttl: 40 }), build, 50), 0);
  });

  it("pairs idle creeps to open jobs best worth first", () => {
    const oldBuilder = makeCreep("old", BUILDER, { room: "W2N1", x: 35, y: 25, ttl: 500 });
    const youngBuilder = makeCreep("young", BUILDER, { room: "W2N1", x: 35, y: 25, ttl: 1200 });
    const weakBuilder = makeCreep("weak", { work: 1, carry: 2, move: 2 }, { room: "W2N1", x: 35, y: 25, ttl: 1200 });

    const highSite = makeBuildOp("W1N1", "W1N1:25,15:container", BUILDER, { priority: 220, target: 1 });
    const lowSite = makeBuildOp("W0N1", "W0N1:25,15:container", { work: 1, carry: 2, move: 2 }, { priority: 180, target: 1 });

    const gOld = makeGraph("W2N1", [oldBuilder, youngBuilder, weakBuilder]);
    const gNear = makeGraph("W1N1", []);
    const gFar = makeGraph("W0N1", []);
    const planOld = { tick: 100, room: "W2N1", ops: [], chains: [], expectedCpEt: 0, expectedMinedEt: 0, expectedSpawnLoad: 0, expectedCpuPerTick: 0 } as OpPlan;
    const planNear = { ...planOld, room: "W1N1", ops: [highSite] };
    const planFar = { ...planOld, room: "W0N1", ops: [lowSite] };

    const matches = matchIdleCreeps(
      [
        { room: "W2N1", graph: gOld, plan: planOld },
        { room: "W1N1", graph: gNear, plan: planNear },
        { room: "W0N1", graph: gFar, plan: planFar }
      ],
      [oldBuilder, youngBuilder, weakBuilder]
    );

    const byName = new Map(matches.map(m => [m.creep.name, m]));
    assert.equal(byName.get("young")?.op.id, highSite.id);
    assert.equal(byName.get("weak")?.op.id, lowSite.id);
    assert.isUndefined(byName.get("old"));
  });

  it("refuses a loaded creep that lacks life to arrive even if it could make it empty", () => {
    const loaded = makeCreep("loaded", BUILDER, { room: "W2N1", x: 10, y: 25, energy: 250, ttl: 90 });
    const site = makeBuildOp("W1N1", "W1N1:25,15:container", BUILDER, { x: 25, y: 15 });
    const gNear = makeGraph("W1N1", []);
    const planNear = {
      tick: 100,
      room: "W1N1",
      ops: [site],
      chains: [],
      expectedCpEt: 0,
      expectedMinedEt: 0,
      expectedSpawnLoad: 0,
      expectedCpuPerTick: 0
    } as OpPlan;
    assert.deepEqual(matchIdleCreeps([{ room: "W1N1", graph: gNear, plan: planNear }], [loaded]), []);
  });

  it("counts borrowed creeps as fit (not a whole creep) and ignores expiring creeps in pickSpawn", () => {
    const site = makeBuildOp("W1N1", "W1N1:25,15:container", BUILDER, { replaceLead: 50 });
    const plan = {
      tick: 100,
      room: "W1N1",
      ops: [site],
      chains: [],
      expectedCpEt: 0,
      expectedMinedEt: 0,
      expectedSpawnLoad: 0,
      expectedCpuPerTick: 0
    } as OpPlan;

    const weak = makeCreep("weak", { work: 1, carry: 2, move: 2 }, { room: "W1N1", job: site.id, ttl: 1000 });
    assert.equal(pickSpawn(makeGraph("W1N1", [weak]), plan)?.op?.id, site.id);

    const expiring = makeCreep("expiring", BUILDER, { room: "W1N1", job: site.id, ttl: 50 });
    assert.equal(pickSpawn(makeGraph("W1N1", [expiring]), plan)?.op?.id, site.id);

    const full = makeCreep("full", BUILDER, { room: "W1N1", job: site.id, ttl: 1000 });
    assert.isNull(pickSpawn(makeGraph("W1N1", [full]), plan));
  });

  it("does not block hiring a successor when the incumbent is past replaceLead", () => {
    const site = makeBuildOp("W1N1", "W1N1:25,15:container", BUILDER, { replaceLead: 70 });
    const expiring = makeCreep("expiring", BUILDER, { room: "W1N1", job: site.id, ttl: 60 });
    const idle = makeCreep("idle", BUILDER, { room: "W2N1", x: 35, y: 25, ttl: 500 });
    const gNear = makeGraph("W1N1", [expiring]);
    const planNear = {
      tick: 100,
      room: "W1N1",
      ops: [site],
      chains: [],
      expectedCpEt: 0,
      expectedMinedEt: 0,
      expectedSpawnLoad: 0,
      expectedCpuPerTick: 0
    } as OpPlan;

    const matches = matchIdleCreeps([{ room: "W1N1", graph: gNear, plan: planNear }], [idle]);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].creep.name, "idle");
    assert.equal(matches[0].op.id, site.id);
  });
});
