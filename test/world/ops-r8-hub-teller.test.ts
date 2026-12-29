/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { tellerBody } from "../../src/sizing";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 24, y: 12 };
const CTRL_LINK = { x: 23, y: 14 };
const SPAWN_LINK = { x: 27, y: 25 };
const STORAGE = { x: 25, y: 23 };
const POST = { x: 26, y: 24 };

function openBorderTerrain(exits: { north?: boolean; south?: boolean; east?: boolean }): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (y === 0) return exits.north && x >= 14 && x <= 38 ? "." : "#";
      if (y === 49) return exits.south && x >= 14 && x <= 38 ? "." : "#";
      if (x === 49) return exits.east && y >= 10 && y <= 40 ? "." : "#";
      if (x === 0) return "#";
      return ".";
    }).join("")
  );
}

function addRelayWorld(sim: any, opts: { storageEnergy: number; withCreeps: boolean; extEnergy: number }): void {
  const relN = { x: 25, y: 2 };
  const relE = { x: 47, y: 25 };
  const relS = { x: 25, y: 47 };
  const exts = extensions(60, { level: 8, energy: opts.extEnergy }).filter(
    e =>
      !(e.x === CTRL_LINK.x && e.y === CTRL_LINK.y) &&
      !(e.x === SPAWN_LINK.x && e.y === SPAWN_LINK.y) &&
      !(e.x === STORAGE.x && e.y === STORAGE.y) &&
      !(e.x === POST.x && e.y === POST.y) &&
      !(e.x === 23 && e.y === 22) &&
      !(e.x === 25 && e.y === 21)
  );
  const creeps: any[] = opts.withCreeps
    ? [
        {
          type: "creep",
          name: "f0",
          body: [...Array(8).fill("carry"), ...Array(8).fill("move")],
          x: 24,
          y: 23,
          ttl: 1400
        },
        {
          type: "creep",
          name: "f1",
          body: [...Array(8).fill("carry"), ...Array(8).fill("move")],
          x: 26,
          y: 23,
          ttl: 1400
        },
        {
          type: "creep",
          name: "u0",
          body: [...Array(8).fill("work"), "carry", "move"],
          x: 22,
          y: 14,
          ttl: 1400
        },
        {
          type: "creep",
          name: "u1",
          body: [...Array(8).fill("work"), "carry", "move"],
          x: 24,
          y: 14,
          ttl: 1400
        }
      ]
    : [];
  sim.addRoom(HOME, openBorderTerrain({ north: true, south: true, east: true }), [
    { type: "controller", ...CTRL, owned: true, level: 8, progress: 0 },
    { type: "source", x: 14, y: 21 },
    { type: "source", x: 39, y: 36 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "spawn", name: `${HOME}-spawn2`, x: 23, y: 22, energy: 300 },
    { type: "spawn", name: `${HOME}-spawn3`, x: 25, y: 21, energy: 300 },
    { type: "storage", ...STORAGE, energy: opts.storageEnergy },
    { type: "link", ...CTRL_LINK, energy: 400 },
    { type: "link", ...SPAWN_LINK, energy: 0 },
    { type: "link", ...relN, energy: 0 },
    { type: "link", ...relE, energy: 0 },
    { type: "link", ...relS, energy: 0 },
    ...exts,
    ...creeps
  ]);
  sim.addRoom("W1N2", BORDERED_TERRAIN.map((row, y) => (y === 49 ? row.slice(0, 14) + ".".repeat(25) + row.slice(39) : row)), [
    { type: "controller", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 10000 } },
    { type: "source", x: 18, y: 40 },
    { type: "source", x: 32, y: 40 }
  ]);
  sim.addRoom("W0N1", BORDERED_TERRAIN.map(row => row.slice(0, 49) + ".").map((row, y) => (y >= 10 && y <= 40 ? "." + row.slice(1) : row)), [
    { type: "controller", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 10000 } },
    { type: "source", x: 10, y: 18 },
    { type: "source", x: 10, y: 32 }
  ]);
  sim.addRoom("W1N0", BORDERED_TERRAIN.map((row, y) => (y === 0 ? row.slice(0, 14) + ".".repeat(25) + row.slice(39) : row)), [
    { type: "controller", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 10000 } },
    { type: "source", x: 18, y: 10 },
    { type: "source", x: 32, y: 10 }
  ]);
  if (opts.withCreeps) {
    const ctrlId = objects(sim).find(o => o.type === "controller" && o.room === HOME)!._id;
    sim.memoryData.creeps = {
      f0: { job: `fill:spawn:${HOME}`, arrived: true },
      f1: { job: `fill:spawn:${HOME}`, arrived: true },
      u0: { job: `upgrade:ctrl:${ctrlId}`, arrived: true },
      u1: { job: `upgrade:ctrl:${ctrlId}`, arrived: true }
    };
  }
}

