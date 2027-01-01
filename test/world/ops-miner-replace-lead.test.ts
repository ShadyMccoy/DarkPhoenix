/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W0N0";
const MID = "W1N0";
const REMOTE = "W2N0";
const MINER_5W1M = ["work", "work", "work", "work", "work", "move"];
const MINER_5W2M = ["work", "work", "work", "work", "work", "move", "move"];
const HAULER = [...Array(13).fill("carry"), ...Array(13).fill("move")];
const UPGRADER = [...Array(4).fill("work"), ...Array(4).fill("carry"), ...Array(4).fill("move")];

function swampBandTerrain(x0: number, x1: number): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => {
      if (x === 0 || x === 49 || y === 0 || y === 49) return "#";
      if (x >= x0 && x <= x1) return "~";
      return ".";
    }).join("")
  );
}

function openWestEast(terrain: string[], sides: { west?: boolean; east?: boolean }): string[] {
  return terrain.map((row, y) => {
    if (y < 20 || y > 30) return row;
    const chars = row.split("");
    if (sides.west) chars[0] = ".";
    if (sides.east) chars[49] = ".";
    return chars.join("");
  });
}

const born = (sim: any) => objects(sim).filter(o => o.type === "creep");

describe("ops miner replaceLead: roaded swamps and long remote walks", function () {
  this.timeout(120000);
  const bot = opsBot("ops-miner-replace-lead");

  it("roaded local swamp source (W4S27): replacement miner uses road speed and does not arrive hundreds of ticks early", () => {
    const srcX = 26;
    const srcY = 25;
    const spawnX = 46;
    const roads = [];
    for (let x = srcX + 1; x < spawnX; x++) {
      roads.push({ type: "road", x, y: srcY });
    }
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(HOME, swampBandTerrain(srcX + 2, spawnX - 2), [
      { type: "controller", x: 46, y: 15, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "s0", x: srcX, y: srcY, energy: 3000, energyCapacity: 3000 },
      { type: "container", x: srcX + 1, y: srcY, energy: 500 },
      { type: "spawn", name: "Spawn1", x: spawnX, y: srcY, energy: 300 },
      ...extensions(20, { level: 4, energy: 50 }),
      ...roads,
      { type: "creep", name: "m0", body: MINER_5W1M, x: srcX + 1, y: srcY, ttl: 500 },
      { type: "creep", name: "h0", body: HAULER, x: 45, y: 25, ttl: 1500 },
      { type: "creep", name: "h1", body: HAULER, x: 44, y: 25, ttl: 1500 },
      { type: "creep", name: "f0", body: HAULER, x: 46, y: 26, ttl: 1500 },
      { type: "creep", name: "u0", body: UPGRADER, x: 46, y: 18, ttl: 1500 }
    ]);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", opRoom: HOME, arrived: true },
      h0: { job: `roadHaul:src:s0->spawn:${HOME}`, opRoom: HOME, arrived: true },
      h1: { job: `roadHaul:src:s0->spawn:${HOME}`, opRoom: HOME, arrived: true },
      f0: { job: `fill:spawn:${HOME}`, opRoom: HOME, arrived: true },
      u0: { job: `upgrade:ctrl:${objects(sim).find(o => o.type === "controller")!._id}`, opRoom: HOME, arrived: true }
    };

    let firstReplaceLead = 0;
    let hireSpawnTick: number | null = null;
    let hireArriveTick: number | null = null;
    let oldTtlAtArrive: number | null = null;
    let gapTicks = 0;

    runFor(sim, 520, tick => {
      const p = plan(sim, HOME);
      const mineOp = p?.ops?.find((o: any) => o.kind === "mine");
      if (mineOp && firstReplaceLead === 0) firstReplaceLead = mineOp.replaceLead;

      let atSrc = 0;
      let oldTtl = 0;
      for (const c of born(sim)) {
        const job = sim.memoryData.creeps?.[c.name]?.job ?? "";
        if (!job.startsWith("mine:")) continue;
        if (c.name === "m0") oldTtl = c.ttl ?? 0;
        if (c.name !== "m0" && hireSpawnTick === null) hireSpawnTick = tick;
        if (!c.spawning && Math.max(Math.abs(c.x - srcX), Math.abs(c.y - srcY)) <= 1) {
          atSrc++;
          if (c.name !== "m0" && hireArriveTick === null) {
            hireArriveTick = tick;
            oldTtlAtArrive = oldTtl;
          }
        }
      }
      if (atSrc === 0) gapTicks++;
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAbove(firstReplaceLead, 0, "missing mine op replaceLead");
    assert.isBelow(
      firstReplaceLead,
      140,
      `roaded swamp mine replaceLead (${firstReplaceLead}t) should match road speed, not off-road swamp fatigue`
    );
    assert.isNotNull(hireArriveTick, "replacement miner never arrived");
    assert.isAtMost(
      oldTtlAtArrive!,
      80,
      `replacement arrived ${oldTtlAtArrive}t early and hogged the source seat (spawned t${hireSpawnTick}, arrived t${hireArriveTick})`
    );
    assert.isAtMost(gapTicks, 1, `source went unmined for ${gapTicks}t across roaded swamp turnover`);
  });

  it("long unroaded remote walk (d > 60): sizes 5W2M miner with much smaller replaceLead and clean handoff", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(HOME, openWestEast(BORDERED_TERRAIN, { west: true }), [
      { type: "controller", x: 35, y: 25, owned: true, level: 4, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 30, y: 25, energy: 300 },
      ...extensions(20, { level: 4, energy: 50 }),
      { type: "storage", x: 29, y: 25, energy: 20000 }
    ]);
    sim.addRoom(MID, openWestEast(BORDERED_TERRAIN, { west: true, east: true }), []);
    sim.addRoom(REMOTE, openWestEast(BORDERED_TERRAIN, { east: true }), [
      { type: "controller", _id: "rc", x: 25, y: 20, reserved: { username: "player", ticksToEnd: 4000 } },
      { type: "source", _id: "rs0", x: 30, y: 25, energy: 3000, energyCapacity: 3000 },
      { type: "container", x: 31, y: 25, energy: 500 }
    ]);
    sim.memoryData.creeps = {};

    const planned = runUntil(sim, 150, () => {
      const p = plan(sim, HOME);
      return Boolean(p?.ops?.find((o: any) => o.id === "mine:src:rs0"));
    });
    assert.isTrue(planned, "never planned remote source rs0");

    const mineOp = plan(sim, HOME).ops.find((o: any) => o.id === "mine:src:rs0");
    assert.deepEqual(
      mineOp.body,
      { work: 5, carry: 0, move: 2 },
      `expected faster 5W2M miner for long walk, got ${JSON.stringify(mineOp.body)}`
    );
    assert.isBelow(
      mineOp.replaceLead,
      380,
      `long remote mine replaceLead (${mineOp.replaceLead}t) should reflect 5W2M pace`
    );

    let firstOverlapAt: number | null = null;
    let firstOldTtlAtOverlap: number | null = null;
    const seedSim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    seedSim.addRoom(HOME, openWestEast(BORDERED_TERRAIN, { west: true }), [
      { type: "controller", x: 35, y: 25, owned: true, level: 4, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 30, y: 25, energy: 300 },
      ...extensions(20, { level: 4, energy: 50 }),
      { type: "storage", x: 29, y: 25, energy: 20000 },
      { type: "creep", name: "f0", body: HAULER, x: 30, y: 26, ttl: 1500 }
    ]);
    seedSim.addRoom(MID, openWestEast(BORDERED_TERRAIN, { west: true, east: true }), []);
    seedSim.addRoom(REMOTE, openWestEast(BORDERED_TERRAIN, { east: true }), [
      { type: "controller", _id: "rc", x: 25, y: 20, reserved: { username: "player", ticksToEnd: 4000 } },
      { type: "source", _id: "rs0", x: 30, y: 25, energy: 3000, energyCapacity: 3000 },
      { type: "container", x: 31, y: 25, energy: 500 },
      { type: "creep", name: "m0", body: MINER_5W2M, x: 31, y: 25, ttl: 550 }
    ]);
    seedSim.memoryData.creeps = {
      f0: { job: `fill:spawn:${HOME}`, opRoom: HOME, arrived: true },
      m0: { job: "mine:src:rs0", opRoom: HOME, arrived: true }
    };

    runFor(seedSim, 600, tick => {
      const m0 = born(seedSim).find(c => c.name === "m0");
      for (const c of born(seedSim)) {
        if (c.name === "m0") continue;
        if (seedSim.memoryData.creeps?.[c.name]?.job !== "mine:src:rs0") continue;
        if (!c.spawning && c.room === REMOTE && Math.max(Math.abs(c.x - 30), Math.abs(c.y - 25)) <= 1) {
          if (firstOverlapAt === null) {
            firstOverlapAt = tick;
            firstOldTtlAtOverlap = m0?.ttl ?? 0;
          }
        }
      }
    });

    assert.equal(seedSim.errors.length, 0, seedSim.errors[0]);
    assert.isNotNull(firstOverlapAt, "replacement miner never arrived at remote source");
    assert.isAtMost(
      firstOldTtlAtOverlap!,
      120,
      `remote replacement arrived ${firstOldTtlAtOverlap}t early`
    );
  });
});
