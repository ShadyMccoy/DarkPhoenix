import { assert } from "chai";
import { stockFlow } from "../../src/ops/stock";
import { CREEP_LIFE } from "../../src/primitives";

describe("ops stock: banked energy as a flow", () => {
  it("spends the whole stock over one creep life", () => {
    assert.equal(stockFlow(CREEP_LIFE * 40, 0), 40);
  });

  it("keeps only the float, and never turns a short bank into a debt", () => {
    assert.equal(stockFlow(1300 + CREEP_LIFE, 1300), 1);
    assert.equal(stockFlow(1300, 1300), 0);
    assert.equal(stockFlow(0, 1300), 0);
  });
});
