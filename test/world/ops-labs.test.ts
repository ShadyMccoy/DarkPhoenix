import { assert } from "chai";
import { firingPeriod, labStamp, recipeChain } from "../../src/ops/labs";
import { opsBot } from "../sim/opsWorld";
/* eslint-disable @typescript-eslint/no-var-requires */
const { labWorld, runLabs, ORIGIN } = require("../sim/labWorld");
const C = require("@screeps/common/lib/constants");

const LABS = [3, 4, 5, 6, 7, 8];
const STARTUP = 100;

const scope = global as any;

describe("ops labs: every lab keeps reacting", function () {
  this.timeout(60000);
  const bot = opsBot("ops-labs", "test/sim/labBot.ts");
  const saved = { REACTIONS: scope.REACTIONS, REACTION_TIME: scope.REACTION_TIME };
  before(() => Object.assign(scope, { REACTIONS: C.REACTIONS, REACTION_TIME: C.REACTION_TIME }));
  after(() => Object.assign(scope, saved));

  const world = (count: number, target: string, batch: number) =>
    labWorld({ botFile: bot.file, stamp: labStamp(count, ORIGIN), count, target, batch });
  const clean = (w: any, r: any): void => {
    assert.deepEqual(r.failures.slice(0, 3), [], "the engine rejected an action");
    assert.deepEqual(w.sim.errors.slice(0, 1), []);
  };
  const chainTime = (target: string, time: (product: string) => number): number =>
    recipeChain(target).reduce((sum, p) => sum + time(p), 0);

  for (const count of LABS) {
    it(`${count} labs make XLH2O with at least 98% of lab time reacting`, () => {
      const w = world(count, "XLH2O", 500);
      const r = runLabs(w, 6000, { warmup: STARTUP });
      clean(w, r);
      assert.isAbove(r.made.XLH2O || 0, 0, "no end product");
      assert.isAbove(r.busy, 0.98);
      assert.isAbove(r.busy, (count - 2) / count, "no better than two fixed feeder labs");
    });
  }

  for (const count of LABS) {
    it(`${count} labs make XGH2O at 95% or more of the turnaround limit over a whole cycle`, () => {
      const batch = 1000;
      const cycle =
        (batch * chainTime("XGH2O", p => firingPeriod(count, C.REACTION_TIME[p]))) / (C.LAB_REACTION_AMOUNT * count);
      const w = world(count, "XGH2O", batch);
      const r = runLabs(w, Math.ceil(2.4 * cycle), { warmup: STARTUP });
      clean(w, r);
      assert.isAtLeast(r.cycles, 1);
      assert.isAbove((r.cycleRate * cycle) / batch, 0.95);
    });
  }

  it("small batches: changing reaction every few rounds still keeps 8 labs over 90% busy", () => {
    const w = world(8, "XGH2O", 300);
    const r = runLabs(w, 6000, { warmup: STARTUP });
    clean(w, r);
    assert.isAbove(r.busy, 0.9);
  });

  it("stock does not pile up: whole cycles give the end product the lab time allows", () => {
    const count = 6;
    const w = world(count, "XLH2O", 1000);
    const r = runLabs(w, 13000, { warmup: STARTUP });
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
    clean(w, r);
    assert.isAbove(r.busy, 0.97);
  });
});

describe("ops labs: the stamp", () => {
  const range = (a: any, b: any): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

  for (const count of LABS) {
    it(`${count} labs: a tender on the two posts reaches everything, and can walk in`, () => {
      const { labs, terminal, posts, entrance } = labStamp(count, ORIGIN);
      const built = [...labs, terminal];
      assert.equal(new Set([...built, ...posts, entrance].map(s => `${s.x},${s.y}`)).size, count + 4);
      for (const s of built) assert.isTrue(posts.some(p => range(p, s) <= 1));
      assert.isTrue(posts.every(p => range(p, terminal) <= 1));
      assert.isTrue(posts.some(p => range(p, entrance) <= 1));
    });
  }
});
