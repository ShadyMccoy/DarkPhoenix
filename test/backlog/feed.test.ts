/**
 * Prepared-in-advance Phase 2 acceptance tests for inter-colony feeding, terminals,
 * anti-ping-pong, and territory splitting (Suite 2: gym:feed).
 *
 * Lives in test/backlog/ (not active in test:fast / test:world yet) until each mechanic is
 * activated in src/ops. Promote individual cases into test/world/ as each capability lands.
 */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findCase, runClusterCase } = require("../sim/expandGyms");

describe("backlog: inter-colony feeding, terminals, and territory (gym:feed)", function () {
  this.timeout(180000);
  const bot = opsBot("ops-feed-backlog");

  it("feed-preterm: RCL8 mother feeds adjacent RCL3 child past the 15 CP/t single-room cap", () => {
    const r = runClusterCase(findCase("feed-preterm"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.gclPerTick, 35, "combined Global GCL/t breaks well above 15 CP/t cap");
    assert.isAtLeast(r.targetRclEnd, 4, "child advances to at least RCL4");
  });

  it("term-build: RCL6 room places and builds its Terminal", () => {
    const r = runClusterCase(findCase("term-build"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isTrue(r.targetHasTerminal, "RCL6 room builds STRUCTURE_TERMINAL");
  });

  it("term-1to1-d1: RCL8 beams surplus energy to adjacent RCL6 child with zero ping-pong", () => {
    const r = runClusterCase(findCase("term-1to1-d1"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.terminalSentEnergy, 50000, "RCL8 sends substantial surplus energy via Terminal");
    assert.equal(r.reverseSends, 0, "zero terminal ping-pong");
    assert.isAbove(r.gclPerTick, 45, "Global GCL/t surges above single-room ceiling");
  });

  it("term-1to1-d4: RCL8 beams energy across distance=4 and still lifts Global GCL/t", () => {
    const r = runClusterCase(findCase("term-1to1-d4"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.terminalSentEnergy, 30000, "beams energy across 4 rooms");
    assert.equal(r.reverseSends, 0, "zero terminal ping-pong");
    assert.isAbove(r.gclPerTick, 40, "Global GCL/t beats isolated rooms");
  });

  it("term-3to1: 3x RCL8 donors prefer nearer donor, avoid ping-pong, and surge Global GCL/t", () => {
    const r = runClusterCase(findCase("term-3to1"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAbove(r.terminalSentEnergy, 80000, "donors funnel surplus energy to RCL6 child");
    assert.equal(r.reverseSends, 0, "zero terminal ping-pong");
    assert.isAbove(r.gclPerTick, 75, "3x RCL8 + fueled RCL6 breaks past 75 Global GCL/t");
    const nearSent = r.terminalFlows["W1N1->W1N2"] || 0;
    const farSent = r.terminalFlows["W4N2->W1N2"] || 0;
    assert.isAtLeast(nearSent, farSent, "nearest donor sends at least as much as distant donor");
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
});
