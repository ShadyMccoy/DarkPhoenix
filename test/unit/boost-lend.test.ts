import { assert } from "chai";
import { CREEP_LIFE, bodyCost, partCount, walkPace } from "../../src/primitives";
import { builderBodyFor, upgraderBody } from "../../src/sizing";
import {
  BUILD_BOOSTS,
  DEFAULT_MAX_LEND_DIST,
  DEFAULT_MIN_DONOR_ENERGY_CAP,
  DEFAULT_MIN_MAJOR_SITE_PROGRESS,
  DEFAULT_MIN_RECIPIENT_FLOW_ET,
  UPGRADE_BOOSTS,
  planBoostLends,
  planBuildLends,
  type LendRoomState
} from "../../src/ops/boostLend";

Object.assign(global, require("@screeps/common/lib/constants"));

function donorRoom(overrides: Partial<LendRoomState> = {}): LendRoomState {
  return {
    room: "W0N0",
    rcl: 6,
    owned: true,
    hasLabs: true,
    labCount: 3,
    hasTerminal: true,
    energyCapacity: 2300,
    spawnSparePartsEt: 0.1,
    stock: { GH: 5000 },
    ownReserve: {},
    ...overrides
  };
}

function recipientRoom(overrides: Partial<LendRoomState> = {}): LendRoomState {
  return {
    room: "W1N0",
    rcl: 5,
    owned: true,
    hasLabs: false,
    energyCapacity: 1800,
    upgradeFlowEt: 15,
    existingLentWork: 0,
    ...overrides
  };
}

