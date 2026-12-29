/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { pickSpawn } from "../../src/ops/planner";

type Body = { work: number; carry: number; move: number; claim?: number };

const op = (id: string, body: Body, priority: number, inputs: object = {}, extra: object = {}): any => ({
  id,
  kind: id.split(":")[0],
  body,
  target: 1,
  priority,
  replaceLead: 0,
  inputs,
  score: { gives: [] },
  ...extra
});

const creep = (job: string, body: Body, ttl = 1400): any => ({
  memory: { job },
  spawning: false,
  ticksToLive: ttl,
  room: { name: "W0N0" },
  store: { energy: 0, getUsedCapacity: () => 0 },
  getActiveBodyparts: (part: string) => (body as any)[part] || 0
});

const MINER_5W: Body = { work: 5, carry: 0, move: 1 };
const HAUL_6C: Body = { work: 0, carry: 6, move: 6 };
const FILL_4C: Body = { work: 0, carry: 4, move: 4 };
const UP_12W: Body = { work: 12, carry: 1, move: 2 };
const RES_2C: Body = { work: 0, carry: 0, move: 2, claim: 2 };

const m0 = op("mine:src:h0", MINER_5W, 500, { sourceNodeId: "src:h0", sourceRate: 10 });
const h0 = op(
  "haul:src:h0->spawn:W0N0",
  HAUL_6C,
  400,
  { supply: { at: "src:h0" }, toNodeId: "spawn:W0N0", dist: 15 },
  { score: { gives: [{ good: "energy", at: "spawn:W0N0", rate: 10 }] } }
);
const fill = op("fill:spawn:W0N0", FILL_4C, 390, { supply: { at: "spawn:W0N0" }, toNodeId: "spawn:W0N0" });
const m1 = op("mine:src:r1", MINER_5W, 490, { sourceNodeId: "src:r1", sourceRate: 10 });
const h1 = op(
  "haul:src:r1->spawn:W0N0",
  HAUL_6C,
  390,
  { supply: { at: "src:r1" }, toNodeId: "spawn:W0N0", dist: 25 },
  { score: { gives: [{ good: "energy", at: "spawn:W0N0", rate: 10 }] } }
);
const m2 = op("mine:src:r2", MINER_5W, 480, { sourceNodeId: "src:r2", sourceRate: 10 });
const h2 = op(
  "haul:src:r2->spawn:W0N0",
  HAUL_6C,
  380,
  { supply: { at: "src:r2" }, toNodeId: "spawn:W0N0", dist: 30 },
  { score: { gives: [{ good: "energy", at: "spawn:W0N0", rate: 10 }] } }
);
const up = op("upgrade:ctrl:home", UP_12W, 100, { supply: { at: "ctrl:home" } }, {
  target: 1,
  score: { gives: [{ good: "control", at: "ctrl:home", rate: 12 }] }
});

const reserveOp = (ctrlId: string, target: number, priority = 380, extra: object = {}) =>
  op(
    `reserve:${ctrlId}`,
    RES_2C,
    priority,
    { controllerNodeId: ctrlId, crew: { walk: 40, body: RES_2C, rate: target, spawnNodeId: "spawn:W0N0" } },
    { target, replaceLead: 55, ...extra }
  );

function ask(ops: any[], creeps: any[], reservedUntil: Record<string, number>, tick = 10000) {
  const nodes: Record<string, any> = {
    "src:h0": { id: "src:h0", kind: "source", room: "W0N0", controllerNodeId: "ctrl:home" },
    "src:r1": { id: "src:r1", kind: "source", room: "W1N0", controllerNodeId: "ctrl:r1" },
    "src:r2": { id: "src:r2", kind: "source", room: "W2N0", controllerNodeId: "ctrl:r2" },
    "ctrl:home": { id: "ctrl:home", kind: "controller", room: "W0N0", owned: true, bufferedEnergy: 2000 },
    "ctrl:r1": {
      id: "ctrl:r1",
      kind: "controller",
      room: "W1N0",
      owned: false,
      reservedUntil: reservedUntil["ctrl:r1"] ?? 0
    },
    "ctrl:r2": {
      id: "ctrl:r2",
      kind: "controller",
      room: "W2N0",
      owned: false,
      reservedUntil: reservedUntil["ctrl:r2"] ?? 0
    },
    "spawn:W0N0": { id: "spawn:W0N0", bufferedEnergy: 1000 }
  };
  const graph: any = {
    tick,
    roomName: "W0N0",
    rooms: { W0N0: { creeps, energyAvailable: 1800, energyCapacityAvailable: 1800 } },
    relayNodes: [],
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    nodes,
    spawnNode: nodes["spawn:W0N0"],
    controllerNode: nodes["ctrl:home"],
    damagedRoads: []
  };
  return pickSpawn(graph, { ops } as any);
}

