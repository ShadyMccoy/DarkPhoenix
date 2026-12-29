/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { objects, opsBot, runUntil } from "../sim/opsWorld";
import { FAR, HOME, inFar, jobOf, runOn, shutPortals, splitWorld, stockHome } from "../sim/splitWorld";

const LIFETIME = 1500;

describe("ops split in two", function () {
  this.timeout(120000);
  const bot = opsBot("ops-split");

  it("a room cut off once its spawn stands lives on by itself, and home sends nobody after it", () => {
    const sim = splitWorld(bot.file);
    assert.isTrue(runUntil(sim, 2500, () => (stockHome(sim), inFar(sim, "spawn").length > 0)), "no spawn beyond the portal");
    shutPortals(sim);
    runOn(sim, 20);

    const before = new Set(objects(sim).filter(o => o.type === "creep").map(c => c.name));
    const strays = new Set<string>();
    runOn(sim, LIFETIME + 300, () => {
      for (const c of objects(sim)) {
        if (c.type !== "creep" || c.room === FAR || before.has(c.name)) continue;
        if (/E30N30|src:far/.test(jobOf(sim, c))) strays.add(jobOf(sim, c));
      }
    });

    const crew = inFar(sim, "creep");
    assert.isEmpty(crew.filter(c => before.has(c.name)), "the first crew should have died of age by now");
    for (const source of ["far", "far2"])
      assert.isTrue(crew.some(c => jobOf(sim, c) === `mine:src:${source}`), `nobody mines ${source}`);
    assert.isTrue(crew.some(c => jobOf(sim, c).startsWith("upgrade:")), "nobody upgrades");
    assert.isAtLeast(inFar(sim, "controller")[0].level, 2);
    assert.deepEqual([...strays], [], `${HOME} hired for a room it cannot reach`);
    assert.deepEqual(sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")), []);
  });
});
