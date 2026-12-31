/** KH-SPAWN-PRICE: a boosted hauler also saves spawn time, which is worth energy only when the spawn is full. */
import { NodeGraph, OpPlan } from "../../src/ops/types";
import type { Market } from "../../src/ops/worth";
import { assert } from "chai";
import { imagine } from "../sim/imagine";
import { planRoom } from "../../src/ops/planner";

const HOME_SOURCES = [10, 15];
const REMOTE_WALK = 50;
const KH_STOCK = 30000;
/** Credits a unit, best bids of 28 to 30 December (test/sim/market.js); energy is what a sale leaves after shipping. */
const BOOK: Record<string, number> = { energy: 83, K: 80, H: 354 };
const NEARLY_FREE = 0.01;

const marketAt = (mineralScale: number): Market => {
  const priceOf = (good: string): number | null =>
    BOOK[good] === undefined ? null : BOOK[good] * (good === "energy" ? 1 : mineralScale);
  return {
    usual: priceOf,
    bids: good => {
      const price = priceOf(good);
      return price === null ? [] : [{ id: good, price, amount: 1000000, range: 0 }];
    },
    asks: () => []
  };
};

/** A level 6 home with one spawn and three labs, beside `remotes` rooms of one source each. */
function planBeside(remotes: number, mineralScale = 1): OpPlan {
  const rooms = Array.from({ length: remotes }, (_, i) => `W${92 + i}N91`);
  const graph: NodeGraph = imagine({
    rcl: 6,
    sources: HOME_SOURCES,
    remotes: rooms.map(room => ({ room, walk: REMOTE_WALK })),
    reserves: Object.fromEntries(rooms.map(room => [room, REMOTE_WALK])),
    labs: 3,
    bank: 50000
  });
  Object.assign(graph.terminalNode!.terminal!.store, { energy: 20000, KH: KH_STOCK });
  graph.market = marketAt(mineralScale);
  return planRoom(graph);
}

const minedSources = (plan: OpPlan): number => plan.ops.filter(op => op.kind === "mine").length;

const khHaulers = (plan: OpPlan): number =>
  plan.ops.filter(op => op.kind === "haul" && op.inputs.boost?.minerals?.includes("KH")).length;

describe("KH-SPAWN-PRICE", () => {
  const FULL = 6;
  const SLACK = 1;

  it("full spawn: KH haulers free the spawn time to mine the sources it turned away", () => {
    const plan = planBeside(FULL);
    assert.isAbove(khHaulers(plan), 0, `no KH hauler, and ${minedSources(plan)} of ${FULL + 2} sources mined`);
    assert.equal(minedSources(plan), FULL + HOME_SOURCES.length, "sources left unmined");
  });

  it("slack spawn: every source is mined already, so KH at market price stays in stock", () => {
    const plan = planBeside(SLACK);
    assert.equal(minedSources(plan), SLACK + HOME_SOURCES.length);
    assert.equal(khHaulers(plan), 0);
  });

  it("control: with KH nearly free both rooms use it, and the full one mines everything", () => {
    assert.isAbove(khHaulers(planBeside(SLACK, NEARLY_FREE)), 0);
    const full = planBeside(FULL, NEARLY_FREE);
    assert.isAbove(khHaulers(full), 0);
    assert.equal(minedSources(full), FULL + HOME_SOURCES.length);
  });
});
