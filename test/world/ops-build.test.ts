import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
import { builderBodyFor } from "../../src/sizing";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const FILLER = [...Array(8).fill("carry"), ...Array(8).fill("move")];

/** A running RCL4 colony, every chain staffed and fresh, with one standing site. */
function colony(botFile: string, site: { x: number; y: number; structureType: string }, hauled = true) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "s1", x: 40, y: 25 },
    { type: "source", _id: "s2", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(10, { level: 4, energy: 50 }),
    { type: "constructionSite", ...site },
    { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
    { type: "creep", name: "m2", body: MINER, x: 11, y: 25 },
    ...(hauled
      ? [
          { type: "creep", name: "h1", body: HAULER, x: 35, y: 25 },
          { type: "creep", name: "h2", body: HAULER, x: 15, y: 25 }
        ]
      : []),
    { type: "creep", name: "f1", body: FILLER, x: 26, y: 26 }
  ]);
  sim.memoryData.creeps = {
    m1: { job: "mine:src:s1", arrived: true },
    m2: { job: "mine:src:s2", arrived: true },
    ...(hauled
      ? { h1: { job: "haul:src:s1->spawn:W0N0", arrived: true }, h2: { job: "haul:src:s2->spawn:W0N0", arrived: true } }
      : {}),
    f1: { job: "fill:spawn:W0N0", arrived: true }
  };
  return sim;
}

const jobOf = (sim: any, name: string): string => sim.memoryData.creeps?.[name]?.job ?? "";
const buildOp = (sim: any) => plan(sim, ROOM).ops.find((o: any) => o.kind === "build");
const parts = (c: any, type: string) => c.body.filter((p: any) => p.type === type).length;

const SITES = [
  { why: "beside the spawn", x: 27, y: 27 },
  { why: "out by the controller", x: 25, y: 13 },
  { why: "across the room", x: 44, y: 44 }
];

describe("ops build", function () {
  this.timeout(120000);
  const bot = opsBot("ops-build");

  for (const s of SITES) {
    it(`an extension site ${s.why}: the builder is the body sizing derives for that site`, () => {
      const sim = colony(bot.file, { x: s.x, y: s.y, structureType: "extension" });
      sim.tick();
      const op = buildOp(sim);
      assert.exists(op, "no build op for a standing site");
      const want = builderBodyFor(800, op.inputs.dist, op.inputs.supply.rate, op.inputs.walk)!;
      assert.deepEqual(
        { work: op.body.work, carry: op.body.carry, move: op.body.move },
        { work: want.work, carry: want.carry, move: want.move }
      );
    });
  }

  it("the builder bought is the plan's body", () => {
    const sim = colony(bot.file, { x: 27, y: 27, structureType: "extension" });
    const builder = () => objects(sim).find(c => c.type === "creep" && jobOf(sim, c.name).startsWith("build:"));
    assert.isTrue(runUntil(sim, 300, () => Boolean(builder())), "no builder was ever bought");
    const op = buildOp(sim);
    const b = builder()!;
    assert.deepEqual([parts(b, "work"), parts(b, "carry"), parts(b, "move")], [op.body.work, op.body.carry, op.body.move]);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  // The plan spends the same surplus on its upgraders and its builders, so the
  // builders it promises sit at an empty bank.
  it("a standing site gains at least half the progress the plan promises it", () => {
    const sim = colony(bot.file, { x: 27, y: 27, structureType: "extension" });
    const site = () => objects(sim).find(o => o.type === "constructionSite" && o.x === 27 && o.y === 27);
    let promised = 0;
    let start: number | undefined;
    let last = 0;
    runFor(sim, 500, () => {
      const op = buildOp(sim);
      const working = objects(sim).some(c => c.type === "creep" && !c.spawning && jobOf(sim, c.name).startsWith("build:"));
      if (!site() || !op || op.inputs.site.x !== 27 || !working) return;
      start ??= site()!.progress;
      last = site()!.progress;
      promised += op.score.gives.find((g: any) => g.good === "progress").rate;
    });
    const gained = (site() ? last : 3000) - (start ?? 0);
    assert.isAtLeast(gained, promised / 2, `gained ${gained} of ${promised.toFixed(0)} promised`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  // A standing site pauses upgrading, but never into a downgrade: any upgrade
  // restores the timer, so the guard only has to keep one coming.
  it("a standing site with the controller 2000 ticks from downgrade: the timer is restored", () => {
    const sim = colony(bot.file, { x: 27, y: 27, structureType: "extension" });
    const ctrl = objects(sim).find(o => o.type === "controller")!;
    ctrl.downgradeTime = sim.gameTime + 2000;
    const left = () => ctrl.downgradeTime - sim.gameTime;
    assert.isTrue(runUntil(sim, 400, () => left() >= 5000), `${left()} ticks to downgrade at the end`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  // Building spends surplus: with nothing hauled home there is none.
  it("no builder while no source is hauled home", () => {
    const sim = colony(bot.file, { x: 27, y: 27, structureType: "extension" }, false);
    sim.tick();
    assert.notExists(buildOp(sim), "build planned with no hauled supply");
  });
});
