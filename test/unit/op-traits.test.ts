import { assert } from "chai";
import { OpKind, Score } from "../../src/ops/contract";
import { flow } from "../../src/ops/flow";
import { plan } from "../../src/ops/imagine";
import { OP_TYPES, kindOfId, makeCrewedOp, makeOp, scoreAt, targetKindOf, typeOf } from "../../src/ops/kinds";
import { keepCrews } from "../../src/ops/planner";
import { propose } from "../../src/ops/sites";
import type { NodeGraph, OpPlan } from "../../src/ops/types";

Object.assign(global, require("@screeps/common/lib/constants"));

const VALID_DOMAINS = new Set([
  "energy",
  "mineral",
  "upgrade",
  "territory",
  "build",
  "defense",
  "logistics",
  "meta"
]);

const BASELINE = {
  rcl4: {
    net: 45.83881829909801,
    sent: 0,
    ore: 0,
    expectedMinedEt: 60,
    expectedCpEt: 10.331428571428573
  },
  rcl5: {
    net: 46.246015467281374,
    sent: 0,
    ore: 0,
    expectedMinedEt: 60,
    expectedCpEt: 8.213333333333333
  },
  rcl6: {
    net: 45.979170904239346,
    sent: 0,
    ore: 0,
    expectedMinedEt: 60,
    expectedCpEt: 7.04
  },
  rcl7: {
    net: 63.377504744370626,
    sent: 0,
    ore: 0,
    expectedMinedEt: 90,
    expectedCpEt: 11.115789473684211
  },
  rcl8: {
    net: 60.63483888454011,
    sent: 0,
    ore: 0,
    expectedMinedEt: 90,
    expectedCpEt: 11.115789473684211
  },
  rcl6bank: {
    net: 17.216775682240392,
    sent: 0,
    ore: 0,
    expectedMinedEt: 20,
    expectedCpEt: 24.64
  },
  send6: {
    net: -4.815330286599259,
    sent: 133.33333333333334,
    ore: 0,
    expectedMinedEt: 20,
    expectedCpEt: 0
  },
  sendFar: {
    net: 16.865790460565517,
    sent: 0,
    ore: 0,
    expectedMinedEt: 20,
    expectedCpEt: 0
  },
  reserve: {
    net: 25.488730287260502,
    sent: 0,
    ore: 0,
    expectedMinedEt: 40,
    expectedCpEt: 11.115789473684211
  },
  keeper: {
    net: 42.58637894256433,
    sent: 0,
    ore: 0,
    expectedMinedEt: 60.00000000000001,
    expectedCpEt: 11.115789473684211
  },
  mineralH: {
    net: 18.000536683121656,
    sent: 0,
    ore: 1.13474622255614,
    expectedMinedEt: 20,
    expectedCpEt: 10.723272099092146
  },
  mineralX: {
    net: 20.89309866659273,
    sent: 0,
    ore: 4.0273082060272145,
    expectedMinedEt: 20,
    expectedCpEt: 10.723272099092146
  }
};

