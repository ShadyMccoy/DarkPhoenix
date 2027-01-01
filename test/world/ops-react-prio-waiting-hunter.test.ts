/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W21N1";
const SK = "W20N1";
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

describe("gym: react tender promoted for waiting unboosted hunter (REACT-PRIO-WAITING-HUNTER)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-react-prio-waiting-hunter");

  it("spawns react promptly and boosts the waiting UH2O hunter in < 200 ticks instead of stalling 744t", () => {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const sim = new FastSim({ botFile: bot.file, gclLevel: 1, logConsole: false, audit: true });
    sim.addRoom(HOME, openTerrain({ e: true }), [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnH", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 20000, UH2O: 400 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(6),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(SK, openTerrain({ w: true }), [
      {
        type: "source",
        x: 12,
        y: 12,
        energy: C.SOURCE_ENERGY_KEEPER_CAPACITY,
        energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY
      },
      {
        type: "source",
        x: 12,
        y: 25,
        energy: C.SOURCE_ENERGY_KEEPER_CAPACITY,
        energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY
      },
      {
        type: "source",
        x: 12,
        y: 38,
        energy: C.SOURCE_ENERGY_KEEPER_CAPACITY,
        energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY
      },
      ...staggeredLairs([
        [15, 9],
        [15, 22],
        [15, 35]
      ])
    ]);

    let huntSpawnTick = 0;
    let reactSpawnTick = 0;
    let huntBoostTick = 0;

    runFor(sim, 2000, tick => {
      for (const o of objects(sim)) {
        if (o.type !== "creep" || o.spawning) continue;
        const job = sim.memoryData.creeps?.[o.name]?.job || "";
        if (!reactSpawnTick && (job.startsWith("react:") || o.name.startsWith("react_"))) reactSpawnTick = tick;
        if (!huntSpawnTick && (job.startsWith("hunt:") || o.name.startsWith("hunt_"))) huntSpawnTick = tick;
        if (
          !huntBoostTick &&
          (job.startsWith("hunt:") || o.name.startsWith("hunt_")) &&
          Array.isArray(o.body) &&
          o.body.some((p: any) => p.type === "attack" && p.boost === "UH2O")
        ) {
          huntBoostTick = tick;
        }
      }
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAbove(huntSpawnTick, 0, "expected a hunter to spawn");
    assert.isAbove(reactSpawnTick, 0, "expected a react tender to spawn");
    assert.isAbove(huntBoostTick, 0, `expected hunter to boost UH2O (hunt@${huntSpawnTick}, react@${reactSpawnTick})`);
    const waitTicks = huntBoostTick - huntSpawnTick;
    assert.isBelow(
      waitTicks,
      200,
      `expected waiting hunter to boost in < 200 ticks, got ${waitTicks}t (hunt@${huntSpawnTick}, react@${reactSpawnTick}, boost@${huntBoostTick})`
    );
  });
});
