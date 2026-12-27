/**
 * Prepared-in-advance Phase 2 acceptance tests for expansion mechanics (Suite 1: gym:expand).
 *
 * Lives in test/backlog/ (not active in test:fast / test:world yet) until each mechanic is
 * activated in src/ops. Promote individual cases into test/world/ as each capability lands.
 */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findCase, runClusterCase } = require("../sim/expandGyms");

describe("backlog: expansion mechanics (gym:expand)", function () {
  this.timeout(180000);
  const bot = opsBot("ops-expand-backlog");

  it("claim-1hop: RCL4 mother claims adjacent 2-source room and stops spawning claimers", () => {
    const r = runClusterCase(findCase("claim-1hop"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isTrue(r.claimed, "W1N2 controller is claimed");
    assert.isNotNull(r.tClaimed);
    assert.isAtMost(r.tClaimed, 400, "claimed within 400 ticks");
    assert.isAtMost(r.claimerSpawns, 2, "does not spam claimers once owned");
  });

  it("claim-2hop: RCL5 mother claims 2-hop target across swampy transit room", () => {
    const r = runClusterCase(findCase("claim-2hop"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isTrue(r.claimed, "W1N3 controller is claimed");
    assert.isNotNull(r.tClaimed);
    assert.isAtMost(r.tClaimed, 750, "claimed across 2 hops within 750 ticks");
  });

  it("spawn-place: freshly owned spawnless room places Spawn1 cleanly without errors", () => {
    const r = runClusterCase(findCase("spawn-place"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors on spawnless room");
    assert.isNotNull(r.tSpawnSite, "Spawn1 construction site placed in W1N2");
    assert.isAtMost(r.tSpawnSite, 100, "Spawn1 site placed promptly");
  });

  it("boot-early-r3: RCL3 mother bootstraps child Spawn1 via local child-source harvesting", () => {
    const r = runClusterCase(findCase("boot-early-r3"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isNotNull(r.tSpawnBuilt, "Spawn1 finished in W1N2");
    assert.isAtMost(r.tSpawnBuilt, 1800, "Spawn1 built within 1,800 ticks from RCL3");
    assert.isAtLeast(r.targetHarvestEt, 8, "pioneers harvest child room sources locally");
  });

  it("boot-early-r5: RCL5 mother bootstraps child Spawn1 quickly without stalling", () => {
    const r = runClusterCase(findCase("boot-early-r5"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isNotNull(r.tSpawnBuilt, "Spawn1 finished in W1N2");
    assert.isAtMost(r.tSpawnBuilt, 1400, "Spawn1 built within 1,400 ticks from RCL5");
  });

  it("boot-high-r8: RCL8 powerhouse slams child Spawn1 up quickly and lifts colony GCL", () => {
    const r = runClusterCase(findCase("boot-high-r8"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isNotNull(r.tSpawnBuilt, "Spawn1 finished in W1N2");
    assert.isAtMost(r.tSpawnBuilt, 800, "RCL8 mother finishes Spawn1 within 800 ticks");
  });

  it("boot-multi-3x8: 3x RCL8 mothers coordinate child Spawn1 faster than a single mother", () => {
    const single = runClusterCase(findCase("boot-high-r8"), { botFile: bot.file });
    const multi = runClusterCase(findCase("boot-multi-3x8"), { botFile: bot.file });
    assert.equal(multi.errors, 0, "no bot errors");
    assert.isNotNull(multi.tSpawnBuilt, "Spawn1 finished in W1N2");
    assert.isAtMost(multi.tSpawnBuilt, 650, "3x RCL8 mothers finish Spawn1 within 650 ticks");
    if (single.tSpawnBuilt !== null) {
      assert.isAtMost(multi.tSpawnBuilt, single.tSpawnBuilt, "multi-mother bootstrap is no slower than single mother");
    }
  });

  it("handover: child with fresh Spawn1 starts spawning its own crew and upgrades locally", () => {
    const r = runClusterCase(findCase("handover"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isNotNull(r.tChildOwnCreep, "child Spawn1 spawned its own creep");
    assert.isAtMost(r.tChildOwnCreep, 250, "child spawn begins producing creeps promptly");
    assert.isAtLeast(r.targetRclEnd, 2, "child reaches at least RCL2");
    assert.isAtLeast(r.targetHarvestEt, 10, "child harvests its own local sources");
  });
});
