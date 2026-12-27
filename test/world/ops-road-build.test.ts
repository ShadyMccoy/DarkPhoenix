/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { bodyCost } from "../../src/primitives";
import { builderBodyFor } from "../../src/sizing";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const BANK = { x: 25, y: 23 };
const CTRL = { x: 25, y: 10 };
const SOURCE = { x: 25, y: 40 };
const MINER_AT = { x: 25, y: 39 };

const bodyOf = (w: number, c: number, m: number): string[] => [
  ...Array(w).fill("work"),
  ...Array(c).fill("carry"),
  ...Array(m).fill("move")
];

function roadLane(): object[] {
  const taken = new Set([`${BANK.x},${BANK.y}`, `${SPAWN.x},${SPAWN.y}`, `${MINER_AT.x},${MINER_AT.y}`]);
  const lane: object[] = [];
  for (let y = CTRL.y + 3; y < SOURCE.y; y++) {
    if (!taken.has(`${SPAWN.x},${y}`)) lane.push({ type: "road", x: SPAWN.x, y });
  }
  return lane;
}

function makeRoom(botFile: string, extra: object[] = [], haulJob = `haul:src:s0->spawn:${ROOM}`) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { _id: "c0", type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
    { _id: "s0", type: "source", ...SOURCE },
    { type: "spawn", name: "Spawn0", ...SPAWN, energy: 300 },
    { type: "storage", ...BANK, energy: 20000 },
    { type: "tower", x: 40, y: 10, energy: 1000 },
    ...extensions(20, { level: 4, energy: 50 }),
    ...roadLane(),
    { type: "container", ...MINER_AT, energy: 500, freezeDecay: true },
    { type: "container", x: CTRL.x, y: CTRL.y + 2, energy: 0, freezeDecay: true },
    { type: "creep", name: "m0", body: bodyOf(5, 1, 1), ...MINER_AT },
    { type: "creep", name: "h0", body: bodyOf(0, 8, 8), x: SPAWN.x + 1, y: SPAWN.y + 3 },
    { type: "creep", name: "f0", body: bodyOf(0, 8, 8), x: BANK.x - 1, y: BANK.y },
    ...extra
  ]);
  sim.memoryData.creeps = {
    m0: { job: "mine:src:s0", arrived: true },
    h0: { job: haulJob, arrived: true },
    f0: { job: `fill:spawn:${ROOM}`, arrived: true }
  };
  return sim;
}

const jobOf = (sim: any, name: string): string => sim.memoryData.creeps?.[name]?.job ?? "";
const partsOf = (c: any): { work: number; carry: number; move: number } => ({
  work: c.body.filter((p: any) => p.type === "work").length,
  carry: c.body.filter((p: any) => p.type === "carry").length,
  move: c.body.filter((p: any) => p.type === "move").length
});

describe("ops road build sizing and haul route migration", function () {
  this.timeout(120000);
  const bot = opsBot("ops-road-build");

  it("migrates a living source hauler across haul <-> roadHaul flips instead of orphaning it into fill", () => {
    const sim = makeRoom(bot.file);
    sim.memoryData.creeps.f0 = { job: `fill:${ROOM}`, arrived: true };
    let dupSourceHauler: string | undefined;
    runFor(sim, 30, () => {
      for (const o of objects(sim)) {
        if (o.type === "creep" && o.name !== "h0" && jobOf(sim, o.name) === `roadHaul:src:s0->spawn:${ROOM}`) {
          dupSourceHauler = o.name;
        }
      }
    });
    assert.equal(
      jobOf(sim, "h0"),
      `roadHaul:src:s0->spawn:${ROOM}`,
      `h0 was orphaned to ${jobOf(sim, "h0")} instead of migrating to roadHaul:src:s0->spawn:${ROOM}`
    );
    assert.isUndefined(dupSourceHauler, `spawned duplicate source hauler ${dupSourceHauler} while h0 was alive`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("keeps a 300e road site with 20k banked from spawning an oversized builder or stalling upgrading", () => {
    const sim = makeRoom(
      bot.file,
      [{ type: "constructionSite", structureType: "road", x: 26, y: 25 }],
      `roadHaul:src:s0->spawn:${ROOM}`
    );
    sim.tick();
    const ops = plan(sim, ROOM).ops;
    const build = ops.find((o: any) => o.kind === "build");
    const upgrade = ops.find((o: any) => o.kind === "upgrade");
    assert.exists(build, "expected a build op for the standing road site");
    assert.equal(build.target, 1, `a 300e road site asked for ${build.target} builders`);
    const derived = builderBodyFor(1300, build.inputs.dist, build.inputs.supply.rate, build.inputs.walk)!;
    assert.deepEqual(
      { work: build.body.work, carry: build.body.carry, move: build.body.move },
      { work: derived.work, carry: derived.carry, move: derived.move }
    );
    assert.isAtMost(
      bodyCost(build.body),
      500,
      `sized a ${bodyCost(build.body)}e (${build.body.work}W${build.body.carry}C${build.body.move}M) builder for a 300e road`
    );
    assert.exists(upgrade, "a 300e road site wiped upgrade out of the plan");

    let firstUpgraderTick: number | null = null;
    let maxBuilderCost = 0;
    runUntil(sim, 150, () => {
      for (const o of objects(sim)) {
        if (o.type !== "creep") continue;
        const job = jobOf(sim, o.name);
        if (job.startsWith("build:")) maxBuilderCost = Math.max(maxBuilderCost, bodyCost(partsOf(o)));
        if (firstUpgraderTick === null && !o.spawning && job.startsWith("upgrade:")) firstUpgraderTick = sim.gameTime;
      }
      return firstUpgraderTick !== null && sim.gameTime >= 80;
    });
    assert.isAtMost(maxBuilderCost, 500, `spawned a ${maxBuilderCost}e builder for a 300e road`);
    assert.isNotNull(firstUpgraderTick, "no upgrader arrived within 150 ticks");
    assert.isAtMost(firstUpgraderTick!, 85, `first upgrader delayed to tick ${firstUpgraderTick}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("still sizes a strong builder for a 3000e extension site with 20k banked", () => {
    const sim = makeRoom(
      bot.file,
      [{ type: "constructionSite", structureType: "extension", x: 27, y: 25 }],
      `roadHaul:src:s0->spawn:${ROOM}`
    );
    sim.tick();
    const build = plan(sim, ROOM).ops.find((o: any) => o.kind === "build");
    assert.exists(build, "expected a build op for the standing extension site");
    assert.isAtLeast(build.body.work, 4, `extension builder undersized: ${build.body.work}W${build.body.carry}C${build.body.move}M`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
