import { assert } from "chai";
import { FighterShape, bodyCost, buildRate, fitToHunt, keeperDuel, keeperOutShare, nextLair, partCount } from "../../src/primitives";
import { scoreMine, scoreSpawn } from "../../src/ops/ops";
import {
  claimerFor,
  BodyShape,
  builderBody,
  builderBodyFor,
  carryPartsFor,
  carryingMinerBody,
  postMinerBody,
  fillerBody,
  fillerCount,
  guardCrew,
  haulerBody,
  haulerBodyFor,
  haulerFleetFor,
  hunterBody,
  richMinerBody,
  hubServiceBody,
  minerBody,
  mobileMinerBody,
  portTenderBody,
  repairerBody,
  tellerBody,
  tenderBody,
  upgraderBody,
  workmanBody
} from "../../src/sizing";

/**
 * The exhaustive suite on THE sizing module (law 5). Every body any kind
 * buys is derived here and nowhere else; these pins are the anti-thrash.
 * Named regressions ride along: #148's route law and the 24-CARRY hauler.
 */
describe("sizing", () => {
  it("sizes guards: the smallest that wins alone, else the biggest in turn, else none", () => {
    const melee = { hits: 1000, shots: 10, heal: 0 };
    const ranged = { hits: 1000, shots: 30, heal: 0 };
    const pairs = (n: number) => ({ work: 0, carry: 0, move: n, ranged: n });
    assert.deepEqual(guardCrew(5000, melee, 2), { body: pairs(3), count: 1 });
    assert.deepEqual(guardCrew(5000, ranged, 2), { body: pairs(4), count: 1 });
    assert.deepEqual(guardCrew(600, ranged, 2), { body: pairs(3), count: 2 }, "two in turn");
    assert.isNull(guardCrew(500, ranged, 2), "a remote is not worth four guards");
    assert.deepEqual(guardCrew(500, ranged, 8), { body: pairs(2), count: 2 }, "home is");
    assert.isNull(guardCrew(300, melee, 8), "single pairs never win");
    assert.deepEqual(guardCrew(800, { ...melee, heal: 60 }, 8), { body: pairs(4), count: 2 }, "pair outruns the heal");
    assert.isNull(guardCrew(800, { ...melee, heal: 60 }, 1), "healing that outruns one guard");
    assert.isNull(guardCrew(800, { ...melee, heal: 320 }, 8), "healing that outruns all guards");
  });

  it("sizes workman bodies: survival floor at 200, units of 250, cap at 5", () => {
    assert.isNull(workmanBody(199), "below the floor nothing is buyable");
    assert.deepEqual(workmanBody(200), { work: 1, carry: 1, move: 1 });
    assert.deepEqual(workmanBody(249), { work: 1, carry: 1, move: 1 });
    assert.deepEqual(workmanBody(250), { work: 1, carry: 1, move: 2 });
    assert.deepEqual(workmanBody(550), { work: 2, carry: 2, move: 4 });
    assert.deepEqual(workmanBody(9999), { work: 5, carry: 5, move: 10 }, "5-unit cap");
  });

  it("sizes miners: floor [1W,1M] at 150, WORK capped at saturation", () => {
    assert.isNull(minerBody(149));
    assert.deepEqual(minerBody(150), { work: 1, carry: 0, move: 1 });
    assert.deepEqual(minerBody(300), { work: 2, carry: 0, move: 1 });
    assert.deepEqual(minerBody(550), { work: 5, carry: 0, move: 1 });
    assert.deepEqual(minerBody(9999), { work: 5, carry: 0, move: 1 }, "a sixth WORK mines nothing");
  });

  it("sizes miners for the walk: MOVE is bought once it pays for itself in digging time", () => {
    assert.deepEqual(minerBody(800, 10, 20), { work: 5, carry: 0, move: 1 }, "beside home one MOVE is enough");
    assert.deepEqual(minerBody(800, 10, 277), { work: 5, carry: 0, move: 5 }, "live W4S28 to W1S27");
    assert.deepEqual(minerBody(550, 10, 277), { work: 4, carry: 0, move: 2 }, "WORK gives way when both do not fit");
    assert.deepEqual(carryingMinerBody(850, 10, 1, 277), { work: 5, carry: 1, move: 5 });
    assert.isNull(minerBody(800, 10, 1500), "nothing arrives alive");
  });

  for (const rate of [5, 10]) {
    for (const budget of [300, 550, 800, 1300]) {
      for (const walk of [0, 20, 60, 120, 277, 450]) {
        it(`the miner for a ${rate} e/t source, ${budget} energy and ${walk} tiles is the best scoreMine knows, within 0.05 e/t`, () => {
          const net = (body: BodyShape): number => {
            const score = scoreMine(body, scoreSpawn(body, walk).arrivalTtl ?? 0, rate);
            return score.ok ? score.value : 0;
          };
          let best = 0;
          for (let work = 1; work <= 5; work++) {
            for (let move = 1; move <= work; move++) {
              const body = { work, carry: 0, move };
              if (bodyCost(body) <= budget) best = Math.max(best, net(body));
            }
          }
          assert.isAtLeast(net(minerBody(budget, rate, walk)!), best - 0.05);
        });
      }
    }
  }

  it("sizes mobile settling miners: 1:1 MOVE floor [1W,1M] at 150, capped at 5W5M", () => {
    assert.isNull(mobileMinerBody(149));
    assert.deepEqual(mobileMinerBody(150), { work: 1, carry: 0, move: 1 });
    assert.deepEqual(mobileMinerBody(300), { work: 2, carry: 0, move: 2 });
    assert.deepEqual(mobileMinerBody(550), { work: 3, carry: 0, move: 3 });
    assert.deepEqual(mobileMinerBody(750), { work: 5, carry: 0, move: 5 });
    assert.deepEqual(mobileMinerBody(9999), { work: 5, carry: 0, move: 5 }, "capped at saturation");
  });

  it("sizes a carrying miner: one CARRY, the rest of the budget on WORK up to saturation", () => {
    assert.isNull(carryingMinerBody(199));
    assert.deepEqual(carryingMinerBody(300), { work: 2, carry: 1, move: 1 });
    assert.deepEqual(carryingMinerBody(500), { work: 4, carry: 1, move: 1 }, "a no-container miner spends on WORK");
    assert.deepEqual(carryingMinerBody(650), { work: 5, carry: 1, move: 1 }, "the link miner");
    assert.deepEqual(carryingMinerBody(9999), { work: 5, carry: 1, move: 1 });
  });

  it("sizes a post miner: born where it stands, so no MOVE; one CARRY to hand over with", () => {
    assert.deepEqual(postMinerBody(300), { work: 2, carry: 1, move: 0 });
    assert.deepEqual(postMinerBody(550), { work: 5, carry: 1, move: 0 });
    assert.deepEqual(postMinerBody(2000), { work: 5, carry: 1, move: 0 }, "a source needs no more than five");
    assert.isNull(postMinerBody(100));
  });

  it("sizes haulers: paired C+M, floor at 100, 25-pair part cap", () => {
    assert.isNull(haulerBody(99));
    assert.deepEqual(haulerBody(100), { work: 0, carry: 1, move: 1 });
    assert.deepEqual(haulerBody(550), { work: 0, carry: 5, move: 5 });
    assert.deepEqual(haulerBody(99999), { work: 0, carry: 25, move: 25 }, "50-part body limit");
  });

  it("sizes upgraders: floor [1W,1C,1M] at 200, WORK capped at the RCL8 throttle, MOVE by the walk from 15 tiles, 2C for >=10W at budget >= 5000", () => {
    assert.isNull(upgraderBody(199));
    assert.deepEqual(upgraderBody(200), { work: 1, carry: 1, move: 1 });
    assert.deepEqual(upgraderBody(300), { work: 2, carry: 1, move: 1 });
    assert.deepEqual(upgraderBody(550), { work: 4, carry: 1, move: 1 });
    assert.deepEqual(upgraderBody(1550), { work: 14, carry: 1, move: 1 });
    assert.deepEqual(upgraderBody(1600), { work: 15, carry: 1, move: 1 });
    assert.deepEqual(upgraderBody(1650), { work: 15, carry: 1, move: 1 });
    assert.deepEqual(upgraderBody(2300), { work: 15, carry: 1, move: 1 });
    assert.deepEqual(upgraderBody(4999, 15), { work: 15, carry: 1, move: 1 });
    assert.deepEqual(upgraderBody(5000, 9), { work: 9, carry: 1, move: 1 });
    assert.deepEqual(upgraderBody(5000, 10), { work: 10, carry: 2, move: 1 });
    assert.deepEqual(upgraderBody(5600), { work: 15, carry: 2, move: 1 });
    assert.deepEqual(upgraderBody(10300), { work: 15, carry: 2, move: 1 });
    assert.deepEqual(upgraderBody(12300), { work: 15, carry: 2, move: 1 });
    assert.deepEqual(upgraderBody(12900, 14), { work: 14, carry: 2, move: 1 });
    assert.deepEqual(upgraderBody(99999), { work: 15, carry: 2, move: 1 }, "no body outdrinks a controller");
    assert.deepEqual(upgraderBody(5600, 15, 14), { work: 15, carry: 2, move: 1 });
    assert.deepEqual(upgraderBody(5600, 15, 15), { work: 15, carry: 2, move: 2 });
    assert.deepEqual(upgraderBody(5600, 14, 14), { work: 14, carry: 2, move: 1 });
    assert.deepEqual(upgraderBody(5600, 14, 15), { work: 14, carry: 2, move: 2 });
    assert.deepEqual(upgraderBody(5600, 12, 21), { work: 12, carry: 2, move: 2 });
    assert.deepEqual(upgraderBody(5600, 11, 21), { work: 11, carry: 2, move: 2 });
    assert.deepEqual(upgraderBody(1500, 14, 21), { work: 14, carry: 1, move: 1 });
    assert.deepEqual(upgraderBody(1550, 14, 21), { work: 14, carry: 1, move: 2 });
    assert.deepEqual(upgraderBody(1600, 15, 15), { work: 15, carry: 1, move: 1 });
    assert.deepEqual(upgraderBody(1650, 15, 15), { work: 15, carry: 1, move: 2 });
    for (const budget of [200, 1650, 2300, 4999, 5000, 5600, 12900]) {
      for (let maxWork = 1; maxWork <= 15; maxWork++) {
        for (const walk of [undefined, 14, 15, 30, 50, 100]) {
          const body = upgraderBody(budget, maxWork, walk)!;
          assert.isAtMost(bodyCost(body), budget, `budget=${budget} maxWork=${maxWork} walk=${walk}`);
          assert.isAtMost(partCount(body), 50, `budget=${budget} maxWork=${maxWork} walk=${walk}`);
        }
      }
    }
  });

  it("sizes haulers to route AND flow: the 24-CARRY body on a sliver route dies here", () => {
    // #148's law applied at the body, not just the fleet: the pairs a
    // flow needs over a round trip, capped by budget and the part limit.
    assert.deepEqual(haulerBodyFor(10, 10, 550), { work: 0, carry: 4, move: 4 }, "4 CARRY moves 10 e/t over 10 tiles");
    assert.deepEqual(haulerBodyFor(2, 5, 550), { work: 0, carry: 1, move: 1 }, "a sliver flow buys the floor body");
    assert.deepEqual(haulerBodyFor(10, 25, 550), { work: 0, carry: 5, move: 5 }, "budget caps what the route wants");
    assert.deepEqual(haulerBodyFor(100, 30, 99999), { work: 0, carry: 25, move: 25 }, "50-part body limit");
    assert.isNull(haulerBodyFor(10, 10, 99), "below the pair floor nothing is buyable");
    assert.isNull(haulerBodyFor(0, 10, 550), "no flow, no body");
  });

  it("reprices the roaded gait: 2C per MOVE, 75e per CARRY against 100 unpaved", () => {
    assert.deepEqual(haulerBodyFor(10, 10, 550, true), { work: 0, carry: 4, move: 2 }, "same 4 CARRY, half the MOVE");
    assert.deepEqual(haulerBodyFor(2, 5, 550, true), { work: 0, carry: 2, move: 1 }, "the floor unit is 2C1M");
    assert.deepEqual(haulerBodyFor(200, 40, 99999, true), { work: 0, carry: 32, move: 16 }, "48-part cap");
  });

  it("splits multi-hauler fleets evenly instead of cloning max-sized bodies", () => {
    assert.deepEqual(haulerFleetFor(10, 20, 1300), { body: { work: 0, carry: 8, move: 8 }, count: 1 });
    assert.deepEqual(haulerFleetFor(10, 64, 5600), { body: { work: 0, carry: 13, move: 13 }, count: 2 });
    assert.deepEqual(haulerFleetFor(10, 79, 5600), { body: { work: 0, carry: 16, move: 16 }, count: 2 });
    assert.deepEqual(haulerFleetFor(10, 35, 1300), { body: { work: 0, carry: 7, move: 7 }, count: 2 });
    assert.deepEqual(haulerFleetFor(10, 85, 5600, true), { body: { work: 0, carry: 18, move: 9 }, count: 2 });
    assert.deepEqual(haulerFleetFor(10, 61, 5600, false, false, 64), { body: { work: 0, carry: 25, move: 25 }, count: 1 });
    assert.deepEqual(haulerFleetFor(40, 13, 1300, false, false, 13, false), { body: { work: 0, carry: 13, move: 13 }, count: 2 });
    assert.isNull(haulerFleetFor(10, 20, 99));
    assert.isNull(haulerFleetFor(0, 20, 5600));
  });

  it("sizes builders: W-heavy at a fed site, floor at 200, capped at 10 WORK", () => {
    assert.isNull(builderBody(199));
    assert.deepEqual(builderBody(200), { work: 1, carry: 1, move: 1 });
    assert.deepEqual(builderBody(550), { work: 4, carry: 1, move: 1 });
    assert.deepEqual(builderBody(99999), { work: 10, carry: 1, move: 1 }, "one 10W body absorbs 50 e/t");
  });

  it("sizes a builder to its site: the cheapest body that burns the energy on offer", () => {
    assert.isNull(builderBodyFor(199, 5, 20));
    const starved = builderBodyFor(800, 5, 2)!;
    const fed = builderBodyFor(800, 5, 20)!;
    assert.isAtLeast(buildRate(starved, 5), 2, "burns what it is given");
    assert.isBelow(bodyCost(starved), bodyCost(fed), "a trickle buys a small builder");
    assert.isAbove(buildRate(fed, 5), buildRate(builderBody(800)!, 5), "beats the parked W-heavy body on a walk");
  });

  it("sizes a builder to its site: a far site trades WORK for MOVE", () => {
    const near = builderBodyFor(800, 5, 20)!;
    const far = builderBodyFor(800, 25, 20)!;
    assert.isAbove(far.move / (far.work + far.carry), near.move / (near.work + near.carry));
  });

  it("scales high-budget builders up to 10W10C from 5000e while capping RCL2-6 at 5W6C", () => {
    const small = builderBodyFor(5600, 2, 1)!;
    const rcl6 = builderBodyFor(2300, 4, 60)!;
    const spawn2 = builderBodyFor(5600, 3, 60)!;
    assert.isAtMost(bodyCost(small), 500, "a trickle road site stays small even at RCL7 budget");
    assert.isAtMost(rcl6.work, 5, `RCL6 budget stays capped at 5W, got ${rcl6.work}W${rcl6.carry}C${rcl6.move}M`);
    assert.isAtMost(rcl6.carry, 6, `RCL6 budget stays capped at 6C, got ${rcl6.work}W${rcl6.carry}C${rcl6.move}M`);
    assert.isAtLeast(spawn2.work, 10, `expected 10W for RCL7 Spawn2, got ${spawn2.work}W${spawn2.carry}C${spawn2.move}M`);
    assert.isAtLeast(spawn2.carry, 10, `expected 10C for RCL7 Spawn2, got ${spawn2.work}W${spawn2.carry}C${spawn2.move}M`);
    assert.isAtMost(spawn2.work + spawn2.carry + spawn2.move, 50);
    assert.isAtLeast(buildRate(spawn2, 3), 25, "RCL7 Spawn2 builder sustains high throughput");
  });

  it("sizes tenders: paired C+M, floor at 100, capped small — the estate is compact", () => {
    assert.isNull(tenderBody(99));
    assert.deepEqual(tenderBody(100), { work: 0, carry: 1, move: 1 });
    assert.deepEqual(tenderBody(9999), { work: 0, carry: 2, move: 2 });
  });

  it("sizes fillers: two trips refill the whole estate, floor at 100, capped at 8 pairs", () => {
    assert.isNull(fillerBody(99, 550));
    assert.deepEqual(fillerBody(9999, 800), { work: 0, carry: 8, move: 8 });
    assert.deepEqual(fillerBody(550, 800), { work: 0, carry: 5, move: 5 }, "budget bound");
    assert.deepEqual(fillerBody(9999, 12900), { work: 0, carry: 8, move: 8 });
    assert.deepEqual(fillerBody(100, 300), { work: 0, carry: 1, move: 1 });
  });

  it("scales filler headcount with extension estate and spawn count, keeping one at RCL2-3 and capping at 2", () => {
    const f8 = fillerBody(9999, 1300)!;
    assert.equal(fillerCount(f8, 550, 1, 50), 1, "RCL2 5 exts");
    assert.equal(fillerCount(f8, 800, 1, 50), 1, "RCL3 10 exts");
    assert.equal(fillerCount(f8, 1300, 1, 50), 2, "RCL4 20 exts");
    assert.equal(fillerCount(f8, 2300, 1, 50), 2, "RCL6 40 exts");
    assert.equal(fillerCount(f8, 5300, 1, 100), 2, "RCL7 1 spawn");
    assert.equal(fillerCount(f8, 5300, 2, 100), 2, "RCL7 2 spawns");
    assert.equal(fillerCount(f8, 12300, 1, 200), 2, "RCL8 1 spawn");
    assert.equal(fillerCount(f8, 12300, 3, 200), 2, "RCL8 3 spawns, capped at 2 for full 8C8M fillers");
  });

  it("keeps fillerCount monotonic and at 1 for RCL2-3 (5..10 extensions) when sized from room estate", () => {
    let prev = 0;
    for (let exts = 5; exts <= 60; exts++) {
      const extCap = exts <= 40 ? 50 : exts <= 50 ? 100 : 200;
      const estate = 300 + exts * extCap;
      const body = fillerBody(estate, estate)!;
      const count = fillerCount(body, estate, 1, extCap);
      if (exts <= 10) {
        assert.equal(count, 1, `1-spawn ${exts} exts (${estate}e, ${body.carry}C) should need 1 filler`);
      }
      assert.isAtLeast(count, prev, `fillerCount dropped from ${prev} to ${count} at ${exts} exts (${estate}e)`);
      assert.isAtMost(count, 2, `fillerCount capped at 2 at ${exts} exts`);
      prev = count;
    }
    const rcl4 = fillerBody(1300, 1300)!;
    const rcl6 = fillerBody(2300, 2300)!;
    const rcl7s1 = fillerBody(5300, 5300)!;
    const rcl7s2 = fillerBody(5600, 5600)!;
    const rcl8s1 = fillerBody(12300, 12300)!;
    const rcl8s3 = fillerBody(12900, 12900)!;
    assert.equal(fillerCount(rcl4, 1300, 1, 50), 2, "RCL4 20 exts");
    assert.equal(fillerCount(rcl6, 2300, 1, 50), 2, "RCL6 40 exts");
    assert.equal(fillerCount(rcl7s1, 5300, 1, 100), 2, "RCL7 1 spawn");
    assert.equal(fillerCount(rcl7s2, 5600, 2, 100), 2, "RCL7 2 spawns");
    assert.equal(fillerCount(rcl8s1, 12300, 1, 200), 2, "RCL8 1 spawn");
    assert.equal(fillerCount(rcl8s3, 12900, 3, 200), 2, "RCL8 3 spawns");
    assert.equal(fillerCount(fillerBody(400, 550)!, 550, 1, 50), 1, "RCL2 4C4M dip stays at 1 filler");
    assert.equal(fillerCount(fillerBody(400, 12900)!, 12900, 3, 200), 2, "3-spawn cold-recovery capped at 2 fillers");
  });

  it("scales fillerCount down to 1 when explicit demandEt fits inside one filler's capacity", () => {
    const f8 = fillerBody(2300, 2300)!;
    assert.equal(fillerCount(f8, 2300, 1, 50, 6, 2.85), 1, "1-src W0N0 low demand needs 1 filler");
    assert.equal(fillerCount(f8, 2300, 1, 50, 6, 4.3), 1, "2-src low demand needs 1 filler");
    assert.equal(fillerCount(f8, 2300, 1, 50, 6, 19), 1, "demand right under 19.05 e/t needs 1 filler");
    assert.equal(fillerCount(f8, 2300, 1, 50, 6, 20), 2, "demand over 19.05 e/t needs 2 fillers");
    assert.equal(fillerCount(f8, 2300, 1, 50, 6, 100), 2, "capped at 2 even above spawn ceiling");
    assert.equal(fillerCount(f8, 2300, 1, 50, 6), 2, "default keeps saturated 2-filler contract");
  });

  it("every derived body fits its budget", () => {
    for (let budget = 100; budget <= 2000; budget += 50) {
      const bodies = [
        workmanBody(budget),
        minerBody(budget),
        carryingMinerBody(budget),
        repairerBody(budget),
        haulerBody(budget),
        haulerBodyFor(7, 15, budget),
        builderBody(budget),
        builderBodyFor(budget, 5, 20),
        builderBodyFor(budget, 25, 50),
        upgraderBody(budget),
        tenderBody(budget),
        fillerBody(budget, 2300)
      ];
      for (const body of bodies) {
        if (body) assert.isAtMost(bodyCost(body), budget, `budget ${budget}`);
      }
    }
  });

  it("sizes the port tender to its trunk's flow: parked 2-tick cycle, floor 1 CARRY, cap one volley", () => {
    // The throat (Addendum 4, v1's porttender): parked between buffer
    // and link, CARRY covers 2·flow; one whole volley is the cap —
    // staging more than 800 per cycle cannot outrun the cooldown.
    assert.deepEqual(portTenderBody(10), { work: 0, carry: 1, move: 1 }, "a trickle trunk gets the floor throat");
    assert.deepEqual(portTenderBody(30), { work: 0, carry: 2, move: 1 });
    assert.deepEqual(portTenderBody(80), { work: 0, carry: 4, move: 1 });
    assert.deepEqual(portTenderBody(9999), { work: 0, carry: 16, move: 1 }, "one volley per cycle is the cap");
  });

  it("sizes the hub service body per SENDER: v1's concurrency law, 4 CARRY each", () => {
    // t72819265 A/B: "one creep working harder cannot cover two senders
    // arriving at once" — the hub scales in CREEPS per sender, small each.
    assert.deepEqual(hubServiceBody(), { work: 0, carry: 4, move: 1 });
  });

  it("caps a link-fed hauler at the landing quantum — spec 45 leg 3 by name, roaded included", () => {
    // Measured in v1: 978–1,851e bodies into an 800-cap port stood 2–3
    // volley cycles per trip. Surplus CARRY buys standing time at the
    // port, never throughput; walking routes stay uncapped.
    assert.deepEqual(haulerBodyFor(100, 30, 99999, false, true), { work: 0, carry: 16, move: 16 });
    assert.deepEqual(haulerBodyFor(200, 40, 99999, true, true), { work: 0, carry: 16, move: 8 }, "roaded gait, same quantum");
    assert.deepEqual(haulerBodyFor(10, 10, 550, false, true), { work: 0, carry: 4, move: 4 }, "under the cap the route law rules");
    assert.deepEqual(haulerBodyFor(100, 30, 99999), { work: 0, carry: 25, move: 25 }, "a walking route keeps the body limit");
  });

  it("pins #148's route law: CARRY from flow and round-trip distance", () => {
    assert.equal(carryPartsFor(10, 10), 4, "10 e/t over 10 tiles");
    assert.equal(carryPartsFor(10, 25), 10, "10 e/t over 25 tiles");
    // The X6 incident by name: a 1.7-CARRY route never justifies 24 CARRY.
    assert.equal(carryPartsFor(2, 21), 2);
  });

  it("sizes the post teller to hub link flow with 4C low-flow floor and 16C (800e) cap", () => {
    assert.isNull(tellerBody(50, 49));
    assert.deepEqual(tellerBody(0, 1800), { work: 0, carry: 4, move: 0 }, "zero-flow keeps 4C");
    assert.deepEqual(tellerBody(10, 1800), { work: 0, carry: 4, move: 0 }, "low-flow keeps 4C");
    assert.deepEqual(tellerBody(15, 1800), { work: 0, carry: 4, move: 0 }, "15 e/t keeps 4C");
    assert.deepEqual(tellerBody(20, 1800), { work: 0, carry: 4, move: 0 }, "20 e/t keeps 4C");
    assert.deepEqual(tellerBody(10, 300), { work: 0, carry: 4, move: 0 }, "low-flow cold recovery fits 200e");
    assert.deepEqual(tellerBody(40, 12900), { work: 0, carry: 16, move: 0 }, "40 e/t outbound link sizes to 16C");
    assert.deepEqual(tellerBody(112, 300), { work: 0, carry: 6, move: 0 }, "high-flow cold recovery fits 300e spawn regen");
    assert.deepEqual(tellerBody(112, 500), { work: 0, carry: 10, move: 0 }, "intermediate budget caps at affordable CARRY");
    assert.deepEqual(tellerBody(112, 12900), { work: 0, carry: 16, move: 0 }, "high-flow drains one 800e volley per tick");
  });

  it("scales repairerBody down to 1W1C1M on low-decay networks while leaving omitted/high decay unchanged", () => {
    assert.isNull(repairerBody(199, 22.5));
    assert.deepEqual(repairerBody(200, 22.5), { work: 1, carry: 1, move: 1 });
    assert.deepEqual(repairerBody(2300, 22.5), { work: 1, carry: 1, move: 1 });
    assert.deepEqual(repairerBody(2300, 49.9), { work: 1, carry: 1, move: 1 });
    assert.deepEqual(repairerBody(2300, 50), { work: 2, carry: 2, move: 4 });
    assert.deepEqual(repairerBody(2300, 120), { work: 2, carry: 2, move: 4 });
    assert.deepEqual(repairerBody(2300), { work: 2, carry: 2, move: 4 });
    assert.deepEqual(repairerBody(300), { work: 1, carry: 2, move: 2 });
    assert.isNull(repairerBody(299));
  });
});

