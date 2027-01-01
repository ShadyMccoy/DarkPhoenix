import { assert } from "chai";
import { amount, flow } from "../../src/ops/flow";
import { makeCrewedOp, makeOp } from "../../src/ops/kinds";
import { bookPlan, bookRun, bookSpawn, openLedger, reconcile } from "../../src/ops/ledger";
import { INTENT_CPU } from "../../src/ops/defs/shared";
import { towerOp } from "../../src/ops/defs/tower";
import { MEND_EVERY, towerMend } from "../../src/ops/upkeep";
import { propose } from "../../src/ops/sites";

Object.assign(global, require("@screeps/common/lib/constants"));

describe("variance-diag-fix", () => {
  describe("link teller planned rate cap in reconcile", () => {
    const TICKS = 100;

    function makeTellerOp(place: string, tFlow: number) {
      return makeCrewedOp(
        "haul",
        "W4S27",
        {
          spawnNodeId: place,
          supply: flow("energy", place, tFlow),
          toNodeId: place,
          body: { work: 0, carry: 4, move: 0 },
          count: 1,
          walk: 0,
          dist: 2
        },
        { priority: 460, replaceLead: 0 }
      );
    }

    it("caps hub teller planned rate to inbound link deliveries plus reachable outbound link flow (including lower-prio draws)", () => {
      const place = "spawn:W4S27";
      const [hire, teller] = makeTellerOp(place, 50);
      const [, remoteHaul] = makeCrewedOp(
        "haul",
        "W4S27",
        {
          spawnNodeId: place,
          supply: flow("energy", "src:1", 10),
          toNodeId: place,
          body: { work: 0, carry: 4, move: 4 },
          count: 1,
          walk: 5,
          dist: 10
        },
        { priority: 400, replaceLead: 0 }
      );
      const inLink = makeOp(
        "link",
        "W4S27",
        { supply: flow("energy", "src:2", 10), toNodeId: place, range: 10 },
        { priority: 450, replaceLead: 0 }
      );
      const outLink = makeOp(
        "link",
        "W4S27",
        { supply: flow("energy", place, 40), toNodeId: "ctrl:W4S27", range: 20 },
        { priority: 200, replaceLead: 0 }
      );
      const roadSite = propose("W4S27", {
        structureType: STRUCTURE_ROAD,
        x: 10,
        y: 10,
        forNodeId: "src:1",
        gainEt: 1,
        why: ""
      });
      const [, roadBuild] = makeCrewedOp(
        "build",
        "W4S27",
        {
          spawnNodeId: place,
          supply: flow("energy", place, 10),
          site: roadSite,
          body: { work: 2, carry: 2, move: 2 },
          count: 1,
          walk: 5,
          dist: 5
        },
        { priority: 190, replaceLead: 0 }
      );

      const spawnHire = {
        ...hire,
        inputs: { ...hire.inputs, body: { work: 5, carry: 0, move: 0 } }
      };
      const ops = [teller, spawnHire, remoteHaul, inLink, outLink, roadBuild];
      const onStation = new Map([
        [teller.id, [teller.body]],
        [remoteHaul.id, [remoteHaul.body]],
        [roadBuild.id, [roadBuild.body]]
      ]);
      const ledger = openLedger(0, 5, 0);
      for (let t = 0; t < TICKS; t++) {
        bookPlan(ledger, ops, 0, onStation, { [place]: 10000 });
        bookRun(ledger, remoteHaul, { gave: [amount("energy", place, 10)], cpu: 0.1 });
        bookRun(ledger, inLink, { gave: [amount("energy", place, 10)], cpu: 0.02 });
        bookRun(ledger, roadBuild, { gave: [amount("progress", roadSite.id, 4)], cpu: 0.1 });
        bookRun(ledger, outLink, { gave: [amount("energy", "ctrl:W4S27", 11 * 0.97)], cpu: 0.02 });
        bookRun(ledger, teller, { gave: [amount("energy", place, 21)], cpu: 0.05 });
      }
      bookSpawn(ledger, spawnHire);

      const vars = reconcile(ledger);
      const vTeller = vars.find(v => v.id === teller.id)!;
      assert.closeTo(vTeller.planned, 21, 1e-6);
      assert.closeTo(vTeller.actual, 21, 1e-6);
      assert.closeTo(vTeller.ratio, 1, 1e-6);

      const haulRows = vars.filter(v => v.kind === "haul");
      const aggActual = haulRows.reduce((n, v) => n + v.actual, 0);
      const aggPlanned = haulRows.reduce((n, v) => n + v.planned, 0);
      assert.closeTo(aggActual / aggPlanned, 1, 0.05);
    });

    it("accounts for storage accumulation and drawdown in teller outbound cap", () => {
      const place = "spawn:W4S27";
      const runWithStock = (startStock: number, endStock: number, outActualGross: number) => {
        const [, teller] = makeTellerOp(place, 50);
        const [, remoteHaul] = makeCrewedOp(
          "haul",
          "W4S27",
          {
            spawnNodeId: place,
            supply: flow("energy", "src:1", 20),
            toNodeId: place,
            body: { work: 0, carry: 8, move: 8 },
            count: 1,
            walk: 5,
            dist: 10
          },
          { priority: 400, replaceLead: 0 }
        );
        const outLink = makeOp(
          "link",
          "W4S27",
          { supply: flow("energy", place, 40), toNodeId: "ctrl:W4S27", range: 20 },
          { priority: 200, replaceLead: 0 }
        );
        const ops = [teller, remoteHaul, outLink];
        const onStation = new Map([
          [teller.id, [teller.body]],
          [remoteHaul.id, [remoteHaul.body]]
        ]);
        const ledger = openLedger(0, 5, 0);
        for (let t = 0; t < TICKS; t++) {
          const stockVal = t === 0 ? startStock : t === TICKS - 1 ? endStock : startStock;
          bookPlan(ledger, ops, 0, onStation, { [place]: stockVal });
          bookRun(ledger, remoteHaul, { gave: [amount("energy", place, 20)], cpu: 0.1 });
          bookRun(ledger, outLink, { gave: [amount("energy", "ctrl:W4S27", outActualGross * 0.97)], cpu: 0.02 });
          bookRun(ledger, teller, { gave: [amount("energy", place, outActualGross)], cpu: 0.05 });
        }
        return reconcile(ledger).find(v => v.id === teller.id)!;
      };

      const piled = runWithStock(10000, 10900, 11);
      assert.closeTo(piled.planned, 11, 1e-6);
      assert.closeTo(piled.ratio, 1, 1e-6);

      const drawn = runWithStock(13000, 10000, 40);
      assert.closeTo(drawn.planned, 40, 1e-6);
      assert.closeTo(drawn.ratio, 1, 1e-6);
    });

    it("caps inbound-only teller to actual inbound link deliveries", () => {
      const place = "spawn:W4S27";
      const [, teller] = makeTellerOp(place, 10);
      const inLink = makeOp(
        "link",
        "W4S27",
        { supply: flow("energy", "src:1", 10), toNodeId: place, range: 10 },
        { priority: 450, replaceLead: 0 }
      );
      const ledger = openLedger(0, 5, 0);
      const onStation = new Map([[teller.id, [teller.body]]]);
      for (let t = 0; t < TICKS; t++) {
        bookPlan(ledger, [teller, inLink], 0, onStation, { [place]: 1000 });
        bookRun(ledger, inLink, { gave: [amount("energy", place, 6)], cpu: 0.02 });
        bookRun(ledger, teller, { gave: [amount("energy", place, 6)], cpu: 0.05 });
      }
      const v = reconcile(ledger).find(r => r.id === teller.id)!;
      assert.closeTo(v.planned, 6, 1e-6);
      assert.closeTo(v.ratio, 1, 1e-6);
    });

    it("still exposes a broken teller when energy is available at spawn", () => {
      const place = "spawn:W4S27";
      const [, teller] = makeTellerOp(place, 50);
      const [, remoteHaul] = makeCrewedOp(
        "haul",
        "W4S27",
        {
          spawnNodeId: place,
          supply: flow("energy", "src:1", 10),
          toNodeId: place,
          body: { work: 0, carry: 4, move: 4 },
          count: 1,
          walk: 5,
          dist: 10
        },
        { priority: 400, replaceLead: 0 }
      );
      const inLink = makeOp(
        "link",
        "W4S27",
        { supply: flow("energy", "src:2", 10), toNodeId: place, range: 10 },
        { priority: 450, replaceLead: 0 }
      );
      const outLink = makeOp(
        "link",
        "W4S27",
        { supply: flow("energy", place, 40), toNodeId: "ctrl:W4S27", range: 20 },
        { priority: 200, replaceLead: 0 }
      );
      const ledger = openLedger(0, 5, 0);
      const ops = [teller, remoteHaul, inLink, outLink];
      const onStation = new Map([
        [teller.id, [teller.body]],
        [remoteHaul.id, [remoteHaul.body]]
      ]);
      for (let t = 0; t < TICKS; t++) {
        bookPlan(ledger, ops, 0, onStation, { [place]: 10000 });
        bookRun(ledger, remoteHaul, { gave: [amount("energy", place, 10)], cpu: 0.1 });
        bookRun(ledger, inLink, { gave: [amount("energy", place, 10)], cpu: 0.02 });
        bookRun(ledger, outLink, { gave: [], cpu: 0.01 });
        bookRun(ledger, teller, { gave: [], cpu: 0.05 });
      }
      const v = reconcile(ledger).find(r => r.id === teller.id)!;
      assert.closeTo(v.planned, 30, 1e-6);
      assert.closeTo(v.actual, 0, 1e-6);
      assert.closeTo(v.ratio, 0, 1e-6);
    });

    it("does not double-count available energy across multiple outbound links", () => {
      const place = "spawn:W4S27";
      const [, teller] = makeTellerOp(place, 50);
      const [, remoteHaul] = makeCrewedOp(
        "haul",
        "W4S27",
        {
          spawnNodeId: place,
          supply: flow("energy", "src:1", 10),
          toNodeId: place,
          body: { work: 0, carry: 4, move: 4 },
          count: 1,
          walk: 5,
          dist: 10
        },
        { priority: 400, replaceLead: 0 }
      );
      const outA = makeOp(
        "link",
        "W4S27",
        { supply: flow("energy", place, 25), toNodeId: "ctrl:W4S27", range: 20 },
        { priority: 200, replaceLead: 0 }
      );
      const outB = makeOp(
        "link",
        "W4S27",
        { supply: flow("energy", place, 25), toNodeId: "relay:1", range: 20 },
        { priority: 210, replaceLead: 0 }
      );
      const ledger = openLedger(0, 6, 0);
      const ops = [teller, remoteHaul, outA, outB];
      const onStation = new Map([
        [teller.id, [teller.body]],
        [remoteHaul.id, [remoteHaul.body]]
      ]);
      for (let t = 0; t < TICKS; t++) {
        bookPlan(ledger, ops, 0, onStation, { [place]: 10000 });
        bookRun(ledger, remoteHaul, { gave: [amount("energy", place, 10)], cpu: 0.1 });
        bookRun(ledger, teller, { gave: [amount("energy", place, 10)], cpu: 0.05 });
      }
      const v = reconcile(ledger).find(r => r.id === teller.id)!;
      assert.closeTo(v.planned, 10, 1e-6);
      assert.closeTo(v.ratio, 1, 1e-6);
    });

    it("leaves self-haul planned rate untouched when no link ops exist in the ledger", () => {
      const place = "spawn:W4S27";
      const [, teller] = makeTellerOp(place, 20);
      const ledger = openLedger(0, 5, 0);
      bookPlan(ledger, [teller], 0, new Map([[teller.id, [teller.body]]]));
      const [v] = reconcile(ledger);
      assert.closeTo(v.planned, 20, 1e-6);
    });
  });

  describe("peacetime tower plannedCpu accounting", () => {
    it("prices zero-decay peacetime towers at zero intent cpu regardless of tower count", () => {
      const s1 = towerOp.score({ room: "W0N0", count: 1, raided: false, decay: 0 });
      const s6 = towerOp.score({ room: "W0N0", count: 6, raided: false, decay: 0 });
      assert.strictEqual(s1.cpuPerBody, 0);
      assert.strictEqual(s6.cpuPerBody, 0);
    });

    it("prices peacetime tower cpu proportionally to expected mend shots capped at one tower per MEND_EVERY ticks", () => {
      const mendMax = towerMend(0);
      const moderate = towerOp.score({ room: "W0N0", count: 2, raided: false, decay: 100 });
      assert.closeTo(moderate.cpuPerBody, (INTENT_CPU * 100) / mendMax, 1e-9);

      const heavy = towerOp.score({ room: "W0N0", count: 6, raided: false, decay: 1000 });
      assert.closeTo(heavy.cpuPerBody, INTENT_CPU / MEND_EVERY, 1e-9);

      const op = makeOp("tower", "W0N0", { room: "W0N0", count: 2, raided: false, decay: 40 }, { priority: 600, replaceLead: 0 });
      const ledger = openLedger(0, 5, 0);
      bookPlan(ledger, [op], 0, new Map());
      const [v] = reconcile(ledger);
      assert.closeTo(v.plannedCpu, (INTENT_CPU * 40) / mendMax, 1e-9);
    });

    it("keeps combat tower cpu at INTENT_CPU * count when raided", () => {
      const raided = towerOp.score({ room: "W0N0", count: 3, raided: true, decay: 0 });
      assert.closeTo(raided.cpuPerBody, INTENT_CPU * 3, 1e-9);
    });
  });
});