describe("op traits and symmetric takes", () => {
  it("declares valid plain-data traits on every OpKind", () => {
    const kinds = Object.keys(OP_TYPES) as OpKind[];
    assert.isAtLeast(kinds.length, 27);
    for (const kind of kinds) {
      const traits = typeOf(kind).traits;
      assert.isObject(traits, kind);
      assert.isTrue(VALID_DOMAINS.has(traits.domain), `${kind}: invalid domain ${traits.domain}`);
      assert.deepEqual(JSON.parse(JSON.stringify(traits)), traits, `${kind}: traits must be plain JSON`);
    }
  });

  it("marks carriesOre, dutyCycle, and boundary declaratively", () => {
    const kinds = Object.keys(OP_TYPES) as OpKind[];
    const withTrait = (key: "carriesOre" | "dutyCycle" | "boundary") =>
      kinds.filter(k => typeOf(k).traits[key]).sort();

    assert.deepEqual(withTrait("carriesOre"), ["haulMineral", "minHaul", "react"]);
    assert.deepEqual(withTrait("dutyCycle"), ["reserve"]);
    assert.deepEqual(withTrait("boundary"), [
      "bid",
      "build",
      "claim",
      "cross",
      "mine",
      "mineMineral",
      "repair",
      "sell",
      "send",
      "unclaim",
      "upgrade",
      "work"
    ]);
    assert.equal(typeOf("mineMineral").traits.domain, "mineral");
    assert.equal(typeOf("haulMineral").traits.domain, "mineral");
    assert.equal(typeOf("upgrade").traits.domain, "upgrade");
  });

  it("parses op ids and spawn targets without regexes or prototype leaks", () => {
    assert.equal(kindOfId("mine:src:0"), "mine");
    assert.equal(kindOfId("haulMineral:m->t"), "haulMineral");
    assert.equal(kindOfId("cross:build:shard1/W0N0"), "cross");
    assert.isUndefined(kindOfId(""));
    assert.isUndefined(kindOfId("mine"));
    assert.isUndefined(kindOfId("unknown:foo"));
    assert.isUndefined(kindOfId("toString:foo"));
    assert.isUndefined(kindOfId("constructor:foo"));

    const [hire, mine] = makeCrewedOp(
      "mine",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", sourceNodeId: "src:0", body: { work: 5, carry: 0, move: 1 }, count: 1, walk: 10, sourceRate: 10 },
      { priority: 1, replaceLead: 0 }
    );
    assert.equal(targetKindOf(hire), "mine");
    assert.isUndefined(targetKindOf(mine));
  });

  it("emits compact symmetric takes on real ops and round-trips through JSON", () => {
    const [hireMine, mine] = makeCrewedOp(
      "mine",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", sourceNodeId: "src:0", body: { work: 5, carry: 0, move: 1 }, count: 1, walk: 10, sourceRate: 10 },
      { priority: 1, replaceLead: 0 }
    );
    assert.deepEqual(hireMine.score.takes, [flow("energy", "spawn:W0N0", hireMine.score.energyEt)]);
    assert.deepEqual(mine.score.takes, [flow("crew", "src:0", 1)]);
    assert.deepEqual(Object.keys(mine.score.takes![0]).sort(), ["at", "good", "rate"]);

    const [, haul] = makeCrewedOp(
      "haul",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", supply: flow("energy", "src:0", 20), toNodeId: "spawn:W0N0", body: { work: 0, carry: 2, move: 2 }, count: 1, walk: 5, dist: 10 },
      { priority: 1, replaceLead: 0 }
    );
    assert.deepEqual(haul.score.takes, [flow("energy", "src:0", haul.score.gives[0].rate), flow("crew", "src:0", 1)]);
    assert.isBelow(haul.score.takes![0].rate, 20);

    const [, roadHaul] = makeCrewedOp(
      "roadHaul",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", supply: flow("energy", "src:0", 10), toNodeId: "spawn:W0N0", tiles: 10, body: { work: 0, carry: 4, move: 2 }, count: 1, walk: 5, dist: 10 },
      { priority: 1, replaceLead: 0 }
    );
    assert.deepEqual(roadHaul.score.takes, [flow("energy", "src:0", roadHaul.score.gives[0].rate), flow("crew", "src:0", 1)]);

    const [, upgrade] = makeCrewedOp(
      "upgrade",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", supply: flow("energy", "ctrl:0", 10), controllerNodeId: "ctrl:0", eachCap: 15, body: { work: 5, carry: 1, move: 3 }, count: 1, walk: 5, dist: 0 },
      { priority: 1, replaceLead: 0 }
    );
    assert.deepEqual(upgrade.score.takes, [flow("energy", "ctrl:0", upgrade.score.gives[0].rate), flow("crew", "ctrl:0", 1)]);

    const site = propose("W0N0", { structureType: "extension" as BuildableStructureConstant, x: 10, y: 10, forNodeId: "spawn:W0N0", gainEt: 1, why: "" });
    const [, build] = makeCrewedOp(
      "build",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", supply: flow("energy", "spawn:W0N0", 10), site, body: { work: 2, carry: 2, move: 2 }, count: 1, walk: 5, dist: 5 },
      { priority: 1, replaceLead: 0 }
    );
    assert.deepEqual(build.score.takes, [flow("energy", "spawn:W0N0", build.score.gives[0].rate), flow("crew", site.id, 1)]);

    const [, repair] = makeCrewedOp(
      "repair",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", supply: flow("energy", "spawn:W0N0", 5), body: { work: 1, carry: 1, move: 1 }, count: 1, walk: 5, dist: 5 },
      { priority: 1, replaceLead: 0 }
    );
    assert.deepEqual(repair.score.takes, [flow("energy", "spawn:W0N0", repair.score.gives[0].rate), flow("crew", "spawn:W0N0", 1)]);

    const [, fill] = makeCrewedOp(
      "fill",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", supply: flow("energy", "spawn:W0N0", 20), body: { work: 0, carry: 2, move: 2 }, count: 1, walk: 1, dist: 4 },
      { priority: 1, replaceLead: 0 }
    );
    assert.deepEqual(fill.score.takes, [flow("energy", "spawn:W0N0", fill.score.gives[0].rate), flow("crew", "spawn:W0N0", 1)]);

    const [, haulMineral] = makeCrewedOp(
      "haulMineral",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", supply: flow("mineral", "min:0", 10), toNodeId: "term:0", fuel: 5000, body: { work: 0, carry: 4, move: 4 }, count: 1, walk: 5, dist: 10 },
      { priority: 1, replaceLead: 0 }
    );
    assert.deepEqual(haulMineral.score.takes, [flow("mineral", "min:0", haulMineral.score.gives[0].rate), flow("crew", "min:0", 1)]);

    const link = makeOp("link", "W0N0", { supply: flow("energy", "src:0", 10), toNodeId: "spawn:W0N0", range: 10 }, { priority: 1, replaceLead: 0 });
    assert.deepEqual(link.score.takes, [flow("energy", "src:0", 10)]);
    assert.closeTo(link.score.gives[0].rate, 9.7, 1e-9);

    const send = makeOp("send", "W0N0", { terminalNodeId: "term:0", toRoom: "W1N0", amount: 1000, cost: 200, range: 2 }, { priority: 1, replaceLead: 0 });
    assert.deepEqual(send.score.takes, [flow("energy", "term:0", 1200 / TERMINAL_COOLDOWN)]);

    const sellMin = makeOp("sell", "W0N0", { terminalNodeId: "term:0", resource: "H", orderId: "o1", price: 2, amount: 500, leave: 0, shipEach: 0.2 }, { priority: 1, replaceLead: 0 });
    assert.deepEqual(sellMin.score.takes, [flow("mineral", "term:0", 20), flow("energy", "term:0", 4)]);

    const sellNoShip = makeOp("sell", "W0N0", { terminalNodeId: "term:0", resource: "H", orderId: "o1", price: 2, amount: 500, leave: 0, shipEach: 0 }, { priority: 1, replaceLead: 0 });
    assert.deepEqual(sellNoShip.score.takes, [flow("mineral", "term:0", 20)]);

    const sellEnergy = makeOp("sell", "W0N0", { terminalNodeId: "term:0", resource: "energy", orderId: "o2", price: 1, amount: 500, leave: 0, shipEach: 0.2 }, { priority: 1, replaceLead: 0 });
    assert.deepEqual(sellEnergy.score.takes, [flow("energy", "term:0", 24)]);

    const bid = makeOp("bid", "W0N0", { terminalNodeId: "term:0", resource: "G", price: 5, amount: 1000, rate: 2, planned: 100 }, { priority: 1, replaceLead: 0 });
    assert.deepEqual(bid.score.takes, [flow("credits", "term:0", 10)]);

    const unclaim = makeOp("unclaim", "W0N0", { controllerNodeId: "ctrl:0", room: "W0N0" }, { priority: 1, replaceLead: 0 });
    assert.deepEqual(unclaim.score.takes, []);

    const tower = makeOp("tower", "W0N0", { room: "W0N0", count: 1, raided: false, decay: 10 }, { priority: 1, replaceLead: 0 });
    assert.deepEqual(tower.score.takes, []);

    const [, reserve] = makeCrewedOp(
      "reserve",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", controllerNodeId: "ctrl:1", sources: 2, body: { work: 0, carry: 0, move: 2, claim: 2 }, count: 1, walk: 10 },
      { priority: 1, replaceLead: 0 }
    );
    assert.deepEqual(reserve.score.takes, [flow("crew", "ctrl:1", 1)]);

    for (const op of [hireMine, mine, haul, roadHaul, upgrade, build, repair, fill, haulMineral, link, send, sellMin, sellEnergy, bid, unclaim, tower, reserve]) {
      assert.isDefined(op.score.takes, op.id);
      assert.deepEqual(JSON.parse(JSON.stringify(op)), op, op.id);
    }
  });

  it("scales and caps takes symmetrically in scoreAt", () => {
    const [, haul] = makeCrewedOp(
      "haul",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", supply: flow("energy", "src:0", 10), toNodeId: "spawn:W0N0", body: { work: 0, carry: 8, move: 8 }, count: 1, walk: 5, dist: 10 },
      { priority: 1, replaceLead: 0 }
    );
    const empty = scoreAt(haul, []);
    assert.deepEqual(empty.takes, [flow("energy", "src:0", 0), flow("crew", "src:0", 0)]);

    const capped = scoreAt(haul, [haul.body, haul.body]) as Score;
    assert.equal(capped.gives[0].rate, 10);
    assert.deepEqual(capped.takes, [flow("energy", "src:0", 10), flow("crew", "src:0", 2)]);

    const small = { work: 0, carry: 2, move: 2 };
    const partial = scoreAt(haul, [small]) as Score;
    assert.equal(partial.takes![0].rate, partial.gives[0].rate);
    assert.isBelow(partial.takes![0].rate, 10);
    assert.equal(partial.takes![1].rate, 1);
  });

  it("keeps imagine.ts plan() numerically identical to baseline", () => {
    const sources = [10, 20];
    const remotes = Array.from({ length: 14 }, (_, i) => 45 + 5 * i);
    const far = (room: string, ...walks: number[]) => walks.map(walk => ({ room, walk }));
    const cases = {
      rcl4: { rcl: 4, sources, remotes },
      rcl5: { rcl: 5, sources, remotes },
      rcl6: { rcl: 6, sources, remotes },
      rcl7: { rcl: 7, sources, remotes },
      rcl8: { rcl: 8, sources, remotes },
      rcl6bank: { rcl: 6, bank: 100000 },
      send6: { rcl: 8, bank: 500000, neighbour: { walk: 60, rcl: 6 } },
      sendFar: { rcl: 8, bank: 500000, neighbour: { walk: 300, rcl: 6 } },
      reserve: { rcl: 8, sources: [17], remotes: [...far("W93N91", 70, 75), ...far("W92N92", 110)], reserves: { W93N91: 70, W92N92: 110 } },
      keeper: { rcl: 8, remotes: far("W94N94", 60, 70, 80).map(s => ({ ...s, rich: true })), dens: { W94N94: { walk: 60, lap: 90 } } },
      mineralH: { rcl: 8, mineral: { type: "H", amount: 70000, walk: 15 } },
      mineralX: { rcl: 8, mineral: { type: "X", amount: 70000, walk: 15 } }
    };
    for (const [name, cfg] of Object.entries(cases)) {
      const r = plan(cfg);
      const want = BASELINE[name as keyof typeof BASELINE];
      assert.deepEqual(
        {
          net: r.net,
          sent: r.sent,
          ore: r.ore,
          expectedMinedEt: r.expectedMinedEt,
          expectedCpEt: r.expectedCpEt
        },
        want,
        name
      );
    }
  });

  it("keeps react standing via carriesOre trait only for loaded ore carriers", () => {
    const [hireReact, react] = makeCrewedOp(
      "react",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", labNodeId: "lab:0", goal: null, rate: 0, body: { work: 0, carry: 2, move: 2 }, count: 1, walk: 2 },
      { priority: 1, replaceLead: 0 }
    );
    const [, keepMine] = makeCrewedOp(
      "mine",
      "W0N0",
      { spawnNodeId: "spawn:W0N0", sourceNodeId: "src:0", body: { work: 5, carry: 0, move: 1 }, count: 1, walk: 2, sourceRate: 10 },
      { priority: 1, replaceLead: 0 }
    );
    const graphWith = (job: string, used: number): NodeGraph =>
      ({
        tick: 100,
        roomName: "W0N0",
        nodes: { "lab:0": { id: "lab:0", labs: [] }, "src:0": { id: "src:0", kind: "source", bufferedEnergy: 0 } },
        rooms: {
          W0N0: {
            rcl: 8,
            creeps: [
              { memory: { job: react.id }, spawning: false, ticksToLive: 500, store: { getUsedCapacity: () => 0 }, getActiveBodyparts: () => 2 },
              { memory: { job }, spawning: false, ticksToLive: 500, store: { getUsedCapacity: () => used }, getActiveBodyparts: () => 2 }
            ]
          }
        },
        spawnNode: { id: "spawn:W0N0" },
        controllerNode: { id: "ctrl:0" }
      } as unknown as NodeGraph);

    const prior = { ops: [hireReact, react], expectedMinedEt: 10, expectedCpEt: 0 } as unknown as OpPlan;
    const next = { ops: [keepMine], expectedMinedEt: 10, expectedCpEt: 0 } as unknown as OpPlan;

    for (const job of ["haulMineral:m->t", "react:lab:0", "minHaul:term:0"]) {
      const kept = keepCrews(graphWith(job, 50), next, prior);
      assert.isTrue(kept.ops.some(o => o.id === react.id), `expected ${job} carrying ore to keep react`);
      const empty = keepCrews(graphWith(job, 0), next, prior);
      assert.isFalse(empty.ops.some(o => o.id === react.id), `expected empty ${job} not to keep react`);
    }
    for (const job of ["haul:src:0->spawn:W0N0", "mineMineral:min:0", "unknown:foo"]) {
      const ignored = keepCrews(graphWith(job, 50), next, prior);
      assert.isFalse(ignored.ops.some(o => o.id === react.id), `expected ${job} not to keep react`);
    }
  });
});
