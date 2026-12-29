/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { SimObject, opsBot } from "../sim/opsWorld";
import {
  Books,
  TIMINGS,
  hunters,
  jobOf,
  keeperWorld,
  loopErrors,
  ours,
  settleBoth,
  sourcesIn,
  spell,
  watchRooms
} from "../sim/keeperCrew";
const { CENTRE_ROOM, KEEPER_ROOM } = require("../sim/keeperGym");

const ROOMS = [KEEPER_ROOM, CENTRE_ROOM];
const CASE = { rcl: 7, layout: "live W6S25", centre: true };

describe("ops centre mining: the rich sources behind a tamed keeper room", function () {
  this.timeout(180000);
  const bot = opsBot("ops-centre-mining");
  const settled = (due: number[]): any => {
    const sim = keeperWorld(bot.file, CASE, due);
    assert.isTrue(settleBoth(sim), "the centre is never mined");
    return sim;
  };
  const deaths = (books: Record<string, Books>): string[] => ROOMS.flatMap(r => books[r].killed);

  for (const i of [0, 1, 4, 7]) {
    it(`timing ${i}: both rooms are dug out, it reaches home as promised, and nobody dies`, () => {
      const sim = settled(TIMINGS[i]);
      const books = watchRooms(sim, 2100, ROOMS);
      const [keeper, centre] = ROOMS.map(r => books[r]);
      const seen = `keeper: ${spell(keeper)}; centre: ${spell(centre)}`;
      assert.deepEqual(deaths(books), []);
      assert.isAtLeast(keeper.dug, 38, seen);
      assert.isAtLeast(centre.dug, 38, seen);
      const sum = (k: "dug" | "loot" | "landed" | "paved"): number => keeper[k] + centre[k];
      assert.isAtLeast((sum("landed") + sum("paved")) / (sum("dug") + sum("loot")), 0.85, seen);
      assert.approximately(centre.landed / centre.promised, 1, 0.15, seen);
      const miners = (s: SimObject): SimObject[] => ours(sim).filter(c => jobOf(sim, c) === `mine:src:${s._id}`);
      for (const s of sourcesIn(sim, CENTRE_ROOM)) assert.isAtMost(miners(s).length, 2, "one miner, and its successor");
      assert.deepEqual(loopErrors(sim), []);
    });
  }

  for (const i of [1, 5]) {
    it(`timing ${i}: its crew outlives a hunter killed at work, and hauls as before behind the next`, () => {
      const sim = settled(TIMINGS[i]);
      const [victim] = hunters(sim).filter(h => h.room === KEEPER_ROOM);
      delete sim.roomObjects[victim._id];
      const without = watchRooms(sim, 900, ROOMS);
      assert.deepEqual(deaths(without), []);
      const after = watchRooms(sim, 900, ROOMS);
      const seen = `keeper: ${spell(after[KEEPER_ROOM])}; centre: ${spell(after[CENTRE_ROOM])}`;
      assert.deepEqual(deaths(after), []);
      assert.isAtLeast(after[KEEPER_ROOM].dug, 38, seen);
      assert.isAtLeast(after[CENTRE_ROOM].dug, 38, seen);
      assert.approximately(after[CENTRE_ROOM].landed / after[CENTRE_ROOM].promised, 1, 0.15, seen);
    });
  }
});
