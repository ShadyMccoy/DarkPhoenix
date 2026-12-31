import { assert } from "chai";
import {
  BODY_PART_LIMIT,
  CARRY_CAP,
  FIGHT_PART_COST,
  FighterShape,
  KEEPER_SOURCE_RATE,
  LINK_CAPACITY,
  SOURCE_RATE,
  bodyCost,
  buildRate,
  partCount
} from "../../src/primitives";
import {
  BOOST_MULTS,
  BoostProfile,
  boostMult,
  boostedBuildRate,
  builderBody,
  builderBodyFor,
  carryPartsFor,
  carryingMinerBody,
  haulFleetBillEt,
  haulerBody,
  haulerBodyFor,
  haulerFleetFor,
  hunterBody,
  mobileMinerBody,
  minerBody,
  postMinerBody,
  richMinerBody,
  roundMinerBody,
  upgraderBody
} from "../../src/sizing";

const fighterCost = (b: FighterShape): number =>
  bodyCost(b) + b.attack * FIGHT_PART_COST.attack + b.heal * FIGHT_PART_COST.heal;
const fighterParts = (b: FighterShape): number => b.move + b.attack + b.heal;

describe("boost-sizing", () => {
  it("exposes exact Screeps boost multipliers with 1x fallback", () => {
    assert.deepEqual(BOOST_MULTS.harvest, { UO: 3, UHO2: 5, XUHO2: 7 });
    assert.deepEqual(BOOST_MULTS.carry, { KH: 2, KH2O: 3, XKH2O: 4 });
    assert.deepEqual(BOOST_MULTS.move, { ZO: 2, ZHO2: 3, XZHO2: 4 });
    assert.deepEqual(BOOST_MULTS.upgrade, { GH: 1.5, GH2O: 1.8, XGH2O: 2 });
    assert.deepEqual(BOOST_MULTS.build, { LH: 1.5, LH2O: 1.8, XLH2O: 2 });
    assert.deepEqual(BOOST_MULTS.attack, { UH: 2, UH2O: 3, XUH2O: 4 });
    assert.deepEqual(BOOST_MULTS.heal, { LO: 2, LHO2: 3, XLHO2: 4 });

    assert.equal(boostMult("harvest"), 1);
    assert.equal(boostMult("harvest", undefined), 1);
    assert.equal(boostMult("harvest", "GH"), 1);
    assert.equal(boostMult("harvest", "UO"), 3);
    assert.equal(boostMult("harvest", "UHO2"), 5);
    assert.equal(boostMult("harvest", "XUHO2"), 7);
    assert.equal(boostMult("carry", "KH"), 2);
    assert.equal(boostMult("carry", "KH2O"), 3);
    assert.equal(boostMult("carry", "XKH2O"), 4);
    assert.equal(boostMult("move", "ZO"), 2);
    assert.equal(boostMult("move", "ZHO2"), 3);
    assert.equal(boostMult("move", "XZHO2"), 4);
    assert.equal(boostMult("upgrade", "GH"), 1.5);
    assert.equal(boostMult("upgrade", "GH2O"), 1.8);
    assert.equal(boostMult("upgrade", "XGH2O"), 2);
    assert.equal(boostMult("build", "LH"), 1.5);
    assert.equal(boostMult("build", "LH2O"), 1.8);
    assert.equal(boostMult("build", "XLH2O"), 2);
    assert.equal(boostMult("attack", "UH"), 2);
    assert.equal(boostMult("attack", "UH2O"), 3);
    assert.equal(boostMult("attack", "XUH2O"), 4);
    assert.equal(boostMult("heal", "LO"), 2);
    assert.equal(boostMult("heal", "LHO2"), 3);
    assert.equal(boostMult("heal", "XLHO2"), 4);
  });

  describe("miners (UO / UHO2 / XUHO2 + move)", () => {
    it("scales 10 e/t static miners cleanly across harvest boost tiers", () => {
      assert.deepEqual(minerBody(550, SOURCE_RATE, 0), { work: 5, carry: 0, move: 1 });
      assert.deepEqual(minerBody(550, SOURCE_RATE, 0, { harvest: "UO" }), { work: 2, carry: 0, move: 1 });
      assert.deepEqual(minerBody(550, SOURCE_RATE, 0, { harvest: "UHO2" }), { work: 1, carry: 0, move: 1 });
      assert.deepEqual(minerBody(550, SOURCE_RATE, 0, { harvest: "XUHO2" }), { work: 1, carry: 0, move: 1 });
      assert.deepEqual(minerBody(200, SOURCE_RATE, 0, { harvest: "UO" }), { work: 1, carry: 0, move: 1 });
      assert.isNull(minerBody(149, SOURCE_RATE, 0, { harvest: "UHO2" }));
    });

    it("scales 13.33 e/t centre sources (4000/300) to 3W UO, 2W UHO2, 1W XUHO2", () => {
      assert.deepEqual(minerBody(2300, KEEPER_SOURCE_RATE, 0, { harvest: "UO" }), { work: 3, carry: 0, move: 1 });
      assert.deepEqual(minerBody(2300, KEEPER_SOURCE_RATE, 0, { harvest: "UHO2" }), { work: 2, carry: 0, move: 1 });
      assert.deepEqual(minerBody(2300, KEEPER_SOURCE_RATE, 0, { harvest: "XUHO2" }), { work: 1, carry: 0, move: 1 });
    });

    it("uses move boosts to trim MOVE on long miner walks", () => {
      assert.deepEqual(minerBody(800, SOURCE_RATE, 450, { harvest: "UO" }), { work: 2, carry: 0, move: 2 });
      assert.deepEqual(minerBody(800, SOURCE_RATE, 450, { harvest: "UO", move: "ZO" }), { work: 2, carry: 0, move: 1 });
      assert.deepEqual(minerBody(800, SOURCE_RATE, 277, { move: "ZO" }), { work: 5, carry: 0, move: 3 });
      assert.deepEqual(minerBody(800, SOURCE_RATE, 277, { move: "ZHO2" }), { work: 5, carry: 0, move: 2 });
      assert.deepEqual(minerBody(800, SOURCE_RATE, 277, { move: "XZHO2" }), { work: 5, carry: 0, move: 2 });
    });

    it("scales mobile, carrying, round, rich, and post miners with boosts", () => {
      assert.deepEqual(mobileMinerBody(750, SOURCE_RATE, { harvest: "UO" }), { work: 2, carry: 0, move: 2 });
      assert.deepEqual(mobileMinerBody(750, SOURCE_RATE, { harvest: "UHO2" }), { work: 1, carry: 0, move: 1 });
      assert.deepEqual(mobileMinerBody(750, SOURCE_RATE, { harvest: "UO", move: "ZO" }), { work: 2, carry: 0, move: 1 });
      assert.deepEqual(mobileMinerBody(550, SOURCE_RATE, { move: "ZO" }), { work: 4, carry: 0, move: 2 });
      assert.deepEqual(mobileMinerBody(650, SOURCE_RATE, { move: "ZO" }), { work: 5, carry: 0, move: 3 });
      assert.isNull(mobileMinerBody(149, SOURCE_RATE, { harvest: "UO", move: "ZO" }));

      assert.deepEqual(carryingMinerBody(650, SOURCE_RATE, 1, 0, { harvest: "UO" }), { work: 2, carry: 1, move: 1 });
      assert.deepEqual(carryingMinerBody(650, SOURCE_RATE, 1, 0, { harvest: "UHO2" }), { work: 1, carry: 1, move: 1 });
      assert.deepEqual(carryingMinerBody(650, SOURCE_RATE, 4, 0, { harvest: "UO", carry: "KH" }), {
        work: 2,
        carry: 2,
        move: 1
      });
      assert.deepEqual(carryingMinerBody(650, SOURCE_RATE, 0, 0, { harvest: "UO", carry: "KH" }), {
        work: 2,
        carry: 0,
        move: 1
      });

      assert.deepEqual(roundMinerBody(2300, 3000, 100, false, { harvest: "UO" }), { work: 3, carry: 0, move: 3 });
      assert.deepEqual(roundMinerBody(2300, 3000, 100, false, { harvest: "UO", move: "ZO" }), {
        work: 3,
        carry: 0,
        move: 2
      });
      assert.deepEqual(roundMinerBody(2300, 3000, 100, true, { harvest: "UO", move: "ZO" }), {
        work: 3,
        carry: 0,
        move: 1
      });

      assert.deepEqual(richMinerBody(5600, 0.6, "keepers", { harvest: "UO" }), { work: 4, carry: 0, move: 2 });
      assert.deepEqual(richMinerBody(5600, 0.6, "keepers", { harvest: "UHO2" }), { work: 3, carry: 0, move: 2 });
      assert.deepEqual(richMinerBody(5600, 0.1, "keepers", { harvest: "UHO2" }), { work: 2, carry: 0, move: 1 });
      assert.deepEqual(richMinerBody(5600, 0.6, "keepers", { harvest: "XUHO2" }), { work: 2, carry: 0, move: 1 });
      assert.deepEqual(richMinerBody(5600, 0.6, "keepers", { harvest: "UO", move: "ZO" }), {
        work: 4,
        carry: 0,
        move: 1
      });

      assert.deepEqual(postMinerBody(2000, SOURCE_RATE, { harvest: "UO" }), { work: 2, carry: 1, move: 0 });
      assert.deepEqual(postMinerBody(2000, SOURCE_RATE, { harvest: "UHO2" }), { work: 1, carry: 1, move: 0 });
      assert.deepEqual(postMinerBody(2000, KEEPER_SOURCE_RATE, { harvest: "XUHO2" }), { work: 1, carry: 1, move: 0 });
    });
  });

  describe("haulers (KH / KH2O / XKH2O + ZO / ZHO2 / XZHO2)", () => {
    it("scales carryPartsFor across carry boost tiers", () => {
      assert.equal(carryPartsFor(10, 10), 4);
      assert.equal(carryPartsFor(10, 10, { carry: "KH" }), 2);
      assert.equal(carryPartsFor(10, 10, { carry: "KH2O" }), 2);
      assert.equal(carryPartsFor(10, 10, { carry: "XKH2O" }), 1);
      assert.equal(carryPartsFor(14, 140), 79);
      assert.equal(carryPartsFor(14, 140, { carry: "KH" }), 40);
      assert.equal(carryPartsFor(14, 140, { carry: "KH2O" }), 27);
      assert.equal(carryPartsFor(14, 140, { carry: "XKH2O" }), 20);
    });

    it("respects BODY_PART_LIMIT = 50 and roaded/move multipliers on haulerBody and haulerBodyFor", () => {
      assert.deepEqual(haulerBody(99999, { carry: "KH" }), { work: 0, carry: 25, move: 25 });
      assert.deepEqual(haulerBody(99999, { carry: "KH", move: "ZO" }), { work: 0, carry: 33, move: 17 });
      assert.deepEqual(haulerBody(99999, { move: "ZHO2" }), { work: 0, carry: 37, move: 13 });
      assert.deepEqual(haulerBody(99999, { move: "XZHO2" }), { work: 0, carry: 40, move: 10 });
      assert.deepEqual(haulerBody(200, { move: "ZO" }), { work: 0, carry: 2, move: 1 });
      assert.isNull(haulerBody(99, { carry: "KH", move: "ZO" }));

      assert.deepEqual(haulerBodyFor(200, 40, 99999, false, false, { move: "ZO" }), { work: 0, carry: 33, move: 17 });
      assert.deepEqual(haulerBodyFor(200, 40, 99999, false, false, { move: "ZHO2" }), { work: 0, carry: 37, move: 13 });
      assert.deepEqual(haulerBodyFor(200, 40, 99999, false, false, { move: "XZHO2" }), { work: 0, carry: 40, move: 10 });
      assert.deepEqual(haulerBodyFor(200, 40, 99999, true, false, { move: "ZO" }), { work: 0, carry: 40, move: 10 });
      assert.deepEqual(haulerBodyFor(200, 40, 99999, true, false, { move: "ZHO2" }), { work: 0, carry: 42, move: 7 });
      assert.deepEqual(haulerBodyFor(200, 40, 99999, true, false, { move: "XZHO2" }), { work: 0, carry: 44, move: 6 });

      assert.deepEqual(haulerBodyFor(10, 20, 200, false, false, { carry: "KH", move: "ZO" }), {
        work: 0,
        carry: 2,
        move: 1
      });
      assert.deepEqual(haulerBodyFor(10, 20, 300, true, false, { carry: "KH" }), { work: 0, carry: 4, move: 2 });
      assert.isNull(haulerBodyFor(0, 20, 5600, false, false, { carry: "KH", move: "ZO" }));
      assert.isNull(haulerBodyFor(10, 20, 99, false, false, { carry: "KH", move: "ZO" }));
    });

    it("scales link-fed volley caps to hold one 800e volley with boosted CARRY", () => {
      const kh = haulerBodyFor(100, 30, 99999, false, true, { carry: "KH" })!;
      const kh2o = haulerBodyFor(100, 30, 99999, false, true, { carry: "KH2O" })!;
      const xkh2o = haulerBodyFor(100, 30, 99999, false, true, { carry: "XKH2O" })!;
      assert.deepEqual(kh, { work: 0, carry: 8, move: 8 });
      assert.deepEqual(kh2o, { work: 0, carry: 6, move: 6 });
      assert.deepEqual(xkh2o, { work: 0, carry: 4, move: 4 });
      assert.isAtLeast(kh.carry * CARRY_CAP * 2, LINK_CAPACITY);
      assert.isAtLeast(kh2o.carry * CARRY_CAP * 3, LINK_CAPACITY);
      assert.isAtLeast(xkh2o.carry * CARRY_CAP * 4, LINK_CAPACITY);
      assert.deepEqual(haulerBodyFor(100, 30, 99999, true, true, { carry: "KH", move: "ZO" }), {
        work: 0,
        carry: 8,
        move: 2
      });
    });

    it("slashes creep count, parts, and bill on a long/centre haul with combined KH + ZO", () => {
      const plain = haulerFleetFor(14, 140, 5600)!;
      const khOnly = haulerFleetFor(14, 140, 5600, false, false, 140, true, { carry: "KH" })!;
      const khZo = haulerFleetFor(14, 140, 5600, false, false, 140, true, { carry: "KH", move: "ZO" })!;
      const t2 = haulerFleetFor(14, 140, 5600, false, false, 140, true, { carry: "KH2O", move: "ZHO2" })!;
      const t3 = haulerFleetFor(14, 140, 5600, false, false, 140, true, { carry: "XKH2O", move: "XZHO2" })!;

      assert.deepEqual(plain, { body: { work: 0, carry: 20, move: 20 }, count: 4 });
      assert.deepEqual(khOnly, { body: { work: 0, carry: 20, move: 20 }, count: 2 });
      assert.deepEqual(khZo, { body: { work: 0, carry: 20, move: 10 }, count: 2 });
      assert.deepEqual(t2, { body: { work: 0, carry: 27, move: 9 }, count: 1 });
      assert.deepEqual(t3, { body: { work: 0, carry: 20, move: 5 }, count: 1 });

      const parts = (f: { body: { work: number; carry: number; move: number }; count: number }) =>
        partCount(f.body) * f.count;
      assert.isBelow(khZo.count, plain.count);
      assert.isBelow(parts(khZo), parts(khOnly));
      assert.isBelow(parts(khOnly), parts(plain));
      assert.isBelow(
        haulFleetBillEt(14, 140, false, 140, { carry: "KH", move: "ZO" }),
        haulFleetBillEt(14, 140, false, 140, { carry: "KH" })
      );
      assert.isBelow(
        haulFleetBillEt(14, 140, false, 140, { carry: "KH" }),
        haulFleetBillEt(14, 140, false, 140)
      );
    });
  });

  describe("upgraders (GH / GH2O / XGH2O + move)", () => {
    it("prefers even WORK for GH to avoid floor rounding waste, keeping 1W floor alive", () => {
      assert.deepEqual(upgraderBody(2300, 15, undefined, { upgrade: "GH" }), { work: 14, carry: 1, move: 1 });
      assert.deepEqual(upgraderBody(5600, 15, undefined, { upgrade: "GH" }), { work: 14, carry: 2, move: 1 });
      assert.deepEqual(upgraderBody(1550, 15, undefined, { upgrade: "GH" }), { work: 14, carry: 1, move: 1 });
      assert.deepEqual(upgraderBody(1600, 15, undefined, { upgrade: "GH" }), { work: 14, carry: 1, move: 1 });
      assert.deepEqual(upgraderBody(400, 15, undefined, { upgrade: "GH" }), { work: 2, carry: 1, move: 1 });
      assert.deepEqual(upgraderBody(200, 15, undefined, { upgrade: "GH" }), { work: 1, carry: 1, move: 1 });
      assert.isNull(upgraderBody(199, 15, undefined, { upgrade: "GH" }));
    });

    it("keeps 15W for GH2O and XGH2O (no half-point waste at 15W) and honors ZO move / KH carry", () => {
      assert.deepEqual(upgraderBody(2300, 15, undefined, { upgrade: "GH2O" }), { work: 15, carry: 1, move: 1 });
      assert.deepEqual(upgraderBody(2300, 15, undefined, { upgrade: "XGH2O" }), { work: 15, carry: 1, move: 1 });
      assert.deepEqual(upgraderBody(5600, 15, undefined, { upgrade: "GH2O" }), { work: 15, carry: 2, move: 1 });
      assert.deepEqual(upgraderBody(5600, 15, undefined, { upgrade: "XGH2O" }), { work: 15, carry: 2, move: 1 });
      assert.deepEqual(upgraderBody(5600, 15, undefined, { upgrade: "GH", carry: "KH" }), {
        work: 14,
        carry: 1,
        move: 1
      });
      const slow = upgraderBody(5600, 15, 30, { upgrade: "GH" })!;
      const fast = upgraderBody(5600, 15, 30, { upgrade: "GH", move: "ZO" })!;
      assert.equal(slow.work, 14);
      assert.equal(fast.work, 14);
      assert.isAtMost(fast.move, slow.move);
    });
  });

  describe("hunters (UH / UH2O / XUH2O + move + heal)", () => {
    it("enables RCL6 UH and RCL5 UH2O keeper hunters matching docs/BOOSTS.md physics", () => {
      assert.isNull(hunterBody(2300, 3, 144));
      assert.isNull(hunterBody(1800, 3, 144, { attack: "UH" }));

      const rcl6Uh = hunterBody(2300, 3, 144, { attack: "UH" })!;
      assert.deepEqual(rcl6Uh, { work: 0, carry: 0, move: 17, attack: 15, heal: 1 });
      assert.equal(fighterCost(rcl6Uh), 2300);

      const minUh = hunterBody(2090, 1, 60, { attack: "UH" })!;
      assert.deepEqual(minUh, { work: 0, carry: 0, move: 16, attack: 13, heal: 1 });
      assert.equal(fighterCost(minUh), 2090);
      assert.isNull(hunterBody(2089, 1, 60, { attack: "UH" }));

      const rcl5Uh2o = hunterBody(1780, 1, 60, { attack: "UH2O" })!;
      assert.deepEqual(rcl5Uh2o, { work: 0, carry: 0, move: 13, attack: 11, heal: 1 });
      assert.equal(fighterCost(rcl5Uh2o), 1780);
      assert.isNull(hunterBody(1779, 1, 60, { attack: "UH2O" }));

      const minXuh2o = hunterBody(1600, 1, 60, { attack: "XUH2O" })!;
      assert.deepEqual(minXuh2o, { work: 0, carry: 0, move: 11, attack: 10, heal: 1 });
      assert.equal(fighterCost(minXuh2o), 1600);
      assert.isNull(hunterBody(1599, 1, 60, { attack: "XUH2O" }));
    });

    it("supports optional ZO move and LO heal boosts without polluting memo cache", () => {
      const uhZo = hunterBody(2030, 1, 60, { attack: "UH", move: "ZO" })!;
      assert.deepEqual(uhZo, { work: 0, carry: 0, move: 10, attack: 16, heal: 1 });
      assert.equal(fighterCost(uhZo), 2030);
      assert.isNull(hunterBody(2029, 1, 60, { attack: "UH", move: "ZO" }));

      const plainRcl6 = hunterBody(2300, 3, 144);
      const uhRcl6 = hunterBody(2300, 3, 144, { attack: "UH" });
      const uhLoRcl6 = hunterBody(2300, 3, 144, { attack: "UH", heal: "LO" });
      assert.isNull(plainRcl6);
      assert.isNotNull(uhRcl6);
      assert.isNotNull(uhLoRcl6);
      assert.isAtMost(fighterParts(uhLoRcl6!), BODY_PART_LIMIT);
      assert.isAtMost(fighterCost(uhLoRcl6!), 2300);

      const rcl7Plain = hunterBody(5600, 3, 144)!;
      const rcl7Uh = hunterBody(5600, 3, 144, { attack: "UH" })!;
      const rcl7Uh2o = hunterBody(5600, 3, 144, { attack: "UH2O" })!;
      const rcl7Xuh2o = hunterBody(5600, 3, 144, { attack: "XUH2O" })!;
      assert.isBelow(fighterCost(rcl7Uh), fighterCost(rcl7Plain));
      assert.isBelow(fighterCost(rcl7Uh2o), fighterCost(rcl7Uh));
      assert.isBelow(fighterCost(rcl7Xuh2o), fighterCost(rcl7Uh2o));
    });
  });

  describe("builders (LH / LH2O / XLH2O + carry + move)", () => {
    it("scales fed builderBody WORK cap down across build boost tiers", () => {
      assert.deepEqual(builderBody(99999), { work: 10, carry: 1, move: 1 });
      assert.deepEqual(builderBody(99999, { build: "LH" }), { work: 7, carry: 1, move: 1 });
      assert.deepEqual(builderBody(99999, { build: "LH2O" }), { work: 6, carry: 1, move: 1 });
      assert.deepEqual(builderBody(99999, { build: "XLH2O" }), { work: 5, carry: 1, move: 1 });
      assert.deepEqual(builderBody(200, { build: "XLH2O" }), { work: 1, carry: 1, move: 1 });
      assert.isNull(builderBody(199, { build: "XLH2O" }));
    });

    it("scales boostedBuildRate and builderBodyFor with build, carry, and move boosts", () => {
      const b = { work: 5, carry: 5, move: 5 };
      const plain = buildRate(b, 5);
      assert.equal(boostedBuildRate(b, 5), plain);
      assert.approximately(boostedBuildRate(b, 5, { build: "LH" }), plain * 1.5, 1e-9);
      assert.approximately(boostedBuildRate(b, 5, { build: "LH2O" }), plain * 1.8, 1e-9);
      assert.approximately(boostedBuildRate(b, 5, { build: "XLH2O" }), plain * 2, 1e-9);
      assert.isAbove(boostedBuildRate(b, 5, { carry: "KH" }), plain);
      assert.isAbove(boostedBuildRate({ work: 5, carry: 5, move: 3 }, 5, { move: "ZO" }), boostedBuildRate({ work: 5, carry: 5, move: 3 }, 5));

      const sitePlain = builderBodyFor(5600, 3, 60)!;
      const siteLh = builderBodyFor(5600, 3, 60, 3, { build: "LH" })!;
      const siteKhZo = builderBodyFor(2300, 10, 20, 10, { build: "LH", carry: "KH", move: "ZO" })!;
      assert.isAtMost(bodyCost(siteLh), 5600);
      assert.isAtMost(partCount(siteLh), BODY_PART_LIMIT);
      assert.isAbove(boostedBuildRate(siteLh, 3, { build: "LH" }), buildRate(sitePlain, 3));
      assert.isAtMost(bodyCost(siteKhZo), 2300);
      assert.isAtMost(partCount(siteKhZo), BODY_PART_LIMIT);
    });
  });

  describe("invariants and zero-change unboosted parity", () => {
    it("matches unboosted outputs byte-identically when boost is omitted or empty", () => {
      const empty: BoostProfile = {};
      assert.deepEqual(minerBody(550, SOURCE_RATE, 0, empty), minerBody(550, SOURCE_RATE, 0));
      assert.deepEqual(minerBody(800, SOURCE_RATE, 277, empty), minerBody(800, SOURCE_RATE, 277));
      assert.deepEqual(mobileMinerBody(550, SOURCE_RATE, empty), mobileMinerBody(550, SOURCE_RATE));
      assert.deepEqual(roundMinerBody(2300, 3000, 100, true, empty), roundMinerBody(2300, 3000, 100, true));
      assert.deepEqual(carryingMinerBody(650, SOURCE_RATE, 1, 20, empty), carryingMinerBody(650, SOURCE_RATE, 1, 20));
      assert.deepEqual(richMinerBody(5600, 0.6, "keepers", empty), richMinerBody(5600, 0.6, "keepers"));
      assert.deepEqual(postMinerBody(2000, SOURCE_RATE, empty), postMinerBody(2000, SOURCE_RATE));
      assert.deepEqual(hunterBody(5600, 3, 144, empty), hunterBody(5600, 3, 144));
      assert.deepEqual(haulerBody(550, empty), haulerBody(550));
      assert.deepEqual(haulerBodyFor(10, 20, 1300, true, false, empty), haulerBodyFor(10, 20, 1300, true, false));
      assert.deepEqual(haulerBodyFor(100, 30, 99999, true, true, empty), haulerBodyFor(100, 30, 99999, true, true));
      assert.deepEqual(
        haulerFleetFor(14, 140, 5600, true, false, 140, true, empty),
        haulerFleetFor(14, 140, 5600, true, false, 140, true)
      );
      assert.equal(haulFleetBillEt(14, 140, true, 140, empty), haulFleetBillEt(14, 140, true, 140));
      assert.equal(carryPartsFor(14, 140, empty), carryPartsFor(14, 140));
      assert.deepEqual(upgraderBody(5600, 15, 20, empty), upgraderBody(5600, 15, 20));
      assert.deepEqual(builderBody(5600, empty), builderBody(5600));
      assert.deepEqual(builderBodyFor(5600, 5, 20, 5, empty), builderBodyFor(5600, 5, 20, 5));
    });

    it("never exceeds budget or BODY_PART_LIMIT across budgets and boost profiles", () => {
      const profiles: BoostProfile[] = [
        { harvest: "UO", move: "ZO" },
        { harvest: "UHO2" },
        { harvest: "XUHO2", move: "XZHO2" },
        { carry: "KH" },
        { carry: "KH", move: "ZO" },
        { carry: "XKH2O", move: "XZHO2" },
        { upgrade: "GH", move: "ZO" },
        { upgrade: "GH2O" },
        { upgrade: "XGH2O" },
        { build: "LH", carry: "KH", move: "ZO" },
        { build: "XLH2O", carry: "XKH2O", move: "XZHO2" }
      ];
      for (const budget of [100, 200, 550, 1300, 2300, 5600, 12900]) {
        for (const boost of profiles) {
          const bodies = [
            minerBody(budget, KEEPER_SOURCE_RATE, 100, boost),
            mobileMinerBody(budget, KEEPER_SOURCE_RATE, boost),
            carryingMinerBody(budget, SOURCE_RATE, 2, 50, boost),
            roundMinerBody(budget, 4000, 100, true, boost),
            richMinerBody(budget, 0.6, "keepers", boost),
            postMinerBody(budget, KEEPER_SOURCE_RATE, boost),
            haulerBody(budget, boost),
            haulerBodyFor(14, 140, budget, false, false, boost),
            haulerBodyFor(14, 140, budget, true, false, boost),
            haulerBodyFor(100, 30, budget, true, true, boost),
            upgraderBody(budget, 15, 25, boost),
            builderBody(budget, boost),
            builderBodyFor(budget, 10, 30, 10, boost)
          ];
          for (const body of bodies) {
            if (!body) continue;
            assert.isAtMost(bodyCost(body), budget, `budget=${budget} boost=${JSON.stringify(boost)}`);
            assert.isAtMost(partCount(body), BODY_PART_LIMIT, `budget=${budget} boost=${JSON.stringify(boost)}`);
          }
        }
      }
    });
  });
});
