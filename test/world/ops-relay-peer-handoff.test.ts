/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { extensions, objects, opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 24, y: 12 };
const CTRL_LINK = { x: 23, y: 14 };
const SPAWN_LINK = { x: 27, y: 25 };
const STORAGE = { x: 25, y: 23 };
const RELAY = { x: 47, y: 25 };

function openBorderTerrain(exits: { east?: boolean; west?: boolean }): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (y === 0 || y === 49) return "#";
      if (x === 0) return exits.west && y >= 10 && y <= 40 ? "." : "#";
      if (x === 49) return exits.east && y >= 10 && y <= 40 ? "." : "#";
      return ".";
    }).join("")
  );
}

function setupWorld(
  botFile: string,
  haulers: { name: string; body: string[]; x: number; y: number; energy: number; ttl: number }[]
) {
  const sim = new FastSim({ botFile, logConsole: false });
  const exts = extensions(60, { level: 8, energy: 200 }).filter(
    e =>
      !(e.x === CTRL_LINK.x && e.y === CTRL_LINK.y) &&
      !(e.x === SPAWN_LINK.x && e.y === SPAWN_LINK.y) &&
      !(e.x === STORAGE.x && e.y === STORAGE.y)
  );
  const minerBody = [...Array(5).fill("work"), "move"];
  sim.addRoom(HOME, openBorderTerrain({ east: true }), [
    { type: "controller", ...CTRL, owned: true, level: 8, progress: 0 },
    { type: "source", x: 14, y: 21 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "storage", ...STORAGE, energy: 80000 },
    // Keep both receiving links full so the relay cannot fire on tick 1.
    { type: "link", ...CTRL_LINK, energy: 800 },
    { type: "link", ...SPAWN_LINK, energy: 800 },
    { type: "link", ...RELAY, energy: 800, cooldown: 10 },
    ...exts,
    ...haulers.map(h => ({ type: "creep", ...h }))
  ]);
  sim.addRoom("W0N1", openBorderTerrain({ west: true }), [
    { type: "controller", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 10000 } },
    { type: "source", x: 6, y: 25 },
    { type: "creep", name: "m_rem", body: minerBody, x: 7, y: 25, ttl: 1400 }
  ]);
  const allObjs = objects(sim);
  const remoteSrc = allObjs.find(o => o.type === "source" && o.room === "W0N1")!;
  const relayObj = allObjs.find(o => o.type === "link" && o.x === RELAY.x && o.y === RELAY.y)!;
  const job = `haul:src:${remoteSrc._id}->relay:${relayObj._id}`;
  sim.memoryData.creeps = {
    m_rem: { job: `mine:src:${remoteSrc._id}`, opRoom: HOME, arrived: true },
    ...Object.fromEntries(haulers.map(h => [h.name, { job, opRoom: HOME, arrived: true, d: true }]))
  };
  return { sim, relayObj };
}

describe("ops relay peer handoff when link is full", function () {
  this.timeout(60000);
  const bot = opsBot("ops-relay-peer-handoff");

  it("emptier hauler hands off its partial load to the fuller peer and departs immediately", () => {
    const body12 = [...Array(12).fill("carry"), ...Array(12).fill("move")];
    const { sim } = setupWorld(bot.file, [
      { name: "h1", body: body12, x: 48, y: 25, energy: 200, ttl: 1000 },
      { name: "h2", body: body12, x: 48, y: 26, energy: 350, ttl: 1000 }
    ]);

    sim.tick();
    assert.deepEqual(sim.errors, []);
    const h1 = objects(sim).find(o => o.type === "creep" && o.name === "h1")!;
    const h2 = objects(sim).find(o => o.type === "creep" && o.name === "h2")!;
    assert.equal(h1.store.energy, 0, `h1 should have handed off all 200e (left=${h1.store.energy})`);
    assert.equal(h2.store.energy, 550, `h2 should hold combined 550e (has=${h2.store.energy})`);
    assert.isTrue(h1.x !== 48 || h1.y !== 25, "h1 should start returning immediately on handoff tick");
    assert.equal(h2.x, 48, "h2 should stay waiting at the relay");
    assert.equal(h2.y, 26, "h2 should stay waiting at the relay");
  });

  it("breaks equal-load ties by TTL without ping-ponging", () => {
    const body12 = [...Array(12).fill("carry"), ...Array(12).fill("move")];
    const { sim } = setupWorld(bot.file, [
      { name: "hOld", body: body12, x: 48, y: 25, energy: 200, ttl: 500 },
      { name: "hFresh", body: body12, x: 48, y: 26, energy: 200, ttl: 1000 }
    ]);

    sim.tick();
    assert.deepEqual(sim.errors, []);
    const hOld = objects(sim).find(o => o.type === "creep" && o.name === "hOld")!;
    const hFresh = objects(sim).find(o => o.type === "creep" && o.name === "hFresh")!;
    assert.equal(hOld.store.energy, 0, "shorter-TTL peer should hand off on equal load");
    assert.equal(hFresh.store.energy, 400, "longer-TTL peer should consolidate all 400e");
  });

  it("smaller hauler hands off into a larger hauler even when holding more energy", () => {
    const body8 = [...Array(8).fill("carry"), ...Array(8).fill("move")];
    const body16 = [...Array(16).fill("carry"), ...Array(16).fill("move")];
    const { sim } = setupWorld(bot.file, [
      { name: "hSmall", body: body8, x: 48, y: 25, energy: 300, ttl: 1000 },
      { name: "hBig", body: body16, x: 48, y: 26, energy: 200, ttl: 1000 }
    ]);

    sim.tick();
    assert.deepEqual(sim.errors, []);
    const hSmall = objects(sim).find(o => o.type === "creep" && o.name === "hSmall")!;
    const hBig = objects(sim).find(o => o.type === "creep" && o.name === "hBig")!;
    assert.equal(hSmall.store.energy, 0, "smaller hauler should hand off when only it fits inside the peer");
    assert.equal(hBig.store.energy, 500, "larger hauler should hold combined 500e");
  });

  it("does not hand off when neither peer can fit the other's full load", () => {
    const body12 = [...Array(12).fill("carry"), ...Array(12).fill("move")];
    const { sim } = setupWorld(bot.file, [
      { name: "h1", body: body12, x: 48, y: 25, energy: 500, ttl: 1000 },
      { name: "h2", body: body12, x: 48, y: 26, energy: 500, ttl: 1000 }
    ]);

    sim.tick();
    assert.deepEqual(sim.errors, []);
    const h1 = objects(sim).find(o => o.type === "creep" && o.name === "h1")!;
    const h2 = objects(sim).find(o => o.type === "creep" && o.name === "h2")!;
    assert.equal(h1.store.energy, 500);
    assert.equal(h2.store.energy, 500);
  });
});
