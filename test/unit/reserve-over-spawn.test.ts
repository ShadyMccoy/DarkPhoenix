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

const creep = (
  job: string,
  body: Body,
  opts: { ttl?: number; spawning?: boolean; room?: string; arrived?: boolean; activeClaim?: number } = {}
): any => ({
  memory: { job, arrived: opts.arrived ?? false },
  spawning: opts.spawning ?? false,
  ticksToLive: opts.spawning ? undefined : opts.ttl ?? 550,
  room: { name: opts.room ?? "E1S27" },
  body: Array.from({ length: body.claim ?? 0 }, () => ({ type: "claim", hits: 100 })).concat(
    Array.from({ length: body.move }, () => ({ type: "move", hits: 100 }))
  ),
  store: { energy: 0, getUsedCapacity: () => 0 },
  getActiveBodyparts: (part: string) =>
    part === "claim" && opts.activeClaim !== undefined ? opts.activeClaim : (body as any)[part] || 0
});

const MINER_5W: Body = { work: 5, carry: 0, move: 1 };
const HAUL_6C: Body = { work: 0, carry: 6, move: 6 };
const FILL_4C: Body = { work: 0, carry: 4, move: 4 };
const UP_12W: Body = { work: 12, carry: 1, move: 2 };
const RES_1C: Body = { work: 0, carry: 0, move: 1, claim: 1 };
const RES_2C: Body = { work: 0, carry: 0, move: 2, claim: 2 };
const RES_6C: Body = { work: 0, carry: 0, move: 6, claim: 6 };

const HOME = "E1S26";
const REMOTE = "E1S28";
const TRANSIT = "E1S27";
const CTRL_ID = "ctrl:55db32f9efa8e3fe66e0550b";

const m0 = op("mine:src:h0", MINER_5W, 500, { sourceNodeId: "src:h0", sourceRate: 10 });
const h0 = op(
  `haul:src:h0->spawn:${HOME}`,
  HAUL_6C,
  400,
  { supply: { at: "src:h0" }, toNodeId: `spawn:${HOME}`, dist: 15 },
  { score: { gives: [{ good: "energy", at: `spawn:${HOME}`, rate: 10 }] } }
);
const fill = op(`fill:spawn:${HOME}`, FILL_4C, 390, { supply: { at: `spawn:${HOME}` }, toNodeId: `spawn:${HOME}` });
const m1 = op("mine:src:r1", MINER_5W, 490, { sourceNodeId: "src:r1", sourceRate: 10 });
const h1 = op(
  `haul:src:r1->spawn:${HOME}`,
  HAUL_6C,
  390,
  { supply: { at: "src:r1" }, toNodeId: `spawn:${HOME}`, dist: 145 },
  { score: { gives: [{ good: "energy", at: `spawn:${HOME}`, rate: 10 }] } }
);
const up = op("upgrade:ctrl:home", UP_12W, 100, { supply: { at: "ctrl:home" } }, {
  target: 1,
  score: { gives: [{ good: "control", at: "ctrl:home", rate: 12 }] }
});

const reserveOp = (target: number, body: Body = RES_2C, walk = 145) =>
  op(
    `reserve:${CTRL_ID}`,
    body,
    380,
    { controllerNodeId: CTRL_ID, crew: { walk, body, rate: target, spawnNodeId: `spawn:${HOME}` } },
    { target, replaceLead: walk + 15 }
  );

function baseCreeps() {
  return [
    creep(m0.id, MINER_5W, { room: HOME, ttl: 1400, arrived: true }),
    creep(h0.id, HAUL_6C, { room: HOME, ttl: 1400, arrived: true }),
    creep(fill.id, FILL_4C, { room: HOME, ttl: 1400, arrived: true }),
    creep(m1.id, MINER_5W, { room: REMOTE, ttl: 1400, arrived: true }),
    creep(h1.id, HAUL_6C, { room: TRANSIT, ttl: 1400, arrived: true }),
    creep(up.id, UP_12W, { room: HOME, ttl: 1400, arrived: true })
  ];
}

function ask(
  resOp: any,
  extraCreeps: any[],
  opts: {
    remTicks?: number;
    spots?: number;
    capacity?: number;
    rcl?: number;
    hired?: Map<string, number>;
  } = {}
) {
  const tick = 80106437;
  const capacity = opts.capacity ?? 2300;
  const nodes: Record<string, any> = {
    "src:h0": { id: "src:h0", kind: "source", room: HOME, controllerNodeId: "ctrl:home" },
    "src:r1": { id: "src:r1", kind: "source", room: REMOTE, controllerNodeId: CTRL_ID },
    "ctrl:home": { id: "ctrl:home", kind: "controller", room: HOME, owned: true, bufferedEnergy: 2000 },
    [CTRL_ID]: {
      id: CTRL_ID,
      kind: "controller",
      room: REMOTE,
      owned: false,
      spots: opts.spots ?? 3,
      reservedUntil: tick + (opts.remTicks ?? 2200)
    },
    [`spawn:${HOME}`]: { id: `spawn:${HOME}`, bufferedEnergy: 50000 }
  };
  const graph: any = {
    tick,
    roomName: HOME,
    rooms: {
      [HOME]: {
        rcl: opts.rcl ?? 6,
        creeps: [...baseCreeps(), ...extraCreeps],
        energyAvailable: capacity,
        energyCapacityAvailable: capacity
      }
    },
    relayNodes: [],
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    nodes,
    spawnNode: nodes[`spawn:${HOME}`],
    controllerNode: nodes["ctrl:home"],
    damagedRoads: []
  };
  return pickSpawn(graph, { ops: [m0, h0, fill, m1, h1, up, resOp] } as any, opts.hired);
}

