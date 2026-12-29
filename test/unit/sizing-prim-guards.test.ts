import { assert } from "chai";
import { keeperOutShare, workmanCycleRate, workmenPerSource } from "../../src/primitives";
import { hunterBody, upgraderBody } from "../../src/sizing";

describe("sizing and primitives edge-case guards", () => {
  it("upgraderBody returns null when maxWork <= 0", () => {
    assert.isNull(upgraderBody(300, 0));
    assert.isNull(upgraderBody(1300, -2));
    assert.deepEqual(upgraderBody(300, 1), { work: 1, carry: 1, move: 1 });
  });

  it("hunterBody returns null and keeperOutShare returns 1 when lairs <= 0", () => {
    assert.isNull(hunterBody(5000, 0, 100));
    assert.isNull(hunterBody(5000, -1, 100));
    const fighter = { work: 0, carry: 0, move: 25, attack: 20, heal: 5 };
    assert.equal(keeperOutShare(fighter, 0, 20), 1);
    assert.equal(keeperOutShare(fighter, -3, 20), 1);
  });

  it("workmanCycleRate and workmenPerSource handle zero work or carry without NaN", () => {
    assert.equal(workmanCycleRate({ work: 0, carry: 1, move: 1 }, 10), 0);
    assert.equal(workmanCycleRate({ work: 1, carry: 0, move: 1 }, 10), 0);
    assert.equal(workmenPerSource({ work: 0, carry: 1, move: 1 }, 10, 3), 3);
    assert.equal(workmenPerSource({ work: 1, carry: 0, move: 1 }, 10, 2), 2);
    assert.equal(workmenPerSource({ work: 0, carry: 0, move: 1 }, 10, 0), 1);
  });
});
