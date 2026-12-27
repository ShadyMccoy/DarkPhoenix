import { assert } from "chai";
import { firingPeriod, recipeChain } from "../../src/ops/labs";
import { opsBot } from "../sim/opsWorld";
/* eslint-disable @typescript-eslint/no-var-requires */
const { labWorld, runLabs, runLabStrip, labStamp } = require("../sim/labWorld");
const C = require("@screeps/common/lib/constants");

const LABS = [3, 4, 5, 6, 7, 8];
const STARTUP = 100;

const scope = global as any;

describe("ops labs: every lab keeps reacting", function () {
  this.timeout(120000);
  const bot = opsBot("ops-labs", "test/sim/labBot.ts");
  const saved = { REACTIONS: scope.REACTIONS, REACTION_TIME: scope.REACTION_TIME };
  before(() => Object.assign(scope, { REACTIONS: C.REACTIONS, REACTION_TIME: C.REACTION_TIME }));
  after(() => Object.assign(scope, saved));

  const world = (count: number, target: string, batch: number) =>
    labWorld({ botFile: bot.file, stamp: labStamp(count), count, target, batch });
  const clean = (errors: string[], r: any): void => {
    assert.deepEqual(r.failures.slice(0, 3), [], "the engine rejected an action");
    assert.deepEqual(errors.slice(0, 1), []);
  };
  const chainTime = (target: string, time: (product: string) => number): number =>
    recipeChain(target).reduce((sum, p) => sum + time(p), 0);

  let shortStrip: { errors: string[]; results: any[] } | null = null;
  const ensureShortStrip = () => {
    if (!shortStrip) {
      shortStrip = runLabStrip(bot.file, [
        ...LABS.map(count => ({ stamp: labStamp(count), count, target: "XLH2O", batch: 500, ticks: 6000, warmup: STARTUP })),
        { stamp: labStamp(8), count: 8, target: "XGH2O", batch: 300, ticks: 6000, warmup: STARTUP }
      ]);
    }
    return shortStrip!;
  };

  let longStrip: { errors: string[]; results: any[]; cycles: number[] } | null = null;
  const ensureLongStrip = () => {
    if (!longStrip) {
      const batch = 1000;
      const cycles = LABS.map(
        count =>
          (batch * chainTime("XGH2O", p => firingPeriod(count, C.REACTION_TIME[p]))) / (C.LAB_REACTION_AMOUNT * count)
      );
      const ran = runLabStrip(bot.file, [
        ...LABS.map((count, i) => ({
          stamp: labStamp(count),
          count,
          target: "XGH2O",
          batch,
          ticks: Math.ceil(2.4 * cycles[i]),
          warmup: STARTUP
        })),
        { stamp: labStamp(6), count: 6, target: "XLH2O", batch: 1000, ticks: 13000, warmup: STARTUP }
      ]);
      longStrip = { ...ran, cycles };
    }
    return longStrip!;
  };

  for (let i = 0; i < LABS.length; i++) {
    const count = LABS[i];
    it(`${count} labs make XLH2O with at least 98% of lab time reacting`, () => {
      const strip = ensureShortStrip();
      const r = strip.results[i];
      clean(strip.errors, r);
      assert.isAbove(r.made.XLH2O || 0, 0, "no end product");
      assert.isAbove(r.busy, 0.98);
      assert.isAbove(r.busy, (count - 2) / count, "no better than two fixed feeder labs");
    });
  }

  for (let i = 0; i < LABS.length; i++) {
    const count = LABS[i];
    it(`${count} labs make XGH2O at 95% or more of the turnaround limit over a whole cycle`, () => {
      const batch = 1000;
      const strip = ensureLongStrip();
      const cycle = strip.cycles[i];
      const r = strip.results[i];
      clean(strip.errors, r);
      assert.isAtLeast(r.cycles, 1);
      assert.isAbove((r.cycleRate * cycle) / batch, 0.95);
    });
  }

  it("small batches: changing reaction every few rounds still keeps 8 labs over 90% busy", () => {
    const strip = ensureShortStrip();
    const r = strip.results[LABS.length];
    clean(strip.errors, r);
    assert.isAbove(r.busy, 0.9);
  });

  it("stock does not pile up: whole cycles give the end product the lab time allows", () => {
    const count = 6;
    const strip = ensureLongStrip();
    const r = strip.results[LABS.length];
    const labTime = chainTime("XLH2O", p => C.REACTION_TIME[p]);
    assert.isAtLeast(r.cycles, 2);
    assert.closeTo(r.cycleRate / ((C.LAB_REACTION_AMOUNT * count) / labTime), 1, 0.03);
  });

  it("recovers when its tender dies and every lab holds the wrong mineral", () => {
    const w = world(6, "XLH2O", 500);
    runLabs(w, 1000);
    for (const [id, o] of Object.entries<any>(w.sim.roomObjects)) if (o.type === "creep") delete w.sim.roomObjects[id];
    w.labs.forEach((lab: any, i: number) => {
      const mineral = ["Z", "K", "U"][i % 3];
      lab.store = { energy: 0, [mineral]: 700 };
      lab.storeCapacity = null;
      lab.storeCapacityResource = { energy: C.LAB_ENERGY_CAPACITY, [mineral]: C.LAB_MINERAL_CAPACITY };
    });
    w.sim.memoryData.lab.make = null;
    runLabs(w, 250);
    const r = runLabs(w, 3000);
    clean(w.sim.errors, r);
    assert.isAbove(r.busy, 0.97);
  });
});
