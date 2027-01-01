/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { roleBoostUses } from "../../src/ops/trade";

const C = require("@screeps/common/lib/constants");

describe("FEAT HUNT-LO-TRADE: optional hunterHeal / hunterHealGainEt in roleBoostUses", () => {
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

  it("emits positive LO, LHO2, and XLHO2 uses scaled by extraPerDose when hunterHeal > 0", () => {
    const base = roleBoostUses({ hunterHeal: 4 }, {});
    const boosted = roleBoostUses({ hunterHeal: 4, hunterHealGainEt: 8 }, {});
    for (const m of ["LO", "LHO2", "XLHO2"] as const) {
      assert.isDefined(boosted[m], `expected ${m} use`);
      assert.equal(boosted[m].amount, 4 * 30 * 2);
      assert.isAbove(boosted[m].worth, base[m].worth, "hunterHealGainEt must raise mineral worth");
    }
    const extraPerMineral = (8 * C.CREEP_LIFE_TIME) / (4 * 30);
    assert.closeTo(boosted.LO.worth - base.LO.worth, extraPerMineral, 1e-9);
    const covered = roleBoostUses({ hunterHeal: 4, hunterHealGainEt: 8 }, { XLHO2: 120 });
    assert.equal(covered.XLHO2.amount, 240);
    assert.equal(covered.LHO2.amount, 120);
    assert.equal(covered.LO.amount, 120);
  });
});
