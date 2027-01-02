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
        makeCrewedOp("scavenge", "W0N0", { room: "W1N0", spawnNodeId: "hub", supply: flow("energy", "src", 10), toNodeId: "hub", dist: 10, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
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
        makeCrewedOp("breach", "W0N0", { spawnNodeId: "hub", nodeId: "src", wall: { x: 10, y: 10 }, hits: 10000, body, count: 1, walk: 10 }, { priority: 1, replaceLead: 0 })[1],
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
        { spawnNodeId: "hub", nodeId: "src", wall: { x: 10, y: 10 }, hits: 10000, body: zeroBody, count: 1, walk: 10 },
        { priority: 1, replaceLead: 0 }
      );
      const realBreaker = { work: 4, carry: 0, move: 1 };
      const bScore = scoreAt(breachZero, [realBreaker]);
      assert.equal(bScore.gives[0].rate, 200);
      assert.equal(bScore.gives[1]!.rate, 1);

      const [, breachSplit] = makeCrewedOp(
        "breach",
        "W0N0",
        { spawnNodeId: "hub", nodeId: "src", wall: { x: 10, y: 10 }, hits: 10000, body: realBreaker, count: 1, walk: 10 },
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

  describe("keeper evasion and in-transit cargo conservation", () => {
    it("conserves in-transit hauler energy and haulMineral cargo plus shipping energy across pickup and delivery windows", () => {
      const [, mine] = makeMine("src", 12, 1, { work: 6, carry: 0, move: 1 });
      const [, haul] = makeCrewedOp(
        "haul",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("energy", "src", 30),
          toNodeId: "hub",
          body: { work: 0, carry: 24, move: 24 },
          count: 1,
          walk: 5,
          dist: 10
        },
        { priority: 100, replaceLead: 0 }
      );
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
          walk: 10
        },
        { priority: 80, replaceLead: 0 }
      );
      const [, haulMin] = makeCrewedOp(
        "haulMineral",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("mineral", "min:m1", 20),
          toNodeId: "hub",
          body: { work: 0, carry: 10, move: 10 },
          count: 1,
          walk: 10,
          dist: 10,
          fuel: 0
        },
        { priority: 75, replaceLead: 0 }
      );
      const [, feedHub] = makeCrewedOp(
        "haul",
        "W0N0",
        {
          spawnNodeId: "hub",
          supply: flow("energy", "hub", 20),
          toNodeId: "ctrl",
          body: { work: 0, carry: 4, move: 4 },
          count: 1,
          walk: 5,
          dist: 5
        },
        { priority: 60, replaceLead: 0 }
      );

      const onStation = new Map([
        [mine.id, [mine.body]],
        [haul.id, [haul.body]],
        [mineMin.id, [mineMin.body]],
        [haulMin.id, [haulMin.body]],
        [feedHub.id, [feedHub.body]]
      ]);

      const pickup = openLedger(0, 7, 0);
      for (let t = 0; t < 100; t++) {
        const cargoE = t === 0 ? 0 : 1200;
        const cargoM = t === 0 ? 0 : 500;
        const shipE = t === 0 ? 0 : 200;
        bookPlan(pickup, [mine, haul, mineMin, haulMin, feedHub], 0, onStation, {
          "energy@src": cargoE,
          "mineral@min:m1": cargoM,
          "energy@hub": (t === 0 ? 1000 : 800) + shipE
        });
        bookRun(pickup, mine, { gave: [amount("energy", "src", 12)], cpu: 0.1 });
        bookRun(pickup, haul, { gave: [], cpu: 0.1 });
        bookRun(pickup, mineMin, { gave: [amount("mineral", "min:m1", 5)], cpu: 0.1 });
        bookRun(pickup, haulMin, { gave: [], cpu: 0.1 });
      }
      const pVars = reconcile(pickup);
      const pHaul = pVars.find(v => v.id === haul.id)!;
      const pHaulMin = pVars.find(v => v.id === haulMin.id)!;
      const pFeedHub = pVars.find(v => v.id === feedHub.id)!;
      assert.closeTo(pHaul.planned, 0, 1e-9);
      assert.closeTo(pHaul.actual, 0, 1e-9);
      assert.closeTo(pHaulMin.planned, 0, 1e-9);
      assert.closeTo(pHaulMin.actual, 0, 1e-9);
      assert.closeTo(pFeedHub.planned, 0, 1e-9);

      const delivery = openLedger(100, 7, 0);
      for (let t = 0; t < 100; t++) {
        const cargoE = t === 0 ? 1200 : 0;
        const cargoM = t === 0 ? 500 : 0;
        const shipE = t === 0 ? 200 : 0;
        bookPlan(delivery, [mine, haul, mineMin, haulMin, feedHub], 0, onStation, {
          "energy@src": cargoE,
          "mineral@min:m1": cargoM,
          "energy@hub": 1000 + shipE
        });
        bookRun(delivery, mine, { gave: [amount("energy", "src", 12)], cpu: 0.1 });
        bookRun(delivery, haul, { gave: [amount("energy", "hub", t === 0 ? 1212 : 12)], cpu: 0.1 });
        bookRun(delivery, mineMin, { gave: [amount("mineral", "min:m1", 5)], cpu: 0.1 });
        bookRun(delivery, haulMin, { gave: [amount("mineral", "hub", t === 0 ? 505 : 5)], cpu: 0.1 });
      }
      const dVars = reconcile(delivery);
      const dHaul = dVars.find(v => v.id === haul.id)!;
      const dHaulMin = dVars.find(v => v.id === haulMin.id)!;
      assert.closeTo(dHaul.planned, 24, 1e-9);
      assert.closeTo(dHaul.ratio, 1, 1e-9);
      assert.closeTo(dHaulMin.planned, 10, 1e-9);
      assert.closeTo(dHaulMin.ratio, 1, 1e-9);
    });

    describe("main loop integration", () => {
      const constants = require("@screeps/common/lib/constants");
      const g = global as Record<string, unknown>;
      const savedKeys = [...Object.keys(constants), "Game", "Memory", "Creep", "PathFinder", "RoomPosition"];
      const saved: Record<string, unknown> = {};

      beforeEach(() => {
        for (const k of savedKeys) saved[k] = g[k];
        Object.assign(g, constants);
      });

      afterEach(() => {
        for (const k of savedKeys) {
          if (saved[k] === undefined) delete g[k];
          else g[k] = saved[k];
        }
      });

      function setupLoopHarness(opts: {
        hostiles?: unknown[];
        raids?: Record<string, { until: number; hits: number; shots: number; heal: number; npc: boolean }>;
        remoteRooms?: Record<string, { x: number; y: number }>;
        mineralBuffered?: number;
        spawnBuffered?: number;
        energyAvailable?: number;
      }) {
        const fixture = require("../fixtures/real-rooms/shard0-W7S25.json") as {
          terrain: string[];
          objects: Array<{
            type: string;
            x: number;
            y: number;
            attributes?: { mineralType?: ResourceConstant; density?: number };
          }>;
        };
        const tile: Record<string, number> = { ".": 0, "#": 1, "~": 2 };
        const flat: number[] = [];
        for (const row of fixture.terrain) for (const ch of row) flat.push(tile[ch] ?? 1);
        const mkPos = (roomName: string, x: number, y: number) => ({
          x,
          y,
          roomName,
          inRangeTo: (ox: number, oy: number, r: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy)) <= r,
          getRangeTo: (ox: number, oy: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy)),
          getDirectionTo: () => 1,
          isEqualTo: (ox: number, oy: number) => x === ox && y === oy,
          isNearTo: (ox: number, oy: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy)) <= 1,
          findClosestByPath: () => null
        });
        const mkStore = (items: Record<string, number>, cap = 1000) => {
          const total = Object.values(items).reduce((s, n) => s + n, 0);
          return {
            ...items,
            getUsedCapacity: (r?: string) => (r === undefined ? total : items[r] ?? 0),
            getFreeCapacity: (r?: string) => Math.max(0, cap - (r === undefined ? total : items[r] ?? 0)),
            getCapacity: () => cap
          };
        };
        const ctrlRaw = fixture.objects.find(o => o.type === "controller")!;
        const srcRaw = fixture.objects.find(o => o.type === "source")!;
        const minRaw = fixture.objects.find(o => o.type === "mineral")!;
        const spawnObj = {
          id: "sp_S1",
          name: "S1",
          owner: { username: "me" },
          structureType: constants.STRUCTURE_SPAWN,
          pos: mkPos("W7S25", 25, 25),
          store: mkStore({ [constants.RESOURCE_ENERGY]: opts.spawnBuffered ?? 300 }, 300),
          isActive: () => true,
          spawnCreep: () => constants.ERR_BUSY,
          spawning: null
        };
        const ctrlObj = {
          id: "ctrl_W7S25",
          my: true,
          owner: { username: "me" },
          level: 7,
          progress: 0,
          progressTotal: 100000,
          ticksToDowngrade: 20000,
          pos: mkPos("W7S25", ctrlRaw.x, ctrlRaw.y)
        };
        const srcObj = {
          id: "W7S25_0",
          pos: mkPos("W7S25", srcRaw.x, srcRaw.y),
          energy: 3000,
          energyCapacity: 3000
        };
        const minObj = {
          id: "min_W7S25_0",
          pos: mkPos("W7S25", minRaw.x, minRaw.y),
          mineralType: minRaw.attributes!.mineralType!,
          density: minRaw.attributes!.density ?? 3,
          mineralAmount: 70000
        };
        const minContainer = opts.mineralBuffered
          ? {
              id: "cont_min",
              structureType: constants.STRUCTURE_CONTAINER,
              pos: mkPos("W7S25", minRaw.x + 1, minRaw.y),
              store: mkStore({ [minObj.mineralType]: opts.mineralBuffered }, 2000)
            }
          : null;
        const energyAvail = opts.energyAvailable ?? 300;
        const structures = [spawnObj, ...(minContainer ? [minContainer] : [])];
        const creeps: Record<string, unknown> = {};
        const roomCreeps: unknown[] = [];
        const findMap: Record<number, unknown[]> = {
          [constants.FIND_SOURCES]: [srcObj],
          [constants.FIND_MY_SPAWNS]: [spawnObj],
          [constants.FIND_MY_STRUCTURES]: [spawnObj],
          [constants.FIND_STRUCTURES]: structures,
          [constants.FIND_DROPPED_RESOURCES]: [],
          [constants.FIND_MY_CONSTRUCTION_SITES]: [],
          [constants.FIND_HOSTILE_CREEPS]: opts.hostiles ?? [],
          [constants.FIND_MINERALS]: [minObj],
          [constants.FIND_MY_CREEPS]: roomCreeps,
          [constants.FIND_TOMBSTONES]: []
        };
        const room = {
          name: "W7S25",
          controller: ctrlObj,
          energyAvailable: energyAvail,
          energyCapacityAvailable: 5600,
          storage: undefined,
          terminal: undefined,
          find: (type: number) => findMap[type] ?? [],
          lookForAt: () => [],
          lookForAtArea: () => [],
          getEventLog: () => [],
          createConstructionSite: () => 0,
          getTerrain: () => ({ get: (x: number, y: number) => flat[y * 50 + x] ?? 1 })
        };
        const rooms: Record<string, unknown> = { W7S25: room };
        const terrains: Record<string, number[]> = { W7S25: flat };
        if (opts.hostiles && opts.hostiles.length > 0) {
          const kFix = require("../fixtures/real-rooms/shard0-W6S25.json") as {
            terrain: string[];
            objects: Array<{ type: string; x: number; y: number }>;
          };
          const kFlat: number[] = [];
          for (const row of kFix.terrain) for (const ch of row) kFlat.push(tile[ch] ?? 1);
          terrains.W6S25 = kFlat;
          const kSources = kFix.objects
            .filter(o => o.type === "source")
            .map((o, i) => ({
              id: `W6S25_${i}`,
              pos: mkPos("W6S25", o.x, o.y),
              energy: 4000,
              energyCapacity: 4000
            }));
          const kLairs = kFix.objects
            .filter(o => o.type === "keeperLair")
            .map((o, i) => ({
              id: `lair_${i}`,
              structureType: constants.STRUCTURE_KEEPER_LAIR,
              pos: mkPos("W6S25", o.x, o.y),
              ticksToSpawn: 100
            }));
          const kFind: Record<number, unknown[]> = {
            [constants.FIND_SOURCES]: kSources,
            [constants.FIND_MY_SPAWNS]: [],
            [constants.FIND_MY_STRUCTURES]: [],
            [constants.FIND_STRUCTURES]: kLairs,
            [constants.FIND_DROPPED_RESOURCES]: [],
            [constants.FIND_MY_CONSTRUCTION_SITES]: [],
            [constants.FIND_HOSTILE_CREEPS]: opts.hostiles,
            [constants.FIND_MINERALS]: [],
            [constants.FIND_MY_CREEPS]: [],
            [constants.FIND_TOMBSTONES]: []
          };
          rooms.W6S25 = {
            name: "W6S25",
            controller: undefined,
            find: (type: number) => kFind[type] ?? [],
            lookForAt: () => [],
            lookForAtArea: () => [],
            getEventLog: () => [],
            createConstructionSite: () => 0,
            getTerrain: () => ({ get: (x: number, y: number) => kFlat[y * 50 + x] ?? 1 })
          };
        }
        const opsRooms: Record<string, unknown> = {};
        for (const [rm, raid] of Object.entries(opts.raids ?? {})) opsRooms[rm] = { raid };
        const opsWorld: Record<string, unknown> = {};
        for (const [rm, pt] of Object.entries(opts.remoteRooms ?? {})) {
          opsWorld[`src:${rm}_0`] = {
            id: `src:${rm}_0`,
            kind: "source",
            room: rm,
            x: pt.x,
            y: pt.y,
            spots: 1,
            energyCapacity: 3000
          };
          const raid = opts.raids?.[rm];
          const rFind: Record<number, unknown[]> = {
            [constants.FIND_SOURCES]: [
              { id: `${rm}_0`, pos: mkPos(rm, pt.x, pt.y), energy: 3000, energyCapacity: 3000 }
            ],
            [constants.FIND_HOSTILE_CREEPS]: raid
              ? [
                  {
                    id: `inv_${rm}`,
                    name: `Inv_${rm}`,
                    owner: { username: "Invader" },
                    pos: mkPos(rm, pt.x, pt.y),
                    body: [{ type: constants.RANGED_ATTACK, hits: 100 }],
                    getActiveBodyparts: (part: string) => (part === constants.RANGED_ATTACK ? 1 : 0),
                    hits: raid.hits,
                    hitsMax: raid.hits,
                    ticksToLive: 100
                  }
                ]
              : [],
            [constants.FIND_MY_SPAWNS]: [],
            [constants.FIND_MY_STRUCTURES]: [],
            [constants.FIND_STRUCTURES]: [],
            [constants.FIND_DROPPED_RESOURCES]: [],
            [constants.FIND_MY_CONSTRUCTION_SITES]: [],
            [constants.FIND_MINERALS]: [],
            [constants.FIND_MY_CREEPS]: [],
            [constants.FIND_TOMBSTONES]: [],
            [constants.FIND_EXIT_TOP]: [mkPos(rm, 25, 0)]
          };
          rooms[rm] = {
            name: rm,
            controller: undefined,
            find: (type: number) => rFind[type] ?? [],
            lookForAt: () => [],
            lookForAtArea: () => [],
            getEventLog: () => [],
            createConstructionSite: () => 0,
            getTerrain: () => ({ get: () => 0 })
          };
          terrains[rm] = new Array(2500).fill(0);
        }
        let cpuNow = 10;
        const { getOpsLedgers, getOpsPlans, resetEphemeralMemory } = require("../../src/ops/ambient");
        resetEphemeralMemory();
        const memory: Record<string, unknown> = { opsWorld, opsRooms, creeps: {} };
        g.Memory = memory;
        g.Creep = { prototype: { move: () => 0 } };
        g.RoomPosition = function (x: number, y: number, roomName: string) {
          return mkPos(roomName, x, y);
        };
        g.PathFinder = {
          CostMatrix: class {
            set() {}
            get() {
              return 0;
            }
          },
          search: () => ({ path: [mkPos("W6S25", 42, 41)], ops: 0, cost: 0, incomplete: false })
        };
        g.Game = {
          time: 500,
          rooms,
          creeps,
          spawns: { S1: spawnObj },
          gcl: { level: 4, progress: 0, progressTotal: 1000 },
          shard: { name: "shard0" },
          cpu: { bucket: 5000, limit: 20, getUsed: () => cpuNow },
          market: { orders: {}, credits: 0, getAllOrders: () => [], getHistory: () => [] },
          map: {
            describeExits: (rn: string) =>
              rn === "W7S25"
                ? { 3: "W6S25", 5: "W7S26" }
                : rn === "W6S25"
                ? { 7: "W7S25" }
                : rn === "W7S26"
                ? { 1: "W7S25" }
                : {},
            findRoute: (from: string, to: string) =>
              from === "W7S26" && to === "W7S25" ? [{ exit: constants.FIND_EXIT_TOP, room: "W7S25" }] : [],
            getRoomStatus: () => ({ status: "normal" }),
            getRoomTerrain: (rn: string) => ({
              get: (x: number, y: number) => (terrains[rn] ?? flat)[y * 50 + x] ?? 1
            })
          }
        };

        const addCreep = (cfg: {
          name: string;
          job: string;
          roomName: string;
          x: number;
          y: number;
          store: Record<string, number>;
          onAction?: () => void;
          memory?: Record<string, unknown>;
        }) => {
          const creep = {
            id: cfg.name,
            name: cfg.name,
            my: true,
            spawning: false,
            ticksToLive: 1400,
            fatigue: 0,
            room: rooms[cfg.roomName] ?? room,
            pos: mkPos(cfg.roomName, cfg.x, cfg.y),
            store: mkStore(cfg.store),
            memory: { job: cfg.job, opRoom: "W7S25", arrived: true, ...(cfg.memory ?? {}) },
            getActiveBodyparts: (part: string) => (part === constants.CARRY || part === constants.MOVE ? 4 : 0),
            move: () => {
              cfg.onAction?.();
              return 0;
            },
            moveTo: () => {
              cfg.onAction?.();
              return 0;
            },
            transfer: () => constants.ERR_NOT_IN_RANGE,
            withdraw: () => constants.ERR_NOT_IN_RANGE,
            pickup: () => constants.ERR_NOT_IN_RANGE,
            harvest: () => constants.ERR_NOT_IN_RANGE
          };
          creeps[cfg.name] = creep;
          roomCreeps.push(creep);
          return creep;
        };

        return {
          memory,
          opsPlans: getOpsPlans() as Record<string, unknown>,
          getOpsLedgers: () => getOpsLedgers() as Record<string, RoomLedger>,
          mkPos,
          addCreep,
          bumpCpu: (delta: number) => {
            cpuNow += delta;
          }
        };
      }

      it("books bodyTicks, cpu, and idleTicks (not waitTicks) when creeps evade keepers or retreat from raids", () => {
        const keeperPos = { x: 40, y: 41, roomName: "W6S25" };
        const harness = setupLoopHarness({
          hostiles: [
            {
              id: "keeper_1",
              name: "Keeper1",
              owner: { username: "Source Keeper" },
              pos: {
                ...keeperPos,
                inRangeTo: (ox: number, oy: number, r: number) =>
                  Math.max(Math.abs(keeperPos.x - ox), Math.abs(keeperPos.y - oy)) <= r,
                getRangeTo: (ox: number, oy: number) =>
                  Math.max(Math.abs(keeperPos.x - ox), Math.abs(keeperPos.y - oy))
              },
              body: [{ type: constants.RANGED_ATTACK, hits: 100 }],
              hits: 100,
              hitsMax: 100
            }
          ],
          raids: { W7S26: { until: 600, hits: 100, shots: 10, heal: 0, npc: true } },
          remoteRooms: { W7S26: { x: 20, y: 20 } }
        });
        const [, hunt] = makeCrewedOp(
          "hunt",
          "W7S25",
          {
            spawnNodeId: "spawn:W7S25",
            room: "W6S25",
            lairs: 3,
            body: { work: 0, carry: 0, move: 25, attack: 20, heal: 5 },
            count: 1,
            walk: 20
          },
          { priority: 110, replaceLead: 0 }
        );
        const [, haulPeril] = makeCrewedOp(
          "haul",
          "W7S25",
          {
            spawnNodeId: "spawn:W7S25",
            supply: flow("energy", "src:W6S25_0", 10),
            toNodeId: "spawn:W7S25",
            body: { work: 0, carry: 4, move: 4 },
            count: 1,
            walk: 5,
            dist: 10
          },
          { priority: 100, replaceLead: 0, heartbeat: true }
        );
        const [, haulRetreat] = makeCrewedOp(
          "haul",
          "W7S25",
          {
            spawnNodeId: "spawn:W7S25",
            supply: flow("energy", "src:W7S26_0", 10),
            toNodeId: "spawn:W7S25",
            body: { work: 0, carry: 4, move: 4 },
            count: 1,
            walk: 10,
            dist: 20
          },
          { priority: 90, replaceLead: 0 }
        );
        harness.opsPlans.W7S25 = {
          room: "W7S25",
          tick: 500,
          ops: [hunt, haulPeril, haulRetreat],
          expectedCpEt: 0
        };
        harness.addCreep({
          name: "c_peril",
          job: haulPeril.id,
          roomName: "W6S25",
          x: 41,
          y: 41,
          store: {},
          onAction: () => harness.bumpCpu(0.35)
        });
        harness.addCreep({
          name: "c_retreat",
          job: haulRetreat.id,
          roomName: "W7S26",
          x: 20,
          y: 20,
          store: {},
          onAction: () => harness.bumpCpu(0.42)
        });

        const { loop } = require("../../src/ops/main");
        loop();

        const ledger = harness.getOpsLedgers().W7S25;
        assert.isDefined(ledger);
        const perilRow = ledger!.rows[haulPeril.id];
        const retreatRow = ledger!.rows[haulRetreat.id];
        assert.equal(perilRow.bodyTicks, 1);
        assert.equal(perilRow.idleTicks, 1);
        assert.equal(perilRow.waitTicks, 0);
        assert.closeTo(perilRow.cpu, 0.35, 1e-9);
        assert.equal(retreatRow.bodyTicks, 1);
        assert.equal(retreatRow.idleTicks, 1);
        assert.equal(retreatRow.waitTicks, 0);
        assert.closeTo(retreatRow.cpu, 0.42, 1e-9);
      });

      it("adds in-transit haul, roadHaul, and haulMineral cargo and shipping energy into bookPlan stock", () => {
        const harness = setupLoopHarness({ mineralBuffered: 120, spawnBuffered: 0, energyAvailable: 300 });
        const [, haul] = makeCrewedOp(
          "haul",
          "W7S25",
          {
            spawnNodeId: "spawn:W7S25",
            supply: flow("energy", "src:W7S25_0", 10),
            toNodeId: "spawn:W7S25",
            body: { work: 0, carry: 4, move: 4 },
            count: 1,
            walk: 5,
            dist: 10
          },
          { priority: 100, replaceLead: 0, heartbeat: true }
        );
        const [, roadHaul] = makeCrewedOp(
          "roadHaul",
          "W7S25",
          {
            spawnNodeId: "spawn:W7S25",
            supply: flow("energy", "src:unseen", 10),
            toNodeId: "spawn:W7S25",
            tiles: 10,
            body: { work: 0, carry: 4, move: 2 },
            count: 1,
            walk: 5,
            dist: 10
          },
          { priority: 95, replaceLead: 0 }
        );
        const [, haulMin] = makeCrewedOp(
          "haulMineral",
          "W7S25",
          {
            spawnNodeId: "spawn:W7S25",
            supply: flow("mineral", "min:min_W7S25_0", 5),
            toNodeId: "spawn:W7S25",
            body: { work: 0, carry: 4, move: 4 },
            count: 1,
            walk: 5,
            dist: 10,
            fuel: 1000
          },
          { priority: 80, replaceLead: 0 }
        );
        const [, haulMinUnseen] = makeCrewedOp(
          "haulMineral",
          "W7S25",
          {
            spawnNodeId: "spawn:W7S25",
            supply: flow("mineral", "min:unseen", 5),
            toNodeId: "spawn:W7S25",
            body: { work: 0, carry: 4, move: 4 },
            count: 1,
            walk: 5,
            dist: 10,
            fuel: 0
          },
          { priority: 75, replaceLead: 0 }
        );
        harness.opsPlans.W7S25 = {
          room: "W7S25",
          tick: 500,
          ops: [haul, roadHaul, haulMin, haulMinUnseen],
          expectedCpEt: 0
        };
        harness.addCreep({
          name: "c_haul",
          job: haul.id,
          roomName: "W7S25",
          x: 20,
          y: 25,
          store: { [constants.RESOURCE_ENERGY]: 300 },
          memory: { d: true }
        });
        harness.addCreep({
          name: "c_road",
          job: roadHaul.id,
          roomName: "W7S25",
          x: 21,
          y: 25,
          store: { [constants.RESOURCE_ENERGY]: 250 },
          memory: { d: true }
        });
        harness.addCreep({
          name: "c_min",
          job: haulMin.id,
          roomName: "W7S25",
          x: 22,
          y: 25,
          store: { Z: 150, [constants.RESOURCE_ENERGY]: 80 },
          memory: { d: true }
        });
        harness.addCreep({
          name: "c_min_unseen",
          job: haulMinUnseen.id,
          roomName: "W7S25",
          x: 23,
          y: 25,
          store: { H: 60 },
          memory: { d: true }
        });

        const { loop } = require("../../src/ops/main");
        loop();

        const stock = harness.getOpsLedgers().W7S25?.stockTo;
        assert.isDefined(stock);
        assert.equal(stock!["energy@src:W7S25_0"], 300);
        assert.equal(stock!["energy@src:unseen"], 250);
        assert.equal(stock!["mineral@min:min_W7S25_0"], 270);
        assert.equal(stock!["mineral@min:unseen"], 60);
        assert.equal(stock!["energy@spawn:W7S25"], 380);
      });
    });
  });
});

