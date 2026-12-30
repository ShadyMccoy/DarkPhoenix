import { assert } from "chai";
import { Land, catches, rankRooms } from "../../src/ops/roomRank";

Object.assign(global, require("@screeps/common/lib/constants"));

const TILE: Record<string, string> = { ".": "0", "#": "1", "~": "2" };
const NAMES = ["W7S25", "W7S26", "W8S25", "W8S26", "W6S25", "W6S26", "W5S25"];

function land(room: string): Land {
  const { terrain, objects } = require(`../fixtures/real-rooms/shard0-${room}.json`);
  const of = (type: string) => objects.filter((o: any) => o.type === type);
  const [mineral] = of("mineral");
  return {
    terrain: terrain.join("").replace(/./g, (c: string) => TILE[c]),
    controller: of("controller")[0],
    sources: of("source").map((s: any, i: number) => ({ id: `${room}-${i}`, x: s.x, y: s.y })),
    lairs: of("keeperLair").length,
    mineral: { x: mineral.x, y: mineral.y, type: mineral.attributes.mineralType, amount: 70000 }
  };
}

const world = (names = NAMES, change: Record<string, Partial<Land>> = {}) =>
  Object.fromEntries(names.map(n => [n, { ...land(n), ...change[n] }]));
const rank = (...args: Parameters<typeof rankRooms>) =>
  Object.fromEntries(rankRooms(...args).map(r => [r.room, r]));

describe("ranking rooms by the plan they would have at level 8", () => {
  const free = rank(world());

  it("ranks the rooms with a controller, best mean first", () => {
    const rows = rankRooms(world());
    assert.sameMembers(rows.map(r => r.room), ["W7S25", "W7S26", "W8S25", "W8S26"]);
    for (const r of rows) assert.closeTo(r.score, (r.alone + r.adds) / 2, 1e-9);
    for (let i = 1; i < rows.length; i++) assert.isAtLeast(rows[i - 1].score, rows[i].score);
  });

  it("adds all it earns when nothing is ours", () => {
    for (const r of Object.values(free)) assert.equal(r.adds, r.alone);
  });

  it("adds less beside a room of ours, and earns as much alone, since that room may be given up", () => {
    const beside = rank(world(NAMES, { W7S26: { owner: "us" } }));
    assert.equal(beside.W7S25.alone, free.W7S25.alone);
    assert.isBelow(beside.W7S25.adds, free.W7S25.adds);
    assert.equal(beside.W7S26.adds, beside.W7S26.alone);
    assert.isTrue(beside.W7S26.ours);
  });

  it("does not count what our rooms already get from its own sources", () => {
    const caught = { "W7S25-0": { by: "W8S26", net: 6 } };
    const mined = rank(world(NAMES, { W8S26: { owner: "us" } }), caught);
    const idle = rank(world(NAMES, { W8S26: { owner: "us" } }));
    assert.closeTo(mined.W7S25.adds, idle.W7S25.adds - 6, 1e-9);
    assert.equal(mined.W7S25.alone, idle.W7S25.alone);
  });

  it("is worth more with a keeper room in reach", () => {
    const without = rank(world(["W7S25", "W7S26", "W8S25", "W8S26"]));
    assert.isAbove(free.W7S25.alone, without.W7S25.alone + 5);
    assert.isNotEmpty(free.W7S25.keepers);
    assert.isEmpty(without.W7S25.keepers);
  });

  it("leaves other players' rooms out, and does not walk through them", () => {
    const theirs = rank(world(NAMES, { W7S26: { owner: "them" } }));
    assert.notProperty(theirs, "W7S26");
    assert.isBelow(theirs.W7S25.alone, free.W7S25.alone);
  });

  it("tells which room of ours could claim it, across a keeper room too", () => {
    const beside = rank(world(["W7S25", "W7S26"], { W7S26: { owner: "us", spawn: { x: 33, y: 30 } } }));
    assert.equal(beside.W7S25.claim?.from, "W7S26");
    assert.isBelow(beside.W7S25.claim!.walk, 100);
    assert.isUndefined(free.W7S25.claim);
    const cut = rank(world(["W7S25", "W8S26"], { W8S26: { owner: "us", spawn: { x: 9, y: 30 } } }));
    assert.isUndefined(cut.W7S25.claim);
  });

  it("reads what each source brings in from the plans, after its crews", () => {
    const spawn = (forId: string, energyEt: number) => ({ kind: "spawn", id: `spawn:${forId}`, inputs: { forId }, score: { energyEt } });
    const ops = [
      spawn("mine:src:a", 0.5),
      { kind: "mine", id: "mine:src:a", inputs: { sourceNodeId: "src:a" }, score: { gives: [{ good: "energy", rate: 10 }] } },
      spawn("haul:src:a->spawn:W1N1", 1.5),
      spawn("fill:spawn:W1N1", 1),
      { kind: "mine", id: "mine:src:b", retiring: true, inputs: { sourceNodeId: "src:b" }, score: { gives: [{ good: "energy", rate: 10 }] } }
    ];
    assert.deepEqual(catches({ W1N1: { ops }, W9N9: { ops } }, ["W1N1"]), { a: { by: "W1N1", net: 8 } });
  });
});
