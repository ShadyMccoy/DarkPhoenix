import { assert } from "chai";
import { amount, flow, flowOf } from "../../src/ops/flow";
import { OP_TYPES, makeCrewedOp, makeOp, scoreAt } from "../../src/ops/kinds";
import { RoomLedger, bookPlan, bookRun, bookSpawn, openLedger, reconcile } from "../../src/ops/ledger";
import { opsBodyCost, scoreHaul, scoreHaulMineral, scoreMineMineral, scoreReserve } from "../../src/ops/ops";
import { propose } from "../../src/ops/sites";
import { scoreUpgrade } from "../../src/ops/upgradeScore";
import { HARVEST_POWER } from "../../src/primitives";

const makeMine = (sourceNodeId = "src", sourceRate = 10, count = 1, body = { work: 5, carry: 0, move: 1 }) =>
  makeCrewedOp(
    "mine",
    "W0N0",
    { spawnNodeId: "hub", sourceNodeId, body, count, walk: 20, sourceRate },
    { priority: 100, replaceLead: 0 }
  );

describe("op-ledger", () => {
  describe("explicit headline good", () => {
    it("stores headline from given.gives[0] so reconcile ignores Object.keys insertion order", () => {
      const [, work] = makeCrewedOp(
        "work",
        "W0N0",
        {
          spawnNodeId: "hub",
          sourceNodeId: "src",
          controllerNodeId: "ctrl",
          body: { work: 2, carry: 2, move: 2 },
          count: 1,
          walk: 10,
          dist: 5,
          feedSpawn: false
        },
        { priority: 100, replaceLead: 0 }
      );
      const ledger = openLedger(0, 2, 0);
      bookRun(ledger, work, { gave: [amount("control", "ctrl", 3)], cpu: 0.2 });
      bookPlan(ledger, [work], 0, new Map([[work.id, [work.body]]]));

      const raw = JSON.parse(JSON.stringify(ledger)) as RoomLedger;
      const row = raw.rows[work.id];
      const promisedEntries = Object.entries(row.promised);
      row.promised = Object.fromEntries(promisedEntries.reverse());
      row.gave = { "control@ctrl": 3, "energy@src": 6 };

      assert.equal(row.headline, "energy@src");
      const [v] = reconcile(raw);
      assert.equal(v.good, "energy");
      assert.equal(v.at, "src");
      assert.equal(v.actual, 6);
      assert.deepInclude(v.also, {
        good: "control",
        at: "ctrl",
        planned: work.score.gives[1]!.rate,
        actual: 3
      });
    });

    it("keeps headline when bookRun emits a secondary destination before bookPlan with zero crew", () => {
      const [, haul] = makeCrewedOp(
        "haul",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("energy", "src", 10),
          toNodeId: "hub",
          body: { work: 0, carry: 4, move: 4 },
          count: 1,
          walk: 5,
          dist: 10
        },
        { priority: 100, replaceLead: 0 }
      );
      const ledger = openLedger(0, 2, 0);
      bookRun(ledger, haul, { gave: [amount("energy", "src", 50)], cpu: 0.2 });
      bookPlan(ledger, [haul], 0, new Map());

      const [v] = reconcile(ledger);
      assert.equal(v.good, "energy");
      assert.equal(v.at, "hub");
      assert.equal(v.planned, 0);
      assert.equal(v.actual, 0);
      assert.deepInclude(v.also, { good: "energy", at: "src", planned: 0, actual: 50 });
    });
  });

  describe("multi-good leftFor and stock tracking", () => {
    it("caps haulMineral by upstream mineral deliveries and mineral@place stock drawdown", () => {
      const runScenario = (minedEach: number, stock: [number, number]) => {
        const mScore = scoreMineMineral({ work: 40, carry: 0, move: 10 }, 1452);
        const [, mineMin] = makeCrewedOp(
          "mineMineral",
          "W0N0",
          {
            spawnNodeId: "hub",
            mineralNodeId: "min:m1",
            mineralRate: mScore.outputEt,
            body: { work: 40, carry: 0, move: 10 },
            count: 1,
            walk: 12
          },
          { priority: 80, replaceLead: 0 }
        );
        const [, haulMin] = makeCrewedOp(
          "haulMineral",
          "W0N0",
          {
            spawnNodeId: "hub",
            supply: flowOf(mineMin.score, "mineral"),
            toNodeId: "hub",
            body: { work: 0, carry: 10, move: 10 },
            count: 1,
            walk: 12,
            dist: 10,
            fuel: 0
          },
          { priority: 75, replaceLead: 0 }
        );
        const ledger = openLedger(0, 8, 0);
        const onStation = new Map([
          [mineMin.id, [mineMin.body]],
          [haulMin.id, [haulMin.body]]
        ]);
        for (let t = 0; t < 100; t++) {
          bookPlan(ledger, [mineMin, haulMin], 0, onStation, {
            "mineral@min:m1": stock[0] + ((stock[1] - stock[0]) * t) / 99
          });
          bookRun(ledger, mineMin, { gave: [amount("mineral", "min:m1", minedEach)], cpu: 0.1 });
          bookRun(ledger, haulMin, { gave: [amount("mineral", "hub", 2)], cpu: 0.1 });
        }
        return reconcile(ledger).find(v => v.id === haulMin.id)!;
      };

      const short = runScenario(2, [0, 0]);
      assert.closeTo(short.planned, 2, 1e-9);
      assert.closeTo(short.ratio, 1, 1e-9);

      const drawn = runScenario(2, [300, 0]);
      assert.closeTo(drawn.planned, 5, 1e-9);

      const filled = runScenario(5, [0, 200]);
      assert.closeTo(filled.planned, 3, 1e-9);
    });

    it("does not cross-charge energy and mineral consumers sharing the same supply place", () => {
      const hauler = { work: 0, carry: 6, move: 6 };
      const [, energyIn] = makeCrewedOp(
        "haul",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("energy", "src", 20),
          toNodeId: "hub",
          body: hauler,
          count: 1,
          walk: 5,
          dist: 10
        },
        { priority: 400, replaceLead: 0 }
      );
      const [, energyOut] = makeCrewedOp(
        "haul",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("energy", "hub", 20),
          toNodeId: "ctrl",
          body: hauler,
          count: 1,
          walk: 5,
          dist: 10
        },
        { priority: 200, replaceLead: 0 }
      );
      const site = propose("W0N0", {
        structureType: "extension" as BuildableStructureConstant,
        x: 1,
        y: 1,
        forNodeId: "hub",
        gainEt: 1,
        why: ""
      });
      const [, build] = makeCrewedOp(
        "build",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("energy", "hub", 20),
          site,
          body: { work: 2, carry: 2, move: 2 },
          count: 1,
          walk: 5,
          dist: 5
        },
        { priority: 350, replaceLead: 0 }
      );
      const [hire] = makeCrewedOp(
        "haul",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("energy", "hub", 20),
          toNodeId: "far",
          body: hauler,
          count: 1,
          walk: 5,
          dist: 10
        },
        { priority: 300, replaceLead: 0 }
      );
      const [, mineralIn] = makeCrewedOp(
        "haulMineral",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("mineral", "min:m1", 20),
          toNodeId: "hub",
          body: hauler,
          count: 1,
          walk: 5,
          dist: 10,
          fuel: 0
        },
        { priority: 450, replaceLead: 0 }
      );
      const [, mineralOut] = makeCrewedOp(
        "haulMineral",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("mineral", "hub", 20),
          toNodeId: "term",
          body: hauler,
          count: 1,
          walk: 5,
          dist: 10,
          fuel: 0
        },
        { priority: 250, replaceLead: 0 }
      );
      const ops = [energyIn, energyOut, build, hire, mineralIn, mineralOut];
      const ledger = openLedger(0, 8, 0);
      const onStation = new Map(ops.map(op => [op.id, [op.body]]));
      for (let t = 0; t < 100; t++) {
        bookPlan(ledger, ops, 0, onStation, { hub: 500, "mineral@hub": 400 });
        bookRun(ledger, energyIn, { gave: [amount("energy", "hub", 10)], cpu: 0 });
        bookRun(ledger, build, { gave: [amount("progress", site.id, 2)], cpu: 0 });
        bookRun(ledger, energyOut, { gave: [amount("energy", "ctrl", 4)], cpu: 0 });
        bookRun(ledger, mineralIn, { gave: [amount("mineral", "hub", 8)], cpu: 0 });
        bookRun(ledger, mineralOut, { gave: [amount("mineral", "term", 6)], cpu: 0 });
      }
      bookSpawn(ledger, hire);

      const vars = reconcile(ledger);
      const vEnergy = vars.find(v => v.id === energyOut.id)!;
      const vMineral = vars.find(v => v.id === mineralOut.id)!;
      assert.closeTo(vEnergy.planned, 10 - 2 - opsBodyCost(hauler) / 100, 1e-9);
      assert.closeTo(vMineral.planned, 8, 1e-9);
      assert.equal(ledger.rows[mineralOut.id].fromGood, "mineral");
      assert.equal(ledger.rows[energyOut.id].fromGood, "energy");
      assert.equal(ledger.rows[hire.id].fromGood, "energy");
    });

    it("supports mixed legacy bare-place and explicit energy@place stock keys", () => {
      const hauler = { work: 0, carry: 4, move: 4 };
      const [, inflow] = makeCrewedOp(
        "haul",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("energy", "src", 20),
          toNodeId: "hub",
          body: hauler,
          count: 1,
          walk: 5,
          dist: 10
        },
        { priority: 400, replaceLead: 0 }
      );
      const [, out] = makeCrewedOp(
        "haul",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("energy", "hub", 20),
          toNodeId: "ctrl",
          body: hauler,
          count: 1,
          walk: 5,
          dist: 10
        },
        { priority: 200, replaceLead: 0 }
      );
      const ops = [inflow, out];
      const ledger = openLedger(0, 3, 0);
      const onStation = new Map(ops.map(op => [op.id, [op.body]]));
      bookPlan(ledger, ops, 0, onStation, { hub: 10 });
      bookRun(ledger, inflow, { gave: [amount("energy", "hub", 2)], cpu: 0 });
      bookPlan(ledger, ops, 0, onStation, { "energy@hub": 0 });
      bookRun(ledger, inflow, { gave: [amount("energy", "hub", 2)], cpu: 0 });

      const v = reconcile(ledger).find(r => r.id === out.id)!;
      assert.closeTo(v.planned, (4 + 10) / 2, 1e-9);

      const legacy = JSON.parse(JSON.stringify(ledger)) as RoomLedger;
      legacy.stockFrom = { hub: 6 };
      legacy.stockTo = { hub: 0 };
      const vLegacy = reconcile(legacy).find(r => r.id === out.id)!;
      assert.closeTo(vLegacy.planned, (4 + 6) / 2, 1e-9);
    });

    it("does not apply leftFor when a mineral op outputs back to its supply place", () => {
      const [, selfOp] = makeCrewedOp(
        "haulMineral",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("mineral", "min:m1", 10),
          toNodeId: "min:m1",
          body: { work: 0, carry: 4, move: 4 },
          count: 1,
          walk: 5,
          dist: 10,
          fuel: 0
        },
        { priority: 100, replaceLead: 0 }
      );
      const [, upstream] = makeCrewedOp(
        "mineMineral",
        "W0N0",
        {
          spawnNodeId: "hub",
          mineralNodeId: "min:m1",
          mineralRate: 10,
          body: { work: 40, carry: 0, move: 10 },
          count: 1,
          walk: 5
        },
        { priority: 120, replaceLead: 0 }
      );
      const ledger = openLedger(0, 8, 0);
      bookPlan(
        ledger,
        [upstream, selfOp],
        0,
        new Map([
          [upstream.id, [upstream.body]],
          [selfOp.id, [selfOp.body]]
        ])
      );
      const expected = scoreHaulMineral(selfOp.body, 10, selfOp.inputs.crew.arrivalTtl, 10).outputEt;
      const v = reconcile(ledger).find(r => r.id === selfOp.id)!;
      assert.closeTo(v.planned, expected, 1e-9);
    });
  });

  describe("plannedCpu vs promised parity", () => {
    it("scores creep plannedCpu at onStation crew while keeping wantedBodies at target", () => {
      const [, op] = makeMine("src", 10, 2);
      const ledger = openLedger(0, 3, 0);
      for (let t = 0; t < 50; t++) bookPlan(ledger, [op], 0, new Map());
      for (let t = 0; t < 50; t++) {
        bookPlan(ledger, [op], 0, new Map([[op.id, [op.body]]]));
        bookRun(ledger, op, { gave: [amount("energy", "src", 10)], cpu: 0.25 });
      }
      const [v] = reconcile(ledger);
      assert.equal(v.wantedBodies, 2);
      assert.equal(v.bodies, 0.5);
      assert.closeTo(v.plannedCpu, 0.5 * op.score.cpuPerBody, 1e-9);
    });

    it("scores reserve plannedCpu from the smaller onStation body rather than design cpuPerBody", () => {
      const [, reserve] = makeCrewedOp(
        "reserve",
        "W0N0",
        {
          spawnNodeId: "hub",
          controllerNodeId: "ctrl",
          sources: 2,
          body: { work: 0, carry: 0, move: 2, claim: 2 },
          count: 1,
          walk: 20
        },
        { priority: 50, replaceLead: 0 }
      );
      const small = { work: 0, carry: 0, move: 1, claim: 1 };
      const ledger = openLedger(0, 5, 0);
      bookPlan(ledger, [reserve], 0, new Map([[reserve.id, [small]]]));
      const [v] = reconcile(ledger);
      assert.equal(v.planned, 1);
      assert.closeTo(v.plannedCpu, scoreReserve(small, 20, 2).consumes.cpuPerTick, 1e-9);
    });

    it("keeps structure op plannedCpu at op.score.cpuPerBody * wanted", () => {
      const link = makeOp(
        "link",
        "W0N0",
        { supply: flow("energy", "src", 10), toNodeId: "hub", range: 10 },
        { priority: 100, replaceLead: 0 }
      );
      const ledger = openLedger(0, 6, 0);
      bookPlan(ledger, [link], 0, new Map());
      const [v] = reconcile(ledger);
      assert.closeTo(v.plannedCpu, link.score.cpuPerBody, 1e-9);
    });
  });

  describe("scoreAt capped-fleet edge cases", () => {
    it("does not over-promise when a single design upgrader exceeds supply.rate", () => {
      const design = { work: 10, carry: 2, move: 5 };
      const small = { work: 3, carry: 2, move: 2 };
      const [, upg] = makeCrewedOp(
        "upgrade",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("energy", "ctrl", 5),
          controllerNodeId: "ctrl",
          eachCap: 15,
          body: design,
          count: 1,
          walk: 20,
          dist: 0
        },
        { priority: 50, replaceLead: 0 }
      );
      const ttl = upg.inputs.crew.arrivalTtl;
      const expectedSmall = scoreUpgrade(small, 0, ttl, 15).outputEt;
      assert.closeTo(scoreAt(upg, [small]).gives[0].rate, expectedSmall, 1e-9);
      assert.closeTo(scoreAt(upg, [small, small]).gives[0].rate, 5, 1e-9);
    });

    it("does not over-promise when a single design mineMineral exceeds mineralRate", () => {
      const design = { work: 40, carry: 0, move: 10 };
      const small = { work: 10, carry: 0, move: 3 };
      const [, op] = makeCrewedOp(
        "mineMineral",
        "W0N0",
        {
          spawnNodeId: "hub",
          mineralNodeId: "min:m1",
          mineralRate: 3,
          body: design,
          count: 1,
          walk: 12
        },
        { priority: 80, replaceLead: 0 }
      );
      const ttl = op.inputs.crew.arrivalTtl;
      const expectedSmall = scoreMineMineral(small, ttl).outputEt;
      assert.closeTo(scoreAt(op, [small]).gives[0].rate, expectedSmall, 1e-9);
      assert.closeTo(scoreAt(op, [small, small]).gives[0].rate, 3, 1e-9);
    });

    it("evaluates haul and mine accurately against caps for smaller and larger crews", () => {
      const [, haul] = makeCrewedOp(
        "haul",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("energy", "src", 5),
          toNodeId: "hub",
          body: { work: 0, carry: 10, move: 10 },
          count: 1,
          walk: 10,
          dist: 10
        },
        { priority: 100, replaceLead: 0 }
      );
      const smallHaul = { work: 0, carry: 2, move: 2 };
      const expectedHaul = scoreHaul(smallHaul, 10, haul.inputs.crew.arrivalTtl, 5).outputEt;
      assert.closeTo(scoreAt(haul, [smallHaul]).gives[0].rate, expectedHaul, 1e-9);

      const [, mine] = makeMine("src", 6, 1);
      const smallMine = { work: 2, carry: 0, move: 1 };
      assert.closeTo(scoreAt(mine, [smallMine]).gives[0].rate, 2 * HARVEST_POWER, 1e-9);
      assert.closeTo(scoreAt(mine, [smallMine, smallMine]).gives[0].rate, 6, 1e-9);
    });

    it("returns zero rate and zero cpuPerBody when onStation is empty for every creep OpKind", () => {
      const site = propose("W0N0", {
        structureType: "extension" as BuildableStructureConstant,
        x: 1,
        y: 1,
        forNodeId: "hub",
        gainEt: 1,
        why: ""
      });
      const body = { work: 2, carry: 2, move: 4, claim: 1, ranged: 2, attack: 2, heal: 1 };
      const creepOps = [
        makeCrewedOp("mine", "W0N0", { spawnNodeId: "hub", sourceNodeId: "src", sourceRate: 10, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("haul", "W0N0", { spawnNodeId: "hub", supply: flow("energy", "src", 10), toNodeId: "hub", dist: 10, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("roadHaul", "W0N0", { spawnNodeId: "hub", supply: flow("energy", "src", 10), toNodeId: "hub", dist: 10, tiles: 10, body: { work: 0, carry: 4, move: 2 }, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("upgrade", "W0N0", { spawnNodeId: "hub", supply: flow("energy", "ctrl", 10), controllerNodeId: "ctrl", eachCap: 15, dist: 1, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("work", "W0N0", { spawnNodeId: "hub", sourceNodeId: "src", controllerNodeId: "ctrl", dist: 5, feedSpawn: false, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("build", "W0N0", { spawnNodeId: "hub", supply: flow("energy", "hub", 10), site, dist: 5, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("repair", "W0N0", { spawnNodeId: "hub", supply: flow("energy", "hub", 10), dist: 5, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("reserve", "W0N0", { spawnNodeId: "hub", controllerNodeId: "ctrl", sources: 2, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("fill", "W0N0", { spawnNodeId: "hub", supply: flow("energy", "hub", 10), dist: 3, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("mineMineral", "W0N0", { spawnNodeId: "hub", mineralNodeId: "min:m1", mineralRate: 5, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("haulMineral", "W0N0", { spawnNodeId: "hub", supply: flow("mineral", "min:m1", 5), toNodeId: "hub", dist: 10, fuel: 0, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("minHaul", "W0N0", { spawnNodeId: "hub", terminalNodeId: "term", dist: 5, resources: ["H" as ResourceConstant], fuel: 0, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("react", "W0N0", { spawnNodeId: "hub", labNodeId: "labs", goal: null, rate: 2, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("claim", "W0N0", { spawnNodeId: "hub", controllerNodeId: "ctrl", body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("scout", "W0N0", { spawnNodeId: "hub", homeNodeId: "hub", body: { work: 0, carry: 0, move: 1 }, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("cross", "W0N0", { spawnNodeId: "hub", to: "shard1:W1N1", trade: "claim", body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("guard", "W0N0", { spawnNodeId: "hub", room: "W1N0", body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("clearCore", "W0N0", { spawnNodeId: "hub", room: "W1N0", x: 25, y: 25, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("breach", "W0N0", { spawnNodeId: "hub", sourceNodeId: "src", wall: { x: 10, y: 10 }, hits: 10000, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
        makeCrewedOp("hunt", "W0N0", { spawnNodeId: "hub", room: "W1N0", lairs: 3, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1]
      ];
      const expectedKinds = Object.keys(OP_TYPES).filter(k => OP_TYPES[k as keyof typeof OP_TYPES].actor === "creep").sort();
      assert.deepEqual(
        creepOps.map(o => o.kind).sort(),
        expectedKinds
      );
      for (const op of creepOps) {
        const s = scoreAt(op, []);
        assert.equal(s.cpuPerBody, 0, `${op.kind} cpuPerBody`);
        for (const f of s.gives) assert.equal(f.rate, 0, `${op.kind} ${f.good}@${f.at}`);
      }
    });

    it("handles multi-flow gives when gives[0].rate is zero and respects per-body salvage", () => {
      const zeroBody = { work: 0, carry: 0, move: 1 };
      const [, breachZero] = makeCrewedOp(
        "breach",
        "W0N0",
        { spawnNodeId: "hub", sourceNodeId: "src", wall: { x: 10, y: 10 }, hits: 10000, body: zeroBody, count: 1, walk: 10 },
        { priority: 1, replaceLead: 0 }
      );
      const realBreaker = { work: 4, carry: 0, move: 1 };
      const bScore = scoreAt(breachZero, [realBreaker]);
      assert.equal(bScore.gives[0].rate, 200);
      assert.equal(bScore.gives[1]!.rate, 1);

      const [, breachSplit] = makeCrewedOp(
        "breach",
        "W0N0",
        { spawnNodeId: "hub", sourceNodeId: "src", wall: { x: 10, y: 10 }, hits: 10000, body: realBreaker, count: 1, walk: 10 },
        { priority: 1, replaceLead: 0 }
      );
      const splitScore = scoreAt(breachSplit, [
        { work: 2, carry: 0, move: 1 },
        { work: 2, carry: 0, move: 1 }
      ]);
      assert.equal(splitScore.gives[0].rate, 200);
      assert.equal(splitScore.gives[1]!.rate, 0);

      const [, workZero] = makeCrewedOp(
        "work",
        "W0N0",
        {
          spawnNodeId: "hub",
          sourceNodeId: "src",
          controllerNodeId: "ctrl",
          dist: 5,
          feedSpawn: false,
          body: zeroBody,
          count: 1,
          walk: 10
        },
        { priority: 1, replaceLead: 0 }
      );
      const realWork = { work: 2, carry: 2, move: 2 };
      const wScore = scoreAt(workZero, [realWork]);
      assert.isAbove(wScore.gives[0].rate, 0);
      assert.isAbove(wScore.gives[1]!.rate, 0);
      assert.isFalse(Number.isNaN(wScore.gives[0].rate));
      assert.isFalse(Number.isNaN(wScore.gives[1]!.rate));

      const [, mineZeroCap] = makeMine("src", 0, 1);
      assert.equal(scoreAt(mineZeroCap, [{ work: 5, carry: 0, move: 1 }]).gives[0].rate, 0);
    });
  });
});
