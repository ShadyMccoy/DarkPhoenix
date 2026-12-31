/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import {
  BOOST_CYCLE,
  MARKET_CUT,
  bestBoostPlan,
  boostNetGainEt,
  boostWorth,
  labTicks,
  roleBoostUses,
  shopForBoost,
  upgraderUses
} from "../../src/ops/trade";
import { LabGoal, LabView, LabWorld, TenderOrder, TenderView, assignRoles, planLabs } from "../../src/ops/labs";
import { Bid, Market } from "../../src/ops/worth";
const C = require("@screeps/common/lib/constants");

const bid = (price: number, amount = 50000, range = 0): Bid => ({
  id: `${price}-${amount}-${range}`,
  price,
  amount,
  range
});

const baseBook: Record<string, Bid[]> = {
  energy: [bid(100, 50000)],
  H: [bid(300, 50000)],
  O: [bid(200, 50000)],
  U: [bid(60, 50000)],
  L: [bid(15, 50000)],
  K: [bid(80, 50000)],
  Z: [bid(10, 50000)],
  X: [bid(600, 50000)]
};

const makeMarket = (bids: Record<string, Bid[]> = baseBook, credits = 1e9): Market => ({
  usual: r => (r === "energy" ? 100 : null),
  bids: r => bids[r] ?? [],
  asks: () => [],
  credits
});

const lab = (id: string, x: number, y: number, overrides: Partial<LabView> = {}): LabView => ({
  id,
  x,
  y,
  mineral: null,
  amount: 0,
  cooldown: 0,
  ...overrides
});

const tender = (overrides: Partial<TenderView> = {}): TenderView => ({
  id: "t1",
  x: 11,
  y: 11,
  ttl: 500,
  capacity: 600,
  store: {},
  ...overrides
});

const makeWorld = (labs: LabView[], overrides: Partial<LabWorld> = {}): LabWorld => ({
  labs,
  terminal: {
    id: "term",
    x: 10,
    y: 11,
    store: { O: 1000, H: 1000, K: 1000, Z: 1000, KH: 1000, ZO: 1000, UO: 1000, UHO2: 1000, UH: 1000, LH: 1000, GH: 1000, LO: 1000, energy: 5000 }
  },
  tenders: [tender()],
  posts: [
    { x: 11, y: 11 },
    { x: 12, y: 11 }
  ],
  ...overrides
});

const applyOrder = (world: LabWorld, order: TenderOrder): void => {
  const t = world.tenders.find(x => x.id === order.tender)!;
  const move = (from: Record<string, number>, to: Record<string, number>, resource: string, amount: number): void => {
    const actual = Math.min(amount, from[resource] || 0);
    from[resource] = (from[resource] || 0) - actual;
    if (from[resource] === 0) delete from[resource];
    to[resource] = (to[resource] || 0) + actual;
  };
  if (order.withdraw) {
    const { target, resource, amount } = order.withdraw;
    if (target === world.terminal.id) {
      move(world.terminal.store, t.store, resource, amount);
    } else {
      const l = world.labs.find(x => x.id === target)!;
      const actual = Math.min(amount, l.mineral === resource ? l.amount : 0);
      l.amount -= actual;
      if (l.amount === 0) l.mineral = null;
      t.store[resource] = (t.store[resource] || 0) + actual;
    }
  }
  if (order.transfer) {
    const { target, resource, amount } = order.transfer;
    if (target === world.terminal.id) {
      move(t.store, world.terminal.store, resource, amount);
    } else {
      const l = world.labs.find(x => x.id === target)!;
      const actual = Math.min(amount, t.store[resource] || 0);
      t.store[resource] -= actual;
      if (t.store[resource] === 0) delete t.store[resource];
      if (resource === "energy") l.energy = (l.energy ?? 0) + actual;
      else {
        l.mineral = resource;
        l.amount += actual;
      }
    }
  }
  if (order.goTo) {
    t.x = order.goTo.x;
    t.y = order.goTo.y;
  }
};

