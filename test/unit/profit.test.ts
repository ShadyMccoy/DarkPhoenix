import { assert } from "chai";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { bankCap, bankCredit, bankEnergyOf, profitScore } = require("../sim/profit");

describe("bank-adjusted profit scoring", () => {
  it("deducts 100% of any bank drawdown, even when starting above B_cap", () => {
    assert.equal(bankCredit(50000, 30000, 5), -20000);
    assert.equal(profitScore({ cp: 20000, built: 0, bankStart: 50000, bankEnd: 30000, rcl: 5 }), 0);
    assert.equal(profitScore({ cp: 18000, built: 0, bankStart: 50000, bankEnd: 30000, rcl: 5 }), -2000);
  });

  it("credits modest bank buildup up to B_cap so buffering does not penalize profit", () => {
    const cap5 = bankCap(5);
    assert.equal(cap5, 3600);
    assert.equal(bankCredit(0, 2000, 5), 2000);
    assert.equal(profitScore({ cp: 10000, built: 1000, bankStart: 0, bankEnd: 2000, rcl: 5 }), 13000);
  });

  it("gives zero credit for hoarding beyond B_cap at RCL < 8", () => {
    const cap5 = bankCap(5);
    assert.equal(bankCredit(0, 100000, 5), cap5);
    assert.equal(bankCredit(50000, 60000, 5), 0);
  });

  it("credits all banked surplus at RCL 8 where upgrading is capped at 15 cp/t", () => {
    assert.equal(bankCap(8), Infinity);
    assert.equal(bankCredit(10000, 50000, 8), 40000);
    assert.equal(profitScore({ cp: 15000, built: 0, bankStart: 10000, bankEnd: 50000, rcl: 8 }), 55000);
  });

  it("reads Storage when present and falls back to core containers near spawn", () => {
    assert.equal(
      bankEnergyOf(
        [
          { room: "W1N1", type: "spawn", x: 25, y: 25 },
          { room: "W1N1", type: "container", x: 25, y: 23, store: { energy: 1500 } },
          { room: "W1N1", type: "container", x: 40, y: 25, store: { energy: 2000 } }
        ],
        "W1N1"
      ),
      1500
    );
    assert.equal(
      bankEnergyOf(
        [
          { room: "W1N1", type: "spawn", x: 25, y: 25 },
          { room: "W1N1", type: "container", x: 25, y: 23, store: { energy: 1500 } },
          { room: "W1N1", type: "storage", x: 26, y: 24, store: { energy: 42000 } }
        ],
        "W1N1"
      ),
      42000
    );
  });
});

describe("colony-wide GCL and bank scoring", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {
    ownedRoomsOf,
    colonyBankEnergyOf,
    colonyNonEnergyStockOf,
    colonySustainableGclRate,
    colonyNetGcl,
    colonyGclSensitivity
  } = require("../sim/profit");

  it("summarizes owned rooms, sums storage+terminal bank across rooms, and sums non-energy stock", () => {
    const objs = [
      { room: "W1N1", type: "controller", user: "bot", level: 8, progress: 0 },
      { room: "W1N1", type: "spawn", x: 25, y: 25 },
      { room: "W1N1", type: "storage", x: 26, y: 24, store: { energy: 100000, H: 4000 } },
      { room: "W1N1", type: "terminal", x: 24, y: 24, store: { energy: 20000, XGH2O: 500 } },
      { room: "W1N2", type: "controller", user: "bot", level: 6, progress: 50000 },
      { room: "W1N2", type: "spawn", x: 25, y: 25 },
      { room: "W1N2", type: "storage", x: 26, y: 24, store: { energy: 15000 } },
      { room: "W1N2", type: "terminal", x: 24, y: 24, store: { energy: 5000, H: 1000 } },
      { room: "W2N2", type: "controller", user: null, level: 0, progress: 0 },
      { room: "W2N2", type: "storage", x: 25, y: 25, store: { energy: 99999, H: 99999 } }
    ];

    const owned = ownedRoomsOf(objs);
    assert.equal(owned.length, 2);
    assert.equal(owned[0].room, "W1N1");
    assert.equal(owned[0].level, 8);
    assert.isTrue(owned[0].hasTerminal);
    assert.equal(owned[1].room, "W1N2");
    assert.equal(owned[1].level, 6);

    assert.equal(colonyBankEnergyOf(objs), 140000);
    assert.deepEqual(colonyNonEnergyStockOf(objs), { H: 5000, XGH2O: 500 });
  });

  it("penalizes bank drawdowns and withholds hoarding credit while expansion/uncapped rooms remain", () => {
    assert.equal(colonySustainableGclRate({ gclRate: 60, bufDeltaRate: -15 }), 45);
    assert.equal(colonySustainableGclRate({ gclRate: 15, bufDeltaRate: 50, allRoomsRcl8AndSaturated: false }), 15);
    assert.equal(colonySustainableGclRate({ gclRate: 120, bufDeltaRate: 10, allRoomsRcl8AndSaturated: true }), 130);
  });

  it("computes CPU-net colony GCL and 0/3/6 sensitivity grid", () => {
    assert.equal(colonyNetGcl({ gclDelta: 1000000, mineralCredit: 20000, intentCpu: 50000, cpuPrice: 3 }), 870000);
    assert.equal(colonyNetGcl({ gclDelta: 1000000, built: 35000, mineralCredit: 20000, intentCpu: 50000, cpuPrice: 3 }), 905000);
    const sens = colonyGclSensitivity({ gclDelta: 100000, built: 5000, mineralCredit: 0, intentCpu: 10000, ticks: 1000 });
    assert.deepEqual(sens.total, { 0: 105000, 3: 75000, 6: 45000 });
    assert.deepEqual(sens.perTick, { 0: 105, 3: 75, 6: 45 });
  });

  it("discounts RCL8 controller points (default 0.5x) relative to <RCL8 progress (1.0x) and stays tunable", () => {
    const {
      DEFAULT_RCL8_CP_WEIGHT,
      splitColonyGcl,
      colonyWeightedGcl,
      colonyNetWeightedGcl
    } = require("../sim/profit");
    assert.equal(DEFAULT_RCL8_CP_WEIGHT, 0.5);
    assert.deepEqual(splitColonyGcl({ gclDelta: 90000, rclCpDelta: 30000 }), {
      subRcl8Cp: 30000,
      rcl8Cp: 60000
    });
    // Default 0.5 weight on RCL8: 30k * 1.0 + 60k * 0.5 = 60k (beats 90k pure RCL8 = 45k when child gains >15k!)
    assert.equal(colonyWeightedGcl({ gclDelta: 90000, rclCpDelta: 30000 }), 60000);
    // Weight 1.0 reduces identically to raw total GCL
    assert.equal(colonyWeightedGcl({ gclDelta: 90000, rclCpDelta: 30000, rcl8CpWeight: 1.0 }), 90000);
    // Pumping 20k into a <RCL8 child (even paying 25% tax -> losing 25k RCL8 CP) raises weighted score!
    const hoardAtRcl8 = colonyWeightedGcl({ gclDelta: 90000, rclCpDelta: 0 }); // 45,000
    const pumpChild = colonyWeightedGcl({ gclDelta: 85000, rclCpDelta: 20000 }); // 20,000 + 0.5 * 65,000 = 52,500
    assert.isAbove(pumpChild, hoardAtRcl8);
    assert.equal(
      colonyNetWeightedGcl({ gclDelta: 90000, rclCpDelta: 30000, intentCpu: 5000, cpuPrice: 3 }),
      45000
    );
  });
});

