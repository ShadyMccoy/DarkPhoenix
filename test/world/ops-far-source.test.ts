/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/**
 * What a far source gave in 6,000 ticks at level 2, against the same home without it:
 * 140 tiles +1.3 energy a tick, 172 tiles +0.4, 192 tiles -0.5, 217 tiles -1.6. The plan promised +0.1 for the last.
 */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, opsBot, plan, runFor } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const HOME = "W3N1";
const AWAY = "W0N1";
const FAR = "src:far";
/** By then the home hires at its full size. */
const SETTLED = 400;

/** Open to the sides asked for; `bend` puts two walls across that must be walked round. */
const ground = (left: boolean, right: boolean, bend = false): string[] =>
  BORDERED_TERRAIN.map((row, y) =>
    [...row]
      .map((tile, x) => {
        if (y > 0 && y < 49 && ((x === 0 && left) || (x === 49 && right))) return ".";
        return bend && ((x === 22 && y > 2) || (x === 27 && y < 47)) ? "#" : tile;
      })
      .join("")
  );

function world(botFile: string, srcX: number, bend: boolean): any {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.memoryData.claimRooms = false;
  sim.addRoom(HOME, ground(false, true), [
    { type: "controller", x: 12, y: 10, owned: true, level: 2, progress: 0 },
    { type: "source", _id: "home", x: 12, y: 33 },
    { type: "spawn", name: "Spawn1", x: 12, y: 25, energy: 300 },
    ...extensions(5)
  ]);
  sim.addRoom("W2N1", ground(true, true, bend), []);
  sim.addRoom("W1N1", ground(true, true), []);
  sim.addRoom(AWAY, ground(true, false), [
    { type: "controller", _id: "awayCtrl", x: 40, y: 8 },
    { type: "source", _id: "far", x: srcX, y: 25 }
  ]);
  return sim;
}

const minesFar = (sim: any): boolean => Boolean(plan(sim, HOME)?.ops.some((o: any) => o.id === `mine:${FAR}`));

describe("ops far source", function () {
  this.timeout(60000);
  const bot = opsBot("ops-far-source");

  for (const c of [
    { tiles: 140, srcX: 8, bend: false, mined: true },
    { tiles: 172, srcX: 40, bend: false, mined: true },
    { tiles: 192, srcX: 20, bend: true, mined: false },
    { tiles: 217, srcX: 45, bend: true, mined: false }
  ]) {
    it(`a source ${c.tiles} tiles out is ${c.mined ? "mined" : "left alone"}`, () => {
      const sim = world(bot.file, c.srcX, c.bend);
      runFor(sim, SETTLED);
      assert.equal(minesFar(sim), c.mined, plan(sim, HOME).chains.join("; "));
      assert.equal(sim.errors.length, 0);
    });
  }
});
