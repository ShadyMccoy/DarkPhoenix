/* eslint-disable @typescript-eslint/no-explicit-any */
/** Who the towers shoot. How well that clears a raid is the tower range's question (test/world/tower-range.test.ts). */
import { assert } from "chai";
import { STALL, runTowers } from "../../src/ops/ops";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

const g = global as any;
let shots: string[] = [];
let room = 0;

interface Extra {
  hits?: number;
  boost?: string;
  tough?: number;
  owner?: string;
}
/** 50 parts: boosted or plain TOUGH in front, HEAL behind, and MOVE. */
const raider = (id: string, heals: number, { hits = 5000, boost, tough = 0, owner = "Invader" }: Extra = {}): any => {
  const type = (i: number): string => (i < tough ? "tough" : i >= 50 - heals ? "heal" : "move");
  const boosts: any = { tough: "GO", heal: "LO" };
  const body = Array.from({ length: 50 }, (_, i) => ({
    type: type(i),
    boost: boost && boosts[type(i)],
    hits: Math.max(0, Math.min(100, hits - 100 * (49 - i)))
  }));
  return {
    id,
    hits,
    hitsMax: 5000,
    owner: { username: owner },
    pos: { x: 20, y: 20 },
    body,
    getActiveBodyparts: (part: string) => body.filter(b => b.type === part && b.hits > 0).length
  };
};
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
    for (const [name, value] of Object.entries(constants)) if (/^TOWER_|^HEAL|^BOOSTS$|^REPAIR_POWER$/.test(name)) g[name] = value;
  });
  const oldGame = g.Game;
  beforeEach(() => {
    room++;
    g.Game = { ...oldGame, time: 100, cpu: { getUsed: () => 0 } };
  });
  after(() => {
    g.Game = oldGame;
  });
  /** More healing than six towers do damage from afar: 25 HEAL give 300 a tick, boosted 600. */
  const fighters = (n: number): any[] => Array.from({ length: n }, (_, i) => raider(`f${i}`, 0));
  const healers = (n: number, extra: Extra = {}): any[] =>
    Array.from({ length: n }, (_, i) => raider(`h${i}`, 25, { boost: "yes", ...extra }));

  for (const { towers, raid, beat } of [
    { towers: 3, raid: [...fighters(5), ...healers(1)], beat: [3, 2, 1] },
    { towers: 3, raid: [...fighters(1), ...healers(2)], beat: [3, 1] },
    { towers: 6, raid: [...fighters(4), ...healers(2)], beat: [6, 4, 2, 1] },
    { towers: 6, raid: [...fighters(2), ...healers(3)], beat: [5, 2, 1] },
    { towers: 1, raid: [...fighters(1), ...healers(1)], beat: [1] }
  ]) {
    const heads = raid.filter(c => c.id[0] === "h").length;
    it(`${towers} towers, ${raid.length} raiders, ${heads} healing: a scan of ${beat.join(", ")} targets`, () => {
      assert.deepEqual(widths(2 * beat.length, towers, raid), [...beat, ...beat]);
    });
  }

  it("the scan narrows to those the healers passed over", () => {
    targets(3, [raider("m", 0), ...healers(1), raider("n", 0)]);
    targets(3, [raider("m", 0, { hits: 4400 }), ...healers(1), raider("n", 0, { hits: 4500 })]);
    assert.sameMembers([...new Set(shots)], ["m", "n"]);
  });

  it("among raiders hurt alike, the one whose TOUGH is broken comes before the one whose TOUGH holds", () => {
    const thick = raider("thick", 0, { hits: 4000, tough: 16, boost: "yes" });
    const bare = raider("bare", 0, { hits: 4000, tough: 10, boost: "yes" });
    widths(3, 3, [thick, bare, ...healers(1)]);
    assert.deepEqual(shots, ["bare", "bare", "bare"]);
  });

  it("a raid that loses no hits for STALL ticks meets the other aim, and then the scan again", () => {
    const seen = widths(2 * STALL + 4, 3, [raider("m", 0), raider("n", 0), ...healers(1)]);
    assert.include(seen.slice(0, STALL), 3);
    assert.isBelow(Math.max(...seen.slice(STALL + 1, 2 * STALL)), 2);
    assert.include(seen.slice(2 * STALL), 3);
  });

  it("a raid that keeps losing hits is scanned to the end", () => {
    const seen = Array.from({ length: 2 * STALL }, (_, i) =>
      targets(3, [raider("m", 0, { hits: 4900 - 50 * i }), raider("n", 0), ...healers(1)])
    );
    assert.equal(seen.filter(n => n === 3).length, Math.ceil((2 * STALL) / 3));
  });

  for (const { name, towers, raid } of [
    { name: "no healer", towers: 3, raid: fighters(3) },
    { name: "towers that outdo all the healing even from afar", towers: 6, raid: [...fighters(2), raider("h", 25)] }
  ]) {
    it(`${name}: all at one raider, every tick`, () => {
      assert.deepEqual(widths(6, towers, raid), Array(6).fill(1));
    });
  }

  it("invader healers left alone are not shot, for they give up unless hurt; a player's are", () => {
    assert.deepEqual(widths(3, 3, healers(2, { boost: undefined })), [0, 0, 0]);
    room++;
    assert.isAbove(Math.max(...widths(3, 3, healers(2, { boost: undefined, owner: "somebody" }))), 0);
  });
});
