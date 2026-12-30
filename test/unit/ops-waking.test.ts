/** After a restart the homes start a few at a time. */
import { assert } from "chai";
import { WAKE_A_TICK, allAsleep, wakes } from "../../src/ops/waking";

describe("ops waking after a restart", () => {
  const game = global as unknown as { Game: unknown };
  const before = game.Game;
  const homes = Array.from({ length: 30 }, (_, i) => `W${i}N1`);
  const awakeAt = (time: number, atOnce: string[] = []): string[] => {
    game.Game = { time };
    return homes.filter(home => wakes(home, atOnce.includes(home)));
  };
  beforeEach(allAsleep);
  after(() => {
    allAsleep();
    game.Game = before;
  });

  it("no tick starts more than a few, and all are awake soon", () => {
    for (let tick = 1; tick <= 8; tick++) {
      assert.equal(awakeAt(tick).length, Math.min(homes.length, tick * WAKE_A_TICK));
    }
  });

  it("one that cannot wait starts at once, however late its turn", () => {
    const awake = awakeAt(1, ["W29N1"]);
    assert.include(awake, "W29N1");
    assert.lengthOf(awake, WAKE_A_TICK + 1);
  });
});
