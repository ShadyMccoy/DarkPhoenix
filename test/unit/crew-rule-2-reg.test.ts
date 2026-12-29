import { assert } from "chai";
import { creepFit, matchIdleCreeps, pickSpawn } from "../../src/ops/planner";
import type { NodeGraph, Op, OpPlan } from "../../src/ops/types";

type Shape = {
  work?: number;
  carry?: number;
  move?: number;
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
    fatigue: 0,
    pos: { roomName: opts.room ?? "W1N1", x: opts.x ?? 25, y: opts.y ?? 25 },
    room: { name: opts.room ?? "W1N1" },
    memory: { job: opts.job, opRoom: opts.opRoom ?? opts.room ?? "W1N1" },
    store: {
      energy,
      getUsedCapacity: () => energy,
      getFreeCapacity: () => Math.max(0, (shape.carry ?? 0) * 50 - energy)
    },
    getActiveBodyparts: (type: string) => (shape as Record<string, number>)[type] ?? 0
  };
}

function makeGraph(
  room: string,
  creeps: any[],
  extraNodes: Record<string, any> = {},
  energyAvailable = 1300
): NodeGraph {
  const spawnNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: 1000
  };
  const controllerNode = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 10,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    owned: true,
    controller: { level: 6, ticksToDowngrade: 20000 }
  };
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
        rcl: 6,
        rclProgress: 0,
        rclProgressTotal: 10000,
        energyAvailable,
        energyCapacityAvailable: 2300,
        creeps
      }
    },
    nodes: {
      [spawnNode.id]: spawnNode,
      [controllerNode.id]: controllerNode,
      ...extraNodes
    },
    spawnNode,
    controllerNode,
    controllerNodes: [],
    sourceNodes: [],
    relayNodes: [],
    mineralNode: null,
    terminalNode: null,
    labNode: null,
    openSites: [],
    sitesById: {},
    built: { extension: 40 },
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  } as unknown as NodeGraph;
}

function makePlan(room: string, ops: Op[]): OpPlan {
  return {
    tick: 100,
    room,
    ops,
    chains: [],
    expectedCpEt: 0,
    expectedMinedEt: 0,
    expectedSpawnLoad: 0,
    expectedCpuPerTick: 0
  } as OpPlan;
}

function makeHaulOp(room: string, fromId: string, toId: string, body: Shape = { carry: 6, move: 6 }): Op {
  const carry = body.carry ?? 0;
  const move = body.move ?? 0;
  return {
    id: `haul:${fromId}->${toId}`,
    kind: "haul",
    room,
    body: { work: 0, carry, move },
    target: 1,
    priority: 150,
    replaceLead: 50,
    inputs: {
      crew: {
        good: "crew",
        at: fromId,
        rate: 1,
        body: { work: 0, carry, move },
        walk: 10,
        arrivalTtl: 1400,
        deliveryTicks: 100,
        spawnNodeId: `spawn:${room}`
      },
      supply: { good: "energy", at: fromId, rate: 10 },
      toNodeId: toId,
      dist: 20
    },
    score: { gives: [{ good: "energy", at: toId, rate: 10 }], energyEt: 1, spawnPartsEt: 0.01, cpuPerBody: 0.2 }
  } as unknown as Op;
}

function makeDigOp(room: string, mineralId: string, body: Shape = { work: 14, carry: 10, move: 8 }): Op {
  return {
    id: `dig:${mineralId}`,
    kind: "dig",
    room,
    body: { work: body.work ?? 0, carry: body.carry ?? 0, move: body.move ?? 0 },
    target: 1,
    priority: 100,
    replaceLead: 0,
    inputs: {
      crew: {
        good: "crew",
        at: mineralId,
        rate: 1,
        body: { work: body.work ?? 0, carry: body.carry ?? 0, move: body.move ?? 0 },
        walk: 30,
        arrivalTtl: 1400,
        deliveryTicks: 100,
        spawnNodeId: `spawn:${room}`
      },
      mineralNodeId: mineralId,
      dist: 30
    },
    score: { gives: [{ good: "mineral", at: room, rate: 1 }], energyEt: 0.5, spawnPartsEt: 0.01, cpuPerBody: 0.2 }
  } as unknown as Op;
}

