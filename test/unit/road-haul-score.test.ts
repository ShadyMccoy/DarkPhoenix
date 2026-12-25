import { assert } from "chai";
import { ROAD_WEAR_ET_PER_PART } from "../../src/primitives";
import { scoreHaul, scoreRoadHaul } from "../../src/ops/ops";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

describe("road haul scoring", () => {
  it("wears a road by one tick of decay per part per step, as the engine does", () => {
    const hitsPerPartStep = (C.ROAD_WEAROUT * C.ROAD_DECAY_AMOUNT) / C.ROAD_DECAY_TIME;
    assert.closeTo(ROAD_WEAR_ET_PER_PART, hitsPerPartStep * C.REPAIR_COST, 1e-12);
  });

  it("charges a hauler its body, its wear and the corridor's upkeep", () => {
    const body = { work: 0, carry: 14, move: 7 };
    const score = scoreRoadHaul(body, 100, 1400, 10, true, 100);
    const wear = score.consumes.energyEt - 1050 / 1400 - 0.1;
    assert.closeTo(wear, 0.021, 1e-9);
  });

  it("a standing road beats plain hauling at 100 tiles instead of losing to overpriced wear", () => {
    const road = scoreRoadHaul({ work: 0, carry: 14, move: 7 }, 100, 1400, 10, true, 100);
    const plain = scoreHaul({ work: 0, carry: 14, move: 14 }, 100, 1400, 10);
    assert.isAbove(road.value, plain.value);
  });
});
