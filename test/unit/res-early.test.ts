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
  room: { name: "W1N1" },
  store: { energy: 0, getUsedCapacity: () => 0 },
  getActiveBodyparts: (part: string) => (body as any)[part] || 0
});

const MINER_5W: Body = { work: 5, carry: 0, move: 1 };
const HAUL_6C: Body = { work: 0, carry: 6, move: 6 };
const FILL_4C: Body = { work: 0, carry: 4, move: 4 };
const UP_12W: Body = { work: 12, carry: 1, move: 2 };
const BUILD_5W: Body = { work: 5, carry: 5, move: 10 };
const RES_2C: Body = { work: 0, carry: 0, move: 2, claim: 2 };
const RES_1C: Body = { work: 0, carry: 0, move: 1, claim: 1 };

const m0 = op("mine:src:h0", MINER_5W, 500, { sourceNodeId: "src:h0", sourceRate: 10 });
const h0 = op(
  "haul:src:h0->spawn:W1N1",
  HAUL_6C,
  400,
  { supply: { at: "src:h0" }, toNodeId: "spawn:W1N1", dist: 15 },
  { score: { gives: [{ good: "energy", at: "spawn:W1N1", rate: 10 }] } }
);
const fill = op("fill:spawn:W1N1", FILL_4C, 390, { supply: { at: "spawn:W1N1" }, toNodeId: "spawn:W1N1" });
const m1 = op("mine:src:r1", MINER_5W, 490, { sourceNodeId: "src:r1", sourceRate: 10 });
const h1 = op(
  "haul:src:r1->spawn:W1N1",
  HAUL_6C,
  390,
  { supply: { at: "src:r1" }, toNodeId: "spawn:W1N1", dist: 25 },
  { score: { gives: [{ good: "energy", at: "spawn:W1N1", rate: 10 }] } }
);
const m2 = op("mine:src:r2", MINER_5W, 480, { sourceNodeId: "src:r2", sourceRate: 10 });
const h2 = op(
  "haul:src:r2->spawn:W1N1",
  HAUL_6C,
  380,
  { supply: { at: "src:r2" }, toNodeId: "spawn:W1N1", dist: 30 },
  { score: { gives: [{ good: "energy", at: "spawn:W1N1", rate: 10 }] } }
);
const up = op("upgrade:ctrl:home", UP_12W, 100, { supply: { at: "ctrl:home" } }, {
  target: 2,
  score: { gives: [{ good: "control", at: "ctrl:home", rate: 24 }] }
});
const bld = op("build:W1N1:25,23:storage", BUILD_5W, 220, {
  supply: { at: "spawn:W1N1" },
  site: { structureType: "storage" }
}, {
  score: { gives: [{ good: "progress", at: "site", rate: 25 }] }
});

const reserveOp = (ctrlId: string, target: number, body: Body = RES_2C, walk = 40, extra: object = {}) =>
  op(
    `reserve:${ctrlId}`,
    body,
    380,
    { controllerNodeId: ctrlId, crew: { walk, body, rate: target, spawnNodeId: "spawn:W1N1" } },
    { target, replaceLead: walk + 15, ...extra }
  );

function ask(
  ops: any[],
  creeps: any[],
  opts: {
    energy?: number;
    capacity?: number;
    tick?: number;
    reservedUntil?: Record<string, number>;
    bufferedEnergy?: number;
    ctrlBuffered?: number;
    spots?: number;
    rcl?: number;
  } = {}
) {
  const {
    energy = 1800,
    capacity = 1800,
    tick = 10000,
    reservedUntil = {},
    bufferedEnergy = 1000,
    ctrlBuffered = 2000,
    spots,
    rcl
  } = opts;
  const nodes: Record<string, any> = {
    "src:h0": { id: "src:h0", kind: "source", room: "W1N1", controllerNodeId: "ctrl:home" },
    "src:r1": { id: "src:r1", kind: "source", room: "W0N1", controllerNodeId: "ctrl:r1" },
    "src:r2": { id: "src:r2", kind: "source", room: "W2N1", controllerNodeId: "ctrl:r2" },
    "ctrl:home": { id: "ctrl:home", kind: "controller", room: "W1N1", owned: true, bufferedEnergy: ctrlBuffered },
    "ctrl:r1": {
      id: "ctrl:r1",
      kind: "controller",
      room: "W0N1",
      owned: false,
      spots,
      reservedUntil: reservedUntil["ctrl:r1"] ?? 0
    },
    "ctrl:r2": {
      id: "ctrl:r2",
      kind: "controller",
      room: "W2N1",
      owned: false,
      reservedUntil: reservedUntil["ctrl:r2"] ?? 0
    },
    "spawn:W1N1": { id: "spawn:W1N1", bufferedEnergy }
  };
  const graph: any = {
    tick,
    roomName: "W1N1",
    rooms: { W1N1: { rcl, creeps, energyAvailable: energy, energyCapacityAvailable: capacity } },
    relayNodes: [],
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    nodes,
    spawnNode: nodes["spawn:W1N1"],
    controllerNode: nodes["ctrl:home"],
    damagedRoads: []
  };
  return pickSpawn(graph, { ops } as any);
}