describe("CREW-RULE-2 regression guards", () => {
  it("does not treat WORK+CARRY builders as haul or roadHaul candidates", () => {
    const haul = makeHaulOp("W1N1", "spawn:W1N1", "ctrl:W1N1");
    const roadHaul = { ...haul, kind: "roadHaul", id: "roadHaul:spawn:W1N1->ctrl:W1N1" } as Op;
    const builder = makeCreep("b1", { work: 10, carry: 10, move: 20 });
    const hauler = makeCreep("h1", { carry: 6, move: 6 });

    assert.equal(creepFit(builder, haul), 0);
    assert.equal(creepFit(builder, roadHaul), 0);
    assert.equal(creepFit(hauler, haul), 1);
    assert.equal(creepFit(hauler, roadHaul), 1);
  });

  it("does not match an idle hauler to a source haul that has no miner and no buffered energy", () => {
    const srcNode = {
      id: "src:remote",
      kind: "source",
      room: "W1N2",
      x: 36,
      y: 34,
      spots: 3,
      edges: {},
      bufferedEnergy: 0
    };
    const haul = makeHaulOp("W1N1", "src:remote", "ctrl:W1N1");
    const hauler = makeCreep("haul_294", { carry: 6, move: 6 }, { room: "W1N1", job: "haul:gone" });
    const graph = makeGraph("W1N1", [hauler], { [srcNode.id]: srcNode });
    const plan = makePlan("W1N1", [haul]);

    assert.deepEqual(matchIdleCreeps([{ room: "W1N1", graph, plan }], [hauler]), []);
  });

  it("does not assign a tiny-fit upgrader to a singleton dig op or double-spawn a live digger", () => {
    const minNode = {
      id: "min:Z",
      kind: "mineral",
      room: "W1N1",
      x: 45,
      y: 6,
      spots: 2,
      edges: {},
      bufferedEnergy: 0,
      mineral: { mineralType: "Z", mineralAmount: 35000 }
    };
    const dig = makeDigOp("W1N1", "min:Z", { work: 14, carry: 10, move: 8 });
    const upgrader = makeCreep(
      "upgrade_847",
      { work: 11, carry: 1, move: 1 },
      { room: "W1N1", x: 26, y: 10, ttl: 231, job: "upgrade:gone" }
    );
    const graph = makeGraph("W1N1", [upgrader], { [minNode.id]: minNode });
    const plan = makePlan("W1N1", [dig]);

    assert.deepEqual(matchIdleCreeps([{ room: "W1N1", graph, plan }], [upgrader]), []);

    // A live digger whose body differs by one part after re-sizing must not trigger a second digger on one extractor.
    const resizedDigger = makeCreep(
      "dig_live",
      { work: 14, carry: 10, move: 8 },
      { room: "W1N1", x: 45, y: 7, ttl: 900, job: dig.id }
    );
    const largerDig = makeDigOp("W1N1", "min:Z", { work: 11, carry: 11, move: 11 });
    const g2 = makeGraph("W1N1", [resizedDigger], { [minNode.id]: minNode });
    assert.isNull(pickSpawn(g2, makePlan("W1N1", [largerDig])));
  });

  it("prefers a same-room open job over a cross-room export of higher nominal worth", () => {
    const body = { work: 2, carry: 5, move: 4 };
    const idle = makeCreep("b_idle", body, { room: "W1N1", x: 48, y: 25, ttl: 1000, job: "build:W1N1:done", opRoom: "W1N1" });
    const localOp = {
      id: "build:W1N1:local",
      kind: "build",
      room: "W1N1",
      body,
      target: 1,
      priority: 200,
      replaceLead: 50,
      inputs: {
        crew: { good: "crew", at: "local", rate: 1, body, walk: 10, arrivalTtl: 1400, deliveryTicks: 100, spawnNodeId: "spawn:W1N1" },
        supply: { good: "energy", at: "spawn:W1N1", rate: 10 },
        dist: 10,
        site: { id: "local", room: "W1N1", structureType: "container", x: 10, y: 25, forNodeId: "spawn:W1N1", cost: 5000, gainEt: 1, why: "t" }
      },
      score: { gives: [{ good: "progress", at: "local", rate: 10 }], energyEt: 0.5, spawnPartsEt: 0.01, cpuPerBody: 0.2 }
    } as unknown as Op;
    const remoteOp = {
      ...localOp,
      id: "build:W0N1:remote",
      room: "W0N1",
      inputs: {
        ...(localOp as any).inputs,
        crew: { ...(localOp as any).inputs.crew, body: { work: 4, carry: 6, move: 10 }, arrivalTtl: 1200, spawnNodeId: "spawn:W0N1" },
        site: { id: "remote", room: "W0N1", structureType: "tower", x: 2, y: 25, forNodeId: "spawn:W0N1", cost: 5000, gainEt: 1, why: "t" }
      },
      body: { work: 4, carry: 6, move: 10 }
    } as unknown as Op;

    const gLocal = makeGraph("W1N1", [idle]);
    const gRemote = makeGraph("W0N1", []);
    const matches = matchIdleCreeps(
      [
        { room: "W1N1", graph: gLocal, plan: makePlan("W1N1", [localOp]) },
        { room: "W0N1", graph: gRemote, plan: makePlan("W0N1", [remoteOp]) }
      ],
      [idle]
    );
    assert.equal(matches.length, 1);
    assert.equal(matches[0].room, "W1N1");
    assert.equal(matches[0].op.id, localOp.id);
  });

  it("does not export a builder cross-room to mine or upgrade ops", () => {
    const builder = makeCreep(
      "b_exp",
      { work: 10, carry: 10, move: 20 },
      { room: "W4N1", x: 25, y: 25, ttl: 1200, job: "build:W4N1:done", opRoom: "W4N1" }
    );
    const srcNode = { id: "src:da", kind: "source", room: "W1N2", x: 25, y: 25, spots: 3, edges: {}, bufferedEnergy: 0 };
    const mineOp = {
      id: "mine:src:da",
      kind: "mine",
      room: "W1N2",
      body: { work: 5, carry: 0, move: 1 },
      target: 1,
      priority: 200,
      replaceLead: 50,
      inputs: {
        crew: {
          good: "crew",
          at: "src:da",
          rate: 1,
          body: { work: 5, carry: 0, move: 1 },
          walk: 10,
          arrivalTtl: 1400,
          deliveryTicks: 100,
          spawnNodeId: "spawn:W1N2"
        },
        sourceNodeId: "src:da",
        sourceRate: 10
      },
      score: { gives: [{ good: "energy", at: "src:da", rate: 10 }], energyEt: 1, spawnPartsEt: 0.01, cpuPerBody: 0.2 }
    } as unknown as Op;
    const upOp = {
      id: "upgrade:ctrl:W1N2",
      kind: "upgrade",
      room: "W1N2",
      body: { work: 15, carry: 1, move: 8 },
      target: 1,
      priority: 150,
      replaceLead: 50,
      inputs: {
        crew: {
          good: "crew",
          at: "ctrl:W1N2",
          rate: 1,
          body: { work: 15, carry: 1, move: 8 },
          walk: 10,
          arrivalTtl: 1400,
          deliveryTicks: 100,
          spawnNodeId: "spawn:W1N2"
        },
        supply: { good: "energy", at: "ctrl:W1N2", rate: 15 },
        controllerNodeId: "ctrl:W1N2"
      },
      score: { gives: [{ good: "control", at: "ctrl:W1N2", rate: 15 }], energyEt: 1, spawnPartsEt: 0.01, cpuPerBody: 0.2 }
    } as unknown as Op;

    const gHome = makeGraph("W4N1", [builder]);
    const gOther = makeGraph("W1N2", [], { [srcNode.id]: srcNode });
    assert.deepEqual(
      matchIdleCreeps(
        [
          { room: "W4N1", graph: gHome, plan: makePlan("W4N1", []) },
          { room: "W1N2", graph: gOther, plan: makePlan("W1N2", [mineOp, upOp]) }
        ],
        [builder]
      ),
      []
    );
  });
});