const baseCreeps = () => [
  creep(m0.id, MINER_5W),
  creep(h0.id, HAUL_6C),
  creep(fill.id, FILL_4C),
  creep(m1.id, MINER_5W),
  creep(h1.id, HAUL_6C),
  creep(m2.id, MINER_5W),
  creep(h2.id, HAUL_6C),
  creep(up.id, UP_12W)
];

describe("RES-SORT-URGENT400: urgent reserve (<400t) wins spawn priority ties", () => {
  it("mustHave: urgent reserve (<400t) beats healthy un-cushioned reserve listed earlier", () => {
    const resHealthy = reserveOp("ctrl:r1", 1, 380);
    const resUrgent = reserveOp("ctrl:r2", 1, 370);
    const pick = ask([m0, h0, fill, m1, h1, m2, h2, up, resHealthy, resUrgent], baseCreeps(), {
      "ctrl:r1": 10900,
      "ctrl:r2": 10150
    });
    assert.equal(pick?.rule, "one-of-each-sink");
    assert.equal(pick?.op?.id, resUrgent.id);
  });

  it("mustHave: most urgent reserve wins when both are under 400t", () => {
    const resUrgentLate = reserveOp("ctrl:r1", 1, 380);
    const resUrgentSoon = reserveOp("ctrl:r2", 1, 380);
    const pick = ask([m0, h0, fill, m1, h1, m2, h2, up, resUrgentLate, resUrgentSoon], baseCreeps(), {
      "ctrl:r1": 10300,
      "ctrl:r2": 10050
    });
    assert.equal(pick?.rule, "one-of-each-sink");
    assert.equal(pick?.op?.id, resUrgentSoon.id);
  });

  it("mustHave: preserves existing order when both reserves are >= 400t", () => {
    const resFirst = reserveOp("ctrl:r1", 1, 380);
    const resSecond = reserveOp("ctrl:r2", 1, 380);
    const pick = ask([m0, h0, fill, m1, h1, m2, h2, up, resFirst, resSecond], baseCreeps(), {
      "ctrl:r1": 10900,
      "ctrl:r2": 10400
    });
    assert.equal(pick?.rule, "one-of-each-sink");
    assert.equal(pick?.op?.id, resFirst.id);
  });

  it("mustHave: treats 399t as urgent against 400t", () => {
    const res400 = reserveOp("ctrl:r1", 1, 380);
    const res399 = reserveOp("ctrl:r2", 1, 380);
    const pick = ask([m0, h0, fill, m1, h1, m2, h2, up, res400, res399], baseCreeps(), {
      "ctrl:r1": 10400,
      "ctrl:r2": 10399
    });
    assert.equal(pick?.rule, "one-of-each-sink");
    assert.equal(pick?.op?.id, res399.id);
  });

  it("expand: urgent reserve (<400t) beats healthy un-cushioned reserve in tier 50", () => {
    const resHealthy = reserveOp("ctrl:r1", 2, 380);
    const resUrgent = reserveOp("ctrl:r2", 2, 370);
    const creeps = [
      ...baseCreeps(),
      creep(resHealthy.id, RES_2C, 1000),
      creep(resUrgent.id, RES_2C, 1000)
    ];
    const pick = ask([m0, h0, fill, m1, h1, m2, h2, up, resHealthy, resUrgent], creeps, {
      "ctrl:r1": 10900,
      "ctrl:r2": 10150
    });
    assert.equal(pick?.rule, "expand");
    assert.equal(pick?.op?.id, resUrgent.id);
  });

  it("expand: expired reserve (0t) beats healthy un-cushioned reserve in tier 50", () => {
    const resHealthy = reserveOp("ctrl:r1", 2, 380);
    const resExpired = reserveOp("ctrl:r2", 2, 380);
    const creeps = [
      ...baseCreeps(),
      creep(resHealthy.id, RES_2C, 1000),
      creep(resExpired.id, RES_2C, 1000)
    ];
    const pick = ask([m0, h0, fill, m1, h1, m2, h2, up, resHealthy, resExpired], creeps, {
      "ctrl:r1": 11200,
      "ctrl:r2": 0
    });
    assert.equal(pick?.rule, "expand");
    assert.equal(pick?.op?.id, resExpired.id);
  });

  it("expand: preserves existing order in tier 50 when both reserves are >= 400t", () => {
    const resFirst = reserveOp("ctrl:r1", 2, 380);
    const resSecond = reserveOp("ctrl:r2", 2, 380);
    const creeps = [
      ...baseCreeps(),
      creep(resFirst.id, RES_2C, 1000),
      creep(resSecond.id, RES_2C, 1000)
    ];
    const pick = ask([m0, h0, fill, m1, h1, m2, h2, up, resFirst, resSecond], creeps, {
      "ctrl:r1": 10900,
      "ctrl:r2": 10400
    });
    assert.equal(pick?.rule, "expand");
    assert.equal(pick?.op?.id, resFirst.id);
  });
});