describe("sizing: the hunter of a keeper room", () => {
  const [RCL6, RCL7] = [2300, 5600];
  const price = (b: FighterShape): number => bodyCost(b) + b.attack * 80 + b.heal * 250;
  const fighter = (attack: number, heal: number): FighterShape => ({ work: 0, carry: 0, move: attack + heal, attack, heal });
  const LAPS = [60, 144, 200];

  it("RCL6 cannot buy one and RCL7 can, for one source or three", () => {
    for (const lairs of [1, 2, 3]) {
      for (const lap of LAPS) {
        assert.isNull(hunterBody(RCL6, lairs, lap));
        const body = hunterBody(RCL7, lairs, lap)!;
        assert.isAtMost(price(body), RCL7);
        assert.isAtMost(body.move + body.attack + body.heal, 50);
        assert.isAtLeast(body.move, body.attack + body.heal, "slower than a tile a tick");
        assert.isTrue(fitToHunt(body));
      }
    }
  });

  it("keeps up with its keepers: each is out under 5% of the time", () => {
    for (const lap of LAPS) assert.isBelow(keeperOutShare(hunterBody(RCL7, 3, lap)!, 3, lap / 3), 0.05);
  });

  it("a longer round buys more healing", () => {
    assert.isAbove(hunterBody(RCL7, 3, 200)!.heal, hunterBody(RCL7, 3, 60)!.heal);
  });

  it("too few ATTACK lose the duel, and a wounded hunter must rest first", () => {
    assert.equal(keeperDuel(fighter(8, 4)).lost, Infinity);
    assert.equal(keeperOutShare(fighter(8, 4), 3, 50), 1);
    assert.isTrue(fitToHunt(fighter(18, 6)));
    assert.isFalse(fitToHunt(fighter(18, 6), 2000));
  });
});

