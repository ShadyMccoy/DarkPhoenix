/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 10 };
const SOURCE = { x: 25, y: 40 };
const MINER_AT = { x: 25, y: 39 };

const bodyOf = (w: number, c: number, m: number): string[] => [
  ...Array(w).fill("work"),
  ...Array(c).fill("carry"),
  ...Array(m).fill("move")
];

function colony(botFile: string, extra: object[] = [], extraCreeps: Record<string, object> = {}) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { _id: "c0", type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
    { _id: "s0", type: "source", ...SOURCE },
    { type: "spawn", name: "Spawn0", ...SPAWN, energy: 300 },
    ...extensions(20, { level: 4, energy: 50 }),
    ...towers(4),
    { type: "container", ...MINER_AT, energy: 500, freezeDecay: true },
    { type: "creep", name: "m0", body: bodyOf(5, 1, 1), ...MINER_AT },
    { type: "creep", name: "h0", body: bodyOf(0, 8, 8), x: 25, y: 28 },
    { type: "creep", name: "f0", body: bodyOf(0, 8, 8), x: 24, y: 23 },
    ...extra
  ]);
  sim.memoryData.creeps = {
    m0: { job: "mine:src:s0", arrived: true },
    h0: { job: `haul:src:s0->spawn:${ROOM}`, arrived: true },
    f0: { job: `fill:spawn:${ROOM}`, arrived: true },
    ...extraCreeps
  };
  return sim;
}

function countReplans(sim: any, ticks: number): number {
  let last = -1;
  let replans = 0;
  runFor(sim, ticks, () => {
    const p = plan(sim, ROOM);
    if (p && p.tick !== last) {
      last = p.tick;
      replans++;
    }
  });
  return replans;
}

describe("ops site placement cadence", function () {
  this.timeout(120000);
  const bot = opsBot("ops-site-cadence");

  it("does not replan every tick when createConstructionSite fails with ERR_FULL", () => {
    const sim = colony(bot.file, [{ type: "storage", x: 25, y: 23, energy: 20000 }]);
    sim.addRoom(
      "W1N0",
      BORDERED_TERRAIN,
      Array.from({ length: 100 }, (_, i) => ({
        type: "constructionSite",
        structureType: "road",
        x: 5 + (i % 40),
        y: 5 + Math.floor(i / 40)
      }))
    );
    const replans = countReplans(sim, 25);
    assert.equal(replans, 1, `expected 1 plan in 25 ticks under ERR_FULL, got ${replans}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("does not double-replan when replacing the bank container with storage", () => {
    const sim = colony(bot.file, [
      { type: "container", x: 25, y: 23, energy: 1000, freezeDecay: true },
      { type: "container", x: 25, y: 12, energy: 0, freezeDecay: true }
    ]);
    let sawStorageSite = false;
    let last = -1;
    let replans = 0;
    runFor(sim, 10, () => {
      const p = plan(sim, ROOM);
      if (p && p.tick !== last) {
        last = p.tick;
        replans++;
      }
      if (objects(sim).some(o => o.type === "constructionSite" && o.structureType === "storage")) {
        sawStorageSite = true;
      }
    });
    assert.isTrue(sawStorageSite, "storage construction site was never placed after destroying the container");
    assert.equal(replans, 1, `expected 1 plan during container->storage handoff, got ${replans}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("replans immediately when a road site finishes and hands the full builder straight to the next site", () => {
    const sim = colony(
      bot.file,
      [
        { type: "storage", x: 25, y: 23, energy: 20000 },
        { type: "container", x: 25, y: 12, energy: 0, freezeDecay: true },
        { type: "constructionSite", structureType: "road", x: 25, y: 38, progress: 280, progressTotal: 300 },
        { type: "creep", name: "b0", body: bodyOf(4, 4, 4), x: 25, y: 36, energy: 200 }
      ],
      { b0: { job: `build:${ROOM}:25,38:road`, arrived: true, d: true } }
    );
    const seenPlans: number[] = [];
    let last = -1;
    runFor(sim, 5, () => {
      const p = plan(sim, ROOM);
      if (p && p.tick !== last) {
        last = p.tick;
        seenPlans.push(p.tick);
      }
    });
    assert.deepEqual(seenPlans, [1, 2], `expected immediate replan on tick 2 after road finished, got ${seenPlans}`);
    const sites = objects(sim).filter(o => o.type === "constructionSite" && o.room === ROOM);
    assert.isAtLeast(sites.length, 1, "expected next site to be placed after road finished");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
