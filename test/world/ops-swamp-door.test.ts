/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { setGcl } = require("../sim/gridWorld");

const HOME = "W1N2";
const COLONY = "W1N1";
const DOOR = { x: 23, y: 0 };
const SOURCE = { x: 24, y: 11 };

/** The way into live W2S31: exits at x 23-30, and swamp two deep behind the first three. */
const mouth = (y: number): string =>
  Array.from({ length: 50 }, (_, x) => (x < 23 || x > 30 ? "#" : y > 0 && x < 26 ? "~" : ".")).join("");
const COLONY_TERRAIN = BORDERED_TERRAIN.map((row, y) => (y < 3 ? mouth(y) : row));
const HOME_TERRAIN = BORDERED_TERRAIN.map((row, y) => (y === 49 ? mouth(0) : row));

const body = (parts: Record<string, number>): { type: string; hits: number }[] =>
  Object.entries(parts).reduce<{ type: string; hits: number }[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n }, () => ({ type, hits: 100 }))),
    []
  );

function world(botFile: string): any {
  const sim = new FastSim({ botFile, logConsole: false, fog: true, realBorders: true });
  sim.addRoom(HOME, HOME_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "home1", x: 15, y: 25 },
    { type: "source", _id: "home2", x: 35, y: 20 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(20, { energy: 50, level: 4 })
  ]);
  sim.addRoom(COLONY, COLONY_TERRAIN, [
    { type: "controller", x: 17, y: 21, owned: true, level: 1, progress: 0 },
    { type: "source", _id: "col1", ...SOURCE },
    { type: "constructionSite", structureType: "spawn", x: 22, y: 20, progress: 4000, progressTotal: 15000 },
    { type: "creep", name: "miner", body: body({ work: 5, move: 5 }), ...DOOR }
  ]);
  setGcl(sim, 2);
  sim.memoryData.creeps = { miner: { job: "mine:src:col1", opRoom: HOME, arrived: false } };
  return sim;
}

describe("ops swamp door", function () {
  this.timeout(120000);
  const bot = opsBot("ops-swamp-door");

  it("a miner whose exit opens on swamp walks in and digs instead of bouncing on the border", () => {
    const sim = world(bot.file);
    const miner = (): any => objects(sim).find(o => o.type === "creep" && o.name === "miner");
    const digs = (): boolean => {
      const m = miner();
      return m?.room === COLONY && Math.max(Math.abs(m.x - SOURCE.x), Math.abs(m.y - SOURCE.y)) <= 1;
    };
    const arrived = runUntil(sim, 60, digs);
    const m = miner();
    assert.isTrue(arrived, `after 60 ticks the miner stands at ${m?.room} ${m?.x},${m?.y}`);
    assert.deepEqual(sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")), []);
  });
});
