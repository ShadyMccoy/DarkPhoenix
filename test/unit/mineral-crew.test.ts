import { assert } from "chai";
import { BODY_PART_LIMIT, EXTRACTOR_PERIOD, bodyCost, haulRate, partCount } from "../../src/primitives";
import { mineralCrew, mineralCrewOf } from "../../src/sizing";
import { worthOf } from "../../src/ops/worth";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { resourcePrice } = require("../sim/profit");

const H = 1.5;

describe("mineral crew sizing: a standing miner and its hauler", () => {
  /** What one creep that dug and carried cost for each unit it brought, at its best body: walking WORK digs nothing. */
  const DIGGER_EACH: Record<number, number> = { 10: 0.79, 30: 1.05 };
  for (const budget of [2300, 5600, 12900]) {
    for (const dist of [10, 30]) {
      it(`budget ${budget}, ${dist} out: ore for less energy a unit than from a creep that digs and carries`, () => {
        const { miner, hauler, rate } = mineralCrew(budget, dist, dist, H, 70000)!;
        assert.isAtMost(bodyCost(miner), budget);
        assert.isAtMost(partCount(miner), BODY_PART_LIMIT);
        assert.isBelow((bodyCost(miner) + bodyCost(hauler)) / (1500 - 4 * dist) / rate, 0.8 * DIGGER_EACH[dist]);
      });
    }
  }

  it("the hauler keeps up with the miner, loading and unloading included", () => {
    for (const dist of [3, 10, 20, 40]) {
      const crew = mineralCrew(12900, dist, dist, H, 70000)!;
      assert.isAtLeast(haulRate(crew.hauler.carry, dist + 1), crew.rate, `dist ${dist}`);
    }
  });

  it("digs no faster than the ore is wanted", () => {
    const { miner } = mineralCrew(5600, 10, 10, H, 70000, 0.75)!;
    assert.isAtLeast(miner.work / EXTRACTOR_PERIOD, 0.75);
    assert.isBelow(miner.work / EXTRACTOR_PERIOD, 0.75 + 1 / EXTRACTOR_PERIOD);
    assert.isNull(mineralCrew(5600, 10, 10, H, 70000, 0));
    assert.deepEqual(mineralCrew(5600, 10, 10, H, 70000, 50), mineralCrew(5600, 10, 10, H, 70000));
  });

  it("the last of a deposit hires a small crew", () => {
    const scraps = mineralCrew(5600, 10, 10, H, 600)!;
    assert.isAtLeast(scraps.rate * (1500 - 10 * 4), 600);
    assert.isBelow(bodyCost(scraps.miner) + bodyCost(scraps.hauler), 600 * H);
    assert.isNull(mineralCrew(5600, 10, 10, H, 0));
  });

  it("a remnant too small to pay for a crew is finished all the same, since only an empty mineral grows back", () => {
    const crew = mineralCrew(5600, 10, 10, H, 50)!;
    assert.deepEqual(crew.miner, { work: 1, carry: 0, move: 1 });
    assert.deepEqual(crew.hauler, { work: 0, carry: 1, move: 1 });
    for (let left = 100; left <= 5000; left += 100) {
      const { miner, rate } = mineralCrew(5600, 10, 10, H, left)!;
      const over = left - rate * (1500 - 10 * Math.ceil(miner.work / miner.move));
      assert.isTrue(over <= 0 || over * H >= 250, `${left} left: ${over} would be left behind`);
    }
    assert.isNull(mineralCrew(5600, 10, 10, 0.1, 50), "the next deposit would not pay either");
    assert.isNull(mineralCrew(5600, 10, 10, H, 50, 0), "nobody wants the ore");
  });

  it("N miners dig N times as fast for the same price a unit, and their haulers keep up", () => {
    const each = ({ miner, hauler, miners, haulers, rate }: NonNullable<ReturnType<typeof mineralCrewOf>>): number =>
      (miners * bodyCost(miner) + haulers * bodyCost(hauler)) / rate;
    for (const dist of [10, 30, 45]) {
      const one = mineralCrewOf(1, 12900, dist, dist, H, 70000)!;
      assert.deepEqual(one, mineralCrew(12900, dist, dist, H, 70000));
      for (const n of [2, 3]) {
        const crew = mineralCrewOf(n, 12900, dist, dist, H, 70000)!;
        assert.equal(crew.miners, n);
        assert.closeTo(crew.rate, n * one.rate, 1e-9);
        assert.isAtLeast(crew.haulers * haulRate(crew.hauler.carry, dist + 1), crew.rate);
        assert.isAtMost(each(crew), 1.05 * each(one));
      }
    }
  });

  it("no second miner when one is enough for what is left or wanted", () => {
    assert.isNull(mineralCrewOf(2, 12900, 10, 10, H, 6000));
    assert.isNull(mineralCrewOf(2, 12900, 10, 10, H, 70000, 5));
  });

  it("ore worth less than the crew hires nobody", () => {
    assert.isNull(mineralCrew(12900, 10, 10, 0.1, 70000));
  });

  it("the bot and the profit score price raw minerals alike", () => {
    for (const ore of ["H", "O", "U", "L", "K", "Z", "X"]) assert.equal(worthOf(ore), resourcePrice(ore), ore);
  });
});
