/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME_W = "W1N1";
const HOME_N = "W0N2";
const SK_ROOM = "W0N1";

function roomTerrain(exits: { n?: boolean; s?: boolean; e?: boolean; w?: boolean }): string[] {
  const rows = BORDERED_TERRAIN.map(r => r.split(""));
  for (let i = 20; i <= 30; i++) {
    if (exits.n) rows[0][i] = ".";
    if (exits.s) rows[49][i] = ".";
    if (exits.w) rows[i][0] = ".";
    if (exits.e) rows[i][49] = ".";
  }
  return rows.map(r => r.join(""));
}

function homeObjects(name: string) {
  return [
    { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
    { type: "source", x: 14, y: 25 },
    { type: "source", x: 36, y: 25 },
    { type: "spawn", name: `Spawn1_${name}`, x: 25, y: 25, energy: 300 },
    { type: "spawn", name: `Spawn2_${name}`, x: 22, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 50000 },
    ...towers(7),
    ...extensions(50, { energy: 100, level: 7 })
  ];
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

describe("gym: 2-home SK room contention and ownership partitioning", function () {
  this.timeout(60000);
  const bot = opsBot("ops-sk-partition");

  it("at most one RCL7 home hunts or mines the shared SK room at a time after settle", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(HOME_W, roomTerrain({ e: true }), homeObjects(HOME_W));
    sim.addRoom(HOME_N, roomTerrain({ s: true }), homeObjects(HOME_N));
    sim.addRoom(SK_ROOM, roomTerrain({ w: true, n: true }), [
      { type: "source", x: 14, y: 14, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      { type: "source", x: 36, y: 16, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      { type: "source", x: 16, y: 36, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      ...staggeredLairs([
        [17, 11],
        [33, 13],
        [19, 33],
        [32, 32]
      ]),
      { type: "mineral", x: 35, y: 35, mineralType: "X", density: 3, mineralAmount: C.MINERAL_DENSITY[3] },
      { type: "extractor", x: 35, y: 35 }
    ]);

    const skSources = objects(sim)
      .filter((o: any) => o.room === SK_ROOM && o.type === "source")
      .map((o: any) => o._id);
    const skMineral = objects(sim).find((o: any) => o.room === SK_ROOM && o.type === "mineral")!;

    let maxHuntHomes = 0;
    let huntOverlapTicks = 0;
    let firstOverlapInfo = "";
    let maxMinHomes = 0;
    let maxSrcHomes = 0;
    const huntHomesEver = new Set<string>();

    runFor(sim, 1000, tick => {
      const huntHomes = new Set<string>();
      const minHomes = new Set<string>();
      const srcHomes = new Map<string, Set<string>>();

      for (const home of [HOME_W, HOME_N]) {
        const ops: any[] = plan(sim, home)?.ops ?? [];
        for (const op of ops) {
          if (op.kind === "hunt" && op.inputs?.room === SK_ROOM) {
            huntHomes.add(home);
            huntHomesEver.add(home);
          }
          if (op.kind === "mineMineral" && op.inputs?.mineralNodeId?.includes(skMineral._id)) {
            minHomes.add(home);
          }
          if (op.kind === "mine") {
            for (const sid of skSources) {
              if (op.inputs?.sourceNodeId?.includes(sid)) {
                if (!srcHomes.has(sid)) srcHomes.set(sid, new Set());
                srcHomes.get(sid)!.add(home);
              }
            }
          }
        }
      }

      if (tick >= 400) {
        if (huntHomes.size > maxHuntHomes) maxHuntHomes = huntHomes.size;
        if (huntHomes.size > 1) {
          huntOverlapTicks += 1;
          if (!firstOverlapInfo) firstOverlapInfo = `t=${tick} hunt=${[...huntHomes].join(",")}`;
        }
        if (minHomes.size > maxMinHomes) maxMinHomes = minHomes.size;
        for (const set of srcHomes.values()) {
          if (set.size > maxSrcHomes) maxSrcHomes = set.size;
        }
      }
    });

    const harvested = sim.getEnergyAudit(SK_ROOM)?.harvested || 0;
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAtLeast(huntHomesEver.size, 1, "at least one RCL7 home must plan hunt ops for the shared SK room");
    assert.isAbove(harvested, 0, `expected SK room energy harvested > 0 (got ${harvested}, huntHomes=${[...huntHomesEver].join(",")})`);
    assert.equal(
      huntOverlapTicks,
      0,
      `both homes planned hunt:${SK_ROOM} simultaneously on ${huntOverlapTicks} ticks after t=400 (max=${maxHuntHomes}, first=${firstOverlapInfo})`
    );
    assert.isAtMost(maxMinHomes, 1, `both homes planned mineral mining on ${SK_ROOM} simultaneously (max=${maxMinHomes})`);
    assert.isAtMost(maxSrcHomes, 1, `both homes planned mining the same SK source simultaneously (max=${maxSrcHomes})`);
  });
});
