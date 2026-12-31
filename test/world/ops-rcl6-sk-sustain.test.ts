/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const BACK = "W12N1";
const ADJ = "W11N1";
const SK_ROOM = "W10N1";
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

describe("gym: RCL6 SK sustain and 1-hop UH priority (RCL6-SK-SUSTAIN)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-rcl6-sk-sustain");

  it("2-hop lab hub ships UH to adjacent 1-hop hub, and 1-hop keeps hunt alive after UH dips below 450", () => {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(BACK, openTerrain({ e: true }), [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnB", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 20000, UH: 600 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(6),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(ADJ, openTerrain({ w: true, e: true }), [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnA", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 20000 } },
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

    const roomUH = (room: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room)
        .reduce((sum: number, o: any) => sum + (o.store?.UH || 0), 0);

    let adjGotUH = false;
    let backStoleHunt = false;
    let keptAliveBelow450 = false;
    let sawBoostedHunter = false;

    runFor(sim, 1800, tick => {
      if (!adjGotUH && roomUH(ADJ) >= 450) adjGotUH = true;
      const backOps: any[] = plan(sim, BACK)?.ops ?? [];
      if (backOps.some(o => o.kind === "hunt" && o.inputs?.room === SK_ROOM)) backStoleHunt = true;

      const adjOps: any[] = plan(sim, ADJ)?.ops ?? [];
      const adjHunt = adjOps.find(o => o.kind === "hunt" && o.inputs?.room === SK_ROOM);
      const liveBoosted = objects(sim).some(
        (o: any) =>
          o.type === "creep" &&
          !o.spawning &&
          sim.memoryData.creeps?.[o.name]?.job === `hunt:${SK_ROOM}` &&
          Array.isArray(o.body) &&
          o.body.some((p: any) => p.type === "attack" && p.boost === "UH") &&
          (o.ageTime ?? 0) - tick > (adjHunt?.replaceLead ?? 100)
      );
      if (liveBoosted) {
        sawBoostedHunter = true;
        if (adjHunt && roomUH(ADJ) < 450) keptAliveBelow450 = true;
      }
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(adjGotUH, "2-hop lab hub must ship UH to adjacent 1-hop lab hub");
    assert.isFalse(backStoleHunt, "2-hop lab hub must not steal hunt from adjacent 1-hop lab hub");
    assert.isTrue(sawBoostedHunter, "1-hop lab hub must field a living UH-boosted hunter");
    assert.isTrue(keptAliveBelow450, "1-hop lab hub must keep hunt alive once UH dips below 450 with live hunter");
    assert.isAbove(sim.getEnergyAudit(SK_ROOM)?.harvested || 0, 0, "SK room must harvest energy under 1-hop hunter");
  });
});
