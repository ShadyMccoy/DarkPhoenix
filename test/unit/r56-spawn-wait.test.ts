/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { pickSpawn } from "../../src/ops/planner";
import { NodeGraph, WorldNode } from "../../src/ops/types";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, CLAIM, MOVE, RESOURCE_ENERGY, STRUCTURE_STORAGE, WORK } = constants;

type Body = { work?: number; carry?: number; move?: number; claim?: number };

const op = (id: string, body: Body, extra: any = {}): any => ({
  id,
  kind: id.split(":")[0],
  body: { work: body.work ?? 0, carry: body.carry ?? 0, move: body.move ?? 0, ...(body.claim ? { claim: body.claim } : {}) },
  target: 1,
  priority: 100,
  replaceLead: 50,
  inputs: {},
  score: { gives: [] },
  ...extra
});

const creep = (job: string, body: Body, ttl = 1400): any => ({
  name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
  memory: { job },
  spawning: false,
  ticksToLive: ttl,
  room: { name: "W1N1" },
  store: { energy: 0, getUsedCapacity: () => 0 },
  getActiveBodyparts: (part: string) => (body as any)[part] || 0
});

const makeNode = (
  id: string,
  kind: WorldNode["kind"],
  room: string,
  x: number,
  y: number,
  extra: Partial<WorldNode> = {}
): WorldNode => ({
  id,
  kind,
  room,
  x,
  y,
  spots: 3,
  edges: {},
  bufferedEnergy: 0,
  ...extra
});

const MINER_5W: Body = { work: 5, move: 1 };
const UP_14W: Body = { work: 14, carry: 1, move: 1 };
const UP_4W: Body = { work: 4, carry: 1, move: 1 };
const FILL_8C: Body = { carry: 8, move: 8 };
const HAUL_16C: Body = { carry: 16, move: 16 };
const HAUL_8C: Body = { carry: 8, move: 8 };
const ROAD_HAUL_10C: Body = { carry: 10, move: 5 };
const RES_3C: Body = { move: 3, claim: 3 };

