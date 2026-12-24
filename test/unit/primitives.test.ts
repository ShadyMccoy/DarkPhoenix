import { assert } from "chai";
import {
  PART_COST,
  SOURCE_RATE,
  SOURCE_SATURATION_WORK,
  SPAWN_RATE,
  bodyCost,
  bodyList,
  buildRate,
  haulRate,
  spawnTimeEt,
  upkeepEt,
  walkPace,
  workmanCycleRate,
  workmenPerSource
} from "../../src/primitives";

/**
 * Pins on the ported engine facts and the body/cycle math. These are the
 * numbers the planner prices with — if the engine ever disagrees, the
 * engine wins and these pins move WITH a fidelity-line measurement.
 */
describe("primitives", () => {
  it("pins the engine constants v1 verified", () => {
    assert.equal(SOURCE_RATE, 10, "3000 energy / 300 ticks");
    assert.equal(SOURCE_SATURATION_WORK, 5, "5 WORK on-site drains a source");
    assert.deepEqual(PART_COST, { work: 100, carry: 50, move: 50 });
  });

  it("prices ownership: spawn machine time, amortized upkeep, haul throughput", () => {
    assert.closeTo(SPAWN_RATE, 1 / 3, 1e-9, "one part per three ticks");
    const unit = { work: 1, carry: 1, move: 2 };
    assert.closeTo(upkeepEt(unit), 250 / 1500, 1e-9);
    assert.closeTo(spawnTimeEt(unit), 4 / 1500, 1e-9);
    // 4 CARRY over a 10-tile route: 200e per 20-tick round trip.
    assert.closeTo(haulRate(4, 10), 10, 1e-9);
  });

  it("prices bodies and lists parts", () => {
    const unit = { work: 1, carry: 1, move: 2 };
    assert.equal(bodyCost(unit), 250);
    assert.equal(bodyCost({ work: 2, carry: 2, move: 4 }), 500);
    assert.deepEqual(bodyList(unit), ["work", "carry", "move", "move"]);
  });

  it("models the workman cycle: fill + walk out + unload + walk back", () => {
    // 1 unit, distance 10: fill 50/2=25t, cycle 25+20+1=46t, 50e delivered.
    assert.closeTo(workmanCycleRate({ work: 1, carry: 1, move: 2 }, 10), 50 / 46, 1e-9);
  });

  it("staffs a source by effective on-site WORK, clamped to standing room", () => {
    // 1-unit workman at distance 10 has 25/46 harvest duty -> 0.54 eff WORK;
    // saturating wants 10 bodies, the 3 standing spots clamp it.
    assert.equal(workmenPerSource({ work: 1, carry: 1, move: 2 }, 10, 3), 3);
    // A 5-unit body close in saturates with the spots to spare.
    assert.equal(workmenPerSource({ work: 5, carry: 5, move: 10 }, 2, 5), 2);
    assert.equal(workmenPerSource({ work: 1, carry: 1, move: 2 }, 10, 1), 1, "never zero");
  });

  it("walks a 5W1M miner at one tile per 5 ticks: a replacement timed at one tile a tick arrives late", () => {
    assert.equal(walkPace({ work: 5, carry: 0, move: 1 }), 5);
    assert.equal(walkPace({ work: 4, carry: 1, move: 1 }), 4, "empty CARRY weighs nothing");
    assert.equal(walkPace({ work: 0, carry: 6, move: 6 }), 1);
    assert.equal(walkPace({ work: 1, carry: 1, move: 2 }), 1);
    assert.equal(walkPace({ work: 0, carry: 0, move: 1, claim: 1 } as any), 1);
    assert.equal(walkPace({ work: 0, carry: 4, move: 0 }), 1, "a teller never walks");
  });

  it("builds at one load per cycle: burn, then walk back empty and out loaded", () => {
    assert.closeTo(buildRate({ work: 1, carry: 1, move: 1 }, 0), 50 / 11, 1e-9);
    assert.closeTo(buildRate({ work: 1, carry: 1, move: 1 }, 5), 50 / 26, 1e-9, "loaded it walks at half speed");
    assert.equal(buildRate({ work: 1, carry: 0, move: 1 }, 5), 0);
  });
});