describe("boost-trade-labs: multi-role boost pricing and lab switching", () => {
  const scope = global as any;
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

  describe("roleBoostUses across all 5 roles", () => {
    it("matches upgraderUses exactly when only upgraderWork is provided", () => {
      assert.deepEqual(roleBoostUses({ upgraderWork: 10 }, {}), upgraderUses(10, {}));
      assert.deepEqual(roleBoostUses({ upgraderWork: 10 }, { GH2O: 200 }), upgraderUses(10, { GH2O: 200 }));
      assert.deepEqual(roleBoostUses({}, {}), {});
    });

    it("prices builders (LH/LH2O/XLH2O) only while build work exists and respects builderDuty", () => {
      assert.deepEqual(roleBoostUses({ builderWork: 0 }, {}), {});

      const full = roleBoostUses({ builderWork: 10 }, {});
      assert.closeTo(full.LH.worth, boostWorth(1.5, 5), 1e-9);
      assert.closeTo(full.LH2O.worth, boostWorth(1.8, 5), 1e-9);
      assert.closeTo(full.XLH2O.worth, boostWorth(2.0, 5), 1e-9);
      assert.equal(full.LH.amount, 600);
      assert.equal(full.LH2O.amount, 600);
      assert.equal(full.XLH2O.amount, 600);

      const duty = roleBoostUses({ builderWork: 10, builderDuty: 0.14 }, { XLH2O: 150 });
      assert.closeTo(duty.LH.worth, boostWorth(1.5, 5 * 0.14), 1e-9);
      assert.equal(duty.LH2O.amount, 450);
      assert.equal(duty.LH.amount, 450);
    });

    it("prices miners (UO/UHO2) and omits saturated XUHO2 on 10 e/t sources", () => {
      const uses = roleBoostUses({ minerSources: 2 }, {});
      assert.closeTo(uses.UO.worth, (187.5 - 20) / 30, 1e-9);
      assert.closeTo(uses.UHO2.worth, (500 - 20) / 30, 1e-9);
      assert.equal(uses.UO.amount, 240);
      assert.equal(uses.UHO2.amount, 120);
      assert.isUndefined(uses.XUHO2);

      const withStock = roleBoostUses({ minerSources: 2 }, { UHO2: 60 });
      assert.equal(withStock.UHO2.amount, 120);
      assert.equal(withStock.UO.amount, 120);

      const withSaturatedHeld = roleBoostUses({ minerSources: 2 }, { XUHO2: 120 });
      assert.equal(withSaturatedHeld.UHO2.amount, 0);
      assert.equal(withSaturatedHeld.UO.amount, 0);

      const keeper = roleBoostUses({ minerSources: 1, minerSourceRate: 4000 / 300 }, {});
      assert.isDefined(keeper.UO);
      assert.isDefined(keeper.UHO2);
      assert.isDefined(keeper.XUHO2);
      assert.equal(keeper.XUHO2.amount, 60);
      assert.equal(keeper.UHO2.amount, 120);
      assert.equal(keeper.UO.amount, 180);
    });

    it("prices haulers carry (KH/KH2O/XKH2O) and move (ZO/ZHO2/XZHO2)", () => {
      const uses = roleBoostUses({ haulerCarry: 10, haulerMove: 10 }, {});
      assert.closeTo(uses.KH.worth, (100 - 20) / 30, 1e-9);
      assert.closeTo(uses.KH2O.worth, (200 - 20) / 30, 1e-9);
      assert.closeTo(uses.XKH2O.worth, (300 - 20) / 30, 1e-9);
      assert.equal(uses.KH.amount, 300);
      assert.equal(uses.KH2O.amount, 240);
      assert.equal(uses.XKH2O.amount, 180);

      assert.closeTo(uses.ZO.worth, (50 - 20) / 30, 1e-9);
      assert.closeTo(uses.ZHO2.worth, (100 - 20) / 30, 1e-9);
      assert.closeTo(uses.XZHO2.worth, (150 - 20) / 30, 1e-9);
      assert.equal(uses.ZO.amount, 300);
      assert.equal(uses.ZHO2.amount, 240);
      assert.equal(uses.XZHO2.amount, 180);

      const roaded = roleBoostUses({ haulerCarry: 10, haulerRoaded: true }, {});
      assert.closeTo(roaded.KH.worth, (75 - 20) / 30, 1e-9);

      const covered = roleBoostUses({ haulerCarry: 10, haulerMove: 10 }, { XKH2O: 90, XZHO2: 180 });
      assert.equal(covered.KH2O.amount, 120);
      assert.equal(covered.KH.amount, 150);
      assert.equal(covered.ZHO2.amount, 0);
      assert.equal(covered.ZO.amount, 0);
    });

    it("prices hunters (UH/UH2O/XUH2O) with part savings and optional keeper unlock gain", () => {
      const bare = roleBoostUses({ hunterAttack: 15 }, {});
      assert.closeTo(bare.UH.worth, (130 - 20) / 30, 1e-9);
      assert.closeTo(bare.UH2O.worth, (260 - 20) / 30, 1e-9);
      assert.closeTo(bare.XUH2O.worth, (390 - 20) / 30, 1e-9);
      assert.equal(bare.UH.amount, 900);

      const unlocked = roleBoostUses({ hunterAttack: 15, hunterGainEt: 5 }, { UH2O: 450 });
      assert.closeTo(unlocked.UH.worth, (130 + 500 - 20) / 30, 1e-9);
      assert.equal(unlocked.UH.amount, 450);
    });

    it("merges all five roles cleanly without clobbering keys", () => {
      const uses = roleBoostUses(
        {
          upgraderWork: 10,
          builderWork: 5,
          minerSources: 2,
          haulerCarry: 8,
          haulerMove: 8,
          hunterAttack: 15,
          hunterGainEt: 5
        },
        {}
      );
      for (const k of ["GH", "GH2O", "XGH2O", "LH", "LH2O", "XLH2O", "UO", "UHO2", "KH", "ZO", "UH"]) {
        assert.isDefined(uses[k], `expected ${k}`);
        assert.isAbove(uses[k].worth, 0);
        assert.isAbove(uses[k].amount, 0);
      }
      assert.isUndefined(uses.XUHO2);
    });

    it("adds spawn time saved worth across roles only when spawnTickWorth is positive", () => {
      const zero = roleBoostUses({ haulerCarry: 10, haulerMove: 10, spawnTickWorth: 0 }, {});
      assert.closeTo(zero.KH.worth, (100 - 20) / 30, 1e-9);
      assert.closeTo(zero.ZO.worth, (50 - 20) / 30, 1e-9);

      const full = roleBoostUses(
        { haulerCarry: 10, haulerMove: 10, minerSources: 2, hunterAttack: 15, spawnTickWorth: 20 },
        {}
      );
      assert.closeTo(full.KH.worth, (100 + 6 * 20 - 20) / 30, 1e-9);
      assert.closeTo(full.ZO.worth, (50 + 3 * 20 - 20) / 30, 1e-9);
      assert.closeTo(full.UO.worth, ((3 * (125 + 4.5 * 20)) / 2 - 20) / 30, 1e-9);
      assert.closeTo(full.UH.worth, (130 + 6 * 20 - 20) / 30, 1e-9);

      const roaded = roleBoostUses({ haulerCarry: 10, haulerRoaded: true, spawnTickWorth: 20 }, {});
      assert.closeTo(roaded.KH.worth, (75 + 4.5 * 20 - 20) / 30, 1e-9);
    });
  });

  describe("boostNetGainEt unified pricing helper", () => {
    it("computes (plainBillEt - boostedBillEt) + extraOutputEt - mineralCostEt - labEnergyEt", () => {
      const p = boostNetGainEt({
        boosts: [{ mineral: "GH", parts: 10 }],
        plainBillEt: 1.5,
        boostedBillEt: 1.5,
        extraOutputEt: 5,
        lifeTicks: 1500,
        mineralCosts: { GH: 5 }
      });
      assert.deepEqual(p.boosts, ["GH"]);
      assert.closeTo(p.billSavingsEt, 0, 1e-9);
      assert.closeTo(p.extraOutputEt, 5, 1e-9);
      assert.closeTo(p.mineralCostEt, (300 * 5) / 1500, 1e-9);
      assert.closeTo(p.labEnergyEt, 200 / 1500, 1e-9);
      assert.closeTo(p.netGainEt, 5 - 1 - 200 / 1500, 1e-9);
      assert.isTrue(p.worthwhile);
    });

    it("prices combined KH+ZO hauler boosts together and counts lab ticks", () => {
      const p = boostNetGainEt({
        boosts: [
          { mineral: "KH", parts: 5 },
          { mineral: "ZO", parts: 5 }
        ],
        plainBillEt: 2.0,
        boostedBillEt: 1.0,
        lifeTicks: 1500,
        mineralCosts: { KH: 2, ZO: 1 },
        labs: 3,
        stock: {}
      });
      assert.deepEqual(p.boosts, ["KH", "ZO"]);
      assert.closeTo(p.billSavingsEt, 1.0, 1e-9);
      assert.closeTo(p.mineralCostEt, (150 * 2 + 150 * 1) / 1500, 1e-9);
      assert.closeTo(p.labEnergyEt, (10 * 20) / 1500, 1e-9);
      assert.closeTo(p.netGainEt, 1.0 - 0.3 - 200 / 1500, 1e-9);
      assert.closeTo(p.labTicksNeeded, labTicks("KH", 150, {}, 3) + labTicks("ZO", 150, {}, 3), 1e-9);
      assert.isTrue(p.worthwhile);
    });

    it("derives mineral cost from market bids when mineralCosts is omitted", () => {
      const m = makeMarket();
      const p = boostNetGainEt({
        boosts: [{ mineral: "ZO", parts: 4 }],
        plainBillEt: 0.6,
        boostedBillEt: 0.3,
        lifeTicks: 1500,
        market: m
      });
      const expectedUnitCost = ((10.001 + 200.001) * (1 + MARKET_CUT)) / 100;
      assert.closeTo(p.mineralCostEt, (120 * expectedUnitCost) / 1500, 1e-6);
      assert.closeTo(p.netGainEt, 0.3 - p.mineralCostEt - 80 / 1500, 1e-6);
      assert.isTrue(p.worthwhile);

      const pricey = boostNetGainEt({
        boosts: [{ mineral: "ZO", parts: 4 }],
        plainBillEt: 0.6,
        boostedBillEt: 0.3,
        lifeTicks: 1500,
        market: makeMarket({ ...baseBook, O: [bid(600, 50000)] })
      });
      assert.isBelow(pricey.netGainEt, 0);
      assert.isFalse(pricey.worthwhile);
    });

    it("marks boost unpriceable when market lacks an ingredient and guards zero lifeTicks", () => {
      const emptyMarket = makeMarket({ energy: [bid(100)] });
      const missing = boostNetGainEt({
        boosts: [{ mineral: "GH", parts: 5 }],
        plainBillEt: 1,
        boostedBillEt: 1,
        extraOutputEt: 5,
        market: emptyMarket
      });
      assert.isFalse(missing.worthwhile);
      assert.equal(missing.mineralCostEt, Infinity);
      assert.equal(missing.netGainEt, -Infinity);

      const zeroLife = boostNetGainEt({
        boosts: [{ mineral: "GH", parts: 5 }],
        plainBillEt: 1,
        boostedBillEt: 1,
        extraOutputEt: 5,
        lifeTicks: 0
      });
      assert.isFalse(zeroLife.worthwhile);
      assert.equal(zeroLife.netGainEt, 0);
    });

    it("deducts held boost stock when computing combo labTicksNeeded", () => {
      const p = boostNetGainEt({
        boosts: [
          { mineral: "KH", parts: 5 },
          { mineral: "ZO", parts: 5 }
        ],
        plainBillEt: 2,
        boostedBillEt: 1,
        mineralCosts: { KH: 0, ZO: 0 },
        labs: 3,
        stock: { KH: 150, ZO: 50 }
      });
      assert.closeTo(p.labTicksNeeded, labTicks("ZO", 100, { KH: 150, ZO: 50 }, 3), 1e-9);
    });

    it("credits saved spawn time only when spawnTickWorth is positive", () => {
      const base = {
        boosts: [{ mineral: "KH", parts: 5 }],
        plainBillEt: 2,
        boostedBillEt: 1.5,
        plainSpawnPartsEt: 0.04,
        boostedSpawnPartsEt: 0.02,
        lifeTicks: 1500,
        mineralCosts: { KH: 6 }
      };
      const slack = boostNetGainEt({ ...base, spawnTickWorth: 0 });
      assert.isBelow(slack.netGainEt, 0);
      assert.isFalse(slack.worthwhile);

      const full = boostNetGainEt({ ...base, spawnTickWorth: 20 });
      assert.closeTo(full.netGainEt, slack.netGainEt + (0.04 - 0.02) * 3 * 20, 1e-9);
      assert.isTrue(full.worthwhile);
    });
  });

  describe("bestBoostPlan ranking and backwards compatibility", () => {
    it("returns empty plan with fewer than 3 labs", () => {
      for (const n of [0, 1, 2]) {
        const plan = bestBoostPlan(n, { upgraderWork: 10 }, {}, {}, makeMarket());
        assert.deepEqual(plan.ranked, []);
        assert.isNull(plan.best);
      }
    });

    it("prioritizes builder boosts while build work exists (LH wins when lab-bound), then GH at 3 labs", () => {
      const m = makeMarket();
      const headroom = bestBoostPlan(3, { upgraderWork: 10, builderWork: 10 }, {}, {}, m);
      assert.equal(headroom.best?.target, "LH2O");
      assert.isAbove(
        headroom.ranked.find(r => r.target === "LH")!.gainPerLabTick,
        headroom.ranked.find(r => r.target === "LH2O")!.gainPerLabTick
      );
      assert.isAbove(
        headroom.ranked.find(r => r.target === "LH")!.gainPerLabTick,
        headroom.ranked.find(r => r.target === "GH")!.gainPerLabTick
      );

      const bound = bestBoostPlan(3, { upgraderWork: 10, builderWork: 50 }, {}, {}, m);
      assert.equal(bound.best?.target, "LH");
      assert.isAbove(bound.best!.gainPerLabTick, bound.ranked.find(r => r.target === "GH")!.gainPerLabTick);
      assert.isAbove(bound.best!.gainEt, bound.ranked.find(r => r.target === "GH")!.gainEt);

      const upgrade10 = bestBoostPlan(3, { upgraderWork: 10 }, {}, {}, m);
      assert.equal(upgrade10.best?.target, "GH2O");
      assert.equal(upgrade10.best?.target, shopForBoost(3, upgraderUses(10, {}), {}, m)?.target);

      const upgrade20 = bestBoostPlan(3, { upgraderWork: 20 }, {}, {}, m);
      assert.equal(upgrade20.best?.target, "GH");
      assert.equal(upgrade20.best?.target, shopForBoost(3, upgraderUses(20, {}), {}, m)?.target);
    });

    it("picks UH over UH2O/XUH2O at 3 labs for keeper unlocking", () => {
      const plan = bestBoostPlan(3, { hunterAttack: 15, hunterGainEt: 5 }, {}, {}, makeMarket());
      assert.equal(plan.best?.target, "UH");
      assert.isAbove(plan.best!.gainPerLabTick, plan.ranked.find(r => r.target === "UH2O")!.gainPerLabTick);
    });

    it("allows 1-source UHO2 (60 units) and never picks saturated XUHO2 on 10 e/t source", () => {
      const plan = bestBoostPlan(3, { minerSources: 1 }, {}, {}, makeMarket());
      const targets = plan.ranked.map(r => r.target);
      assert.include(targets, "UHO2");
      assert.notInclude(targets, "XUHO2");
      const uho2 = plan.ranked.find(r => r.target === "UHO2")!;
      assert.equal(uho2.units, 60);
    });

    it("keeps BOOST_CYCLE and existing shopForBoost callers unchanged", () => {
      assert.equal(BOOST_CYCLE, 3000);
      const m = makeMarket();
      assert.equal(shopForBoost(3, upgraderUses(20, {}), {}, m)?.target, "GH");
      assert.equal(shopForBoost(6, upgraderUses(20, {}), {}, m)?.target, "GH2O");
    });
  });

  describe("labs.ts multi-role boost loading and switching", () => {
    const goal: LabGoal = { target: "OH", batch: 1000 };

    it("handles KH, ZO, UO, UHO2, UH, LH, GH, and LO boost requests cleanly", () => {
      const compounds: [ResourceConstant, number][] = [
        ["KH", 4],
        ["ZO", 4],
        ["UO", 2],
        ["UHO2", 1],
        ["UH", 15],
        ["LH", 5],
        ["GH", 10],
        ["LO", 3]
      ];
      for (const [mineral, parts] of compounds) {
        const world = makeWorld(
          [
            lab("l0", 10, 10, { mineral: "O", amount: 500 }),
            lab("l1", 11, 10, { mineral: "H", amount: 500 }),
            lab("l2", 12, 10, { mineral: "OH", amount: 100 }),
            lab("l3", 10, 12, { mineral: null, amount: 0, energy: 0 })
          ],
          { boostRequest: { mineral, parts } }
        );
        let ready = false;
        for (let tick = 0; tick < 10; tick++) {
          const plan = planLabs(world, goal, "OH");
          assert.equal(plan.boostLab, "l3");
          assert.isFalse(plan.reactions.some(r => r.lab === "l3" || r.from.includes("l3")));
          if (plan.boostReady) {
            ready = true;
            break;
          }
          for (const order of plan.orders) applyOrder(world, order);
        }
        assert.isTrue(ready, `expected ${mineral} boost to reach ready`);
        const boostLab = world.labs.find(l => l.id === "l3")!;
        assert.equal(boostLab.mineral, mineral);
        assert.equal(boostLab.amount, 30 * parts);
        assert.equal(boostLab.energy, 20 * parts);
      }
    });

    it("switches boost lab cleanly from KH to ZO without corrupting remaining reactions", () => {
      const world = makeWorld(
        [
          lab("l0", 10, 10, { mineral: "O", amount: 500 }),
          lab("l1", 11, 10, { mineral: "H", amount: 500 }),
          lab("l2", 12, 10, { mineral: "OH", amount: 100 }),
          lab("l3", 10, 12, { mineral: "KH", amount: 120, energy: 80 })
        ],
        { boostRequest: { mineral: "KH", parts: 4 } }
      );
      const first = planLabs(world, goal, "OH");
      assert.equal(first.boostLab, "l3");
      assert.isTrue(first.boostReady);

      world.boostRequest = { mineral: "ZO", parts: 4 };
      world.terminal.store.KH = 0;
      const roles = assignRoles(world, ["O", "H"], C.REACTION_TIME.OH);
      assert.equal(roles.boost?.id, "l3");
      assert.equal(roles.ring.length, 3);

      let ready = false;
      for (let tick = 0; tick < 10; tick++) {
        const plan = planLabs(world, goal, "OH");
        assert.equal(plan.boostLab, "l3");
        assert.isFalse(plan.reactions.some(r => r.lab === "l3" || r.from.includes("l3")));
        if (plan.boostReady) {
          ready = true;
          break;
        }
        for (const order of plan.orders) applyOrder(world, order);
      }
      assert.isTrue(ready);
      assert.equal(world.labs[3].mineral, "ZO");
      assert.equal(world.labs[3].amount, 120);
      assert.equal(world.labs[3].energy, 80);
      assert.equal((world.terminal.store.KH || 0) + (world.tenders[0].store.KH || 0), 120);
      const after = planLabs(world, goal, "OH");
      for (const order of after.orders) applyOrder(world, order);
      assert.equal(world.terminal.store.KH, 120);
    });

    it("switches cleanly from KH to ZO on a 3-lab cluster and with a small full tender", () => {
      const world = makeWorld(
        [
          lab("l0", 10, 10, { mineral: "O", amount: 500 }),
          lab("l1", 11, 10, { mineral: "H", amount: 500 }),
          lab("l2", 12, 10, { mineral: "KH", amount: 150, energy: 40 })
        ],
        {
          tenders: [tender({ capacity: 200, store: { O: 200 } })],
          boostRequest: { mineral: "ZO", parts: 4 }
        }
      );
      world.terminal.store.KH = 0;
      let ready = false;
      for (let tick = 0; tick < 16; tick++) {
        const plan = planLabs(world, null, null);
        assert.equal(plan.boostLab, "l2");
        if (plan.boostReady) {
          ready = true;
          break;
        }
        for (const order of plan.orders) applyOrder(world, order);
      }
      assert.isTrue(ready);
      assert.equal(world.labs[2].mineral, "ZO");
      assert.equal(world.labs[2].amount, 120);
      assert.equal(world.labs[2].energy, 80);
      assert.equal((world.terminal.store.KH || 0) + (world.tenders[0].store.KH || 0), 150);
    });

    it("isolates a ZO boost lab cleanly while the remaining labs continue making KH", () => {
      const world = makeWorld(
        [
          lab("l0", 10, 10, { mineral: "K", amount: 500 }),
          lab("l1", 11, 10, { mineral: "H", amount: 500 }),
          lab("l2", 12, 10, { mineral: "KH", amount: 100 }),
          lab("l3", 10, 12, { mineral: "KH", amount: 120, energy: 80 })
        ],
        { boostRequest: { mineral: "ZO", parts: 4 } }
      );
      world.terminal.store.KH = 0;
      let ready = false;
      for (let tick = 0; tick < 10; tick++) {
        const plan = planLabs(world, { target: "KH", batch: 1000 }, "KH");
        assert.equal(plan.boostLab, "l3");
        assert.equal(plan.make, "KH");
        assert.isFalse(plan.reactions.some(r => r.lab === "l3" || r.from.includes("l3")));
        if (plan.boostReady) {
          ready = true;
          break;
        }
        for (const order of plan.orders) applyOrder(world, order);
      }
      assert.isTrue(ready);
      assert.equal(world.labs[3].mineral, "ZO");
      assert.equal((world.terminal.store.KH || 0) + (world.tenders[0].store.KH || 0), 120);
    });
  });
});
