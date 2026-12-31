import { assert } from "chai";
import { SimObject, opsBot } from "../sim/opsWorld";
import { TIMINGS, denSources, hunters, keeperWorld, loopErrors, settle, spell, watchCrew } from "../sim/keeperCrew";
import { hunterBody } from "../../src/sizing";

const CAPACITY = 5600;
const WINDOW = 2000;
const parts = (c: SimObject, type: string): number => c.body.filter((p: { type: string }) => p.type === type).length;

/** 200: ticks round the three sources, inside the room. */
describe("ops keeper mining: live W6S25", function () {
  this.timeout(120000);
  const bot = opsBot("ops-keeper-mining");

  TIMINGS.forEach((due, i) => {
    it(`timing ${i}: all of it is dug, it reaches home as promised, and nobody dies`, () => {
      const sim = keeperWorld(bot.file, { rcl: 7, layout: "live W6S25" }, due);
      assert.isTrue(settle(sim), "the first round never ends");
      const books = watchCrew(sim, WINDOW);
      const { dug, loot, landed, paved, promised, besetShare, killed } = books;
      assert.deepEqual(killed, []);
      for (const share of besetShare)
        assert.isBelow(share, 0.05, `beset ${besetShare.map(n => n.toFixed(3)).join()}`);
      const seen = spell(books);
      assert.isAtLeast(dug, 38, seen);
      assert.isAtLeast((landed + paved) / (dug + loot), 0.85, seen);
      assert.approximately(landed / promised, 1, 0.15, seen);
      const body = hunterBody(CAPACITY, denSources(sim).length, 200)!;
      for (const h of hunters(sim)) {
        assert.deepEqual(
          [parts(h, "move"), parts(h, "attack"), parts(h, "heal")],
          [body.move, body.attack, body.heal]
        );
      }
      assert.deepEqual(loopErrors(sim), []);
    });
  });
});
