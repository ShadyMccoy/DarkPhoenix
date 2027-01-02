/** Nearby surplus rooms subtly aid climbing pre-terminal rooms without ping-ponging equal peers. */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findCase, runClusterCase } = require("../sim/expandGyms");

describe("ops feed rcl5->6: nearby surplus aid and anti-ping-pong", function () {
  this.timeout(180000);
  const bot = opsBot("ops-feed-rcl56");

  it("rcl5-nopong: near-equal 2-src RCL5 pair sends zero energy with zero ping-pong", () => {
    const r = runClusterCase(findCase("rcl5-nopong"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.equal(r.haulSentEnergy, 0, "zero land-haul transfers between near-equal RCL5 rooms");
    assert.equal(r.terminalSends, 0, "no terminals exist or send");
    assert.equal(r.reverseHaul, 0, "zero reverse land hauling");
    assert.equal(r.reverseSends, 0, "zero reverse terminal sends");
  });

  it("rcl5-2hop-r8: RCL8 donor 2 hops away delivers land-hauled energy to near-RCL6 1-src RCL5", () => {
    const r = runClusterCase(findCase("rcl5-2hop-r8"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.haulSentEnergy, 50000, "2-hop land haul delivers substantial surplus");
    assert.equal(r.reverseHaul, 0, "zero reverse land hauling");
    assert.isAbove(r.targetUpPerTick, 25, "1-src RCL5 climbs far above solo ~2.6 CP/t baseline");
  });

  // Red-signal bars on 968ad61 (all currently deliver hSent=0; unskip as src/ aid lands):
  it.skip("rcl5-aid-by-r7: adjacent RCL7 subtly aids near-RCL6 1-src RCL5 without starving", () => {
    const r = runClusterCase(findCase("rcl5-aid-by-r7"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.haulSentEnergy, 5000, "RCL7 sends subtle surplus before terminals exist");
    assert.equal(r.reverseHaul, 0, "zero reverse land hauling");
    assert.isAbove(r.targetUpPerTick, 10, "target meaningfully beats solo ~2.6 CP/t baseline");
    assert.isAbove(r.donorBankEnd, 30000, "donor keeps healthy working reserve");
  });

  it.skip("rcl5-aid-by-r6: adjacent RCL6 subtly aids near-RCL6 1-src RCL5 without starving", () => {
    const r = runClusterCase(findCase("rcl5-aid-by-r6"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.haulSentEnergy, 5000, "RCL6 sends subtle surplus to climbing neighbor");
    assert.equal(r.reverseHaul, 0, "zero reverse land hauling");
    assert.isAbove(r.targetUpPerTick, 8, "target meaningfully beats solo ~2.6 CP/t baseline");
    assert.isAbove(r.donorBankEnd, 25000, "donor keeps healthy working reserve");
  });

  it.skip("rcl5-aid-by-r5: rich 2-src RCL5 subtly aids poor near-RCL6 1-src RCL5 without starving", () => {
    const r = runClusterCase(findCase("rcl5-aid-by-r5"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.haulSentEnergy, 5000, "rich RCL5 sends subtle surplus to poor peer");
    assert.equal(r.reverseHaul, 0, "zero reverse land hauling");
    assert.isAbove(r.targetUpPerTick, 8, "target meaningfully beats solo ~2.6 CP/t baseline");
    assert.isAbove(r.donorBankEnd, 20000, "donor keeps healthy working reserve");
  });

  it.skip("rcl4-aid-by-r6: adjacent RCL6 subtly aids near-RCL5 1-src RCL4 without starving", () => {
    const r = runClusterCase(findCase("rcl4-aid-by-r6"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.haulSentEnergy, 5000, "RCL6 sends subtle surplus to near-RCL5 neighbor");
    assert.equal(r.reverseHaul, 0, "zero reverse land hauling");
    assert.isAbove(r.targetUpPerTick, 5, "target meaningfully beats solo ~0.03 CP/t baseline");
    assert.isAbove(r.donorBankEnd, 25000, "donor keeps healthy working reserve");
  });
});
