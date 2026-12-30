/** Neighbours feed a room that can burn more than they can, and equal rooms leave each other alone. */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findCase, runClusterCase } = require("../sim/expandGyms");

describe("ops feed: energy crosses rooms only where it pays", function () {
  this.timeout(180000);
  const bot = opsBot("ops-feed");

  it("feed-preterm: RCL8 mother feeds adjacent RCL3 child past the 15 CP/t single-room cap without excessive rot", () => {
    const r = runClusterCase(findCase("feed-preterm"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.gclPerTick, 22, "combined Global GCL/t breaks well above 15 CP/t cap");
    assert.isAtMost(r.rotEt, 6, "ground-pile float cap keeps rot low");
  });

  it("term-nopong: near-equal RCL6 pair sends zero energy (hysteresis beats transfer tax)", () => {
    const r = runClusterCase(findCase("term-nopong"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.equal(r.terminalSends, 0, "zero wasted transfers between near-equal rooms");
    assert.equal(r.reverseSends, 0, "zero ping-pong");
  });

  it("territory-split: two RCL5 rooms harvest shared border remotes efficiently with zero errors", () => {
    const r = runClusterCase(findCase("territory-split"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAtLeast(r.harvestEt, 45, "both rooms harvest local + shared border remotes");
    assert.isAbove(r.gclPerTick, 25, "healthy combined Global GCL/t");
  });

  it("term-3to1: three full donors yield RCL8 self-upgrade and lift a level 6 room past 25 GCL a tick", () => {
    const r = runClusterCase(findCase("term-3to1"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.gclPerTick, 25);
  });
});
