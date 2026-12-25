/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { scoreSpawn } from "../../src/ops/ops";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const MINER = ["work", "work", "work", "work", "work", "move"];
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

const born = (sim: any) => objects(sim).filter(o => o.type === "creep");
const spawnOf = (creep: { name: string }): string => creep.name.split("_").pop()!;

describe("ops swamp-weighted spawn walks", function () {
  this.timeout(120000);
  const bot = opsBot("ops-swamp-replace");

  it("d=20 with 8 swamp tiles: replacement miner reaches the source before the old miner dies", () => {
    const srcX = 26;
    const srcY = 25;
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(ROOM, swampBandTerrain(srcX + 5, srcX + 12), [
      { type: "controller", x: 46, y: 15, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "s0", x: srcX, y: srcY, energy: 3000, energyCapacity: 3000 },
      { type: "spawn", name: "Spawn1", x: 46, y: 25, energy: 300 },
      ...extensions(20, { level: 4, energy: 50 }),
      { type: "creep", name: "m0", body: MINER, x: srcX + 1, y: srcY, ttl: 320 },
      { type: "creep", name: "h0", body: HAULER, x: 45, y: 25, ttl: 1500 },
      { type: "creep", name: "h1", body: HAULER, x: 44, y: 25, ttl: 1500 },
      { type: "creep", name: "f0", body: HAULER, x: 46, y: 26, ttl: 1500 },
      { type: "creep", name: "f1", body: HAULER, x: 45, y: 26, ttl: 1500 },
      { type: "creep", name: "u0", body: UPGRADER, x: 46, y: 18, ttl: 1500 }
    ]);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true },
      h1: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true },
      f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true },
      f1: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true },
      u0: { job: `upgrade:ctrl:${objects(sim).find(o => o.type === "controller")!._id}`, opRoom: ROOM, arrived: true }
    };

    let gapTicks = 0;
    let firstReplaceLead = 0;
    let hireSpawnTick: number | null = null;
    let hireArriveTick: number | null = null;
    let expectedDelivery = 0;

    runFor(sim, 450, tick => {
      const p = plan(sim, ROOM);
      const mineOp = p?.ops?.find((o: any) => o.kind === "mine");
      const spawnMineOp = p?.ops?.find((o: any) => o.id?.startsWith("spawn:mine:"));
      if (mineOp && firstReplaceLead === 0) {
        firstReplaceLead = mineOp.replaceLead;
      }
      if (spawnMineOp && expectedDelivery === 0) {
        expectedDelivery = scoreSpawn(spawnMineOp.inputs.body, spawnMineOp.inputs.walk).deliveryTicks ?? 0;
      }

      let atSrc = 0;
      for (const c of born(sim)) {
        const job = sim.memoryData.creeps?.[c.name]?.job ?? "";
        if (!job.startsWith("mine:")) continue;
        if (c.name !== "m0" && hireSpawnTick === null) hireSpawnTick = tick;
        if (!c.spawning && Math.max(Math.abs(c.x - srcX), Math.abs(c.y - srcY)) <= 1) {
          atSrc++;
          if (c.name !== "m0" && hireArriveTick === null) hireArriveTick = tick;
        }
      }
      if (atSrc === 0) gapTicks++;
    });

    const actualDelivery = hireSpawnTick !== null && hireArriveTick !== null ? hireArriveTick - hireSpawnTick : -1;
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAbove(actualDelivery, 200, "replacement miner never crossed the swamp band");
    assert.isAtLeast(
      firstReplaceLead,
      actualDelivery,
      `replaceLead (${firstReplaceLead}t) was shorter than actual delivery across swamp (${actualDelivery}t)`
    );
    assert.isAtLeast(
      expectedDelivery,
      actualDelivery - 5,
      `scored delivery (${expectedDelivery}t) underpriced swamp walk (${actualDelivery}t)`
    );
    assert.isAtMost(gapTicks, 1, `source went unmined for ${gapTicks}t across swamp turnover`);
  });

  it("picks the spawn with shorter terrain-weighted walk over a closer-in-steps swampy spawn", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const src = { x: 25, y: 25 };
    const swampSpawn = { name: "SwampSpawn", x: 15, y: 25 };
    const plainSpawn = { name: "PlainSpawn", x: 40, y: 25 };
    sim.addRoom(ROOM, swampBandTerrain(16, 23), [
      { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
      { type: "source", _id: "s0", ...src },
      { type: "spawn", ...swampSpawn, energy: 300 },
      { type: "spawn", ...plainSpawn, energy: 300 }
    ]);
    assert.isTrue(
      runUntil(sim, 60, () => born(sim).length > 0),
      "nothing was ever spawned"
    );
    assert.equal(
      spawnOf(born(sim)[0] as any),
      "PlainSpawn",
      "picked the swamp-blocked spawn over the faster plain spawn"
    );
    const hire = plan(sim, ROOM).ops.find((o: any) => o.id.startsWith("spawn:mine:"));
    assert.equal(hire.inputs.walk, 14, "plan did not price walk from the plain spawn");
    assert.equal(sim.errors.length, 0);
  });

  it("plain terrain keeps the exact step count for walk pricing", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "s0", x: 45, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ]);
    sim.tick();
    const hire = plan(sim, ROOM).ops.find((o: any) => o.id.startsWith("spawn:mine:"));
    assert.equal(hire.inputs.walk, 19);
    assert.equal(sim.errors.length, 0);
  });
});
