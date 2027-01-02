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

describe("RESERVE-OVER-SPAWN: exact earlyResCap enforcement with spawning CLAIM parts", () => {
  it("E1S26 walk=145: spawning 2C2M (activeClaim=0) blocks duplicate past 5000t, while low remTicks allows parallel banking up to spots", () => {
    const res = reserveOp(0, RES_2C, 145);

    const first = ask(res, [], { remTicks: 2200, spots: 3 });
    assert.equal(first?.op?.id, res.id);
    assert.equal(first?.rule, "reserve-early");

    const spawningOk = ask(res, [creep(res.id, RES_2C, { spawning: true, room: HOME, activeClaim: 0 })], {
      remTicks: 2200,
      spots: 3
    });
    assert.equal(spawningOk?.op?.id, res.id);
    assert.equal(spawningOk?.rule, "reserve-early");

    const spawningAtCap = ask(res, [creep(res.id, RES_2C, { spawning: true, room: HOME, activeClaim: 0 })], {
      remTicks: 3635,
      spots: 3
    });
    assert.equal(spawningAtCap?.op?.id, res.id);
    assert.equal(spawningAtCap?.rule, "reserve-early");

    const spawningOverCap = ask(res, [creep(res.id, RES_2C, { spawning: true, room: HOME, activeClaim: 0 })], {
      remTicks: 3636,
      spots: 3
    });
    assert.isNull(spawningOverCap?.op ?? null, "spawning 2C2M CLAIM parts must block pushing past 5000t");

    const emptyBodySpawning = creep(res.id, RES_2C, { spawning: true, room: HOME, activeClaim: 0 });
    emptyBodySpawning.body = [];
    const fallbackOverCap = ask(res, [emptyBodySpawning], { remTicks: 3636, spots: 3 });
    assert.isNull(fallbackOverCap?.op ?? null, "empty spawning body must fall back to op.body.claim");

    const thirdOk = ask(
      res,
      [
        creep(res.id, RES_2C, { room: TRANSIT, ttl: 553, arrived: false }),
        creep(res.id, RES_2C, { room: TRANSIT, ttl: 582, arrived: false })
      ],
      { remTicks: 2200, spots: 3 }
    );
    assert.equal(thirdOk?.op?.id, res.id);
    assert.equal(thirdOk?.rule, "reserve-early");

    const thirdOverCap = ask(
      res,
      [
        creep(res.id, RES_2C, { room: TRANSIT, ttl: 553, arrived: false }),
        creep(res.id, RES_2C, { room: TRANSIT, ttl: 582, arrived: false })
      ],
      { remTicks: 2726, spots: 3 }
    );
    assert.isNull(thirdOverCap?.op ?? null, "3rd 2C2M must be blocked when remTicks + netGain > 5000");

    const fourthBlockedBySpots = ask(
      res,
      [
        creep(res.id, RES_2C, { room: TRANSIT, ttl: 550, arrived: false }),
        creep(res.id, RES_2C, { room: TRANSIT, ttl: 560, arrived: false }),
        creep(res.id, RES_2C, { room: TRANSIT, ttl: 570, arrived: false })
      ],
      { remTicks: 1000, spots: 3 }
    );
    assert.isNull(fourthBlockedBySpots?.op ?? null, "must not exceed controller spots");
  });

  it("walk=60: allows parallel 2C2M when low and blocks duplicate past 5000t (target=0 and target=1)", () => {
    for (const { target, remTicks } of [
      { target: 0, remTicks: 2000 },
      { target: 1, remTicks: 1000 }
    ]) {
      const res = reserveOp(target, RES_2C, 60);
      const allowed = ask(res, [creep(res.id, RES_2C, { room: TRANSIT, ttl: 538, arrived: false })], {
        remTicks,
        spots: 3
      });
      assert.equal(allowed?.op?.id, res.id, `target=${target}: low remTicks should allow banking`);
      assert.equal(allowed?.rule, "reserve-early");

      const blocked = ask(res, [creep(res.id, RES_2C, { room: TRANSIT, ttl: 538, arrived: false })], {
        remTicks: 3381,
        spots: 3
      });
      assert.isNull(blocked?.op ?? null, `target=${target}: must block 2C2M pair past 5000t`);
    }
  });

  it("RCL8 6C6M walk=200: spawning 6C6M blocks a 2nd past 5000t and allows at the exact cap", () => {
    const res = reserveOp(0, RES_6C, 200);
    const spawning = () => creep(res.id, RES_6C, { spawning: true, room: HOME, activeClaim: 0 });

    const atCap = ask(res, [spawning()], {
      remTicks: 600,
      spots: 3,
      capacity: 12900,
      rcl: 8
    });
    assert.equal(atCap?.op?.id, res.id);
    assert.equal(atCap?.rule, "reserve-early");

    const overCap = ask(res, [spawning()], {
      remTicks: 601,
      spots: 3,
      capacity: 12900,
      rcl: 8
    });
    assert.isNull(overCap?.op ?? null, "spawning 6C6M must block a 2nd past 5000t");
  });

  it("counts CLAIM parts on a spawning 1C1M when considering a 2C2M", () => {
    const res = reserveOp(0, RES_2C, 40);
    const spawning1C = () => creep(res.id, RES_1C, { spawning: true, room: HOME, activeClaim: 0 });

    const allowed = ask(res, [spawning1C()], { remTicks: 3700, spots: 2 });
    assert.equal(allowed?.op?.id, res.id);
    assert.equal(allowed?.rule, "reserve-early");

    const blocked = ask(res, [spawning1C()], { remTicks: 3900, spots: 2 });
    assert.isNull(blocked?.op ?? null, "spawning 1C1M + 2C2M must be blocked at 3900t (3900 + 1120 > 5000)");
  });

  it("respects same-tick hired map for both earlyResCap and spots", () => {
    const res = reserveOp(0, RES_2C, 145);

    const lowHired = ask(res, [], {
      remTicks: 2200,
      spots: 3,
      hired: new Map([[res.id, 1]])
    });
    assert.equal(lowHired?.op?.id, res.id);
    assert.equal(lowHired?.rule, "reserve-early");

    const overCapHired = ask(res, [], {
      remTicks: 3636,
      spots: 3,
      hired: new Map([[res.id, 1]])
    });
    assert.isNull(overCapHired?.op ?? null, "same-tick hired 2C2M must count toward 5000t cap");

    const spotsFullHired = ask(res, [], {
      remTicks: 2000,
      spots: 2,
      hired: new Map([[res.id, 2]])
    });
    assert.isNull(spotsFullHired?.op ?? null, "same-tick hired map must respect controller spots");
  });
});
