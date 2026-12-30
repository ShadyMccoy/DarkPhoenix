/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** Seen live in shard0 W9S23 on 2026-12-30: a raid on the way to a remote source, not at it. */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { fillHome } = require("../sim/walledGym");

const HOME = "W2N1";
const MIDDLE = "W1N1";
const AWAY = "W0N1";
const SRC = "src:awaySource";
const RAID_TICKS = 400;

const openSides = (...sides: string[]): string[] =>
  BORDERED_TERRAIN.map((row, y) => {
    if (y === 0) return sides.includes("top") ? `#${".".repeat(48)}#` : row;
    if (y === 49) return sides.includes("bottom") ? `#${".".repeat(48)}#` : row;
    return `${sides.includes("left") ? "." : "#"}${row.slice(1, 49)}${sides.includes("right") ? "." : "#"}`;
  });

/** Three rooms in a row, and with `detour` three empty ones above them. */
function world(botFile: string, detour = false): any {
  const sim = new FastSim({ botFile, logConsole: false });
  const up = detour ? ["top"] : [];
  sim.memoryData.claimRooms = false;
  sim.addRoom(HOME, openSides("right", ...up), [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "homeSource", x: 15, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(20, { level: 4 })
  ]);
  sim.addRoom(MIDDLE, openSides("left", "right", ...up), []);
  sim.addRoom(AWAY, openSides("left", ...up), [
    { type: "controller", _id: "awayCtrl", x: 38, y: 7 },
    { type: "source", _id: "awaySource", x: 10, y: 25 }
  ]);
  if (detour) {
    sim.addRoom("W2N2", openSides("right", "bottom"), []);
    sim.addRoom("W1N2", openSides("left", "right", "bottom"), []);
    sim.addRoom("W0N2", openSides("left", "bottom"), []);
  }
  return sim;
}

/** The bot knows the rooms, then loses sight of them, and what it last saw in the middle was a raider. */
function raidTheWay(sim: any): void {
  assert.isTrue(
    runUntil(sim, 100, () => plan(sim, HOME)?.ops.some((o: any) => o.id === `mine:${SRC}`)),
    "the far source was never planned"
  );
  sim.fog = true;
  sim.memoryData.opsRooms[MIDDLE].raid = {
    until: sim.gameTime + RAID_TICKS,
    hits: 1000,
    shots: 20,
    heal: 0,
    npc: true
  };
}

const crew = (sim: any): any[] =>
  objects(sim).filter(o => o.type === "creep" && sim.memoryData.creeps[o.name]?.job?.includes(SRC));

describe("ops raided way", function () {
  this.timeout(60000);
  const bot = opsBot("ops-raided-way");

  it("hires nobody for a source it can only reach through a raid, and hires once the raid is over", () => {
    const sim = world(bot.file);
    raidTheWay(sim);
    const hired = new Set<string>();
    runFor(sim, RAID_TICKS - 5, () => {
      fillHome(sim);
      for (const c of crew(sim)) hired.add(c.name);
    });
    assert.deepEqual([...hired], [], "creeps hired that could not leave home");
    assert.isTrue(
      runUntil(sim, 300, () => (fillHome(sim), crew(sim).length > 0)),
      "nobody hired after the raid"
    );
    assert.equal(sim.errors.length, 0);
  });

  it("still hires when there is a way round the raid", () => {
    const sim = world(bot.file, true);
    raidTheWay(sim);
    assert.isTrue(
      runUntil(sim, RAID_TICKS - 5, () => (fillHome(sim), crew(sim).some(c => c.room === AWAY))),
      "nobody went round"
    );
    assert.equal(sim.errors.length, 0);
  });

  it("a miner already past the raid goes on digging", () => {
    const sim = world(bot.file);
    raidTheWay(sim);
    const body = [...Array(5).fill("work"), ...Array(3).fill("move")];
    sim.addRoomObjects(AWAY, [{ type: "creep", name: "past", body, x: 11, y: 25, ageTime: sim.gameTime + 1400 }]);
    sim.memoryData.creeps.past = { job: `mine:${SRC}`, opRoom: HOME, spawnedAt: 1, arrived: true };
    runFor(sim, 60, () => fillHome(sim));
    assert.isBelow(sim.roomObjects.awaySource.energy, 1500, "nothing dug");
    assert.equal(sim.errors.length, 0);
  });
});
