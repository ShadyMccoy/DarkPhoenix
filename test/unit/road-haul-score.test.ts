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

  it("W6-10: charges corridor upkeep once across 3 haulers while scaling wear per hauler", () => {
    const body = { work: 0, carry: 14, move: 7 };
    const count = 3;
    const score = scoreRoadHaul(body, 100, 1400, 10, true, 100, 0, count);
    const bodyEt = 1050 / 1400;
    const perHaulerRoadEt = score.consumes.energyEt - bodyEt;
    assert.closeTo(perHaulerRoadEt, 0.021 + 0.1 / count, 1e-9);
    assert.closeTo(count * perHaulerRoadEt, count * 0.021 + 0.1, 1e-9);
  });

  it("W6-13: charges 5x upkeep and 5x wear on an all-swamp 100-tile corridor", () => {
    const body = { work: 0, carry: 14, move: 7 };
    const score = scoreRoadHaul(body, 100, 1400, 10, true, 100, 100);
    const bodyEt = 1050 / 1400;
    const roadEt = score.consumes.energyEt - bodyEt;
    assert.closeTo(roadEt, 5 * 0.021 + 0.5, 1e-9);
  });

  it("W6-13: charges 3x upkeep and 3x wear on a 50/50 plain/swamp 100-tile corridor", () => {
    const body = { work: 0, carry: 14, move: 7 };
    const score = scoreRoadHaul(body, 100, 1400, 10, true, 100, 50);
    const bodyEt = 1050 / 1400;
    const roadEt = score.consumes.energyEt - bodyEt;
    assert.closeTo(roadEt, 3 * 0.021 + 0.3, 1e-9);
  });

  it("W6-10 + W6-13: splits 50/50 swamp upkeep once across 3 haulers while scaling swamp wear per hauler", () => {
    const body = { work: 0, carry: 14, move: 7 };
    const count = 3;
    const score = scoreRoadHaul(body, 100, 1400, 10, true, 100, 50, count);
    const bodyEt = 1050 / 1400;
    const totalRoadEt = count * (score.consumes.energyEt - bodyEt);
    assert.closeTo(totalRoadEt, count * (3 * 0.021) + 0.3, 1e-9);
  });

  it("W6-13: clamps swampTiles to [0, tileCount]", () => {
    const body = { work: 0, carry: 14, move: 7 };
    const over = scoreRoadHaul(body, 100, 1400, 10, true, 100, 200);
    const under = scoreRoadHaul(body, 100, 1400, 10, true, 100, -20);
    const bodyEt = 1050 / 1400;
    assert.closeTo(over.consumes.energyEt - bodyEt, 5 * 0.021 + 0.5, 1e-9);
    assert.closeTo(under.consumes.energyEt - bodyEt, 0.021 + 0.1, 1e-9);
  });
});

