import { assert } from "chai";
import { opsBot, runUntil } from "../sim/opsWorld";
import { farClaimed, inFar, jobOf, runOn, shutPortals, splitWorld, stockHome } from "../sim/splitWorld";

describe("a room cut off before it has a spawn", function () {
  this.timeout(120000);
  const bot = opsBot("ops-split-backlog");

  it("SPLIT-1 a builder on the far side keeps building the spawn", () => {
    const sim = splitWorld(bot.file);
    const arrived = (): boolean => inFar(sim, "creep").some(c => jobOf(sim, c).startsWith("build:"));
    assert.isTrue(runUntil(sim, 1500, () => (stockHome(sim), arrived())), "no builder ever arrived");
    shutPortals(sim);
    runOn(sim, 600);
    const [site] = inFar(sim, "constructionSite");
    assert.isTrue(inFar(sim, "spawn").length > 0 || site?.progress > 0, "600 ticks later the site has no energy in it");
  });

  it("SPLIT-2 no room is claimed through a portal known to close before a spawn could stand", () => {
    const CLOSES = 700;
    const sim = splitWorld(bot.file, CLOSES);
    runOn(sim, CLOSES - 10);
    assert.isFalse(farClaimed(sim), "claimed a room that is about to be cut off");
  });
});
