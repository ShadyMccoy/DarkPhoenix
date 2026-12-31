/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, find, objects, opsBot, plan, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const SK_ROOM = "W0N1";

function roomTerrain(exits: { e?: boolean; w?: boolean }): string[] {
  const rows = BORDERED_TERRAIN.map(r => r.split(""));
  for (let i = 20; i <= 30; i++) {
    if (exits.w) rows[i][0] = ".";
    if (exits.e) rows[i][49] = ".";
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

function runScenario(botFile: string, mineralAmount: number, ticks: number) {
  const sim = new FastSim({ botFile, gclLevel: 1, logConsole: false, audit: true });
  sim.addRoom(HOME, roomTerrain({ e: true }), [
    { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
    { type: "source", x: 14, y: 25 },
    { type: "source", x: 36, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "spawn", name: "Spawn2", x: 22, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 50000 },
    { type: "terminal", x: 25, y: 21, energy: 5000 },
    ...towers(7),
    ...extensions(50, { energy: 100, level: 7 })
  ]);
  sim.addRoom(SK_ROOM, roomTerrain({ w: true }), [
    {
      type: "source",
      x: 36,
      y: 14,
      energy: C.SOURCE_ENERGY_KEEPER_CAPACITY,
      energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY
    },
    {
      type: "source",
      x: 36,
      y: 36,
      energy: C.SOURCE_ENERGY_KEEPER_CAPACITY,
      energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY
    },
    {
      type: "source",
      x: 16,
      y: 25,
      energy: C.SOURCE_ENERGY_KEEPER_CAPACITY,
      energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY
    },
    ...staggeredLairs([
      [33, 11],
      [33, 33],
      [19, 22],
      [28, 22]
    ]),
    { type: "mineral", x: 28, y: 25, mineralType: "X", density: 3, mineralAmount },
    { type: "extractor", x: 28, y: 25 }
  ]);
  sim.setHistory("energy", Array(14).fill(148));
  sim.setHistory("X", Array(14).fill(898));
  sim.addOrder({ type: "buy", resourceType: "energy", price: 148, amount: 1000000, roomName: HOME });

  const skMineral = objects(sim).find((o: any) => o.room === SK_ROOM && o.type === "mineral")!;
  let maxHuntLairs = 0;
  let sawMineralOp = false;

  runFor(sim, ticks, () => {
    const ops: any[] = plan(sim, HOME)?.ops ?? [];
    for (const op of ops) {
      if (op.kind === "hunt" && op.inputs?.room === SK_ROOM) {
        maxHuntLairs = Math.max(maxHuntLairs, op.inputs.lairs || 0);
      }
      if (op.kind === "mineMineral" && op.inputs?.mineralNodeId?.includes(skMineral._id)) {
        sawMineralOp = true;
      }
    }
  });

  const dug = mineralAmount - (skMineral.mineralAmount || 0);
  const stor = find(sim, "storage", HOME)?.store?.X || 0;
  const term = find(sim, "terminal", HOME)?.store?.X || 0;
  return {
    errors: sim.errors,
    maxHuntLairs,
    sawMineralOp,
    dug,
    landed: stor + term,
    energyHarvested: sim.getEnergyAudit(SK_ROOM)?.harvested || 0
  };
}

describe("gym: SK mineral extraction with 4th mineral lair (SK-MINERAL-EXTRACT)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-sk-mineral");

  it("hunts the 4th mineral lair, digs X, and lands it at home", () => {
    const r = runScenario(bot.file, C.MINERAL_DENSITY[3], 1500);
    assert.deepEqual(r.errors, []);
    assert.equal(r.maxHuntLairs, 4, `expected 4-lair hunt, got ${r.maxHuntLairs}`);
    assert.isTrue(r.sawMineralOp, "expected mineMineral op for SK X deposit");
    assert.isAbove(r.dug, 0, "expected SK X to be dug");
    assert.isAbove(r.landed, 0, "expected SK X to be landed at home");
  });

  it("control: depleted SK mineral leaves the 4th lair alone and keeps 3-lair energy hunting", () => {
    const r = runScenario(bot.file, 0, 900);
    assert.deepEqual(r.errors, []);
    assert.equal(r.maxHuntLairs, 3, `expected 3-lair hunt when mineral empty, got ${r.maxHuntLairs}`);
    assert.isFalse(r.sawMineralOp, "must not schedule mineMineral for depleted SK mineral");
    assert.isAbove(r.energyHarvested, 0, "expected SK energy hunting to keep working");
  });
});
