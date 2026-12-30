import { assert } from "chai";
import { Kept, PLACES_A_TICK, lastMeasured } from "../../src/ops/measured";

const PLACES = [1, 2, 3].map(n => ({ room: `W${n}N1`, x: 25, y: 25 }));

describe("ops measured walks", () => {
  const game = global as unknown as { Game: { time: number } };
  const before = game.Game;
  beforeEach(() => (game.Game = { time: 1000 }));
  after(() => (game.Game = before));

  /** Asks from every place once, and gives what was answered and how many had to be measured. */
  const ask = (kept: Kept<string>, now: string, unknown?: string): { got: string[]; measured: number } => {
    let measured = 0;
    const got = PLACES.map(p => lastMeasured(kept, p.room, now, p, () => (measured++, now), unknown));
    return { got, measured };
  };

  it("what was never measured is measured at once", () => {
    assert.deepEqual(ask(new Map(), "a"), { got: ["a", "a", "a"], measured: 3 });
  });

  it("when a room shuts, a few places a tick are measured anew and the others keep their last answer", () => {
    const kept: Kept<string> = new Map();
    ask(kept, "a");
    let ticks = 0;
    for (let stale = PLACES.length; stale > 0; stale -= PLACES_A_TICK) {
      game.Game.time++;
      ticks++;
      const { got, measured } = ask(kept, "b");
      assert.equal(measured, Math.min(stale, PLACES_A_TICK));
      assert.equal(got.filter(g => g === "a").length, Math.max(0, stale - PLACES_A_TICK));
      assert.equal(ask(kept, "b").measured, 0, "more in the same tick");
    }
    game.Game.time++;
    assert.deepEqual(ask(kept, "b"), { got: ["b", "b", "b"], measured: 0 }, `after ${ticks} ticks`);
  });

  it("what may be unknown for now waits for its turn", () => {
    const { got, measured } = ask(new Map(), "a", "?");
    assert.equal(measured, PLACES_A_TICK);
    assert.equal(got.filter(g => g === "?").length, PLACES.length - PLACES_A_TICK);
  });
});