describe("ops RCL8 hub teller and link drain", function () {
  this.timeout(240000);
  const bot = opsBot("ops-r8-hub-teller");

  it("spawns a 16C post teller under multi-relay RCL8 load, keeps spawn.link empty without partial relay shots, and feeds ctrl.link", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    addRelayWorld(sim, { storageEnergy: 100000, withCreeps: true, extEnergy: 200 });

    const tellerSpawned = runUntil(sim, 300, () =>
      objects(sim).some(
        o =>
          o.type === "creep" &&
          o.room === HOME &&
          !o.spawning &&
          sim.memoryData?.creeps?.[o.name]?.job === `haul:spawn:${HOME}->spawn:${HOME}`
      )
    );
    assert.isTrue(tellerSpawned, "never spawned post teller");

    const teller = objects(sim).find(
      o =>
        o.type === "creep" &&
        o.room === HOME &&
        !o.spawning &&
        sim.memoryData?.creeps?.[o.name]?.job === `haul:spawn:${HOME}->spawn:${HOME}`
    )!;
    const expected = tellerBody(55, 12900)!;
    assert.equal(teller.body.length, expected.carry, `expected ${expected.carry}C teller, got ${teller.body.length} parts`);
    assert.isTrue(
      teller.body.every((p: any) => p.type === "carry"),
      "expected pure-CARRY post teller"
    );

    // Pump all 3 relays steadily to simulate 4-relay RCL8 arrival cadence and verify zero partial shots + rapid drain.
    let zeroSpawnLink = 0;
    let partialRelayShots = 0;
    let totalRelayShots = 0;
    let ctrlLinkZero = 0;
    const prevRelayEnergy = new Map<string, number>();
    const window = 400;
    for (let t = 0; t < window; t++) {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      const all = objects(sim);
      const relays = all.filter(
        o => o.type === "link" && o.room === HOME && (o.x !== SPAWN_LINK.x || o.y !== SPAWN_LINK.y) && (o.x !== CTRL_LINK.x || o.y !== CTRL_LINK.y)
      );
      for (const r of relays) {
        if (t % 25 === 0) r.store.energy = Math.min(800, (r.store?.energy ?? 0) + 800);
        prevRelayEnergy.set(r._id, r.store?.energy ?? 0);
      }
      sim.tick();
      const sl = objects(sim).find(o => o.type === "link" && o.room === HOME && o.x === SPAWN_LINK.x && o.y === SPAWN_LINK.y)!;
      const cl = objects(sim).find(o => o.type === "link" && o.room === HOME && o.x === CTRL_LINK.x && o.y === CTRL_LINK.y)!;
      if ((sl.store?.energy ?? 0) === 0) zeroSpawnLink++;
      if ((cl.store?.energy ?? 0) === 0) ctrlLinkZero++;
      for (const r of relays) {
        if (r.actionLog?.transferEnergy) {
          totalRelayShots++;
          const sent = (prevRelayEnergy.get(r._id) ?? 0) - (r.store?.energy ?? 0);
          if (sent < 600) partialRelayShots++;
        }
      }
    }

    assert.deepEqual(sim.errors, []);
    assert.isAbove(totalRelayShots, 10, "relays never fired");
    assert.equal(partialRelayShots, 0, `${partialRelayShots} partial relay shots wasted cooldown`);
    assert.isAtLeast(zeroSpawnLink / window, 0.55, `spawn.link empty only ${zeroSpawnLink}/${window} ticks`);
    assert.isAtMost(ctrlLinkZero, 5, `ctrl.link sat empty ${ctrlLinkZero} ticks`);
  });

  it("cold-recovery: spawns a 4C (200e) post teller from spawn regen alone when extensions and storage are empty", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(HOME, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 8, progress: 0 },
      { _id: "s0", type: "source", x: 14, y: 21 },
      { type: "link", x: 16, y: 21, energy: 400 },
      { _id: "s1", type: "source", x: 39, y: 36 },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", ...STORAGE, energy: 0 },
      { type: "link", ...CTRL_LINK, energy: 0 },
      { type: "link", ...SPAWN_LINK, energy: 0 },
      ...extensions(60, { level: 8, energy: 0 }).filter(
        e =>
          !(e.x === CTRL_LINK.x && e.y === CTRL_LINK.y) &&
          !(e.x === SPAWN_LINK.x && e.y === SPAWN_LINK.y) &&
          !(e.x === STORAGE.x && e.y === STORAGE.y) &&
          !(e.x === POST.x && e.y === POST.y)
      ),
      { type: "creep", name: "m0", body: [...Array(5).fill("work"), "carry", "move"], x: 15, y: 21, ttl: 1400 },
      { type: "creep", name: "m1", body: [...Array(5).fill("work"), "move"], x: 38, y: 36, ttl: 1400 },
      { type: "creep", name: "h1", body: [...Array(6).fill("carry"), ...Array(3).fill("move")], x: 30, y: 30, ttl: 1400 }
    ]);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", arrived: true },
      m1: { job: "mine:src:s1", arrived: true },
      h1: { job: `roadHaul:src:s1->spawn:${HOME}`, arrived: true }
    };

    sim.tick();
    const p = plan(sim, HOME);
    const tellerOp = p?.ops.find(
      (o: any) => o.kind === "haul" && o.inputs?.supply?.at === `spawn:${HOME}` && o.inputs?.toNodeId === `spawn:${HOME}`
    );
    assert.isDefined(tellerOp, "expected teller op in cold-recovery plan");
    assert.deepEqual(tellerOp.body, { work: 0, carry: 4, move: 0 }, "cold recovery exceeded 200e 4C teller");

    const spawned = runUntil(sim, 40, () =>
      objects(sim).some(
        o =>
          o.type === "creep" &&
          o.room === HOME &&
          !o.spawning &&
          sim.memoryData?.creeps?.[o.name]?.job === `haul:spawn:${HOME}->spawn:${HOME}`
      )
    );
    assert.isTrue(spawned, "cold-recovery 4C teller failed to spawn from empty-extension room");
    assert.deepEqual(sim.errors, []);
  });
});
