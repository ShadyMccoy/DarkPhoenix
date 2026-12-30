import { assert } from "chai";
import { Kept, freshTick, isSpent, measured, spend, within } from "../../src/ops/measured";

const KEYS = ["a", "b", "c"];
const COST = 100;

describe("ops measured walks", () => {
  afterEach(() => freshTick());

  /** Asks for every key once in a tick with that many tiles, and gives the answers and how many had to be measured. */
  const ask = (kept: Kept<string>, now: string, tiles: number, atOnce = false) => {
    let count = 0;
    freshTick(tiles);
    const got = KEYS.map(key => measured(kept, key, now, () => (count++, spend(COST), now), atOnce)?.value);
    return { got, count };
  };

  it("measures until the tick's tiles are spent, and goes on in the next", () => {
    const kept: Kept<string> = new Map();
    assert.deepEqual(ask(kept, "old", 2 * COST), { got: ["old", "old", undefined], count: 2 });
    assert.deepEqual(ask(kept, "old", 2 * COST), { got: ["old", "old", "old"], count: 1 });
    assert.equal(ask(kept, "old", 2 * COST).count, 0);
  });

  it("when a room shuts, the last answer stands in until there are tiles for a new one", () => {
    const kept: Kept<string> = new Map();
    ask(kept, "old", 3 * COST);
    assert.deepEqual(ask(kept, "new", COST).got, ["new", "old", "old"]);
    assert.deepEqual(ask(kept, "new", COST).got, ["new", "new", "old"]);
    assert.deepEqual(ask(kept, "new", COST).got, ["new", "new", "new"]);
  });

  it("with no plan to go on with, all is measured at once", () => {
    assert.deepEqual(ask(new Map(), "old", 0, true), { got: ["old", "old", "old"], count: 3 });
  });

  it("what may wait gets no more than its part, and leaves the rest", () => {
    freshTick(3 * COST);
    within(1 / 3, () => {
      spend(COST);
      assert.isTrue(isSpent());
    });
    assert.isFalse(isSpent());
    spend(2 * COST);
    assert.isTrue(isSpent());
  });
});
