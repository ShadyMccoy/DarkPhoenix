/* eslint-disable @typescript-eslint/no-explicit-any */
/** Who the towers shoot. How well that clears a raid is the tower range's question (test/world/tower-range.test.ts). */
import { assert } from "chai";
import { STALL, runTowers } from "../../src/ops/ops";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

const g = global as any;
let shots: string[] = [];
let room = 0;

const raider = (id: string, heals: number, hits = 5000): any => ({
  id,
  hits,
  hitsMax: 5000,
  pos: { x: 20, y: 20 },
  getActiveBodyparts: (part: string) => (part === "heal" ? heals : 0)
});
const tower = (i: number): any => ({
  pos: { x: 22, y: 18 + i },
  store: { energy: 1000 },
  attack: (h: any) => {
    shots.push(h.id);
    return 0;
  }
});
/** The number of raiders shot on the next tick. */
function targets(towers: number, raid: any[]): number {
  shots = [];
  g.Game.time++;
  runTowers(`R${room}`, Array.from({ length: towers }, (_, i) => tower(i)), raid);
  return new Set(shots).size;
}
const widths = (ticks: number, towers: number, raid: any[]): number[] =>
  Array.from({ length: ticks }, () => targets(towers, raid));

describe("tower aim", () => {
  before(() => {
    for (const [name, value] of Object.entries(constants)) if (/^TOWER_|^HEAL/.test(name)) g[name] = value;
  });
  const oldGame = g.Game;
  beforeEach(() => {
    room++;
    g.Game = { ...oldGame, time: 100, cpu: { getUsed: () => 0 } };
  });
  after(() => {
    g.Game = oldGame;
  });
  const healerRaid = (): any[] => [raider("m", 0), raider("h1", 5), raider("h2", 5)];

  it("three towers on a raid that is half healers scan it: three raiders, two, one, and again", () => {
    assert.deepEqual(widths(6, 3, healerRaid()), [3, 2, 1, 3, 2, 1]);
  });

  it("the second tick is for the two the healers passed over", () => {
    targets(3, healerRaid());
    targets(3, [raider("m", 0, 4400), raider("h1", 5), raider("h2", 5, 4500)]);
    assert.sameMembers([...new Set(shots)], ["m", "h2"]);
  });

  it("a raid that loses no hits for STALL ticks meets the other aim, and then the scan again", () => {
    const seen = widths(2 * STALL + 4, 3, healerRaid());
    assert.include(seen.slice(0, STALL), 3);
    assert.deepEqual(seen.slice(STALL + 1, 2 * STALL), Array(STALL - 1).fill(1));
    assert.include(seen.slice(2 * STALL), 3);
  });

  it("a raid that keeps losing hits is scanned to the end", () => {
    const seen = Array.from({ length: 2 * STALL }, (_, i) =>
      targets(3, [raider("m", 0, 4900 - 50 * i), raider("h1", 5), raider("h2", 5)])
    );
    assert.equal(seen.filter(n => n === 3).length, Math.ceil((2 * STALL) / 3));
  });

  for (const { name, towers, raid } of [
    { name: "one tower", towers: 1, raid: healerRaid() },
    { name: "two towers", towers: 2, raid: healerRaid() },
    { name: "six towers", towers: 6, raid: healerRaid() },
    { name: "no healer", towers: 3, raid: [raider("a", 0), raider("b", 0), raider("c", 0)] },
    { name: "mostly fighters", towers: 3, raid: [raider("a", 0), raider("b", 0), raider("h", 5)] }
  ]) {
    it(`${name}: all at one raider, every tick`, () => {
      assert.deepEqual(widths(6, towers, raid), Array(6).fill(1));
    });
  }
});
