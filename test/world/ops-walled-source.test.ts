/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
const { HOME, SEATS, SOURCE, SRC, buildWalled, fillHome, servesAway, wallsOf } = require("../sim/walledGym");

const NODE = `src:${SOURCE}`;
const crewOf = (sim: any): any[] => objects(sim).filter(o => o.type === "creep" && servesAway(sim, o));
const jobOf = (sim: any, name: string): string => sim.memoryData.creeps[name]?.job;
const breach = (sim: any): any => plan(sim, HOME).ops.find((o: any) => o.kind === "breach");
const RING = [-2, -1, 0, 1, 2]
  .reduce<number[][]>((all, dx) => all.concat([-2, -1, 0, 1, 2].map(dy => [dx, dy])), [])
  .filter(([dx, dy]) => Math.max(Math.abs(dx), Math.abs(dy)) === 2);

describe("ops walled source", function () {
  this.timeout(60000);
  const bot = opsBot("ops-walled-source");

  it("breaks one wall in the time it promised, and the breaker stays as the miner", () => {
    const sim = buildWalled({ walls: SEATS }, bot.file);
    const names = new Set<string>();
    let hiredAt = 0;
    let promised = 0;
    const opened = runUntil(sim, 800, () => {
      fillHome(sim);
      for (const c of crewOf(sim)) names.add(c.name);
      if (names.size > 0 && !hiredAt) {
        hiredAt = sim.gameTime;
        promised = Number(
          /open in (\d+)t/.exec(plan(sim, HOME).chains.find((c: string) => c.startsWith("breach"))!)![1]
        );
      }
      return wallsOf(sim).length < SEATS.length;
    });
    assert.isTrue(opened, "no wall fell");
    assert.equal(names.size, 1, "creeps hired before the source was open");
    const [breaker] = names;
    assert.closeTo(sim.gameTime - hiredAt, promised, promised * 0.1);
    runFor(sim, 5, () => fillHome(sim));
    assert.equal(jobOf(sim, breaker), `mine:${NODE}`);
    assert.isUndefined(breach(sim), "still breaking");
    runFor(sim, 50, () => fillHome(sim));
    assert.isBelow(sim.roomObjects[SOURCE].energy, 1500, "nothing dug");
    assert.equal(wallsOf(sim).length, SEATS.length - 1, "one gap is enough");
    assert.equal(sim.errors.length, 0);
  });

  it("the weakest wall in reach is the one it breaks", () => {
    const sim = buildWalled({ walls: SEATS }, bot.file);
    const [, , weak] = wallsOf(sim);
    weak.hits = 5000;
    runFor(sim, 2);
    assert.deepInclude(breach(sim).inputs, { wall: { x: weak.x, y: weak.y } });
  });

  for (const [what, spec] of [
    ["walls too thick to pay back in 5,000 ticks", { walls: SEATS, hits: 50000000 }],
    ["walls behind other walls, which nobody can walk up to", { walls: [...SEATS, ...RING] }]
  ] as [string, any][]) {
    it(`leaves the source alone: ${what}`, () => {
      const sim = buildWalled(spec, bot.file);
      const seen = new Set<string>();
      runFor(sim, 500, () => {
        fillHome(sim);
        for (const c of crewOf(sim)) seen.add(c.name);
      });
      assert.deepEqual([...seen], []);
      assert.equal(sim.errors.length, 0);
    });
  }

  it("a miner already standing outside, as in E1S27, takes the breaking on and then digs", () => {
    const sim = buildWalled({ walls: SEATS }, bot.file);
    const homeMined = (): boolean =>
      objects(sim).some(o => o.type === "creep" && jobOf(sim, o.name)?.startsWith("mine:src:home"));
    assert.isTrue(
      runUntil(sim, 150, () => (fillHome(sim), homeMined())),
      "home never staffed"
    );
    const body = [...Array(5).fill("work"), ...Array(3).fill("move")];
    sim.addRoomObjects("W0N1", [{ type: "creep", name: "stuck", body, x: SRC.x + 1, y: SRC.y + 2 }]);
    sim.memoryData.creeps.stuck = { job: `mine:${NODE}`, opRoom: HOME, spawnedAt: 1 };
    assert.isTrue(
      runUntil(sim, 120, () => (fillHome(sim), wallsOf(sim).length < SEATS.length)),
      `job ${jobOf(sim, "stuck")}`
    );
    runFor(sim, 30, () => fillHome(sim));
    assert.equal(jobOf(sim, "stuck"), `mine:${NODE}`);
    assert.isBelow(sim.roomObjects[SOURCE].energy, 1500, "nothing dug");
  });
});
