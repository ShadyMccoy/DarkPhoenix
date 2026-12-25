/** Sub-scenarios of the slow opening that are still gaps: each a small room starting at the moment it tests. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { EXTENSION_COST } from "../../src/primitives";
import { BUILDER, ROOM, crewOf, firstChain, jobOf, progressRate } from "../sim/openingWorld";
import { find, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";

describe("backlog: opening", function () {
  this.timeout(120000);
  const bot = opsBot("ops-opening-backlog");

  it("B05 with the first chain alive, the first extension stands within twice the time its build op promises", () => {
    const sim = firstChain(bot.file);
    assert.isTrue(
      runUntil(sim, 20, () => find(sim, "extension")),
      "no extension site within 20 ticks of the chain"
    );
    const op = plan(sim, ROOM).ops.find((o: any) => o.kind === "build");
    const promised = EXTENSION_COST / progressRate(op);
    const placedAt = sim.gameTime;
    assert.isTrue(
      runUntil(sim, Math.ceil(2 * promised), () => objects(sim).some(o => o.type === "extension")),
      `promised ${promised.toFixed(0)} ticks; not standing ${sim.gameTime - placedAt} ticks after placement`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("B06 a builder at the first extension gains at least half the progress the plan promises it", () => {
    const sim = firstChain(
      bot.file,
      [
        { type: "constructionSite", x: 23, y: 27, structureType: "extension" },
        { type: "creep", name: "b1", body: BUILDER, x: 25, y: 27 }
      ],
      { b1: { job: "build:W0N0:23,27:extension" } }
    );
    let promised = 0;
    let gained = 0;
    sim.onCreepAction = (creep: any, action: string, delta: number) => {
      if (creep.name === "b1" && action === "build") gained -= delta;
    };
    runFor(sim, 600, () => {
      const op = plan(sim, ROOM)?.ops.find((o: any) => o.id === jobOf(sim, "b1"));
      if (op?.kind === "build") promised += progressRate(op) / op.target;
    });
    assert.isAtLeast(gained, promised / 2, `gained ${gained} of ${promised.toFixed(0)} promised`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("B08 after the first extension stands, the upgrade WORK alive or spawning never passes the plan's target by half a body", () => {
    const sim = firstChain(bot.file);
    assert.isTrue(
      runUntil(sim, 1500, () => objects(sim).some(o => o.type === "extension")),
      "the first extension never stood"
    );
    let worst = { over: 0, tick: 0, work: 0, target: 0, each: 0 };
    runFor(sim, 1500 - sim.gameTime, () => {
      const op = plan(sim, ROOM)?.ops.find((o: any) => o.kind === "upgrade");
      const each = op?.body.work ?? 1;
      const target = op?.target ?? 0;
      const work = objects(sim)
        .filter(o => o.type === "creep" && jobOf(sim, o.name).startsWith("upgrade:"))
        .reduce((sum, c: any) => sum + c.body.filter((p: any) => p.type === "work").length, 0);
      const over = work / each - target;
      if (over > worst.over) worst = { over, tick: sim.gameTime, work, target, each };
    });
    assert.isBelow(
      worst.over,
      0.5,
      `t${worst.tick}: ${worst.work} WORK upgrading against a target of ${worst.target}x${worst.each}W`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
