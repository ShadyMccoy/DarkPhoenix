/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** The tower range measures aim, and the live aim holds the rungs it has climbed. The table: `npm run gym:towers`. */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
const { RULES, RUNGS, baitsOf, shoot } = require("../sim/towerRange");

describe("tower range", function () {
  this.timeout(120000);
  const bot = opsBot("tower-range", "test/sim/towerRules.ts");
  const rung = (n: number): any => RUNGS[n - 1];

  for (const n of [1, 2, 3, 4]) {
    it(`the live aim clears "${rung(n).name}" from every bait`, () => {
      for (const bait of baitsOf(rung(n))) {
        assert.isTrue(shoot(rung(n), "live", bait, bot.file).beaten, JSON.stringify(bait));
      }
    });
  }

  it("three towers clear a boosted raider and two healers in half the time that focused fire takes", () => {
    const total = (rule: string): number =>
      baitsOf(rung(7)).reduce((sum: number, bait: any) => sum + shoot(rung(7), rule, bait, bot.file).ticks, 0);
    assert.isBelow(total("live"), total("focus") / 2);
  });

  it("the same fight twice is the same fight, whoever fought between", () => {
    const [bait] = baitsOf(rung(9));
    for (const rule of RULES) {
      const first = shoot(rung(9), rule, bait, bot.file);
      shoot(rung(7), "probe", bait, bot.file);
      assert.deepEqual(shoot(rung(9), rule, bait, bot.file), first, rule);
    }
  });

  it("every shot is paid for: a lone raider costs one tower 10 energy a tick", () => {
    const [bait] = baitsOf(rung(1));
    const { ticks, spent } = shoot(rung(1), "live", bait, bot.file);
    assert.equal(spent, 10 * ticks);
  });
});
