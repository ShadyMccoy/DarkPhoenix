/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 24, y: 12 };
const CTRL_LINK = { x: 23, y: 14 };
const SPAWN_LINK = { x: 27, y: 25 };
const STORAGE = { x: 25, y: 23 };
const RELAY = { x: 47, y: 25 };

function openBorderTerrain(exits: { east?: boolean; west?: boolean; north?: boolean; south?: boolean }): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (y === 0) return exits.north && x >= 10 && x <= 40 ? "." : "#";
      if (y === 49) return exits.south && x >= 10 && x <= 40 ? "." : "#";
      if (x === 0) return exits.west && y >= 10 && y <= 40 ? "." : "#";
      if (x === 49) return exits.east && y >= 10 && y <= 40 ? "." : "#";
      return ".";
    }).join("")
  );
}

describe("ops relay over-cap and mod-800 hot-potato stall", function () {
  this.timeout(120000);
  const bot = opsBot("ops-relay-overcap");

  it("RCL8 clears >=600e partial relay remainders into spawn.link without stalling 12C haulers, and caps long relay haulers at <=16C", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const exts = extensions(60, { level: 8, energy: 200 }).filter(
      e =>
        !(e.x === CTRL_LINK.x && e.y === CTRL_LINK.y) &&
        !(e.x === SPAWN_LINK.x && e.y === SPAWN_LINK.y) &&
        !(e.x === STORAGE.x && e.y === STORAGE.y) &&
        !(e.x === 26 && e.y === 24) &&
        !(e.x === 23 && e.y === 22) &&
        !(e.x === 25 && e.y === 21)
    );
    const tellerBody = Array(16).fill("carry");
    const minerBody = [...Array(5).fill("work"), "move"];
    const haul12 = [...Array(12).fill("carry"), ...Array(12).fill("move")];

    sim.addRoom(HOME, openBorderTerrain({ east: true }), [
      { type: "controller", ...CTRL, owned: true, level: 8, progress: 0 },
      { type: "source", x: 14, y: 21 },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "spawn", name: `${HOME}-spawn2`, x: 23, y: 22, energy: 300 },
      { type: "spawn", name: `${HOME}-spawn3`, x: 25, y: 21, energy: 300 },
      { type: "storage", ...STORAGE, energy: 80000 },
      { type: "link", ...CTRL_LINK, energy: 400 },
      { type: "link", ...SPAWN_LINK, energy: 0 },
      // Seed 600e remainder in relay: previously blocked (<800e) on relay->spawnLink.
      { type: "link", ...RELAY, energy: 600 },
      { type: "creep", name: "t0", body: tellerBody, x: 26, y: 24, ttl: 1400 },
      { type: "creep", name: "m0", body: minerBody, x: 15, y: 21, ttl: 1400 },
      { type: "creep", name: "h0", body: haul12, x: 45, y: 25, energy: 600, ttl: 1400 },
      ...exts
    ]);
    sim.addRoom("W0N1", openBorderTerrain({ west: true, north: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 10000 } }
    ]);
    sim.addRoom("W0N2", BORDERED_TERRAIN.map((row, y) => (y === 49 ? row.slice(0, 10) + ".".repeat(31) + row.slice(41) : row)), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 10000 } },
      { type: "source", x: 35, y: 20 },
      { type: "creep", name: "m_diag", body: minerBody, x: 35, y: 21, ttl: 1400 }
    ]);

    const allObjs = objects(sim);
    const diagSrc = allObjs.find(o => o.type === "source" && o.room === "W0N2")!;
    const homeSrc = allObjs.find(o => o.type === "source" && o.room === HOME)!;
    const relayObj = allObjs.find(o => o.type === "link" && o.x === RELAY.x && o.y === RELAY.y)!;
    sim.memoryData.creeps = {
      t0: { job: `haul:spawn:${HOME}->spawn:${HOME}`, opRoom: HOME, arrived: true },
      m0: { job: `mine:src:${homeSrc._id}`, opRoom: HOME, arrived: true },
      m_diag: { job: `mine:src:${diagSrc._id}`, opRoom: HOME, arrived: true },
      h0: { job: `haul:src:${diagSrc._id}->relay:${relayObj._id}`, opRoom: HOME, arrived: true, d: true }
    };

    // Tick 1: h0 moves (45,25)->(46,25) while relay (600e) fires to empty spawn.link (600e -> 0e).
    sim.tick();
    const relayAfterT1 = objects(sim).find(o => o._id === relayObj._id)!;
    assert.equal(
      relayAfterT1.store.energy,
      0,
      "600e partial relay remainder should fire into empty spawn.link instead of waiting forever at <800e"
    );

    // Tick 2: h0 unloads all 600e in 1 tick with zero mod-800 stall!
    sim.tick();
    const h0AfterT2 = objects(sim).find(o => o.type === "creep" && o.name === "h0")!;
    assert.equal(
      h0AfterT2.store.energy,
      0,
      `h0 stalled holding ${h0AfterT2.store.energy}e after relay failed to clear 600e`
    );

    const spawnedDiagHaul = runUntil(sim, 250, () => {
      const p = plan(sim, HOME);
      const op = p?.ops?.find(
        (o: any) => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs?.supply?.at === `src:${diagSrc._id}`
      );
      return Boolean(
        op &&
          objects(sim).some(
            o => o.type === "creep" && !o.spawning && sim.memoryData.creeps?.[o.name]?.job === op.id
          )
      );
    });
    assert.isTrue(spawnedDiagHaul, "never spawned hauler for diagonal W0N2 source");

    const p = plan(sim, HOME);
    const diagOp = p.ops.find(
      (o: any) => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs?.supply?.at === `src:${diagSrc._id}`
    );
    assert.isDefined(diagOp);
    assert.equal(diagOp.inputs.toNodeId, `relay:${relayObj._id}`);
    assert.isAtMost(
      diagOp.body.carry,
      16,
      `RCL8 relay hauler body exceeded 16C (800e): ${diagOp.body.carry}C${diagOp.body.move}M`
    );
    assert.deepEqual(sim.errors, []);
  });
});
