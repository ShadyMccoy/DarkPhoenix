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
