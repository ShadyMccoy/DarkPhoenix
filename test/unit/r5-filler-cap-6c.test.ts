import { assert } from "chai";
import { fillerBody } from "../../src/sizing";

describe("R5-FILLER-CAP-6C", () => {
  it("caps fillerBody at 6C6M when estate >= 1800 and budget < 2000 (RCL5 1800e) while keeping budget/estate bounds", () => {
    assert.deepEqual(fillerBody(1800, 1800), { work: 0, carry: 6, move: 6 });
    assert.deepEqual(fillerBody(1999, 1800), { work: 0, carry: 6, move: 6 });
    assert.deepEqual(fillerBody(1300, 1800), { work: 0, carry: 6, move: 6 });
    assert.deepEqual(fillerBody(500, 1800), { work: 0, carry: 5, move: 5 });
    assert.deepEqual(fillerBody(100, 300), { work: 0, carry: 1, move: 1 });
    assert.isNull(fillerBody(99, 1800));
  });

  it("keeps 8C8M cap for RCL3-4 (estate < 1800) and RCL6+ (budget >= 2000)", () => {
    assert.deepEqual(fillerBody(800, 800), { work: 0, carry: 8, move: 8 });
    assert.deepEqual(fillerBody(1300, 1300), { work: 0, carry: 8, move: 8 });
    assert.deepEqual(fillerBody(2000, 2000), { work: 0, carry: 8, move: 8 });
    assert.deepEqual(fillerBody(2300, 2300), { work: 0, carry: 8, move: 8 });
    assert.deepEqual(fillerBody(5600, 5600), { work: 0, carry: 8, move: 8 });
    assert.deepEqual(fillerBody(12900, 12900), { work: 0, carry: 8, move: 8 });
    assert.deepEqual(fillerBody(9999, 800), { work: 0, carry: 8, move: 8 });
  });
});
