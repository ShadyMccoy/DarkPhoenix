/* eslint-disable @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { NodeGraph, OpPlan } from "../../src/ops/types";
import type { Market } from "../../src/ops/worth";
import { imagine } from "../sim/imagine";
import { planRoom } from "../../src/ops/planner";
import { bestBoostPlan, compoundFallbackCost, shopFor } from "../../src/ops/trade";

const C = require("@screeps/common/lib/constants");

const HOME_SOURCES = [10, 15];
const REMOTE_WALK = 50;
const BOOK: Record<string, number> = { energy: 83, K: 80, H: 354, G: 400, O: 200, Z: 10, U: 60 };

const marketFrom = (book: Record<string, number>, withBids = true, credits = 1e6): Market => ({
  usual: good => (book[good] === undefined ? null : book[good]),
  bids: good =>
    withBids && book[good] !== undefined ? [{ id: good, price: book[good], amount: 1e6, range: 0 }] : [],
  asks: () => [],
  credits
});

function planRoomWith(opts: {
  remotes: number;
  labs?: number;
  store?: Record<string, number>;
  book?: Record<string, number>;
  withBids?: boolean;
  market?: Market | null;
}): OpPlan {
  const rooms = Array.from({ length: opts.remotes }, (_, i) => `W${92 + i}N91`);
  const graph: NodeGraph = imagine({
    rcl: 6,
    sources: HOME_SOURCES,
    remotes: rooms.map(room => ({ room, walk: REMOTE_WALK })),
    reserves: Object.fromEntries(rooms.map(room => [room, REMOTE_WALK])),
    labs: opts.labs ?? 3,
    bank: 50000
  });
  Object.assign(graph.terminalNode!.terminal!.store, { energy: 20000, ...(opts.store ?? {}) });
  if (opts.market !== null) {
    graph.market = opts.market ?? marketFrom(opts.book ?? BOOK, opts.withBids ?? true);
  }
  return planRoom(graph);
}

const minedSources = (plan: OpPlan): number => plan.ops.filter(op => op.kind === "mine").length;
const khHaulers = (plan: OpPlan): number =>
  plan.ops.filter(op => op.kind === "haul" && op.inputs.boost?.minerals?.includes("KH")).length;
const reactTarget = (plan: OpPlan): string | undefined =>
  plan.ops.find(op => op.kind === "react")?.inputs.goal?.target;

describe("KH-SPAWN-PRICE follow-ups: lab synthesis and unpriced stock", () => {
  const scope = global as Record<string, unknown>;
  const keys = [
    "CREEP_LIFE_TIME",
    "LAB_BOOST_MINERAL",
    "LAB_BOOST_ENERGY",
    "BOOSTS",
    "WORK",
    "CARRY",
    "MOVE",
    "ATTACK",
    "HEAL",
    "REACTIONS",
    "REACTION_TIME"
  ];
  const saved = keys.map(k => scope[k]);
  before(() => keys.forEach(k => (scope[k] = C[k])));
  after(() => keys.forEach((k, i) => (scope[k] = saved[i])));

  describe("compoundFallbackCost and shopFor unbid raw pricing", () => {
    it("prices unpriced compounds from their raw mineral fallback worth", () => {
      const energyOnly = marketFrom({ energy: 83 }, false);
      assert.closeTo(compoundFallbackCost("KH", energyOnly), 3.0, 1e-9);
      assert.closeTo(compoundFallbackCost("ZO", energyOnly), 3.0, 1e-9);
      assert.closeTo(compoundFallbackCost("UO", energyOnly), 3.0, 1e-9);
      assert.closeTo(compoundFallbackCost("GH", energyOnly), 7.5, 1e-9);

      const empty = marketFrom({}, false);
      assert.equal(compoundFallbackCost("KH", empty), 0);
      assert.equal(compoundFallbackCost("KH"), 0);
    });

    it("preserves partial usual raw prices and direct compound usual prices", () => {
      const partial = marketFrom({ energy: 83, H: 354 }, false);
      assert.closeTo(compoundFallbackCost("KH", partial), 1.5 + 354 / 83, 1e-9);

      const direct = marketFrom({ energy: 83, KH: 500 }, false);
      assert.closeTo(compoundFallbackCost("KH", direct), 500 / 83, 1e-9);
    });

    it("values stocked unbid raw minerals at usualWorth instead of zero in shopFor", () => {
      const partial = marketFrom({ energy: 83, H: 354 }, false);
      const stock = { K: 5000, H: 5000 };
      const belowRaw = shopFor("KH", 1000, 3.0, stock, partial);
      assert.equal(belowRaw.gain, 0);

      const aboveRaw = shopFor("KH", 1000, 10.0, stock, partial);
      assert.closeTo(aboveRaw.gain, 10.0 - (1.5 + 354 / 83), 1e-9);
      assert.closeTo(aboveRaw.needs.K.worth, 1.5, 1e-9);
      assert.closeTo(aboveRaw.needs.H.worth, 354 / 83, 1e-9);
    });
  });

  describe("bestBoostPlan ranks spawn-saving boosts only when spawn is saturated", () => {
    it("omits KH and ZO when spawnTickWorth is 0 and ranks KH/ZO/UO strongly at 50", () => {
      const market = marketFrom(BOOK);
      const owned = { K: 30000, H: 30000, Z: 30000, O: 30000, U: 30000, energy: 20000 };
      const slack = bestBoostPlan(
        3,
        { upgraderWork: 15, minerSources: 2, haulerCarry: 80, haulerMove: 80, spawnTickWorth: 0 },
        { GH: 3000 },
        owned,
        market
      );
      assert.notInclude(
        slack.ranked.map(r => r.target),
        "KH"
      );
      assert.notInclude(
        slack.ranked.map(r => r.target),
        "ZO"
      );

      const full = bestBoostPlan(
        3,
        { upgraderWork: 15, minerSources: 2, haulerCarry: 80, haulerMove: 80, spawnTickWorth: 50 },
        { GH: 3000 },
        owned,
        market
      );
      assert.equal(full.best?.target, "KH");
      const targets = full.ranked.map(r => r.target);
      assert.include(targets, "ZO");
      assert.include(targets, "UHO2");
    });
  });

  describe("planRoom lab synthesis under spawn saturation and ghFirst", () => {
    it("synthesizes KH, ZO, and UO on a spawn-saturated 3-lab room once GH is stocked", () => {
      assert.equal(reactTarget(planRoomWith({ remotes: 6, labs: 3, store: { K: 30000, H: 30000, GH: 3000 } })), "KH");
      assert.equal(reactTarget(planRoomWith({ remotes: 6, labs: 3, store: { Z: 30000, O: 30000, GH: 3000 } })), "ZO");
      assert.equal(reactTarget(planRoomWith({ remotes: 6, labs: 3, store: { U: 30000, O: 30000, GH: 3000 } })), "UO");
    });

    it("does not synthesize KH on a slack spawn even with GH stocked", () => {
      assert.isUndefined(reactTarget(planRoomWith({ remotes: 1, labs: 3, store: { K: 30000, H: 30000, GH: 3000 } })));
      assert.isUndefined(reactTarget(planRoomWith({ remotes: 1, labs: 6, store: { K: 30000, H: 30000, GH: 3000 } })));
    });

    it("synthesizes KH on a spawn-saturated 6-lab room without GH stocked", () => {
      assert.equal(reactTarget(planRoomWith({ remotes: 6, labs: 6, store: { K: 30000, H: 30000 } })), "KH");
    });

    it("synthesizes KH on a spawn-saturated 3-lab room without GH or G instead of idling under ghFirst", () => {
      assert.equal(reactTarget(planRoomWith({ remotes: 6, labs: 3, store: { K: 30000, H: 30000 } })), "KH");
    });

    it("keeps GH ahead of KH when G is stocked alongside K and H at 6 labs", () => {
      assert.equal(reactTarget(planRoomWith({ remotes: 6, labs: 6, store: { K: 30000, H: 30000, G: 30000 } })), "GH");
    });
  });

  describe("planRoom unpriced stocked KH pricing consistency", () => {
    it("keeps stocked KH on a slack spawn and uses it on a full spawn when active market lacks raw prices", () => {
      const slack = planRoomWith({ remotes: 1, store: { KH: 30000 }, book: { energy: 83 }, withBids: false });
      assert.equal(khHaulers(slack), 0);
      assert.equal(minedSources(slack), 3);

      const full = planRoomWith({ remotes: 6, store: { KH: 30000 }, book: { energy: 83 }, withBids: false });
      assert.isAbove(khHaulers(full), 0);
      assert.equal(minedSources(full), 8);
    });

    it("treats stranded stocked KH as free when no energy market exists", () => {
      const slack = planRoomWith({ remotes: 1, store: { KH: 30000 }, book: {}, withBids: false });
      assert.isAbove(khHaulers(slack), 0);
      assert.equal(minedSources(slack), 3);
    });
  });
});