describe("the round of a hunter", () => {
  const HOPS = [
    [0, 45, 90],
    [45, 0, 65],
    [90, 65, 0]
  ];

  it("clears the lair on its way before the far one that is due sooner", () => {
    // Walking past the middle one to the far one, and back for it, cost a source 1,000 energy.
    assert.equal(nextLair([285, 84, 12], HOPS[0], HOPS, 15), 1);
  });

  it("goes for a keeper that stands before one that is not yet out", () => {
    assert.equal(nextLair([285, 200, 0], HOPS[0], HOPS, 15), 2);
  });

  it("goes on round when nothing presses", () => {
    assert.equal(nextLair([285, 100, 185], HOPS[0], HOPS, 15), 1);
  });
});

describe("sizing: the miner of a 4,000 source", () => {
  it("beside keepers digs a refill out with 80 ticks to spare, and pays for no WORK beyond that", () => {
    const body = richMinerBody(5600, 0.6, "keepers")!;
    assert.isAtMost(4000 / (2 * body.work), 220);
    assert.isAbove(4000 / (2 * (body.work - 1)), 220);
    assert.equal(body.move, Math.ceil(body.work / 2));
  });

  it("needs less WORK where nothing drives it off", () => {
    const body = richMinerBody(5600, 0.6, "calm")!;
    assert.isAtMost(4000 / (2 * body.work), 280);
    assert.isBelow(body.work, richMinerBody(5600, 0.6, "keepers")!.work);
  });

  it("buys more WORK as the digging itself gets dear", () => {
    assert.isAbove(richMinerBody(5600, 3, "keepers")!.work, richMinerBody(5600, 0.6, "keepers")!.work);
  });

  it("is not built from a budget that cannot keep up", () => {
    assert.isNull(richMinerBody(800, 0.6, "keepers"));
  });
});

