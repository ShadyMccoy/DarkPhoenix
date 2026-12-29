/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { objects, opsBot } from "../sim/opsWorld";
const { ORPHAN_CASES, PATIENCE, runOrphanCase } = require("../sim/orphanGym");

const caseOf = (id: string): any => ORPHAN_CASES.find((c: any) => c.id === id);

describe("ops leftovers: a creep no open job wants joins the least crowded one", function () {
  this.timeout(120000);
  const bot = opsBot("ops-leftover");

  it("when a site finishes and the next wants fewer builders, nobody is left without work", () => {
    const { changed } = runOrphanCase(caseOf("site-done"), bot.file);
    assert.equal(changed.stranded, 0, `longest ${changed.longest} ticks without work, the limit is ${PATIENCE}`);
    assert.equal(changed.errors, 0);
  });

  it("a leftover works at home, and still goes when a job opens next door later", () => {
    const { changed } = runOrphanCase(caseOf("job-later"), bot.file);
    assert.equal(changed.stranded, 0, `longest ${changed.longest} ticks without work, the limit is ${PATIENCE}`);
    assert.isTrue(changed.took, "it never took the job next door");
    assert.equal(changed.crewHired, 0, "builders hired all the same");
    assert.equal(changed.errors, 0);
  });

  it("a leftover keeps the job it joined while that job lasts", () => {
    const spec = caseOf("site-done");
    const sim = spec.build(bot.file);
    const jobOf = (name: string): string => sim.memoryData.creeps?.[name]?.job ?? "";
    const crew = (): any[] => objects(sim).filter(o => o.type === "creep" && spec.job.test(jobOf(o.name)));
    const step = (): void => {
      sim.tick();
      for (const o of objects(sim)) {
        if (o.type === "spawn") o.store.energy = 300;
        if (o.type === "extension") o.store.energy = 50;
      }
    };
    for (let t = 0; t < 3000 && !spec.ready(sim, crew()); t++) step();
    spec.prepare(sim, crew());
    const names = crew().map(c => c.name);
    spec.change(sim);
    const last: Record<string, string> = {};
    for (let t = 0; t < 300; t++) {
      step();
      const planned = new Set<string>(sim.memoryData.opsPlans.W2N1.ops.map((o: any) => o.id));
      for (const name of names) {
        if (t > 5 && last[name] !== jobOf(name))
          assert.isFalse(planned.has(last[name]), `${name} left ${last[name]} for ${jobOf(name)} at +${t}`);
        last[name] = jobOf(name);
      }
    }
    assert.equal(names.length, 4);
  });
});
