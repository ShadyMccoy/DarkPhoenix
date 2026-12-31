/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { ROOM, crewOf, room } from "../sim/openingWorld";
import { opsBot, plan, runFor, runUntil } from "../sim/opsWorld";

describe("ops opening", function () {
  this.timeout(120000);
  const bot = opsBot("ops-opening");

  it("a fresh RCL1 room buys income before RCL2: RCL2 within 600 ticks and ten sprints' worth of CP by 1000", () => {
    const sim = room(bot.file, 1, 300);
    assert.isTrue(
      runUntil(sim, 600, () => sim.roomSummary(ROOM).rcl >= 2),
      "still RCL1 after 600 ticks"
    );
    runFor(sim, 1000 - sim.gameTime);
    assert.isAtLeast(sim.roomSummary(ROOM).totalCp, 2000);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("from a bare RCL2 room, both home sources' planned miners and haulers are alive within 800 ticks", () => {
    const sim = room(bot.file, 2, 300);
    const home = (): any[] =>
      (plan(sim, ROOM)?.ops ?? []).filter((o: any) => /^(mine:src:s[12]|haul:src:s[12]->(spawn|ctrl))/.test(o.id));
    const staffed = (): boolean => home().length === 4 && home().every(o => crewOf(sim, o.id) >= o.target);
    assert.isTrue(
      runUntil(sim, 800, staffed),
      home().map(o => `${o.id} ${crewOf(sim, o.id)}/${o.target}`).join(", ")
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