describe("R56-SPAWN-WAIT-GUARD: avoid full-cap deadlocks in pickSpawn", () => {
  let prevGame: any;

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    prevGame = g.Game;
    g.Game = { time: 25355, cpu: { getUsed: () => 0 }, rooms: {}, map: {} };
  });

  afterEach(() => {
    (global as any).Game = prevGame;
  });

  function makeScenario(opts: {
    rcl?: number;
    energy: number;
    capacity: number;
    storageEnergy?: number;
    ctrlLinkEnergy?: number;
    relayEnergy?: number;
    spawnHaulRate?: number;
    extraOps?: any[];
    creeps: any[];
    upOp?: any;
  }) {
    const {
      rcl = 5,
      energy,
      capacity,
      storageEnergy = 0,
      ctrlLinkEnergy = 400,
      relayEnergy = 700,
      spawnHaulRate = 25,
      extraOps = [],
      creeps
    } = opts;
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
      bufferedEnergy: storageEnergy,
      spawns: [{ pos: { x: 25, y: 25 } } as any],
      stores: [
        {
          structureType: STRUCTURE_STORAGE,
          pos: { x: 25, y: 23 },
          store: { [RESOURCE_ENERGY]: storageEnergy, getFreeCapacity: () => 1000000 - storageEnergy }
        } as any
      ]
    });
    const ctrl = makeNode("ctrl:000c", "controller", "W1N1", 24, 12, {
      owned: true,
      link: { pos: { x: 23, y: 14, roomName: "W1N1" }, store: { [RESOURCE_ENERGY]: ctrlLinkEnergy } } as any,
      controller: { ticksToDowngrade: 50000 } as any
    });
    const relay = makeNode("relay:53c1", "relay", "W1N1", 24, 47, {
      link: { pos: { x: 24, y: 47, roomName: "W1N1" }, store: { [RESOURCE_ENERGY]: relayEnergy } } as any,
      bufferedEnergy: relayEnergy
    });
    const s0 = makeNode("src:s0", "source", "W1N1", 10, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
    const s1 = makeNode("src:s1", "source", "W0N1", 10, 35, { controllerNodeId: "ctrl:r1", sourceCapEt: 10 });
    const rCtrl = makeNode("ctrl:r1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 4000 });

    const m0 = op("mine:src:s0", MINER_5W, { priority: 500, replaceLead: 103, inputs: { sourceNodeId: s0.id, sourceRate: 10 } });
    const h0 = op("roadHaul:src:s0->spawn:W1N1", ROAD_HAUL_10C, {
      priority: 400,
      replaceLead: 75,
      inputs: { supply: { at: s0.id }, toNodeId: spawn.id, dist: 15 },
      score: { gives: [{ good: "energy", at: spawn.id, rate: spawnHaulRate }] }
    });
    const fill = op("fill:spawn:W1N1", FILL_8C, {
      priority: 480,
      replaceLead: 59,
      inputs: { supply: { at: spawn.id } },
      score: { gives: [{ good: "energy", at: spawn.id, rate: 10 }] }
    });
    const wire = op("link:relay:53c1->ctrl:000c", { work: 0, carry: 0, move: 0 }, {
      priority: 440,
      inputs: { supply: { at: relay.id, rate: 30 }, toNodeId: ctrl.id, range: 24 },
      score: { gives: [{ good: "energy", at: ctrl.id, rate: 29.1 }] }
    });
    const up =
      opts.upOp ??
      op("upgrade:ctrl:000c", UP_14W, {
        target: 5,
        priority: 100,
        replaceLead: 198,
        inputs: { supply: { at: ctrl.id } },
        score: { gives: [{ good: "control", at: ctrl.id, rate: 45 }] }
      });

    const graph: NodeGraph = {
      tick: 25355,
      roomName: "W1N1",
      rooms: { W1N1: { rcl, creeps, energyAvailable: energy, energyCapacityAvailable: capacity } },
      relayNodes: [relay],
      raids: {},
      hostiles: {},
      towers: [],
      unseen: [],
      sourceNodes: [s0, s1],
      controllerNodes: [ctrl, rCtrl],
      nodes: {
        [spawn.id]: spawn,
        [ctrl.id]: ctrl,
        [relay.id]: relay,
        [s0.id]: s0,
        [s1.id]: s1,
        [rCtrl.id]: rCtrl
      },
      spawnNode: spawn,
      controllerNode: ctrl,
      damagedRoads: []
    } as unknown as NodeGraph;

    return { graph, ops: [m0, h0, fill, wire, ...extraOps, up], m0, h0, fill, up };
  }

  it("spawns vital-early primary miner immediately at <100% energy instead of stalling on capacity gate", () => {
    const { graph, ops, m0 } = makeScenario({
      energy: 1410,
      capacity: 1800,
      ctrlLinkEnergy: 750,
      relayEnergy: 750,
      creeps: [
        creep("mine:src:s0", MINER_5W, 135),
        creep("roadHaul:src:s0->spawn:W1N1", ROAD_HAUL_10C, 1400),
        creep("fill:spawn:W1N1", FILL_8C, 1400),
        creep("upgrade:ctrl:000c", UP_14W, 1300),
        creep("upgrade:ctrl:000c", UP_14W, 1350)
      ]
    });
    const pick = pickSpawn(graph, { ops, expectedMinedEt: 20 } as any);
    assert.isTrue(pick?.ready, `expected vital-early ready=true at 1410/1800, got ${JSON.stringify(pick)}`);
    assert.equal(pick?.op?.id, m0.id);
    assert.equal(pick?.rule, "vital-early");
  });

  it("does not stall upgrade under upUrgent for a producer that upUrgent itself defers", () => {
    const h1 = op("haul:src:s1->spawn:W1N1", HAUL_16C, {
      priority: 380,
      replaceLead: 145,
      inputs: { supply: { at: "src:s1" }, toNodeId: "spawn:W1N1", dist: 30 },
      score: { gives: [{ good: "energy", at: "spawn:W1N1", rate: 10 }] }
    });
    const { graph, ops, up } = makeScenario({
      energy: 1560,
      capacity: 1800,
      storageEnergy: 0,
      ctrlLinkEnergy: 744,
      relayEnergy: 726,
      spawnHaulRate: 10,
      extraOps: [h1],
      creeps: [
        creep("mine:src:s0", MINER_5W, 1400),
        creep("roadHaul:src:s0->spawn:W1N1", ROAD_HAUL_10C, 1400),
        creep("fill:spawn:W1N1", FILL_8C, 1400),
        creep(h1.id, HAUL_16C, 150),
        creep("upgrade:ctrl:000c", UP_14W, 1250),
        creep("upgrade:ctrl:000c", UP_14W, 1300)
      ]
    });
    const pick = pickSpawn(graph, { ops, expectedMinedEt: 20 } as any);
    assert.isTrue(pick?.ready, `expected upgrade ready=true at 1560/1800 under upUrgent, got ${JSON.stringify(pick)}`);
    assert.equal(pick?.op?.id, up.id);
  });

  it("still holds reserve energy for fill under upUrgent (since fill is never deferred)", () => {
    const { graph, ops } = makeScenario({
      energy: 1560,
      capacity: 1800,
      storageEnergy: 0,
      ctrlLinkEnergy: 744,
      relayEnergy: 726,
      creeps: [
        creep("mine:src:s0", MINER_5W, 1400),
        creep("roadHaul:src:s0->spawn:W1N1", ROAD_HAUL_10C, 1400),
        creep("fill:spawn:W1N1", FILL_8C, 120),
        creep("upgrade:ctrl:000c", UP_14W, 1250),
        creep("upgrade:ctrl:000c", UP_14W, 1300)
      ]
    });
    const pick = pickSpawn(graph, { ops, expectedMinedEt: 20 } as any);
    assert.isFalse(pick?.ready ?? true, "expected upgrade to hold reserve for imminent filler");
    assert.equal(pick?.savings, 800);
  });

  it("still holds reserve energy for unsuppressed haulers before buying a reserver", () => {
    const res = op("reserve:ctrl:r1", RES_3C, {
      priority: 380,
      replaceLead: 75,
      inputs: { controllerNodeId: "ctrl:r1" }
    });
    const h1 = op("haul:src:s1->spawn:W1N1", HAUL_8C, {
      priority: 390,
      replaceLead: 95,
      inputs: { supply: { at: "src:s1" }, toNodeId: "spawn:W1N1", dist: 20 },
      score: { gives: [{ good: "energy", at: "spawn:W1N1", rate: 10 }] }
    });
    const { graph, ops } = makeScenario({
      rcl: 6,
      energy: 2000,
      capacity: 2300,
      storageEnergy: 0,
      ctrlLinkEnergy: 200,
      relayEnergy: 0,
      extraOps: [res, h1],
      creeps: [
        creep("mine:src:s0", MINER_5W, 1400),
        creep("roadHaul:src:s0->spawn:W1N1", ROAD_HAUL_10C, 1400),
        creep(h1.id, HAUL_8C, 120),
        creep("fill:spawn:W1N1", FILL_8C, 1400),
        creep("upgrade:ctrl:000c", UP_14W, 1200),
        creep("upgrade:ctrl:000c", UP_14W, 1250),
        creep("upgrade:ctrl:000c", UP_14W, 1300),
        creep("upgrade:ctrl:000c", UP_14W, 1350),
        creep("upgrade:ctrl:000c", UP_14W, 1400)
      ]
    });
    const pick = pickSpawn(graph, { ops, expectedMinedEt: 20 } as any);
    assert.isFalse(pick?.ready ?? true, "expected reserver to hold reserve energy for imminent hauler");
  });

  it("does not preempt a higher-priority unblocked op waiting for energy with vital-early below capacity", () => {
    const resUrgent = op("reserve:ctrl:r1", RES_3C, {
      priority: 380,
      replaceLead: 75,
      inputs: { controllerNodeId: "ctrl:r1" }
    });
    const smallUp = op("upgrade:ctrl:000c", UP_4W, {
      target: 5,
      priority: 100,
      replaceLead: 198,
      inputs: { supply: { at: "ctrl:000c" } },
      score: { gives: [{ good: "control", at: "ctrl:000c", rate: 12 }] }
    });
    // resUrgent (6 parts = 18t) is NOT blocked by miner (ttl 135, lead 103 -> slack 32 > 18),
    // and is waiting for energy (1410 < 1950), while upgrade (6 parts = 18t) is also unblocked.
    // Force smallUp to be blocked by making it 14W (48t > 32) while resUrgent (18t <= 32) waits for 1950e.
    const { graph, ops } = makeScenario({
      rcl: 6,
      energy: 1410,
      capacity: 2300,
      ctrlLinkEnergy: 200,
      relayEnergy: 0,
      extraOps: [resUrgent],
      creeps: [
        creep("mine:src:s0", MINER_5W, 135),
        creep("roadHaul:src:s0->spawn:W1N1", ROAD_HAUL_10C, 1400),
        creep("fill:spawn:W1N1", FILL_8C, 1400),
        creep("upgrade:ctrl:000c", UP_14W, 1200)
      ]
    });
    void smallUp;
    const pick = pickSpawn(graph, { ops, expectedMinedEt: 20 } as any);
    assert.isFalse(pick?.ready ?? true, "expected vital-early to wait while unblocked urgent reserve waits for energy");
  });
});
