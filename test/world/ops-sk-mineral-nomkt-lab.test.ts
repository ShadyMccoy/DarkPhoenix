/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const SIBLING = "W32N1";
const ADJ = "W31N1";
const SK_ROOM = "W30N1";
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 2],
  [1, 4],
  [2, 4],
  [3, 2],
  [3, 3],
  [3, 4]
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

describe("gym: no-market SK catalyst mining via empire T2 partner (SK-MINERAL-NOMKT-LAB-NEED)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-sk-mineral-nomkt-lab");

  function runScenario(siblingGh2o: number, ticks: number) {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const siblingTerm: Record<string, number> = { energy: 20000 };
    if (siblingGh2o > 0) siblingTerm.GH2O = siblingGh2o;

    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(SIBLING, openTerrain({ e: true }), [
      { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnS32a", x: 25, y: 25, energy: 300 },
      { type: "spawn", name: "SpawnS32b", x: 23, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: siblingTerm },
      ...towers(7),
      ...extensions(50, { energy: 100, level: 7 })
    ]);
    sim.addRoom(ADJ, openTerrain({ w: true, e: true }), [
      { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnA31a", x: 25, y: 25, energy: 300 },
      { type: "spawn", name: "SpawnA31b", x: 23, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 20000 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(7),
      ...extensions(50, { energy: 100, level: 7 })
    ]);
    sim.addRoom(SK_ROOM, openTerrain({ w: true }), [
      { type: "source", x: 12, y: 12, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      { type: "source", x: 12, y: 25, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      { type: "source", x: 12, y: 38, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      { type: "mineral", x: 18, y: 20, mineralType: "X", density: 3, mineralAmount: C.MINERAL_DENSITY[3] },
      { type: "extractor", x: 18, y: 20 },
      ...staggeredLairs([
        [15, 9],
        [15, 22],
        [15, 35],
        [20, 17]
      ])
    ]);

    const startX = C.MINERAL_DENSITY[3];
    let peakLandedX = 0;
    runFor(sim, ticks, () => {
      const landed = objects(sim)
        .filter((o: any) => o.room === ADJ && (o.type === "terminal" || o.type === "storage"))
        .reduce((sum: number, o: any) => sum + (o.store?.X || 0), 0);
      if (landed > peakLandedX) peakLandedX = landed;
    });
    const minObj: any = objects(sim).find((o: any) => o.room === SK_ROOM && o.type === "mineral");
    const dugX = startX - (minObj ? minObj.mineralAmount : startX);
    return { errors: sim.errors.length, orders: Object.keys(sim.marketOrders || {}).length, dugX, peakLandedX };
  }

  it("extracts and lands SK X with zero market when a sibling room holds GH2O:1000", () => {
    const res = runScenario(1000, 1800);
    assert.equal(res.errors, 0);
    assert.equal(res.orders, 0);
    assert.isAbove(res.dugX, 0, "SK X should be extracted when empire holds GH2O");
    assert.isAbove(res.peakLandedX, 0, "SK X should land in ADJ terminal/storage");
  });

  it("leaves SK X unmined with zero market when no room holds any T2 partner", () => {
    const res = runScenario(0, 900);
    assert.equal(res.errors, 0);
    assert.equal(res.orders, 0);
    assert.equal(res.dugX, 0, "SK X must stay unmined with 0 empire T2 partners");
    assert.equal(res.peakLandedX, 0);
  });
});