describe("BOOST-LEND slice 1: planBoostLends", () => {
  it("exports expected constants and upgrade boost priority order", () => {
    assert.deepEqual(UPGRADE_BOOSTS, ["XGH2O", "GH2O", "GH"]);
    assert.strictEqual(DEFAULT_MAX_LEND_DIST, 2);
    assert.strictEqual(DEFAULT_MIN_DONOR_ENERGY_CAP, 2300);
    assert.strictEqual(DEFAULT_MIN_RECIPIENT_FLOW_ET, 5);
  });

  describe("basic lending and sizing", () => {
    it("lends GH upgrader 1 room away with even WORK and cross-room MOVE", () => {
      const donor = donorRoom({ stock: { GH: 2000 } });
      const recipient = recipientRoom({ room: "W1N0", rcl: 4, energyCapacity: 1300, upgradeFlowEt: 15 });
      const orders = planBoostLends([donor, recipient], { mineralCosts: { GH: 6 } });

      assert.lengthOf(orders, 1);
      const order = orders[0];
      const expectedBody = upgraderBody(2300, 15, 50, { upgrade: "GH" })!;
      assert.strictEqual(order.donorRoom, "W0N0");
      assert.strictEqual(order.recipientRoom, "W1N0");
      assert.strictEqual(order.compound, "GH");
      assert.deepEqual(order.body, expectedBody);
      assert.strictEqual(order.body.work % 2, 0);
      assert.isAbove(order.body.move, 1);
      assert.strictEqual(order.count, 1);
      assert.strictEqual(order.range, 1);
      assert.strictEqual(order.walk, 50);

      const activeLife = CREEP_LIFE - 50 * walkPace(expectedBody);
      assert.strictEqual(order.activeLife, activeLife);
      assert.strictEqual(order.mineralCost, expectedBody.work * LAB_BOOST_MINERAL);
      assert.strictEqual(order.energyCost, expectedBody.work * LAB_BOOST_ENERGY);
      assert.closeTo(order.spawnPartsEt, partCount(expectedBody) / CREEP_LIFE, 1e-12);
      assert.isAbove(order.netGainEt, 0);
      assert.isAbove(order.extraOutputEt, 0);
      assert.closeTo(
        order.netGainEt,
        order.billSavingsEt + order.extraOutputEt - order.mineralCostEt - order.labEnergyEt,
        1e-9
      );
      assert.isBelow(order.billSavingsEt, 0);
    });

    it("lends 2 rooms away and prefers closer range on netGainEt", () => {
      const donor = donorRoom({ stock: { GH2O: 5000 } });
      const near = recipientRoom({ room: "W1N0", rcl: 5, upgradeFlowEt: 15 });
      const far = recipientRoom({ room: "W2N0", rcl: 5, upgradeFlowEt: 15 });

      const nearOrders = planBoostLends([donor, near], { mineralCosts: { GH2O: 11 } });
      const farOrders = planBoostLends([donor, far], { mineralCosts: { GH2O: 11 } });

      assert.lengthOf(nearOrders, 1);
      assert.lengthOf(farOrders, 1);
      assert.strictEqual(nearOrders[0].range, 1);
      assert.strictEqual(farOrders[0].range, 2);
      assert.strictEqual(farOrders[0].walk, 100);
      assert.isBelow(farOrders[0].activeLife, nearOrders[0].activeLife);
      assert.isBelow(farOrders[0].netGainEt, nearOrders[0].netGainEt);
      assert.isAbove(farOrders[0].netGainEt, 0);
    });

    it("uses upgraderBody sizing for XGH2O without trimming odd WORK", () => {
      const donor = donorRoom({ stock: { XGH2O: 5000 } });
      const recipient = recipientRoom({ room: "W1N0", rcl: 5, upgradeFlowEt: 15 });
      const orders = planBoostLends([donor, recipient], { mineralCosts: { XGH2O: 15 } });

      assert.lengthOf(orders, 1);
      const expectedBody = upgraderBody(2300, 15, 50, { upgrade: "XGH2O" })!;
      assert.strictEqual(expectedBody.work, 15);
      assert.deepEqual(orders[0].body, expectedBody);
      assert.strictEqual(orders[0].compound, "XGH2O");
    });

    it("scales plain baseline cost to match lent WORK even when recipient capacity is smaller", () => {
      const donor = donorRoom({ stock: { XGH2O: 5000 } });
      const recipient = recipientRoom({ room: "W1N0", rcl: 3, energyCapacity: 800, upgradeFlowEt: 15 });
      const orders = planBoostLends([donor, recipient], { mineralCosts: { XGH2O: 15 } });

      assert.lengthOf(orders, 1);
      const lent = orders[0].body;
      const localUnit = upgraderBody(800, lent.work, 0)!;
      const plainCost = lent.work * (bodyCost(localUnit) / localUnit.work);
      assert.closeTo(orders[0].billSavingsEt, (plainCost - bodyCost(lent)) / CREEP_LIFE, 1e-9);
    });
  });

  describe("distance and walk limits", () => {
    it("skips recipients beyond default maxRoomDist (2) and respects custom maxRoomDist", () => {
      const donor = donorRoom({ room: "W0N0", stock: { XGH2O: 5000 } });
      const threeAway = recipientRoom({ room: "W3N0", upgradeFlowEt: 15 });
      assert.deepEqual(planBoostLends([donor, threeAway], { mineralCosts: { XGH2O: 15 } }), []);

      const extended = planBoostLends([donor, threeAway], {
        maxRoomDist: 3,
        mineralCosts: { XGH2O: 15 }
      });
      assert.lengthOf(extended, 1);
      assert.strictEqual(extended[0].range, 3);
    });

    it("skips same-room pair and custom walk lengths that exhaust creep life or profitability", () => {
      const donor = donorRoom({ room: "W0N0", stock: { XGH2O: 5000 } });
      assert.deepEqual(planBoostLends([donor], { mineralCosts: { XGH2O: 15 } }), []);

      const recipient = recipientRoom({ room: "W1N0", upgradeFlowEt: 15 });
      assert.deepEqual(
        planBoostLends([donor, recipient], {
          walkTiles: () => 2000,
          mineralCosts: { XGH2O: 0 }
        }),
        []
      );

      assert.deepEqual(
        planBoostLends([donor, recipient], {
          walkTiles: () => 1450,
          mineralCosts: { XGH2O: 0 }
        }),
        []
      );
    });
  });

  describe("donor ownReserve and stock protection", () => {
    it("never dips into explicit ownReserve", () => {
      const donorAtReserve = donorRoom({
        stock: { GH: 420 },
        ownReserve: { GH: 420 }
      });
      const recipient = recipientRoom({ upgradeFlowEt: 15 });
      assert.deepEqual(planBoostLends([donorAtReserve, recipient], { mineralCosts: { GH: 6 } }), []);

      const donorJustAbove = donorRoom({
        stock: { GH: 449 },
        ownReserve: { GH: 420 }
      });
      assert.deepEqual(planBoostLends([donorJustAbove, recipient], { mineralCosts: { GH: 6 } }), []);
    });

    it("downsizes lent body to stay strictly above ownReserve", () => {
      const reserve = 14 * LAB_BOOST_MINERAL;
      const surplusForTen = 10 * LAB_BOOST_MINERAL;
      const donor = donorRoom({
        stock: { GH: reserve + surplusForTen + 15 },
        ownReserve: { GH: reserve }
      });
      const recipient = recipientRoom({ upgradeFlowEt: 15 });
      const orders = planBoostLends([donor, recipient], { mineralCosts: { GH: 6 } });

      assert.lengthOf(orders, 1);
      assert.strictEqual(orders[0].body.work, 10);
      assert.strictEqual(orders[0].mineralCost, surplusForTen);
      assert.isAtLeast((donor.stock!.GH ?? 0) - orders[0].mineralCost, reserve);
    });

    it("uses ownUpgradeWork * LAB_BOOST_MINERAL as fallback reserve when ownReserve is omitted", () => {
      const donor = donorRoom({
        stock: { XGH2O: 15 * LAB_BOOST_MINERAL + 10 * LAB_BOOST_MINERAL },
        ownUpgradeWork: 15
      });
      const recipient = recipientRoom({ upgradeFlowEt: 15 });
      const orders = planBoostLends([donor, recipient], { mineralCosts: { XGH2O: 15 } });

      assert.lengthOf(orders, 1);
      assert.strictEqual(orders[0].body.work, 10);
      assert.strictEqual(orders[0].mineralCost, 10 * LAB_BOOST_MINERAL);
    });

    it("never double-spends compound stock across multiple recipients", () => {
      const donor = donorRoom({
        stock: { XGH2O: 15 * LAB_BOOST_MINERAL + 12 * LAB_BOOST_MINERAL },
        ownReserve: { XGH2O: 15 * LAB_BOOST_MINERAL }
      });
      const r1 = recipientRoom({ room: "W1N0", upgradeFlowEt: 10 });
      const r2 = recipientRoom({ room: "W1N1", upgradeFlowEt: 10 });
      const orders = planBoostLends([donor, r1, r2], { mineralCosts: { XGH2O: 15 } });

      const totalMineral = orders.reduce((sum, o) => sum + o.mineralCost, 0);
      assert.strictEqual(totalMineral, 12 * LAB_BOOST_MINERAL);
      assert.lengthOf(orders, 2);
      assert.strictEqual(orders[0].body.work, 10);
      assert.strictEqual(orders[1].body.work, 2);
      assert.isAtMost(totalMineral, (donor.stock!.XGH2O ?? 0) - (donor.ownReserve!.XGH2O ?? 0));
    });

    it("respects donor energyAvailable and energyReserve when provided", () => {
      const donorShort = donorRoom({
        stock: { XGH2O: 5000 },
        energyAvailable: 1100,
        energyReserve: 1000
      });
      const recipient = recipientRoom({ upgradeFlowEt: 15 });
      const orders = planBoostLends([donorShort, recipient], { mineralCosts: { XGH2O: 15 } });

      assert.lengthOf(orders, 1);
      assert.strictEqual(orders[0].body.work, 5);
      assert.strictEqual(orders[0].energyCost, 100);
      assert.isAtMost(orders[0].energyCost, 100);

      const donorEmpty = donorRoom({
        stock: { XGH2O: 5000 },
        energyAvailable: 1000,
        energyReserve: 1000
      });
      assert.deepEqual(planBoostLends([donorEmpty, recipient], { mineralCosts: { XGH2O: 15 } }), []);
    });
  });

  describe("donor spawn headroom and multi-recipient allocation", () => {
    it("caps allocations by donor spawnSparePartsEt and picks closer higher-gain recipient first", () => {
      const oneBody = upgraderBody(2300, 15, 50, { upgrade: "XGH2O" })!;
      const oneSpawnLoad = partCount(oneBody) / CREEP_LIFE;
      const donor = donorRoom({
        stock: { XGH2O: 5000 },
        spawnSparePartsEt: oneSpawnLoad
      });
      const near = recipientRoom({ room: "W1N0", upgradeFlowEt: 15 });
      const far = recipientRoom({ room: "W2N0", upgradeFlowEt: 15 });

      const orders = planBoostLends([donor, far, near], { mineralCosts: { XGH2O: 15 } });
      assert.lengthOf(orders, 1);
      assert.strictEqual(orders[0].recipientRoom, "W1N0");
      assert.closeTo(orders[0].spawnPartsEt, oneSpawnLoad, 1e-12);
    });

    it("handles exact multi-creep spawn boundary without float rounding loss", () => {
      const oneBody = upgraderBody(2300, 10, 50, { upgrade: "GH" })!;
      const exactTwo = (2 * partCount(oneBody)) / CREEP_LIFE;
      const donor = donorRoom({
        stock: { GH: 5000 },
        spawnSparePartsEt: exactTwo
      });
      const r1 = recipientRoom({ room: "W1N0", upgradeFlowEt: 10 });
      const r2 = recipientRoom({ room: "W0N1", upgradeFlowEt: 10 });

      const orders = planBoostLends([donor, r1, r2], { mineralCosts: { GH: 6 } });
      assert.lengthOf(orders, 2);
      const totalSpawn = orders.reduce((sum, o) => sum + o.spawnPartsEt, 0);
      assert.closeTo(totalSpawn, exactTwo, 1e-12);
    });

    it("routes second recipient to second donor when first donor spawn is exhausted", () => {
      const oneBody = upgraderBody(2300, 15, 50, { upgrade: "GH2O" })!;
      const oneSpawnLoad = partCount(oneBody) / CREEP_LIFE;
      const d1 = donorRoom({ room: "W0N0", stock: { GH2O: 5000 }, spawnSparePartsEt: oneSpawnLoad });
      const d2 = donorRoom({ room: "W0N1", stock: { GH2O: 5000 }, spawnSparePartsEt: oneSpawnLoad });
      const r1 = recipientRoom({ room: "W1N0", upgradeFlowEt: 15 });
      const r2 = recipientRoom({ room: "W1N1", upgradeFlowEt: 15 });

      const orders = planBoostLends([d1, d2, r1, r2], { mineralCosts: { GH2O: 11 } });
      assert.lengthOf(orders, 2);
      assert.deepEqual(orders.map(o => o.recipientRoom).sort(), ["W1N0", "W1N1"]);
      assert.deepEqual(orders.map(o => o.donorRoom).sort(), ["W0N0", "W0N1"]);
    });

    it("emits count > 1 when a single recipient needs more than 15 WORK from one donor", () => {
      const donor = donorRoom({ stock: { XGH2O: 5000 }, spawnSparePartsEt: 0.1 });
      const recipient = recipientRoom({ room: "W1N0", rcl: 5, upgradeFlowEt: 30 });

      const orders = planBoostLends([donor, recipient], { mineralCosts: { XGH2O: 15 } });
      assert.lengthOf(orders, 1);
      assert.strictEqual(orders[0].count, 2);
      assert.strictEqual(orders[0].body.work, 15);
      assert.strictEqual(orders[0].mineralCost, 2 * 15 * LAB_BOOST_MINERAL);
      assert.strictEqual(orders[0].energyCost, 2 * 15 * LAB_BOOST_ENERGY);
      assert.closeTo(orders[0].spawnPartsEt, (2 * partCount(orders[0].body)) / CREEP_LIFE, 1e-12);
    });
  });

  describe("donor and recipient eligibility filters", () => {
    it("skips recipients with own labs, low flow, or full existingLentWork", () => {
      const donor = donorRoom({ stock: { XGH2O: 5000 } });
      const withLabs = recipientRoom({ room: "W1N0", rcl: 6, hasLabs: true, upgradeFlowEt: 15 });
      const lowFlow = recipientRoom({ room: "W0N1", rcl: 4, upgradeFlowEt: 4.9 });
      const covered = recipientRoom({ room: "W1N1", rcl: 5, upgradeFlowEt: 15, existingLentWork: 15 });
      const overCovered = recipientRoom({ room: "W0S1", rcl: 5, upgradeFlowEt: 10, existingLentWork: 12 });
      const foreign = recipientRoom({ room: "W1S0", rcl: 4, owned: false, upgradeFlowEt: 15 });
      const blocked = recipientRoom({ room: "W1S1", rcl: 4, allowReceive: false, upgradeFlowEt: 15 });

      assert.deepEqual(
        planBoostLends([donor, withLabs, lowFlow, covered, overCovered, foreign, blocked], {
          mineralCosts: { XGH2O: 15 }
        }),
        []
      );
    });

    it("includes RCL >= 6 recipient without labs and sizes only remaining uncovered flow", () => {
      const donor = donorRoom({ stock: { GH2O: 5000 } });
      const noLabsRcl6 = recipientRoom({ room: "W1N0", rcl: 6, hasLabs: false, upgradeFlowEt: 15 });
      const partial = recipientRoom({
        room: "W0N1",
        rcl: 5,
        hasLabs: false,
        upgradeFlowEt: 15,
        existingLentWork: 9
      });

      const orders = planBoostLends([donor, noLabsRcl6, partial], { mineralCosts: { GH2O: 11 } });
      assert.lengthOf(orders, 2);
      const byDest = new Map(orders.map(o => [o.recipientRoom, o]));
      assert.strictEqual(byDest.get("W1N0")!.body.work, 15);
      assert.strictEqual(byDest.get("W0N1")!.body.work, 6);
    });

    it("skips ineligible donors", () => {
      const recipient = recipientRoom({ room: "W1N0", upgradeFlowEt: 15 });
      const donors = [
        donorRoom({ room: "W0N0", rcl: 5 }),
        donorRoom({ room: "W0N1", hasLabs: false }),
        donorRoom({ room: "W0S1", labCount: 2 }),
        donorRoom({ room: "W2N0", hasTerminal: false }),
        donorRoom({ room: "W2N1", energyCapacity: 1800 }),
        donorRoom({ room: "W2S1", spawnSparePartsEt: 0 }),
        donorRoom({ room: "W1N1", owned: false }),
        donorRoom({ room: "W1S1", allowDonate: false })
      ];

      assert.deepEqual(planBoostLends([...donors, recipient], { mineralCosts: { GH: 6 } }), []);
    });
  });

  describe("compound tier choice and profitability", () => {
    it("picks XGH2O over GH2O over GH when all are stocked at normal market prices", () => {
      const recipient = recipientRoom({ room: "W1N0", upgradeFlowEt: 15 });
      const prices = { GH: 6, GH2O: 11, XGH2O: 15 };

      const allStocked = donorRoom({ stock: { GH: 5000, GH2O: 5000, XGH2O: 5000 } });
      assert.strictEqual(planBoostLends([allStocked, recipient], { mineralCosts: prices })[0].compound, "XGH2O");

      const midAndLow = donorRoom({ stock: { GH: 5000, GH2O: 5000 } });
      assert.strictEqual(planBoostLends([midAndLow, recipient], { mineralCosts: prices })[0].compound, "GH2O");

      const lowOnly = donorRoom({ stock: { GH: 5000 } });
      assert.strictEqual(planBoostLends([lowOnly, recipient], { mineralCosts: prices })[0].compound, "GH");
    });

    it("rejects overpriced tiers and falls back to cheaper profitable tier", () => {
      const donor = donorRoom({ stock: { XGH2O: 5000, GH2O: 5000, GH: 5000 } });
      const recipient = recipientRoom({ room: "W1N0", upgradeFlowEt: 15 });

      const skipX = planBoostLends([donor, recipient], {
        mineralCosts: { XGH2O: 50, GH2O: 11, GH: 6 }
      });
      assert.lengthOf(skipX, 1);
      assert.strictEqual(skipX[0].compound, "GH2O");

      const skipAll = planBoostLends([donor, recipient], {
        mineralCosts: { XGH2O: 50, GH2O: 45, GH: 40 }
      });
      assert.deepEqual(skipAll, []);
    });

    it("does not mutate input room objects or stock maps", () => {
      const stock = { GH: 2000, XGH2O: 2000 };
      const donor = donorRoom({ stock, spawnSparePartsEt: 0.1 });
      const recipient = recipientRoom({ upgradeFlowEt: 15, existingLentWork: 0 });
      const before = JSON.stringify([donor, recipient]);

      const orders = planBoostLends([donor, recipient], { mineralCosts: { GH: 6, XGH2O: 15 } });
      assert.lengthOf(orders, 1);
      assert.strictEqual(JSON.stringify([donor, recipient]), before);
    });
  });
});

