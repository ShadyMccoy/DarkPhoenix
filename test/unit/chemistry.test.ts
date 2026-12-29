/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { Bid, Market } from "../../src/ops/worth";
import { BATCH, chooseGoal } from "../../src/ops/chemistry";
import { chooseReaction, findPosts, planRecipe } from "../../src/ops/labs";
const C = require("@screeps/common/lib/constants");

const market = (usual: Record<string, number>, bids: Record<string, Bid[]> = {}): Market => ({
  usual: r => (r === "energy" ? 1 : usual[r] ?? null),
  bids: r => bids[r] ?? [],
  offers: () => [],
  credits: 0
});
const plenty = { H: 10000, O: 10000, Z: 10000, K: 10000 };

describe("gym 2: what the labs make", () => {
  const scope = global as any;
  const saved = { REACTIONS: scope.REACTIONS, REACTION_TIME: scope.REACTION_TIME };
  before(() => Object.assign(scope, { REACTIONS: C.REACTIONS, REACTION_TIME: C.REACTION_TIME }));
  after(() => Object.assign(scope, saved));

  it("a recipe counts every raw mineral of a chain, twice when it is used twice", () => {
    const stock = { X: 100, G: 0, H: 500, O: 100, Z: 100, K: 100, U: 100, L: 100 };
    const { uses, makes } = planRecipe("XGH2O", 100, stock)!;
    assert.deepEqual(uses, { X: 100, Z: 100, K: 100, U: 100, L: 100, H: 200, O: 100 });
    assert.deepEqual(makes, { XGH2O: 100, GH2O: 100, GH: 100, G: 100, ZK: 100, UL: 100, OH: 100 });
    assert.isNull(planRecipe("XGH2O", 101, stock));
  });

  it("intermediates in stock are used before more are made", () => {
    const { uses, makes } = planRecipe("OH", 50, { O: 50, H: 50, OH: 999 })!;
    assert.deepEqual([uses, makes], [{ O: 50, H: 50 }, { OH: 50 }]);
    assert.deepEqual(planRecipe("GH2O", 50, { GH: 50, OH: 20, O: 30, H: 30 })!.makes, { GH2O: 50, OH: 30 });
  });

  it("makes a compound worth more than its ingredients, and not one worth less", () => {
    const dear = chooseGoal(3, plenty, plenty, 0.2, 300, market({ O: 1, H: 1, OH: 3 }))!;
    assert.deepEqual(dear.goal, { target: "OH", batch: BATCH });
    assert.isNull(chooseGoal(3, plenty, plenty, 0.2, 300, market({ O: 1, H: 1, OH: 1.5 })));
  });

  it("the tender's price counts: a gain smaller than its upkeep is not worth making", () => {
    const thin = market({ O: 1, H: 1, OH: 2.05 });
    const gain = chooseGoal(3, plenty, plenty, 0, 300, thin)!.gainEt;
    assert.isAbove(gain, 0);
    assert.isNull(chooseGoal(3, plenty, plenty, gain * 1.01, 300, thin));
  });

  it("a buyer who pays more for the raw mineral than reacting it earns stops the labs", () => {
    const usual = { O: 1, H: 1, OH: 3 };
    const bid = (amount: number) => ({ O: [{ id: "b", price: 9, amount, range: 1 }] });
    assert.isNull(chooseGoal(3, plenty, plenty, 0.2, 300, market(usual, bid(50000))));
    assert.isNotNull(
      chooseGoal(3, plenty, plenty, 0.2, 300, market(usual, bid(100))),
      "one crumb of an order is no market"
    );
  });

  it("the last of the stock must pay for a tender still to be bought", () => {
    const m = market({ O: 1, H: 1, OH: 4 });
    const last = { O: 100, H: 100 };
    assert.isNull(chooseGoal(3, last, last, 0.2, 300, m));
    assert.equal(chooseGoal(3, last, last, 0.2, 0, m)!.goal.batch, 100);
    assert.isNotNull(chooseGoal(3, last, last, 0.2, 150, m));
  });

  it("nothing without a price for the product", () => {
    assert.isNull(chooseGoal(3, plenty, plenty, 0.2, 300, market({ O: 1, H: 1 })));
    assert.isNull(chooseGoal(3, plenty, plenty, 0.2, 300));
  });

  it("gain per tick decides, not gain per unit: a slow reaction must earn its time", () => {
    const time: Record<string, number> = C.REACTION_TIME;
    assert.isAbove(time.OH, time.ZK);
    const both = chooseGoal(3, plenty, plenty, 0.2, 300, market({ O: 1, H: 1, Z: 1, K: 1, OH: 3.2, ZK: 3 }))!;
    assert.equal(both.goal.target, "ZK");
  });

  it("does not change over for a small gain", () => {
    const m = market({ O: 1, H: 1, Z: 1, K: 1, OH: 4, ZK: 3 });
    const best = chooseGoal(3, plenty, plenty, 0.2, 300, m)!;
    const other = best.goal.target === "OH" ? "ZK" : "OH";
    const rival = chooseGoal(3, plenty, plenty, 0.2, 300, market({ O: 1, H: 1, [best.goal.target]: 4 }))!;
    assert.isAbove(rival.gainEt, 0);
    assert.equal(chooseGoal(3, plenty, plenty, 0.2, 300, m, other)!.goal.target, best.goal.target);
    const near = market({ O: 1, H: 1, Z: 1, K: 1, OH: 4, ZK: 2.55 });
    const free = chooseGoal(3, plenty, plenty, 0.2, 300, near)!.goal.target;
    const held = free === "OH" ? "ZK" : "OH";
    assert.equal(chooseGoal(3, plenty, plenty, 0.2, 300, near, held)!.goal.target, held);
  });

  it("an ingredient is worth its price plus what the labs gain with it", () => {
    const { inUse } = chooseGoal(3, plenty, plenty, 0.2, 300, market({ O: 1, H: 1, OH: 3 }))!;
    assert.isAbove(inUse.O, 1);
    assert.isAtMost(inUse.O, 3);
  });

  describe("what our own creeps save counts as worth", () => {
    const raw = { Z: 9000, K: 9000, U: 9000, L: 9000, H: 9000, O: 9000 };
    const plain = market({ Z: 1, K: 1, U: 1, L: 1, H: 1, O: 1 });
    const goal = (stock: Record<string, number>, own: any, m = plain) =>
      chooseGoal(3, stock, stock, 0.2, 300, m, undefined, own)?.goal ?? null;
    const GH = { worth: 24, amount: 600 };

    it("a boost nobody trades is made, as much as is wanted and no more", () => {
      assert.isNull(goal(raw, {}));
      assert.deepEqual(goal(raw, { GH }), { target: "GH", batch: 600 });
      assert.deepEqual(goal({ ...raw, GH: 500 }, { GH }), { target: "GH", batch: 100 });
      assert.isNull(goal({ ...raw, GH: 600 }, { GH }));
    });
    it("not when it saves less than its ingredients are worth", () =>
      assert.isNull(goal(raw, { GH: { worth: 4, amount: 600 } })));
    it("a buyer who pays more than we save still gets a full batch", () =>
      assert.deepEqual(goal(raw, { GH }, market({ Z: 1, K: 1, U: 1, L: 1, H: 1, O: 1, GH: 50 })), { target: "GH", batch: BATCH }));
    it("GH first; once upgraders have it, it becomes GH2O only for the difference", () => {
      const own = (gh2o: number) => ({ GH: { worth: 24, amount: 600 }, GH2O: { worth: gh2o, amount: 600 } });
      assert.equal(goal(raw, own(39))!.target, "GH");
      assert.deepEqual(goal({ ...raw, GH: 600 }, own(39)), { target: "GH2O", batch: 600 });
      assert.isNull(goal({ ...raw, GH: 600 }, own(25)), "a step up of 1 does not pay for O and H");
    });
  });

  it("small remainders of a chain are worked off, not left lying", () => {
    const stock = { Z: 25, K: 25, U: 25, L: 25, O: 20, H: 80, UL: 25, ZK: 25, GH: 20, G: 10, OH: 60, X: 105, GH2O: 25 };
    const goal = { target: "XGH2O", batch: 105 };
    assert.isNotNull(chooseReaction(goal, null, 6, stock));
    assert.isNull(chooseReaction(goal, null, 6, { X: 105, OH: 60 }));
  });

  it("posts: two neighbouring tiles, the first at the terminal, reaching every lab", () => {
    const labs = [
      { x: 11, y: 10 },
      { x: 12, y: 10 },
      { x: 11, y: 12 }
    ];
    const desk = { x: 12, y: 12 };
    const solid = [...labs, desk];
    const free = (x: number, y: number): boolean => !solid.some(s => s.x === x && s.y === y);
    const posts = findPosts(labs, desk, free)!;
    const near = (a: any, b: any): boolean => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;
    assert.isTrue(near(posts[0], desk));
    assert.isTrue(near(posts[0], posts[1]));
    for (const l of labs) assert.isTrue(posts.some(p => near(p, l)));
    assert.isNull(findPosts([...labs, { x: 30, y: 30 }], desk, free));
  });
});