const fullBaseCreeps = () => [
  creep(m0.id, MINER_5W),
  creep(h0.id, HAUL_6C),
  creep(fill.id, FILL_4C),
  creep(m1.id, MINER_5W),
  creep(h1.id, HAUL_6C),
  creep(up.id, UP_12W),
  creep(up.id, UP_12W)
];

describe("RES-EARLY: remote reservation as a spawn-time battery", () => {
  it("Lever 1: spawns an opportunistic 2C2M reserver in an idle valley when remTicks + netGain <= 5000", () => {
    const res1 = reserveOp("ctrl:r1", 0, RES_2C, 40);
    const pick = ask([m0, h0, fill, m1, h1, up, res1], fullBaseCreeps(), {
      tick: 10000,
      reservedUntil: { "ctrl:r1": 13800 }
    });
    assert.equal(pick?.op?.id, res1.id);
    assert.isTrue(pick?.ready);
    assert.equal(pick?.rule, "reserve-early");
  });

  it("Lever 1: picks the lowest-remTicks eligible remote controller first", () => {
    const res1 = reserveOp("ctrl:r1", 0, RES_2C, 40);
    const res2 = reserveOp("ctrl:r2", 0, RES_2C, 40);
    const creeps = [...fullBaseCreeps(), creep(m2.id, MINER_5W), creep(h2.id, HAUL_6C)];
    const pick = ask([m0, h0, fill, m1, h1, m2, h2, up, res1, res2], creeps, {
      tick: 10000,
      reservedUntil: { "ctrl:r1": 14100, "ctrl:r2": 13650 }
    });
    assert.equal(pick?.op?.id, res2.id);
    assert.equal(pick?.rule, "reserve-early");
  });

  it("Guard: never spawns early past the 5,000t cap (remTicks + netGain > 5000)", () => {
    const res1 = reserveOp("ctrl:r1", 0, RES_2C, 40);
    const pick = ask([m0, h0, fill, m1, h1, up, res1], fullBaseCreeps(), {
      tick: 10000,
      reservedUntil: { "ctrl:r1": 14600 }
    });
    assert.isNull(pick?.op ?? null);
  });

  it("Lever 1: an idle spawn also sends a lone 1C1M reserver, which holds the bank", () => {
    const res1 = reserveOp("ctrl:r1", 0, RES_1C, 40);
    const pick = ask([m0, h0, fill, m1, h1, up, res1], fullBaseCreeps(), {
      tick: 10000,
      reservedUntil: { "ctrl:r1": 13800 }
    });
    assert.equal(pick?.op?.id, res1.id);
    assert.equal(pick?.rule, "reserve-early");
  });

  it("Guard: never spawns early for an unmined (idleReservation) or retiring remote", () => {
    const res1 = reserveOp("ctrl:r1", 0, RES_2C, 40);
    const noRemoteMiner = [
      creep(m0.id, MINER_5W),
      creep(h0.id, HAUL_6C),
      creep(fill.id, FILL_4C),
      creep(h1.id, HAUL_6C),
      creep(up.id, UP_12W),
      creep(up.id, UP_12W)
    ];
    const pickIdle = ask([m0, h0, fill, { ...m1, target: 0 }, h1, up, res1], noRemoteMiner, {
      tick: 10000,
      reservedUntil: { "ctrl:r1": 13800 }
    });
    assert.isNull(pickIdle?.op ?? null);

    const retiringRes = reserveOp("ctrl:r1", 0, RES_2C, 40, { retiring: true });
    const pickRetiring = ask([m0, h0, fill, m1, h1, up, retiringRes], fullBaseCreeps(), {
      tick: 10000,
      reservedUntil: { "ctrl:r1": 13800 }
    });
    assert.isNull(pickRetiring?.op ?? null);
  });

  it("Guard: only fires in energy-full idle valleys and yields to vital-early", () => {
    const res1 = reserveOp("ctrl:r1", 0, RES_2C, 40);
    const notFull = ask([m0, h0, fill, m1, h1, up, res1], fullBaseCreeps(), {
      tick: 10000,
      energy: 1500,
      capacity: 1800,
      reservedUntil: { "ctrl:r1": 13800 }
    });
    assert.isNull(notFull?.op ?? null);

    const vitalExpiring = [
      creep(m0.id, MINER_5W),
      creep(h0.id, HAUL_6C),
      creep(fill.id, FILL_4C, 8),
      creep(m1.id, MINER_5W),
      creep(h1.id, HAUL_6C),
      creep(up.id, UP_12W),
      creep(up.id, UP_12W)
    ];
    const pickVital = ask([m0, h0, fill, m1, h1, up, res1], vitalExpiring, {
      tick: 10000,
      energy: 1800,
      capacity: 1800,
      reservedUntil: { "ctrl:r1": 13800 }
    });
    assert.equal(pickVital?.op?.id, fill.id);
    assert.equal(pickVital?.rule, "vital-early");
  });

  it("Lever 2: defers cushioned reserve (remTicks > 1500) behind build/upgrade sinks", () => {
    const res1 = reserveOp("ctrl:r1", 1, RES_2C, 40);
    const creeps = [
      creep(m0.id, MINER_5W),
      creep(h0.id, HAUL_6C),
      creep(fill.id, FILL_4C),
      creep(m1.id, MINER_5W),
      creep(h1.id, HAUL_6C)
    ];
    const pick = ask([m0, h0, fill, m1, h1, bld, up, res1], creeps, {
      tick: 10000,
      reservedUntil: { "ctrl:r1": 12500 }
    });
    assert.equal(pick?.op?.id, bld.id, `expected build ahead of cushioned reserve, got ${pick?.op?.id} (${pick?.rule})`);
  });

  it("Lever 2: cushioned reserve does not steal energy in expand while upgrade waits for energy", () => {
    const res1 = reserveOp("ctrl:r1", 1, RES_2C, 40);
    const creeps = [
      creep(m0.id, MINER_5W),
      creep(h0.id, HAUL_6C),
      creep(fill.id, FILL_4C),
      creep(m1.id, MINER_5W),
      creep(h1.id, HAUL_6C),
      creep(up.id, UP_12W)
    ];
    const pick = ask([m0, h0, fill, m1, h1, up, res1], creeps, {
      tick: 10000,
      energy: 1350,
      capacity: 1800,
      reservedUntil: { "ctrl:r1": 12500 }
    });
    assert.notEqual(pick?.op?.id, res1.id, "cushioned reserve stole energy from waiting upgrader");
  });

  it("Guard: un-cushioned reserve (remTicks <= 1500) stays urgent ahead of sink ops", () => {
    const res1 = reserveOp("ctrl:r1", 1, RES_2C, 40);
    const creeps = [
      creep(m0.id, MINER_5W),
      creep(h0.id, HAUL_6C),
      creep(fill.id, FILL_4C),
      creep(m1.id, MINER_5W),
      creep(h1.id, HAUL_6C)
    ];
    const pick = ask([m0, h0, fill, m1, h1, bld, up, res1], creeps, {
      tick: 10000,
      reservedUntil: { "ctrl:r1": 11200 }
    });
    assert.equal(pick?.op?.id, res1.id);
    assert.equal(pick?.rule, "one-of-each-sink");
  });

  it("3C3M and 6C6M interact cleanly with reserve-early cap guard and never burst over-spawn", () => {
    const res3 = reserveOp("ctrl:r1", 0, { work: 0, carry: 0, move: 3, claim: 3 }, 40);
    const res6 = reserveOp("ctrl:r1", 0, { work: 0, carry: 0, move: 6, claim: 6 }, 40);

    const pick3Ok = ask([m0, h0, fill, m1, h1, up, res3], fullBaseCreeps(), {
      tick: 10000,
      energy: 5600,
      capacity: 5600,
      reservedUntil: { "ctrl:r1": 13800 }
    });
    assert.equal(pick3Ok?.op?.id, res3.id);
    assert.equal(pick3Ok?.rule, "reserve-early");

    const pick3Cap = ask([m0, h0, fill, m1, h1, up, res3], fullBaseCreeps(), {
      tick: 10000,
      energy: 5600,
      capacity: 5600,
      reservedUntil: { "ctrl:r1": 13950 }
    });
    assert.isNull(pick3Cap?.op ?? null);

    const pick6Ok = ask([m0, h0, fill, m1, h1, up, res6], fullBaseCreeps(), {
      tick: 10000,
      energy: 12900,
      capacity: 12900,
      reservedUntil: { "ctrl:r1": 12100 }
    });
    assert.equal(pick6Ok?.op?.id, res6.id);
    assert.equal(pick6Ok?.rule, "reserve-early");

    const pick6Cap = ask([m0, h0, fill, m1, h1, up, res6], fullBaseCreeps(), {
      tick: 10000,
      energy: 12900,
      capacity: 12900,
      reservedUntil: { "ctrl:r1": 12300 }
    });
    assert.isNull(pick6Cap?.op ?? null);

    const pick6Dup = ask(
      [m0, h0, fill, m1, h1, up, res6],
      [...fullBaseCreeps(), creep(res6.id, { work: 0, carry: 0, move: 6, claim: 6 }, 500)],
      {
        tick: 10000,
        energy: 12900,
        capacity: 12900,
        reservedUntil: { "ctrl:r1": 12100 }
      }
    );
    assert.isNull(pick6Dup?.op ?? null);
  });

  describe("a second reserver from an idle spawn", () => {
    const early = (body: Body, have: number, spots: number, remTicks: number) =>
      ask(
        [m0, h0, fill, m1, h1, up, reserveOp("ctrl:r1", 0, body, 40)],
        [...fullBaseCreeps(), ...Array.from({ length: have }, () => creep("reserve:ctrl:r1", body, 500))],
        { reservedUntil: { "ctrl:r1": 10000 + remTicks }, spots }
      )?.op?.id;

    it("joins a lone 1C1M where a seat is free, and refuses to stack 2C2M", () => {
      assert.equal(early(RES_1C, 1, 2, 2000), "reserve:ctrl:r1");
      assert.isUndefined(early(RES_2C, 1, 2, 2000));
    });

    it("stays away without a free seat", () => {
      assert.isUndefined(early(RES_1C, 1, 1, 2000));
      assert.isUndefined(early(RES_1C, 2, 2, 2000));
    });

    it("never overlaps a 2C2M onto a live 1C1M in reserve-early", () => {
      const mixed = (remTicks: number) =>
        ask(
          [m0, h0, fill, m1, h1, up, reserveOp("ctrl:r1", 0, RES_2C, 40)],
          [...fullBaseCreeps(), creep("reserve:ctrl:r1", RES_1C, 500)],
          { reservedUntil: { "ctrl:r1": 10000 + remTicks }, spots: 2 }
        )?.op?.id;
      assert.isUndefined(mixed(3700));
      assert.isUndefined(mixed(3900));
    });

    it("stays away when all of them together would pass the 5,000t cap", () => {
      assert.equal(early(RES_2C, 0, 2, 3500), "reserve:ctrl:r1");
      assert.isUndefined(early(RES_2C, 1, 2, 3500));
    });
  });

  it("caps RCL7 reserve-early at 2100t while keeping 5000t at RCL6 and RCL8", () => {
    const res2 = reserveOp("ctrl:r1", 0, RES_2C, 40);
    const r7Ok = ask([m0, h0, fill, m1, h1, up, res2], fullBaseCreeps(), {
      tick: 10000,
      energy: 5600,
      capacity: 5600,
      rcl: 7,
      reservedUntil: { "ctrl:r1": 11520 }
    });
    assert.equal(r7Ok?.op?.id, res2.id);
    assert.equal(r7Ok?.rule, "reserve-early");

    const r7Cap = ask([m0, h0, fill, m1, h1, up, res2], fullBaseCreeps(), {
      tick: 10000,
      energy: 5600,
      capacity: 5600,
      rcl: 7,
      reservedUntil: { "ctrl:r1": 11600 }
    });
    assert.isNull(r7Cap?.op ?? null);

    const r6Ok = ask([m0, h0, fill, m1, h1, up, res2], fullBaseCreeps(), {
      tick: 10000,
      energy: 2300,
      capacity: 2300,
      rcl: 6,
      reservedUntil: { "ctrl:r1": 11600 }
    });
    assert.equal(r6Ok?.op?.id, res2.id);
    assert.equal(r6Ok?.rule, "reserve-early");
  });
});
