/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { roleBoostUses } from "../../src/ops/trade";

const C = require("@screeps/common/lib/constants");

describe("FEAT HUNT-LO-TRADE: LO-only hunterHeal in roleBoostUses", () => {
  const saved: Record<string, unknown> = {};
  before(() => {
    const g = global as Record<string, unknown>;
    for (const k of Object.keys(C)) {
      saved[k] = g[k];
      g[k] = C[k];
    }
  });
  after(() => {
    const g = global as Record<string, unknown>;
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  it("leaves uses byte-identical when hunterHeal is omitted or 0", () => {
    assert.deepEqual(roleBoostUses({ hunterAttack: 15 }, {}), roleBoostUses({ hunterAttack: 15, hunterHeal: 0 }, {}));
    const bare = roleBoostUses({ hunterAttack: 15 }, {});
    assert.isUndefined(bare.LO);
    assert.isUndefined(bare.LHO2);
    assert.isUndefined(bare.XLHO2);
  });

  it("emits only LO at exact loWorth and never emits LHO2 or XLHO2", () => {
    assert.isUndefined(roleBoostUses({ hunterHeal: 4 }, {}).LO);
    const boosted = roleBoostUses({ hunterHeal: 4, hunterHealGainEt: 8 }, {});
    assert.isDefined(boosted.LO);
    assert.isUndefined(boosted.LHO2);
    assert.isUndefined(boosted.XLHO2);
    assert.equal(boosted.LO.amount, 4 * 30 * 2);
    const extraPerDose = (8 * C.CREEP_LIFE_TIME) / 4;
    const expectedWorth = (extraPerDose - C.LAB_BOOST_ENERGY) / C.LAB_BOOST_MINERAL;
    assert.closeTo(boosted.LO.worth, expectedWorth, 1e-9);

    const coveredByXlho2 = roleBoostUses({ hunterHeal: 4, hunterHealGainEt: 8 }, { XLHO2: 120 });
    assert.isUndefined(coveredByXlho2.LHO2);
    assert.isUndefined(coveredByXlho2.XLHO2);
    assert.equal(coveredByXlho2.LO.amount, 120);

    const coveredByLo = roleBoostUses({ hunterHeal: 4, hunterHealGainEt: 8 }, { LO: 120 });
    assert.equal(coveredByLo.LO.amount, 240);
  });
});