describe("BOOST-LEND-BUILDERS: planBuildLends", () => {
  it("exports BUILD_BOOSTS priority order and default major site threshold", () => {
    assert.deepEqual(BUILD_BOOSTS, ["XLH2O", "LH2O", "LH"]);
    assert.strictEqual(DEFAULT_MIN_MAJOR_SITE_PROGRESS, 10000);
  });

  it("lends LH builder sized with builderBodyFor to owned room <= 2 rooms away with major site", () => {
    const donor = donorRoom({ stock: { LH: 2000 } });
    const recipient = recipientRoom({
      room: "W1N0",
      rcl: 5,
      hasLabs: false,
      upgradeFlowEt: 0,
      buildRemainingProgress: 15000,
      buildStructureType: STRUCTURE_SPAWN,
      buildEnergyEt: 15,
      buildSupplyDist: 4
    });

    const orders = planBuildLends([donor, recipient], { mineralCosts: { LH: 6 } });
    assert.lengthOf(orders, 1);
    const order = orders[0];
    const expectedBody = builderBodyFor(2300, 4, 15, 50, { build: "LH" })!;
    assert.strictEqual(order.kind, "build");
    assert.strictEqual(order.donorRoom, "W0N0");
    assert.strictEqual(order.recipientRoom, "W1N0");
    assert.strictEqual(order.compound, "LH");
    assert.deepEqual(order.body, expectedBody);
    assert.strictEqual(order.count, 1);
    assert.strictEqual(order.range, 1);
    assert.strictEqual(order.walk, 50);
    assert.strictEqual(order.mineralCost, expectedBody.work * LAB_BOOST_MINERAL);
    assert.strictEqual(order.energyCost, expectedBody.work * LAB_BOOST_ENERGY);
    assert.isAbove(order.netGainEt, 0);
    assert.isAbove(order.extraOutputEt, 0);
  });

  it("skips recipients with minor sites (< 10000 remaining progress)", () => {
    const donor = donorRoom({ stock: { XLH2O: 5000 } });
    const minor = recipientRoom({
      room: "W1N0",
      rcl: 5,
      buildRemainingProgress: 9999,
      buildStructureType: STRUCTURE_EXTENSION
    });
    const exact = recipientRoom({
      room: "W0N1",
      rcl: 5,
      buildRemainingProgress: 10000,
      buildStructureType: STRUCTURE_STORAGE
    });

    const orders = planBuildLends([donor, minor, exact], { mineralCosts: { XLH2O: 15 } });
    assert.lengthOf(orders, 1);
    assert.strictEqual(orders[0].recipientRoom, "W0N1");
  });

  it("picks XLH2O over LH2O over LH and falls back on overpriced tiers", () => {
    const recipient = recipientRoom({
      room: "W1N0",
      rcl: 5,
      buildRemainingProgress: 15000,
      buildStructureType: STRUCTURE_SPAWN
    });
    const prices = { LH: 6, LH2O: 11, XLH2O: 15 };

    assert.strictEqual(
      planBuildLends([donorRoom({ stock: { LH: 5000, LH2O: 5000, XLH2O: 5000 } }), recipient], {
        mineralCosts: prices
      })[0].compound,
      "XLH2O"
    );
    assert.strictEqual(
      planBuildLends([donorRoom({ stock: { LH: 5000, LH2O: 5000 } }), recipient], {
        mineralCosts: prices
      })[0].compound,
      "LH2O"
    );
    assert.strictEqual(
      planBuildLends([donorRoom({ stock: { LH: 5000 } }), recipient], {
        mineralCosts: prices
      })[0].compound,
      "LH"
    );
    assert.strictEqual(
      planBuildLends([donorRoom({ stock: { LH: 5000, LH2O: 5000, XLH2O: 5000 } }), recipient], {
        mineralCosts: { XLH2O: 300, LH2O: 11, LH: 6 }
      })[0].compound,
      "LH2O"
    );
  });

  it("protects donor ownReserve and ownBuildWork fallback reserve", () => {
    const recipient = recipientRoom({
      room: "W1N0",
      rcl: 5,
      buildRemainingProgress: 15000,
      buildStructureType: STRUCTURE_SPAWN
    });
    const body = builderBodyFor(2300, 4, 15, 50, { build: "LH" })!;
    const need = body.work * LAB_BOOST_MINERAL;

    const atReserve = donorRoom({
      stock: { LH: 300 + need - 1 },
      ownReserve: { LH: 300 }
    });
    assert.deepEqual(planBuildLends([atReserve, recipient], { mineralCosts: { LH: 6 } }), []);

    const byOwnBuildWork = donorRoom({
      stock: { LH: 5 * LAB_BOOST_MINERAL + need - 1 },
      ownBuildWork: 5
    });
    assert.deepEqual(planBuildLends([byOwnBuildWork, recipient], { mineralCosts: { LH: 6 } }), []);

    const enough = donorRoom({
      stock: { LH: 5 * LAB_BOOST_MINERAL + need },
      ownBuildWork: 5
    });
    assert.lengthOf(planBuildLends([enough, recipient], { mineralCosts: { LH: 6 } }), 1);
  });

  it("enforces range <= 2 and respects custom maxRoomDist", () => {
    const donor = donorRoom({ room: "W0N0", stock: { XLH2O: 5000 } });
    const twoAway = recipientRoom({
      room: "W2N0",
      rcl: 5,
      buildRemainingProgress: 15000,
      buildStructureType: STRUCTURE_SPAWN
    });
    const threeAway = recipientRoom({
      room: "W3N0",
      rcl: 5,
      buildRemainingProgress: 15000,
      buildStructureType: STRUCTURE_SPAWN
    });

    const orders = planBuildLends([donor, twoAway, threeAway], { mineralCosts: { XLH2O: 15 } });
    assert.lengthOf(orders, 1);
    assert.strictEqual(orders[0].recipientRoom, "W2N0");
    assert.strictEqual(orders[0].range, 2);

    const extended = planBuildLends([donor, threeAway], { maxRoomDist: 3, mineralCosts: { XLH2O: 15 } });
    assert.lengthOf(extended, 1);
    assert.strictEqual(extended[0].range, 3);
  });

  it("dedups via existingLentBuildWork independently from existingLentWork", () => {
    const donor = donorRoom({ stock: { LH: 5000 } });
    const covered = recipientRoom({
      room: "W1N0",
      rcl: 5,
      buildRemainingProgress: 15000,
      buildStructureType: STRUCTURE_SPAWN,
      existingLentBuildWork: 5
    });
    const upgradeLentOnly = recipientRoom({
      room: "W0N1",
      rcl: 5,
      buildRemainingProgress: 15000,
      buildStructureType: STRUCTURE_SPAWN,
      existingLentWork: 15,
      existingLentBuildWork: 0
    });

    const orders = planBuildLends([donor, covered, upgradeLentOnly], { mineralCosts: { LH: 6 } });
    assert.lengthOf(orders, 1);
    assert.strictEqual(orders[0].recipientRoom, "W0N1");
  });

  it("skips recipients with active labs and includes RCL >= 6 without labs", () => {
    const donor = donorRoom({ stock: { LH2O: 5000 } });
    const withLabs = recipientRoom({
      room: "W1N0",
      rcl: 6,
      hasLabs: true,
      buildRemainingProgress: 15000,
      buildStructureType: STRUCTURE_SPAWN
    });
    const noLabsRcl6 = recipientRoom({
      room: "W0N1",
      rcl: 6,
      hasLabs: false,
      buildRemainingProgress: 15000,
      buildStructureType: STRUCTURE_TERMINAL
    });

    const orders = planBuildLends([donor, withLabs, noLabsRcl6], { mineralCosts: { LH2O: 11 } });
    assert.lengthOf(orders, 1);
    assert.strictEqual(orders[0].recipientRoom, "W0N1");
  });

  it("prefers spawn over storage over terminal over labs when donor spawn is constrained", () => {
    const oneBody = builderBodyFor(2300, 4, 15, 50, { build: "LH" })!;
    const oneSpawnLoad = partCount(oneBody) / CREEP_LIFE;
    const donor = donorRoom({ stock: { LH: 5000 }, spawnSparePartsEt: oneSpawnLoad });
    const labRoom = recipientRoom({
      room: "W1N0",
      buildRemainingProgress: 50000,
      buildStructureType: STRUCTURE_LAB
    });
    const termRoom = recipientRoom({
      room: "W0N1",
      buildRemainingProgress: 80000,
      buildStructureType: STRUCTURE_TERMINAL
    });
    const storageRoom = recipientRoom({
      room: "W1N1",
      buildRemainingProgress: 30000,
      buildStructureType: STRUCTURE_STORAGE
    });
    const spawnRoom = recipientRoom({
      room: "W0S1",
      buildRemainingProgress: 15000,
      buildStructureType: STRUCTURE_SPAWN
    });

    const orders = planBuildLends([donor, labRoom, termRoom, storageRoom, spawnRoom], { mineralCosts: { LH: 6 } });
    assert.lengthOf(orders, 1);
    assert.strictEqual(orders[0].recipientRoom, "W0S1");
  });
});
