/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 10 };
const SOURCE = { x: 40, y: 25 };
const MAIN_TILE = { x: 39, y: 25 };
const ALT_TILE = { x: 39, y: 26 };

const bodyOf = (w: number, c: number, m: number): string[] => [
  ...Array(w).fill("work"),
  ...Array(c).fill("carry"),
  ...Array(m).fill("move")
];

const MINER_CARRY = bodyOf(5, 1, 1);
const MINER_NOCARRY = bodyOf(5, 0, 1);
const HAULER = bodyOf(0, 10, 10);
const FILLER = bodyOf(0, 8, 8);

function sourcePiles(sim: any) {
  return objects(sim).filter(
    o => o.type === "energy" && o.room === ROOM && Math.max(Math.abs(o.x - SOURCE.x), Math.abs(o.y - SOURCE.y)) <= 2
  );
}

function baseObjects(extra: Record<string, unknown>[] = []): Record<string, unknown>[] {
  return [
    { _id: "c0", type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
    { _id: "s0", type: "source", ...SOURCE },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    ...extensions(20, { level: 4, energy: 50 }),
    { type: "container", x: 25, y: 23, energy: 2000, freezeDecay: true },
    { type: "creep", name: "f0", body: FILLER, x: 24, y: 23, ttl: 1400 },
    ...extra
  ];
}

describe("ops split-pile guard at bare sources", function () {
  this.timeout(120000);
  const bot = opsBot("ops-split-pile-guard");

  it("steps a replacement miner onto the unoccupied mainPile tile after the old miner expires", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(
      ROOM,
      BORDERED_TERRAIN,
      baseObjects([
        { type: "creep", name: "m0", body: MINER_NOCARRY, ...MAIN_TILE, ttl: 10 },
        { type: "creep", name: "m1", body: MINER_NOCARRY, ...ALT_TILE, ttl: 1400 },
        { type: "creep", name: "h0", body: HAULER, x: 26, y: 25, ttl: 1400 },
        { type: "energy", ...MAIN_TILE, energy: 750, resourceType: "energy" }
      ])
    );
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true }
    };

    const movedToMain = runUntil(sim, 25, () => {
      const m1 = objects(sim).find(o => o.type === "creep" && o.name === "m1");
      return Boolean(m1 && m1.x === MAIN_TILE.x && m1.y === MAIN_TILE.y);
    });

    assert.isTrue(movedToMain, "replacement miner stayed on secondary tile instead of stepping onto mainPile");
    assert.deepEqual(sim.errors, []);
  });

  it("does not stall when the mainPile tile is occupied by a hostile creep or obstacle structure", () => {
    for (const blocker of [
      { type: "creep", name: "hostile0", user: "invader", body: bodyOf(0, 0, 1), ...MAIN_TILE, ttl: 100 },
      { type: "constructionSite", structureType: "extension", ...MAIN_TILE, progress: 0, progressTotal: 3000 }
    ]) {
      const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
      sim.addRoom(
        ROOM,
        BORDERED_TERRAIN,
        baseObjects([
          { type: "creep", name: "m1", body: MINER_NOCARRY, ...ALT_TILE, ttl: 1400 },
          { type: "creep", name: "h0", body: HAULER, x: 35, y: 25, ttl: 1400 },
          { type: "energy", ...MAIN_TILE, energy: 400, resourceType: "energy" },
          blocker
        ])
      );
      sim.memoryData.creeps = {
        m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
        h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
        f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true }
      };

      runFor(sim, 20);
      const audit = sim.getEnergyAudit(ROOM);
      assert.isAtLeast(audit.harvested ?? 0, 150, `miner stalled when mainPile blocked by ${blocker.type}`);
      assert.deepEqual(sim.errors, []);
    }
  });

  it("clears an orphaned secondary source pile instead of letting biggestPile ignore it", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(
      ROOM,
      BORDERED_TERRAIN,
      baseObjects([
        { type: "creep", name: "m1", body: MINER_CARRY, ...MAIN_TILE, ttl: 1400 },
        { type: "creep", name: "h0", body: HAULER, x: 34, y: 25, ttl: 1400 },
        { type: "energy", ...MAIN_TILE, energy: 900, resourceType: "energy" },
        { type: "energy", ...ALT_TILE, energy: 350, resourceType: "energy" }
      ])
    );
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true }
    };

    const orphanCleared = runUntil(sim, 25, () => {
      const orphan = sourcePiles(sim).find(p => p.x === ALT_TILE.x && p.y === ALT_TILE.y);
      return !orphan || (orphan.energy ?? 0) === 0;
    });

    assert.isTrue(orphanCleared, "hauler ignored orphaned secondary pile while active mainPile was larger");
    assert.deepEqual(sim.errors, []);
  });

  it("consolidates back onto 1 pile and limits splitTile rot across miner replacement", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(
      ROOM,
      BORDERED_TERRAIN,
      baseObjects([
        { type: "creep", name: "m0", body: MINER_NOCARRY, ...MAIN_TILE, ttl: 25 },
        { type: "creep", name: "m1", body: MINER_NOCARRY, ...ALT_TILE, ttl: 1400 },
        { type: "creep", name: "h0", body: bodyOf(0, 6, 6), x: 26, y: 25, ttl: 1400 },
        { type: "energy", ...MAIN_TILE, energy: 750, resourceType: "energy" }
      ])
    );
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true }
    };

    let splitTicks = 0;
    let splitDecay = 0;
    let curSplitKeys = new Set<string>();
    sim.onPileDecay = (pile: any, _before: number, decay: number) => {
      if (curSplitKeys.has(`${pile.x},${pile.y}`)) splitDecay += decay;
    };

    runFor(sim, 220, () => {
      const piles = sourcePiles(sim);
      curSplitKeys = new Set<string>();
      if (piles.length >= 2) {
        splitTicks++;
        piles.sort((a, b) => (b.energy ?? 0) - (a.energy ?? 0));
        for (let i = 1; i < piles.length; i++) curSplitKeys.add(`${piles[i].x},${piles[i].y}`);
      }
    });

    assert.isAtMost(sourcePiles(sim).length, 1, "bare source still had 2 piles after replacement");
    assert.isAtMost(splitTicks, 50, `splitTicks stayed high (${splitTicks})`);
    assert.isAtMost(splitDecay, 50, `splitTile rot stayed high (${splitDecay})`);
    assert.deepEqual(sim.errors, []);
  });
});
