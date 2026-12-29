/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { SimObject, objects, opsBot } from "../sim/opsWorld";
const { ORPHAN_CASES, PATIENCE, runOrphanCase } = require("../sim/orphanGym");

const caseOf = (id: string): any => ORPHAN_CASES.find((c: any) => c.id === id);

/** Endless energy: the only limit on hiring is the headcount. */
function tick(sim: any): void {
  sim.tick();
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
}

describe("ops adoption: an idle creep takes an open job before a room spawns for it", function () {
  this.timeout(120000);
  const bot = opsBot("ops-adoption");
  const memoryOf = (sim: any, c: SimObject): any => sim.memoryData.creeps?.[c.name] ?? {};
  const buildersOf = (sim: any, room: string): SimObject[] =>
    objects(sim).filter(o => o.type === "creep" && String(memoryOf(sim, o).job).startsWith(`build:${room}:`));

  /** The gym's `next-door` rooms, run up to the tick the idle builder appears. */
  function idleBuilder(): any {
    const spec = caseOf("next-door");
    const sim = spec.build(bot.file);
    for (let t = 0; t < 3000 && !spec.ready(sim, buildersOf(sim, "W1N1")); t++) tick(sim);
    spec.prepare(sim);
    spec.change(sim, buildersOf(sim, "W1N1"));
    return sim;
  }

  it("the idle builder takes the job next door, and nobody is spawned for it", () => {
    const { changed } = runOrphanCase(caseOf("next-door"), bot.file);
    assert.isTrue(changed.took, "the idle builder never took the job");
    assert.equal(changed.crewHired, 0, "builders hired all the same");
    assert.equal(changed.stranded, 0, `creeps without work for more than ${PATIENCE} ticks in a row`);
    assert.equal(changed.errors, 0);
  });

  it("one that would die on the way stays, and the room hires", () => {
    const { changed } = runOrphanCase(caseOf("too-old"), bot.file);
    assert.isFalse(changed.took, "it left for a job it cannot reach");
    assert.isAbove(changed.crewHired, 0, "nobody was hired");
    assert.equal(changed.errors, 0);
  });

  it("one with a far smaller body goes, and the room still hires a whole builder", () => {
    const { changed } = runOrphanCase(caseOf("too-small"), bot.file);
    assert.isTrue(changed.took, "the idle builder never took the job");
    assert.isAbove(changed.crewHired, 0, "the weak builder blocked the hire");
    assert.equal(changed.errors, 0);
  });

  it("it changes rooms once, builds there, and a lost global changes nothing", () => {
    const sim = idleBuilder();
    const homes: string[] = [];
    const built = (): number =>
      objects(sim)
        .filter(o => o.type === "constructionSite" && o.room === "W1N1")
        .reduce((s, o) => s + o.progress, 0);
    const before = new Set(objects(sim).map(o => o.name));
    let worked = false;
    for (let t = 0; t < 300; t++) {
      // New code loads with a fresh global, like the server's own resets.
      if (t === 40 || t === 150) sim.codeTimestamp += "x";
      tick(sim);
      const idler = objects(sim).find(o => o.name === "idler")!;
      const { opRoom } = memoryOf(sim, idler);
      if (homes[homes.length - 1] !== opRoom) homes.push(opRoom);
      if (idler.room === "W1N1" && memoryOf(sim, idler).arrived) worked = true;
    }
    assert.deepEqual(homes, ["W1N1"]);
    assert.isTrue(worked, "it never got to work");
    assert.isAbove(built(), 0);
    assert.deepEqual(
      buildersOf(sim, "W1N1").filter(c => !before.has(c.name)),
      []
    );
    assert.equal(sim.errors.length, 0);
  });
});
