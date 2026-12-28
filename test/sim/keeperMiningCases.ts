/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** test/sim/keeperMiningCases.ts — what every captured keeper room must show, whenever its keepers come out. */
import { assert } from "chai";
import { SimObject, opsBot } from "./opsWorld";
import { TIMINGS, denSources, hunters, keeperWorld, loopErrors, settle, watchCrew } from "./keeperCrew";
import { hunterBody } from "../../src/sizing";
const { KEEPER_ROOM, controlOf, runKeeperCase } = require("./keeperGym");

/** What an RCL7 room can put into one body. */
const CAPACITY = 5600;
const WINDOW = 2000;
const parts = (c: SimObject, type: string): number => c.body.filter((p: { type: string }) => p.type === type).length;

export function keeperMiningCases(layout: string, lap: number): void {
  describe(`ops keeper mining: ${layout}`, function () {
    this.timeout(120000);
    const bot = opsBot("ops-keeper-mining");

    TIMINGS.forEach((due, i) => {
      it(`timing ${i}: all of it is dug, it reaches home as promised, and nobody dies`, () => {
        const sim = keeperWorld(bot.file, 7, layout, due);
        assert.isTrue(settle(sim), "the first round never ends");
        const { dug, loot, landed, paved, promised, besetShare, killed } = watchCrew(sim, WINDOW);
        assert.deepEqual(killed, []);
        for (const share of besetShare)
          assert.isBelow(share, 0.05, `beset ${besetShare.map(n => n.toFixed(3)).join()}`);
        const seen = `dug ${dug.toFixed(1)}, loot ${loot.toFixed(1)}, landed ${landed.toFixed(
          1
        )}, paved ${paved.toFixed(1)}, promised ${promised.toFixed(1)}`;
        assert.isAtLeast(dug, 38, seen);
        assert.isAtLeast((landed + paved) / (dug + loot), 0.85, seen);
        assert.approximately(landed / promised, 1, 0.15, seen);
        const body = hunterBody(CAPACITY, denSources(sim).length, lap)!;
        for (const h of hunters(sim)) {
          assert.deepEqual(
            [parts(h, "move"), parts(h, "attack"), parts(h, "heal")],
            [body.move, body.attack, body.heal]
          );
        }
        assert.deepEqual(loopErrors(sim), []);
      });
    });

    it("the home is worth 20 energy a tick more than without it, over three lifetimes", function () {
      this.timeout(400000);
      const net = (c: object, listed: boolean): number =>
        [0, 1, 2].reduce((sum, draw) => {
          const onWorld = (sim: any): void => {
            if (listed) sim.memoryData.keeperRooms = [KEEPER_ROOM];
          };
          return sum + runKeeperCase({ botFile: bot.file }, c, { warm: 4500, ticks: 4500, draw, onWorld }).net / 3;
        }, 0);
      const c = { rcl: 7, layout };
      assert.isAbove(net(c, true) - net(controlOf(c), false), 20);
    });
  });
}
