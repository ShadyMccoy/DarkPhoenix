/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM_A = "W21N1";
const SK_A = "W20N1";
const ROOM_B = "W22N1";
const SK_B = "W23N1";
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

function addSkRoom(sim: any, name: string, exits: { e?: boolean; w?: boolean }) {
  sim.addRoom(name, openTerrain(exits), [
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
}

describe("gym: split sub-dose UH2O consolidation across RCL6 colonies (BOOST-SHARE-CONSOLIDATE)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-boost-share-consolidate");

  it("consolidates 245 + 155 UH2O into the larger holder and fields a live UH2O-boosted hunter", () => {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(ROOM_A, openTerrain({ w: true, e: true }), [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnA", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 20000, UH2O: 245 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(6),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(ROOM_B, openTerrain({ w: true, e: true }), [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnB", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 20000, UH2O: 155 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(6),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    addSkRoom(sim, SK_A, { w: true });
    addSkRoom(sim, SK_B, { e: true });

    const roomUH2O = (room: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room)
        .reduce((sum: number, o: any) => sum + (o.store?.UH2O || 0), 0);

    let winner = "";
    let winnerTick = 0;
    let sawBoostedHunter = false;
    let boostedRoom = "";

    runFor(sim, 2400, tick => {
      if (!winner) {
        const a = roomUH2O(ROOM_A);
        const b = roomUH2O(ROOM_B);
        if (a >= 400 && b === 0) {
          winner = ROOM_A;
          winnerTick = tick;
        } else if (b >= 400 && a === 0) {
          winner = ROOM_B;
          winnerTick = tick;
        }
      }
      if (!sawBoostedHunter && winner) {
        const hit = objects(sim).find(
          (o: any) =>
            o.type === "creep" &&
            !o.spawning &&
            sim.memoryData.creeps?.[o.name]?.job?.startsWith("hunt:") &&
            Array.isArray(o.body) &&
            o.body.some((p: any) => p.type === "attack" && p.boost === "UH2O")
        );
        if (hit) {
          sawBoostedHunter = true;
          boostedRoom = sim.memoryData.creeps[hit.name].job.slice(5);
        }
      }
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(winner === ROOM_A || winner === ROOM_B, "split UH2O (245 + 155) must consolidate into one colony");
    assert.isTrue(
      sawBoostedHunter,
      `${winner} (consolidated at t=${winnerTick}) must spawn and boost a live UH2O hunter`
    );
    assert.isAbove(
      sim.getEnergyAudit(boostedRoom)?.harvested || 0,
      0,
      `SK room ${boostedRoom} must harvest energy under UH2O hunter`
    );
  });
});
