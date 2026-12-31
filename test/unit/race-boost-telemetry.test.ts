/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { readBoostTelemetry, readCredits, formatBoostSummary, race } = require("../../scripts/race-rcl8");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { add3x3v2, CORNER } = require("../sim/world3x3v2");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { syntheticMarket, resolveMarket } = require("../sim/market");

const NOOP = "module.exports.loop = function() {};\n";

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const v of Object.values(obj as Record<string, unknown>)) deepFreeze(v);
  }
  return obj;
}

describe("race-boost-telemetry (readBoostTelemetry, credits, compact summary)", function () {
  this.timeout(15000);

  it("returns zero counts and empty maps for empty/RCL5 goal rooms without zero keys", () => {
    const sim = deepFreeze({
      user: { _id: "u1", money: 0 },
      roomObjects: {
        c1: { _id: "c1", type: "controller", room: "W0N1", user: "u1", level: 5 },
        s1: { _id: "s1", type: "storage", room: "W0N1", user: "u1", store: { energy: 50000, H: 999 } },
        cr1: {
          _id: "cr1",
          type: "creep",
          room: "W0N1",
          user: "u1",
          hits: 300,
          body: [
            { type: "work", hits: 100 },
            { type: "carry", hits: 100 },
            { type: "move", hits: 100 }
          ]
        }
      }
    });

    const out = readBoostTelemetry(sim, ["W0N1", "W1N0"]);
    assert.deepEqual(out, {
      terminals: 0,
      labs: 0,
      boostedCreeps: 0,
      boostedParts: 0,
      byCompound: {},
      minerals: {},
      byRoom: {
        W0N1: { terminals: 0, labs: 0, boostedCreeps: 0, boostedParts: 0, byCompound: {}, minerals: {} },
        W1N0: { terminals: 0, labs: 0, boostedCreeps: 0, boostedParts: 0, byCompound: {}, minerals: {} }
      }
    });
  });

  it("aggregates terminal and lab non-energy minerals, ignores energy/zero/negative values, and excludes non-goal or foreign objects", () => {
    const sim = deepFreeze({
      user: { _id: "u1", money: 250000 },
      roomObjects: {
        t1: { _id: "t1", type: "terminal", room: "W0N1", user: "u1", store: { energy: 100000, GH: 3000, H: 500, O: 0, Z: -10 } },
        l1: { _id: "l1", type: "lab", room: "W0N1", user: "u1", store: { energy: 2000, GH: 1500, UO: 0 } },
        l2: { _id: "l2", type: "lab", room: "W1N2", user: "u1", store: { energy: 1000, UO: 600, X: 250 } },
        // Storage is intentionally not counted in terminal + lab mineral store telemetry.
        st1: { _id: "st1", type: "storage", room: "W0N1", user: "u1", store: { energy: 200000, K: 5000 } },
        // Non-goal room must be ignored.
        tOut: { _id: "tOut", type: "terminal", room: "W9N9", user: "u1", store: { energy: 5000, GH: 9999 } },
        lOut: { _id: "lOut", type: "lab", room: "W9N9", user: "u1", store: { XGH2O: 1000 } },
        // Foreign room objects must be ignored.
        tEnemy: { _id: "tEnemy", type: "terminal", room: "W0N1", user: "enemy", store: { X: 8888 } },
        lEnemy: { _id: "lEnemy", type: "lab", room: "W1N2", user: "enemy", store: { GH: 7777 } },
        nullObj: null
      }
    });

    const out = readBoostTelemetry(sim, ["W0N1", "W1N2"]);
    assert.equal(out.terminals, 1);
    assert.equal(out.labs, 2);
    assert.deepEqual(out.minerals, { GH: 4500, H: 500, UO: 600, X: 250 });
    assert.deepEqual(Object.keys(out.minerals), ["GH", "H", "UO", "X"], "sorted and compact");
    assert.notProperty(out.minerals, "energy");
    assert.notProperty(out.minerals, "O");
    assert.notProperty(out.minerals, "Z");
    assert.notProperty(out.minerals, "K");
    assert.notProperty(out.minerals, "XGH2O");

    assert.deepEqual(out.byRoom.W0N1, {
      terminals: 1,
      labs: 1,
      boostedCreeps: 0,
      boostedParts: 0,
      byCompound: {},
      minerals: { GH: 4500, H: 500 }
    });
    assert.deepEqual(out.byRoom.W1N2, {
      terminals: 0,
      labs: 1,
      boostedCreeps: 0,
      boostedParts: 0,
      byCompound: {},
      minerals: { UO: 600, X: 250 }
    });
    assert.notProperty(out.byRoom, "W9N9");
  });

  it("counts only alive boosted parts on owned goal-room creeps", () => {
    const sim = deepFreeze({
      user: { _id: "u1" },
      roomObjects: {
        // Mixed alive/dead boosted and unboosted parts.
        cBoost1: {
          _id: "cBoost1",
          type: "creep",
          room: "W0N1",
          user: "u1",
          hits: 300,
          body: [
            { type: "work", hits: 0, boost: "GH" }, // dead -> excluded
            { type: "work", hits: 100, boost: "GH" },
            { type: "work", hits: 50, boost: "GH" },
            { type: "carry", hits: 100 },
            { type: "move", hits: 100, boost: "ZO" }
          ]
        },
        // Only dead boosted parts -> excluded from both boostedParts and boostedCreeps.
        cDeadBoost: {
          _id: "cDeadBoost",
          type: "creep",
          room: "W0N1",
          user: "u1",
          hits: 100,
          body: [
            { type: "work", hits: 0, boost: "XGH2O" },
            { type: "move", hits: 100 }
          ]
        },
        // Creep with hits === 0 -> excluded.
        cZeroHits: {
          _id: "cZeroHits",
          type: "creep",
          room: "W1N2",
          user: "u1",
          hits: 0,
          body: [{ type: "work", hits: 100, boost: "UO" }]
        },
        // Healthy boosted creep in second goal room.
        cBoost2: {
          _id: "cBoost2",
          type: "creep",
          room: "W1N2",
          user: "u1",
          hits: 200,
          body: [
            { type: "work", hits: 100, boost: "UO" },
            { type: "work", hits: 100, boost: "UO" },
            { type: "work", hits: 100, boost: "GH" }
          ]
        },
        // Unboosted creep -> excluded.
        cPlain: {
          _id: "cPlain",
          type: "creep",
          room: "W1N2",
          user: "u1",
          hits: 200,
          body: [{ type: "work", hits: 100 }, { type: "move", hits: 100 }]
        },
        // Non-goal room boosted creep -> ignored.
        cOutside: {
          _id: "cOutside",
          type: "creep",
          room: "W5N5",
          user: "u1",
          hits: 100,
          body: [{ type: "work", hits: 100, boost: "XGH2O" }]
        },
        // Foreign boosted creep -> ignored.
        cEnemy: {
          _id: "cEnemy",
          type: "creep",
          room: "W0N1",
          user: "enemy",
          hits: 100,
          body: [{ type: "work", hits: 100, boost: "LH" }]
        }
      }
    });

    const out = readBoostTelemetry(sim, ["W0N1", "W1N2"]);
    assert.equal(out.boostedCreeps, 2);
    assert.equal(out.boostedParts, 6);
    assert.deepEqual(out.byCompound, { GH: 3, UO: 2, ZO: 1 });
    assert.deepEqual(Object.keys(out.byCompound), ["GH", "UO", "ZO"]);
    assert.equal(out.byRoom.W0N1.boostedCreeps, 1);
    assert.equal(out.byRoom.W0N1.boostedParts, 3);
    assert.deepEqual(out.byRoom.W0N1.byCompound, { GH: 2, ZO: 1 });
    assert.equal(out.byRoom.W1N2.boostedCreeps, 1);
    assert.equal(out.byRoom.W1N2.boostedParts, 3);
    assert.deepEqual(out.byRoom.W1N2.byCompound, { GH: 1, UO: 2 });
  });

  it("reads credits from sim.credits or sim.user.money and formats compact one-line summary", () => {
    assert.equal(readCredits({ credits: 1234.567 }), 1234.57);
    assert.equal(readCredits({ user: { money: 1000000000 } }), 1000000);
    assert.equal(readCredits({ user: {} }), null);

    assert.equal(
      formatBoostSummary({ labs: 0, terminals: 0, boostedCreeps: 0, byCompound: {}, minerals: {} }, null),
      "boosts: labs=0 term=0 creeps=0"
    );
    assert.equal(
      formatBoostSummary(
        { labs: 12, terminals: 4, boostedCreeps: 3, byCompound: { GH: 28, UO: 6, ZO: 0 }, minerals: { GH: 3000, X: 0 } },
        999500
      ),
      "boosts: labs=12 term=4 creeps=3 (GH:28,UO:6) min=[GH:3000] credits=999,500"
    );
  });

  it("attaches boosts (and credits when market is enabled) to race() result", () => {
    const sim = new FastSim({ botCode: NOOP, gclLevel: 30, logConsole: false, audit: true });
    add3x3v2(sim, { home: CORNER, rooms: [CORNER] });
    const market = syntheticMarket(resolveMarket("cheap"));
    market.open(sim, { setCredits: true });

    const res = race(sim, { maxSimTicks: 20, until: 20, skip: false, market });
    assert.isObject(res.boosts);
    assert.equal(res.boosts.labs, 0);
    assert.equal(res.boosts.terminals, 0);
    assert.equal(res.boosts.boostedCreeps, 0);
    assert.equal(res.boosts.boostedParts, 0);
    assert.deepEqual(res.boosts.byCompound, {});
    assert.deepEqual(res.boosts.minerals, {});
    assert.property(res.boosts.byRoom, CORNER);
    assert.equal(res.credits, 1000000);
  });
});
