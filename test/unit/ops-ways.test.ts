/** Walks measured a bit at a time, and how long they stand. */
import { assert } from "chai";
import { farTrailWalk } from "../../src/ops/farWalk";
import { freshTick } from "../../src/ops/measured";
import { Change, Flood, Place, Route, limitRooms } from "../../src/ops/paths";
import { Walks } from "../../src/ops/ways";

const at = (room: string, x = 25, y = 25): Place => ({ room, x, y });
const open = () => (): number => 0;

/** Asks again tick after tick until there is an answer. */
function overTicks<T>(tiles: number, ask: () => T | undefined): { answer: T; ticks: number } {
  for (let ticks = 1; ; ticks++) {
    assert.isBelow(ticks, 1000, "never done");
    freshTick(tiles);
    const answer = ask();
    if (answer !== undefined) return { answer, ticks };
  }
}

describe("ops walks measured a bit at a time", () => {
  const game = global as unknown as { Game: unknown };
  const before = game.Game;
  beforeEach(() => {
    game.Game = { time: 1000, map: { getRoomTerrain: () => ({ get: () => 0 }) } };
    limitRooms([], {});
  });
  afterEach(() => {
    limitRooms([], {});
    freshTick();
  });
  after(() => (game.Game = before));

  it("a flood stops when the tick's tiles are spent and comes to the same walk", () => {
    const [from, to] = [at("W0N0"), at("W2N0", 10, 40)];
    const whole = new Flood(open, from).route(to, 1, false);
    const flood = new Flood(open, from);
    const { answer, ticks } = overTicks(2000, () => flood.route(to, 1, true));
    assert.deepEqual(answer, whole);
    assert.isAbove(ticks, 3);
  });

  it("so does the walk of a claimer to a room far away", () => {
    const [from, to] = [at("W0N0"), at("W5N1", 10, 40)];
    freshTick(Infinity);
    const whole = farTrailWalk(from, to, 1, 599, false);
    const { answer, ticks } = overTicks(300, () => farTrailWalk(from, to, 1, 599, true));
    assert.deepEqual(answer, whole);
    assert.isAbove(ticks, 3);
  });

  describe("a walk the game cut off halfway", () => {
    /** The game stops a tick that takes too long wherever it is. Here that is while it reads a room for the first time. */
    const cutOffAt = (room: string, get: (name: string) => () => number) => {
      let isCut = false;
      return (name: string): (() => number) => {
        if (name !== room || isCut) return get(name);
        isCut = true;
        throw new Error("cut off");
      };
    };

    it("is walked anew by a flood", () => {
      const [from, to] = [at("W0N0"), at("W2N0", 10, 40)];
      const whole = new Flood(open, from).route(to, 1, false);
      const flood = new Flood(cutOffAt("W1N0", open), from);
      assert.throws(() => flood.route(to, 1, false), "cut off");
      assert.deepEqual(flood.route(to, 1, false), whole);
    });
  });

  describe("a walk that is known", () => {
    const trip = { from: at("W0N0"), to: at("W2N0"), range: 1 };
    const found: Route = { dist: 110, steps: 110, via: ["W0N0", "W1N1", "W2N0"] };
    const isMeasuredAgain = (change: Change): boolean => {
      const changes: Change[] = [];
      const walks = new Walks<Route>(changes);
      let count = 0;
      const ask = () => walks.ask(trip, "", true, () => (count++, found));
      ask();
      changes.push(change);
      ask();
      return count === 2;
    };
    const change = (what: Partial<Change>): Change => ({ shut: [], opened: [], all: false, ...what });

    it("stands when a room shuts that it does not pass", () => {
      assert.isFalse(isMeasuredAgain(change({ shut: ["W1N0"] })));
      assert.isTrue(isMeasuredAgain(change({ shut: ["W1N1"] })));
    });

    it("stands when a room opens that is no short cut", () => {
      assert.isFalse(isMeasuredAgain(change({ opened: ["W1N3"] })));
      assert.isTrue(isMeasuredAgain(change({ opened: ["W1N0"] })));
    });

    it("is measured again when a portal opens or closes", () => {
      assert.isTrue(isMeasuredAgain(change({ all: true })));
    });

    it("stands in, marked as old, while there are no tiles for a new one", () => {
      const changes: Change[] = [];
      const walks = new Walks<Route>(changes);
      walks.ask(trip, "", true, () => found);
      changes.push(change({ shut: ["W1N1"] }));
      freshTick(0);
      assert.deepEqual(
        walks.ask(trip, "", false, () => assert.fail("no tiles left")),
        { walk: found, fresh: false }
      );
    });
  });
});
