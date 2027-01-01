/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const BACK = "W22N1";
const ADJ = "W21N1";
const SK_ROOM = "W20N1";
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2]
];

function openTerrain(exits: { e?: boolean; w?: boolean }): string[] {
  const rows = BORDERED_TERRAIN.map(r => r.split(""));
  for (let y = 14; y <= 28; y++) {
    if (exits.e) rows[y][49] = ".";
    if (exits.w) rows[y][0] = ".";
  }
  return rows.map(r => r.join(""));
}

function staggeredLairs(lairs: [number, number][]) {
  let due = 1 - C.ENERGY_REGEN_TIME / 4;
  return lairs.map(([x, y]) => ({
    type: "keeperLair",
    x,
    y,
    nextSpawnTime: (due += C.ENERGY_REGEN_TIME / 4)
  }));
}

describe("gym: RCL6 urgent UH raw priority (RCL6-UH-RAW-PRIORITY)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-rcl6-uh-raw-priority");

  it("non-adjacent donor ships H past GH reserve to UH=445 SK hub, unlocking >=450 UH and a boosted hunter", () => {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(BACK, openTerrain({ e: true }), [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnB22", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 20000, H: 1000, G: 1000 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(6),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(ADJ, openTerrain({ w: true, e: true }), [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnA21", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 20000, UH: 445, U: 200 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(6),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(SK_ROOM, openTerrain({ w: true }), [
      { type: "source", x: 12, y: 12, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      { type: "source", x: 12, y: 25, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      { type: "source", x: 12, y: 38, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      ...staggeredLairs([
        [15, 9],
        [15, 22],
        [15, 35]
      ])
    ]);

    const roomMineral = (room: string, res: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room)
        .reduce((sum: number, o: any) => sum + (o.store?.[res] || 0), 0);

    let adjGotH = false;
    let adjReached450 = false;
    let sawBoostedHunter = false;

    runFor(sim, 1600, () => {
      if (!adjGotH && roomMineral(ADJ, "H") > 0) adjGotH = true;
      if (!adjReached450 && roomMineral(ADJ, "UH") >= 450) adjReached450 = true;
      if (
        !sawBoostedHunter &&
        objects(sim).some(
          (o: any) =>
            o.type === "creep" &&
            !o.spawning &&
            sim.memoryData.creeps?.[o.name]?.job === `hunt:${SK_ROOM}` &&
            Array.isArray(o.body) &&
            o.body.some((p: any) => p.type === "attack" && p.boost === "UH")
        )
      ) {
        sawBoostedHunter = true;
      }
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(adjGotH, "non-adjacent donor must urgently ship H past GH reserve to UH=445 SK hub");
    assert.isTrue(adjReached450, "SK hub must synthesize the missing UH to reach >= 450");
    assert.isTrue(sawBoostedHunter, "SK hub must field a living UH-boosted hunter");
  });
});
