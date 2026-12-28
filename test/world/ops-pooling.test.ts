/** A maxed room with a full storage next to a young room: the young one should level sooner. */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
const { runGymStrip } = require("../sim/gymStrip");
const { roomObjects, jobsOf, roomName } = require("../sim/strip");

const TICKS = 8000;
const TO_GO = 30000;
const RCL7_AT = 3640000;
const OPEN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);
const YOUNG = { name: "young", rcl: 6, exts: 40, stock: 0, links: true, progress: RCL7_AT - TO_GO };
const DONOR = { name: "full", rcl: 8, exts: 60, stock: 900000, links: true };

describe("ops pooling: stored energy crosses rooms", function () {
  this.timeout(600000);
  const bot = opsBot("ops-pooling");

  const run = (cases: any[]): { levelled: number; errors: unknown[]; donorStock: number } => {
    let levelled = TICKS;
    const result = runGymStrip({
      botFile: bot.file,
      cases,
      ticks: TICKS,
      terrain: OPEN,
      buildRoom: roomObjects,
      initMemory: (_: any, i: number) => ({ creeps: jobsOf(i) }),
      onTick: (sim: any, t: number) => {
        if (levelled === TICKS && sim.roomObjects.c0.level >= 7) levelled = t;
      }
    });
    const donorStock = Object.values(result.sim.roomObjects)
      .filter((o: any) => o && o.room === roomName(1) && o.type === "storage")
      .reduce((n: number, o: any) => n + (o.store.energy || 0), 0);
    return { levelled, errors: result.errors, donorStock };
  };

  let alone: ReturnType<typeof run>;

  before(() => {
    alone = run([YOUNG]);
  });

  it("a young room beside a full maxed one reaches its next level at least 15% sooner", () => {
    const paired = run([YOUNG, DONOR]);
    console.log(`level 7 at tick ${alone.levelled} alone, ${paired.levelled} beside a full room (its storage ${paired.donorStock})`);
    assert.deepEqual(alone.errors.concat(paired.errors), []);
    assert.isBelow(alone.levelled, TICKS, "the young room must level on its own inside the run");
    assert.isAtMost(paired.levelled, 0.85 * alone.levelled);
  });

  it("a neighbour with nothing stored costs the young room nothing", () => {
    const paired = run([YOUNG, { ...DONOR, stock: 0 }]);
    console.log(`level 7 at tick ${paired.levelled} beside an empty room`);
    assert.deepEqual(paired.errors, []);
    assert.isAtMost(paired.levelled, 1.02 * alone.levelled);
  });
});