describe("RESERVE-OVER-SPAWN: prevent parallel reserve-early bursts on long-walk remotes", () => {
  it("E1S26 repro: never spawns a 2nd or 3rd 2C2M while the 1st is spawning or walking in E1S27 (target=0)", () => {
    const res = reserveOp(0, RES_2C, 145);

    const first = ask(res, [], { remTicks: 2200, spots: 3 });
    assert.equal(first?.op?.id, res.id);
    assert.equal(first?.rule, "reserve-early");

    const spawning = ask(res, [creep(res.id, RES_2C, { spawning: true, room: HOME, activeClaim: 0 })], {
      remTicks: 2200,
      spots: 3
    });
    assert.isNull(spawning?.op ?? null, "must not spawn a 2nd 2C2M while the 1st is still spawning");

    const walking1 = ask(res, [creep(res.id, RES_2C, { room: TRANSIT, ttl: 571, arrived: false })], {
      remTicks: 2171,
      spots: 3
    });
    assert.isNull(walking1?.op ?? null, "must not spawn a 2nd 2C2M while the 1st is walking in transit");

    const walking2 = ask(
      res,
      [
        creep(res.id, RES_2C, { room: TRANSIT, ttl: 553, arrived: false }),
        creep(res.id, RES_2C, { room: TRANSIT, ttl: 582, arrived: false })
      ],
      { remTicks: 2153, spots: 3 }
    );
    assert.isNull(walking2?.op ?? null, "must not spawn a 3rd 2C2M while 2 are walking in transit");
  });

  it("W7S33 repro: never double-spawns 2C2M 62t apart while the 1st is alive (target=0 or target=1)", () => {
    for (const { target, remTicks } of [
      { target: 0, remTicks: 2000 },
      { target: 1, remTicks: 1000 }
    ]) {
      const res = reserveOp(target, RES_2C, 60);
      const second = ask(res, [creep(res.id, RES_2C, { room: TRANSIT, ttl: 538, arrived: false })], {
        remTicks,
        spots: 3
      });
      assert.isNull(second?.op ?? null, `target=${target}: must not double-spawn 2C2M 62t after the 1st`);
    }
  });

  it("never stacks a 2nd 6C6M reserver at RCL8 on long walks", () => {
    const res = reserveOp(0, RES_6C, 200);
    const second = ask(res, [creep(res.id, RES_6C, { room: TRANSIT, ttl: 580, arrived: false })], {
      remTicks: 500,
      spots: 3,
      capacity: 12900,
      rcl: 8
    });
    assert.isNull(second?.op ?? null, "must not spawn a 2nd 6C6M while the 1st is in transit");
  });

  it("never spawns a 2C2M in reserve-early while a 1C1M is already live on the same controller", () => {
    const res = reserveOp(0, RES_2C, 40);
    const overlap = ask(res, [creep(res.id, RES_1C, { room: TRANSIT, ttl: 500, arrived: false })], {
      remTicks: 2000,
      spots: 3
    });
    assert.isNull(overlap?.op ?? null, "must not overlap 2C2M on top of an existing live 1C1M");
  });

  it("allows 1C1M to pair to 2 total on multi-seat controllers, and caps at 2", () => {
    const res = reserveOp(0, RES_1C, 40);
    const pair = ask(res, [creep(res.id, RES_1C, { room: TRANSIT, ttl: 500, arrived: false })], {
      remTicks: 2000,
      spots: 3,
      capacity: 800,
      rcl: 3
    });
    assert.equal(pair?.op?.id, res.id);
    assert.equal(pair?.rule, "reserve-early");

    const third = ask(
      res,
      [
        creep(res.id, RES_1C, { room: TRANSIT, ttl: 500, arrived: false }),
        creep(res.id, RES_1C, { room: TRANSIT, ttl: 540, arrived: false })
      ],
      { remTicks: 2000, spots: 3, capacity: 800, rcl: 3 }
    );
    assert.isNull(third?.op ?? null, "must cap 1C1M reserve-early teams at 2 bodies");
  });

  it("respects same-tick hired map so multi-spawn rooms cannot order 2x 2C2M in one tick", () => {
    const res = reserveOp(0, RES_2C, 145);
    const pick = ask(res, [], {
      remTicks: 2200,
      spots: 3,
      hired: new Map([[res.id, 1]])
    });
    assert.isNull(pick?.op ?? null, "must not order a 2nd 2C2M on the same tick via reserve-early");
  });
});