describe("sizing: the claimer of a room Invaders still hold", () => {
  const cost = (plan: { body: { claim: number }; lives: number }): number => plan.lives * plan.body.claim * 650;

  it("is one CLAIM for a free room", () => {
    const plan = claimerFor(5000, { held: 0, walk: 100, gainEt: 20 })!;
    assert.deepEqual(plan.body, { work: 0, carry: 0, move: 1, claim: 1 });
    assert.equal(plan.lives, 1);
    assert.isFalse(plan.waits);
  });

  it("takes n ticks more off a tick with n CLAIM, so it opens 1,840 ticks sooner in the case seen live (W6S23)", () => {
    const plan = claimerFor(1300, { held: 2891, walk: 113, gainEt: 20 })!;
    assert.equal(plan.body.claim, 2);
    assert.equal(plan.lives, 2);
    assert.approximately(plan.opensIn, 1050, 15);
  });

  it("buys CLAIM until the next one costs more than the ticks it saves", () => {
    const job = { held: 3000, walk: 50, gainEt: 20 };
    const plan = claimerFor(12900, job)!;
    const worth = (p: { opensIn: number; body: { claim: number }; lives: number }): number => -job.gainEt * p.opensIn - cost(p);
    for (let budget = 650; budget <= 12900; budget += 650) {
      assert.isAtLeast(worth(plan), worth(claimerFor(budget, job)!) - 1e-6, `budget ${budget}`);
    }
    assert.isBelow(plan.body.claim, 19, "more is affordable, but not worth it");
  });

  it("waits the timer out when a long walk leaves a body too little time to pay for itself", () => {
    const plan = claimerFor(650, { held: 3000, walk: 570, gainEt: 10 })!;
    assert.isTrue(plan.waits);
    assert.equal(plan.opensIn, 3000);
  });

  it("is none when nobody gets there alive or can be bought", () => {
    assert.isNull(claimerFor(1300, { held: 3000, walk: 600, gainEt: 20 }));
    assert.isNull(claimerFor(600, { held: 0, walk: 10, gainEt: 20 }));
  });
});
