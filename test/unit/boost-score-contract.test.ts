import { assert } from "chai";
import {
  CREEP_LIFE,
  HARVEST_POWER,
  KEEPER_SOURCE_RATE,
  ROAD_UPKEEP_ET_PER_TILE,
  ROAD_WEAR_ET_PER_PART,
  SOURCE_RATE,
  bodyCost,
  buildRate,
  haulRate,
  partCount
} from "../../src/primitives";
import { BOOST_MULTS, BoostProfile, boostMult, boostedBuildRate } from "../../src/sizing";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp, scoreAt } from "../../src/ops/kinds";
import { scoreBuild } from "../../src/ops/defs/build";
import { scoreHaul } from "../../src/ops/defs/haul";
import { scoreMine } from "../../src/ops/defs/mine";
import { scoreRoadHaul } from "../../src/ops/defs/roadHaul";

describe("boost score contract", () => {
  describe("unboosted parity", () => {
    it("is identical when boost is omitted, empty, or irrelevant", () => {
      const mBody = { work: 5, carry: 0, move: 1 };
      const mBase = scoreMine(mBody, 1400, SOURCE_RATE);
      assert.deepEqual(scoreMine(mBody, 1400, SOURCE_RATE, undefined), mBase);
      assert.deepEqual(scoreMine(mBody, 1400, SOURCE_RATE, {}), mBase);
      assert.deepEqual(scoreMine(mBody, 1400, SOURCE_RATE, { minerals: [] }), mBase);
      assert.deepEqual(scoreMine(mBody, 1400, SOURCE_RATE, { mineral: "GH" }), mBase);
      assert.strictEqual(mBase.outputEt, 10);
      assert.strictEqual(
        mBase.note,
        `5W yields 10.0 e/t (body ${(bodyCost(mBody) / 1400).toFixed(2)} e/t @ ttl 1400)`
      );

      const hBody = { work: 0, carry: 10, move: 10 };
      const hBase = scoreHaul(hBody, 20, 1400, 100);
      assert.deepEqual(scoreHaul(hBody, 20, 1400, 100, undefined), hBase);
      assert.deepEqual(scoreHaul(hBody, 20, 1400, 100, {}), hBase);
      assert.deepEqual(scoreHaul(hBody, 20, 1400, 100, { minerals: [] }), hBase);
      assert.deepEqual(scoreHaul(hBody, 20, 1400, 100, { mineral: "UO" }), hBase);
      assert.strictEqual(hBase.outputEt, haulRate(10, 20));
      assert.strictEqual(
        hBase.note,
        `10C @ d=20 yields ${haulRate(10, 20).toFixed(1)} e/t (body ${(bodyCost(hBody) / 1400).toFixed(2)} e/t)`
      );

      const rBody = { work: 0, carry: 14, move: 7 };
      const rBase = scoreRoadHaul(rBody, 50, 1400, 100, true, 50, 10, 2);
      assert.deepEqual(scoreRoadHaul(rBody, 50, 1400, 100, true, 50, 10, 2, undefined), rBase);
      assert.deepEqual(scoreRoadHaul(rBody, 50, 1400, 100, true, 50, 10, 2, {}), rBase);
      assert.deepEqual(scoreRoadHaul(rBody, 50, 1400, 100, true, 50, 10, 2, { minerals: [] }), rBase);
      assert.deepEqual(scoreRoadHaul(rBody, 50, 1400, 100, true, 50, 10, 2, { mineral: "LH" }), rBase);
      assert.strictEqual(rBase.outputEt, haulRate(14, 50));

      const bBody = { work: 5, carry: 5, move: 5 };
      const bBase = scoreBuild(bBody, 4, 1400, 50);
      assert.deepEqual(scoreBuild(bBody, 4, 1400, 50, undefined), bBase);
      assert.deepEqual(scoreBuild(bBody, 4, 1400, 50, {}), bBase);
      assert.deepEqual(scoreBuild(bBody, 4, 1400, 50, { minerals: [] }), bBase);
      assert.deepEqual(scoreBuild(bBody, 4, 1400, 50, { mineral: "UO" }), bBase);
      const expectedBuild = buildRate(bBody, 4) * (1400 / CREEP_LIFE);
      assert.closeTo(bBase.outputEt, expectedBuild, 1e-12);
      assert.closeTo(bBase.consumes.energyEt, expectedBuild + bodyCost(bBody) / 1400, 1e-12);
      assert.strictEqual(bBase.note, `build 5W5C @ d=4 => ${expectedBuild.toFixed(1)} prog/t`);
    });
  });

  describe("scoreMine", () => {
    it("applies UO, UHO2, and XUHO2 harvest multipliers from BOOST_MULTS", () => {
      const oneW = { work: 1, carry: 0, move: 1 };
      const twoW = { work: 2, carry: 0, move: 1 };

      assert.closeTo(scoreMine(oneW, 1400, SOURCE_RATE, { mineral: "UO" }).outputEt, HARVEST_POWER * 3, 1e-12);
      assert.closeTo(scoreMine(twoW, 1400, SOURCE_RATE, { mineral: "UO" }).outputEt, SOURCE_RATE, 1e-12);
      assert.closeTo(scoreMine(twoW, 1400, KEEPER_SOURCE_RATE, { mineral: "UO" }).outputEt, 12, 1e-12);

      assert.closeTo(scoreMine(oneW, 1400, SOURCE_RATE, { mineral: "UHO2" }).outputEt, 10, 1e-12);
      assert.closeTo(scoreMine(oneW, 1400, SOURCE_RATE, { minerals: ["UHO2"] }).outputEt, 10, 1e-12);
      assert.closeTo(
        scoreMine(oneW, 1400, KEEPER_SOURCE_RATE, { mineral: "UHO2" }).outputEt,
        HARVEST_POWER * BOOST_MULTS.harvest.UHO2,
        1e-12
      );

      assert.closeTo(scoreMine(oneW, 1400, SOURCE_RATE, { mineral: "XUHO2" }).outputEt, SOURCE_RATE, 1e-12);
      assert.closeTo(
        scoreMine(oneW, 1400, KEEPER_SOURCE_RATE, { mineral: "XUHO2" }).outputEt,
        KEEPER_SOURCE_RATE,
        1e-12
      );
      assert.closeTo(
        scoreMine(oneW, 1400, 20, { mineral: "XUHO2" }).outputEt,
        HARVEST_POWER * BOOST_MULTS.harvest.XUHO2,
        1e-12
      );
    });

    it("rejects invalid ttl or zero WORK even when boosted", () => {
      assert.isFalse(scoreMine({ work: 1, carry: 0, move: 1 }, 0, SOURCE_RATE, { mineral: "UHO2" }).ok);
      assert.isFalse(scoreMine({ work: 0, carry: 0, move: 1 }, 1400, SOURCE_RATE, { mineral: "XUHO2" }).ok);
    });

    it("threads mine boost input through mineOp score", () => {
      const [, unboosted] = makeCrewedOp("mine", "W1N1", {
        spawnNodeId: "spawn1",
        sourceNodeId: "src1",
        sourceRate: SOURCE_RATE,
        body: { work: 1, carry: 0, move: 1 },
        count: 1,
        walk: 10
      }, { priority: 10, replaceLead: 0 });
      const [, boosted] = makeCrewedOp("mine", "W1N1", {
        spawnNodeId: "spawn1",
        sourceNodeId: "src1",
        sourceRate: SOURCE_RATE,
        body: { work: 1, carry: 0, move: 1 },
        count: 1,
        walk: 10,
        boost: { mineral: "UHO2" }
      }, { priority: 10, replaceLead: 0 });
      assert.strictEqual(unboosted.score.gives[0].rate, 2);
      assert.strictEqual(boosted.score.gives[0].rate, 10);
    });
  });

  describe("scoreHaul", () => {
    it("applies KH, KH2O, and XKH2O carry multipliers at full speed", () => {
      const body = { work: 0, carry: 8, move: 8 };
      for (const mineral of ["KH", "KH2O", "XKH2O"] as const) {
        const mult = BOOST_MULTS.carry[mineral];
        const sc = scoreHaul(body, 20, 1400, 1000, { mineral });
        assert.closeTo(sc.outputEt, haulRate(body.carry * mult, 20), 1e-12);
        assert.isTrue(sc.ok);
      }
      assert.closeTo(scoreHaul(body, 20, 1400, 15, { mineral: "XKH2O" }).outputEt, 15, 1e-12);
    });

    it("models ZO, ZHO2, and XZHO2 loaded and empty fatigue reduction off-road", () => {
      const twoToOne = { work: 0, carry: 4, move: 2 };
      const khOnly = scoreHaul(twoToOne, 10, 1400, 100, { mineral: "KH" });
      const khZo = scoreHaul(twoToOne, 10, 1400, 100, { minerals: ["KH", "ZO"] });
      assert.closeTo(khOnly.outputEt, (4 * 50 * 2) / (10 * (2 + 1)), 1e-12);
      assert.closeTo(khZo.outputEt, (4 * 50 * 2) / (10 * (1 + 1)), 1e-12);
      assert.isAbove(khZo.outputEt, khOnly.outputEt);

      const fourToOne = { work: 0, carry: 8, move: 2 };
      assert.closeTo(scoreHaul(fourToOne, 10, 1400, 100, { mineral: "ZO" }).outputEt, 400 / 30, 1e-12);
      assert.closeTo(scoreHaul(fourToOne, 10, 1400, 100, { mineral: "ZHO2" }).outputEt, 400 / 30, 1e-12);
      assert.closeTo(scoreHaul(fourToOne, 10, 1400, 100, { mineral: "XZHO2" }).outputEt, 400 / 20, 1e-12);

      const withWork = { work: 2, carry: 4, move: 2 };
      assert.closeTo(scoreHaul(withWork, 10, 1400, 100, { mineral: "ZO" }).outputEt, 200 / (10 * (2 + 1)), 1e-12);
      assert.closeTo(scoreHaul(withWork, 10, 1400, 100, { mineral: "ZHO2" }).outputEt, 200 / (10 * (1 + 1)), 1e-12);

      const noMove = scoreHaul({ work: 0, carry: 4, move: 0 }, 10, 1400, 100, { minerals: ["KH", "ZO"] });
      assert.isTrue(Number.isFinite(noMove.outputEt));
    });

    it("threads haul boost input through haulOp score", () => {
      const [, unboosted] = makeCrewedOp("haul", "W1N1", {
        spawnNodeId: "spawn1",
        supply: flow("energy", "src1", 100),
        toNodeId: "spawn1",
        dist: 20,
        body: { work: 0, carry: 8, move: 4 },
        count: 1,
        walk: 5
      }, { priority: 10, replaceLead: 0 });
      const [, boosted] = makeCrewedOp("haul", "W1N1", {
        spawnNodeId: "spawn1",
        supply: flow("energy", "src1", 100),
        toNodeId: "spawn1",
        dist: 20,
        body: { work: 0, carry: 8, move: 4 },
        count: 1,
        walk: 5,
        boost: { minerals: ["KH", "ZO"] }
      }, { priority: 10, replaceLead: 0 });
      assert.closeTo(unboosted.score.gives[0].rate, haulRate(8, 20), 1e-12);
      assert.closeTo(boosted.score.gives[0].rate, haulRate(16, 20), 1e-12);
    });
  });

  describe("scoreRoadHaul", () => {
    it("allows >2C:1M corridors with ZO/ZHO2/XZHO2 and multiplies carry with KH*", () => {
      const fourToOne = { work: 0, carry: 12, move: 3 };
      const fiveToOne = { work: 0, carry: 15, move: 3 };
      const sixToOne = { work: 0, carry: 18, move: 3 };
      const sevenToOne = { work: 0, carry: 21, move: 3 };
      const eightToOne = { work: 0, carry: 24, move: 3 };
      const nineToOne = { work: 0, carry: 27, move: 3 };

      assert.isFalse(scoreRoadHaul(fourToOne, 40, 1400, 1000, true, 40, 0, 1).ok);
      assert.isFalse(scoreRoadHaul(fourToOne, 40, 1400, 1000, true, 40, 0, 1, { mineral: "KH" }).ok);

      const khZo = scoreRoadHaul(fourToOne, 40, 1400, 1000, true, 40, 10, 2, { minerals: ["KH", "ZO"] });
      assert.isTrue(khZo.ok);
      assert.closeTo(khZo.outputEt, haulRate(12 * 2, 40), 1e-12);
      const weighted = 40 + 10 * 4;
      const expectedEnergyEt =
        bodyCost(fourToOne) / 1400 +
        partCount(fourToOne) * ROAD_WEAR_ET_PER_PART * (weighted / 40) +
        (weighted * ROAD_UPKEEP_ET_PER_TILE) / 2;
      assert.closeTo(khZo.consumes.energyEt, expectedEnergyEt, 1e-12);
      assert.isFalse(scoreRoadHaul(fiveToOne, 40, 1400, 1000, true, 40, 0, 1, { minerals: ["KH", "ZO"] }).ok);

      const kh2oZho2 = scoreRoadHaul(sixToOne, 40, 1400, 1000, true, 40, 0, 1, { minerals: ["KH2O", "ZHO2"] });
      assert.isTrue(kh2oZho2.ok);
      assert.closeTo(kh2oZho2.outputEt, haulRate(18 * 3, 40), 1e-12);
      assert.isFalse(scoreRoadHaul(sevenToOne, 40, 1400, 1000, true, 40, 0, 1, { minerals: ["KH2O", "ZHO2"] }).ok);

      const xkh2oXzho2 = scoreRoadHaul(eightToOne, 40, 1400, 1000, true, 40, 0, 1, { minerals: ["XKH2O", "XZHO2"] });
      assert.isTrue(xkh2oXzho2.ok);
      assert.closeTo(xkh2oXzho2.outputEt, haulRate(24 * 4, 40), 1e-12);
      assert.isFalse(scoreRoadHaul(nineToOne, 40, 1400, 1000, true, 40, 0, 1, { minerals: ["XKH2O", "XZHO2"] }).ok);
    });

    it("still requires roaded=true even when boosted", () => {
      assert.isFalse(
        scoreRoadHaul({ work: 0, carry: 12, move: 3 }, 40, 1400, 100, false, 40, 0, 1, { minerals: ["KH", "ZO"] }).ok
      );
    });

    it("threads roadHaul boost input through roadHaulOp score", () => {
      const [, boosted] = makeCrewedOp("roadHaul", "W1N1", {
        spawnNodeId: "spawn1",
        supply: flow("energy", "src1", 100),
        toNodeId: "spawn1",
        dist: 40,
        tiles: 40,
        swampTiles: 0,
        body: { work: 0, carry: 12, move: 3 },
        count: 1,
        walk: 5,
        boost: { minerals: ["KH", "ZO"] }
      }, { priority: 10, replaceLead: 0 });
      assert.closeTo(boosted.score.gives[0].rate, haulRate(24, 40), 1e-12);
    });
  });

  describe("scoreBuild", () => {
    it("applies LH, LH2O, and XLH2O build multipliers and optional carry/move boosts", () => {
      const body = { work: 5, carry: 5, move: 5 };
      const ttl = 1400;
      const dist = 4;
      for (const mineral of ["LH", "LH2O", "XLH2O"] as const) {
        const mult = boostMult("build", mineral);
        const profile: BoostProfile = { build: mineral };
        const expectedRate = boostedBuildRate(body, dist, profile) * (ttl / CREEP_LIFE);
        const sc = scoreBuild(body, dist, ttl, 100, { mineral });
        assert.isTrue(sc.ok);
        assert.closeTo(sc.outputEt, expectedRate, 1e-12);
        assert.closeTo(sc.consumes.energyEt, expectedRate / mult + bodyCost(body) / ttl, 1e-12);
        assert.closeTo(sc.value, expectedRate - bodyCost(body) / ttl, 1e-12);
      }

      const capped = scoreBuild(body, 0, ttl, 10, { mineral: "XLH2O" });
      assert.closeTo(capped.outputEt, 20, 1e-12);
      assert.closeTo(capped.consumes.energyEt, 10 + bodyCost(body) / ttl, 1e-12);

      const comboBody = { work: 5, carry: 5, move: 3 };
      const combo = scoreBuild(comboBody, 5, ttl, 100, { minerals: ["LH", "KH", "ZO"] });
      const comboExpected = boostedBuildRate(comboBody, 5, { build: "LH", carry: "KH", move: "ZO" }) * (ttl / CREEP_LIFE);
      assert.closeTo(combo.outputEt, comboExpected, 1e-12);
    });

    it("threads build boost input through buildOp score without clamping progress to energy rate", () => {
      const site = {
        id: "site1",
        room: "W1N1",
        structureType: "extension" as BuildableStructureConstant,
        x: 10,
        y: 10,
        forNodeId: "spawn1",
        cost: 3000,
        gainEt: 1,
        why: "test"
      } as Parameters<typeof makeCrewedOp<"build">>[2]["site"];

      const [, boosted] = makeCrewedOp("build", "W1N1", {
        spawnNodeId: "spawn1",
        supply: flow("energy", "spawn1", 10),
        dist: 0,
        site,
        body: { work: 5, carry: 5, move: 5 },
        count: 1,
        walk: 0,
        boost: { mineral: "XLH2O" }
      }, { priority: 10, replaceLead: 0 });
      assert.closeTo(boosted.score.gives[0].rate, 20, 1e-12);
      assert.closeTo(boosted.score.takes?.[0].rate ?? 0, 10, 1e-12);

      const twoBuilders = scoreAt(boosted, [
        { work: 5, carry: 5, move: 5 },
        { work: 5, carry: 5, move: 5 }
      ]);
      assert.closeTo(twoBuilders.gives[0].rate, 20, 1e-12);
      assert.closeTo(twoBuilders.takes?.[0].rate ?? 0, 10, 1e-12);
    });
  });
});
