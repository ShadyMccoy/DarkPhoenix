/** Two rooms must not ship energy to each other. No rule forbids it: these measure it, so its cause can be fixed. */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { plan } from "../sim/imagine";
import { opsBot } from "../sim/opsWorld";
const { runGymStrip } = require("../sim/gymStrip");
const { roomObjects, jobsOf } = require("../sim/strip");

const TICKS = 4000;
const OPEN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

describe("backlog: two rooms shipping energy to each other", function () {
  this.timeout(600000);
  const bot = opsBot("ops-pingpong");

  it("never plans it, at any pair of stored amounts", () => {
    const sends = (bank: number, other: number): number =>
      plan({ rcl: 6, bank, neighbour: { walk: 60, rcl: 6, bank: other } }).sent;
    const banks = [0, 50000, 100000, 200000, 500000];
    const both: string[] = [];
    for (const a of banks) {
      for (const b of banks) if (a <= b && sends(a, b) > 0 && sends(b, a) > 0) both.push(`${a}/${b}`);
    }
    assert.deepEqual(both, []);
  });

  it("never does it in the simulator, between two level 6 rooms with 50k each", () => {
    const rooms = [0, 1].map(() => ({ name: "even", rcl: 6, exts: 40, stock: 50000, links: true }));
    const carried: Record<string, number> = {};
    runGymStrip({
      botFile: bot.file,
      cases: rooms,
      ticks: TICKS,
      terrain: OPEN,
      buildRoom: roomObjects,
      initMemory: (_: any, i: number) => ({ creeps: jobsOf(i) }),
      onTick: (sim: any) => {
        for (const o of Object.values(sim.roomObjects) as any[]) {
          if (!o || o.type !== "creep") continue;
          const to = /->bank:(\w+)$/.exec((sim.memoryData.creeps[o.name] || {}).job || "")?.[1];
          if (to) carried[to] = (carried[to] || 0) + o.body.filter((b: any) => b.type === "carry").length;
        }
      }
    });
    console.log(`CARRY-part ticks toward each room's bank: ${JSON.stringify(carried)}`);
    assert.isBelow(Object.keys(carried).length, 2);
  });
});
