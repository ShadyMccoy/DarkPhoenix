/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { setGcl } = require("../sim/gridWorld");

const HOME = "W1N2";
const COLONY = "W1N1";
const SOURCE = { x: 24, y: 11 };
const SITE = { x: 22, y: 20 };
const MINE = "mine:src:col1";
const BUILD = `build:${COLONY}:${SITE.x},${SITE.y}:spawn<src:col1`;
const HOME_TERRAIN = BORDERED_TERRAIN.map((row, y) => (y === 49 ? BORDERED_TERRAIN[1] : row));
const COLONY_TERRAIN = BORDERED_TERRAIN.map((row, y) => (y === 0 ? BORDERED_TERRAIN[1] : row));
/** The same room with one tile to dig from, north of the source. */
const ONE_SEAT = COLONY_TERRAIN.map((row, y) =>
  y < 10 || y > 12
    ? row
    : Array.from(row, (t, x) => (Math.abs(x - SOURCE.x) <= 1 && !(x === SOURCE.x && y === 10) ? "#" : t)).join("")
);

const body = (parts: Record<string, number>): { type: string; hits: number }[] =>
  Object.entries(parts).reduce<{ type: string; hits: number }[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n }, () => ({ type, hits: 100 }))),
    []
  );

const FAR = { room: HOME, x: 40, y: 40 };
const crewed = (name: string, parts: Record<string, number>, x: number, y: number): object => ({
  type: "creep",
  name,
  body: body(parts),
  x,
  y
});

/** Three settling builders beside a full source, and its miner. The home runs itself. */
function world(botFile: string, terrain: string[], miner: { room: string; x: number; y: number }): any {
  const sim = new FastSim({ botFile, logConsole: false, fog: true });
  const digger = crewed("miner", { work: 5, move: 5 }, miner.x, miner.y);
  sim.addRoom(HOME, HOME_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
    { type: "source", _id: "home1", x: 15, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(10, { energy: 50, level: 3 }),
    crewed("homeMiner", { work: 5, move: 3 }, 16, 25),
    crewed("homeHauler", { carry: 8, move: 8 }, 18, 25),
    ...(miner.room === HOME ? [digger] : [])
  ]);
  sim.addRoom(COLONY, terrain, [
    { type: "controller", x: 17, y: 21, owned: true, level: 1, progress: 0 },
    { type: "source", _id: "col1", ...SOURCE },
    { type: "constructionSite", structureType: "spawn", ...SITE, progress: 0, progressTotal: 15000 },
    ...[23, 24, 25].map(x => crewed(`builder${x}`, { work: 2, carry: 5, move: 7 }, x, 9)),
    ...(miner.room === COLONY ? [digger] : [])
  ]);
  setGcl(sim, 2);
  sim.memoryData.creeps = {
    miner: { job: MINE, opRoom: HOME, arrived: false },
    homeMiner: { job: "mine:src:home1", opRoom: HOME, arrived: true },
    homeHauler: { job: `haul:src:home1->spawn:${HOME}`, opRoom: HOME, arrived: true }
  };
  for (const x of [23, 24, 25]) sim.memoryData.creeps[`builder${x}`] = { job: BUILD, opRoom: HOME, arrived: false };
  return sim;
}

const named = (sim: any, name: string): any => objects(sim).find(o => o.type === "creep" && o.name === name);
/** The miner is on its way and never gets there, as in live W2S31. */
const hold = (sim: any): void => void Object.assign(named(sim, "miner"), FAR);
const progress = (sim: any): number =>
  objects(sim).find(o => o.room === COLONY && o.type === "constructionSite")?.progress ?? 0;
const loopErrors = (sim: any): string[] => sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));

describe("ops builder digs", function () {
  this.timeout(120000);
  const bot = opsBot("ops-builder-digs");

  it("builders beside a full source dig for themselves while its miner is not there", () => {
    const sim = world(bot.file, COLONY_TERRAIN, FAR);
    runFor(sim, 300, () => hold(sim));
    const loads = progress(sim) / 250;
    assert.isAtLeast(loads, 6, "two loads each in 300 ticks");
    assert.deepEqual(loopErrors(sim), []);
  });

  it("with the miner at work they leave the digging to it", () => {
    const sim = world(bot.file, COLONY_TERRAIN, { room: COLONY, x: 24, y: 10 });
    const dug = new Set<string>();
    runFor(sim, 200, () => {
      for (const o of objects(sim)) if (o.room === COLONY && o.actionLog?.harvest) dug.add(o.name);
    });
    assert.deepEqual([...dug], ["miner"]);
    assert.isAbove(progress(sim), 1000);
  });

  it("a builder on the only seat gives it up to the miner that comes", () => {
    const sim = world(bot.file, ONE_SEAT, FAR);
    runFor(sim, 30, () => hold(sim));
    const seated = (): any => objects(sim).find(o => o.type === "creep" && o.room === COLONY && o.x === 24 && o.y === 10);
    assert.match(seated()?.name ?? "nobody", /^builder/);
    Object.assign(named(sim, "miner"), { room: COLONY, x: 30, y: 3 });
    let mined = 0;
    runFor(sim, 60, () => void (seated()?.name === "miner" && mined++));
    assert.isAtLeast(mined, 40, "ticks of 60 the miner holds the seat");
    assert.deepEqual(loopErrors(sim), []);
  });
});
