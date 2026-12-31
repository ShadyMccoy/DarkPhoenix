import { Variance, crewShortfalls, describeCrewShortfalls } from "../../src/ops/ledger";
import { assert } from "chai";

function crewRow(id: string, planned: number, actual: number): Variance {
  return {
    id,
    kind: "spawn",
    good: "crew",
    at: "spawn:W0N0",
    planned,
    actual,
    ratio: planned > 0 ? actual / planned : 0,
    also: [],
    wantedBodies: 0,
    bodies: 0,
    plannedEnergy: 0,
    spentEnergy: 0,
    plannedCpu: 0,
    cpu: 0,
    idlePct: 0,
    waitTicks: 0,
    jamTicks: 0
  };
}

function nonCrewRow(id: string, planned: number, actual: number): Variance {
  return {
    ...crewRow(id, planned, actual),
    kind: "mine",
    good: "energy"
  };
}

describe("crew-shortfall-log", () => {
  it("returns empty array and undefined summary when there are no shortfalls", () => {
    assert.deepEqual(crewShortfalls(undefined), []);
    assert.isUndefined(describeCrewShortfalls(undefined));
    const healthy: Record<string, Variance[]> = {
      W0N0: [crewRow("spawn:mine:a", 1, 1), crewRow("spawn:haul:b", 1.5, 2), nonCrewRow("mine:a", 10, 2)]
    };
    assert.deepEqual(crewShortfalls(healthy), []);
    assert.isUndefined(describeCrewShortfalls(healthy));
  });

  it("ranks rooms by total crew shortfall descending and ignores non-crew rows and surpluses", () => {
    const byRoom: Record<string, Variance[]> = {
      W0N0: [crewRow("spawn:repair:W0N0", 1, 0.72), crewRow("spawn:mine:a", 1, 1.2)],
      W1N0: [
        crewRow("spawn:upgrade:u", 2, 1.1),
        crewRow("spawn:fill:f", 2, 1.5),
        nonCrewRow("mine:x", 10, 1)
      ],
      W2N0: [crewRow("spawn:mine:m", 1, 0.5)]
    };
    const ranked = crewShortfalls(byRoom);
    assert.deepEqual(
      ranked.map(r => r.room),
      ["W1N0", "W2N0", "W0N0"]
    );
    assert.closeTo(ranked[0].shortfall, 1.4, 1e-9);
    assert.equal(ranked[0].ops, 2);
    assert.equal(ranked[0].worstOp, "spawn:upgrade:u");
    assert.closeTo(ranked[0].worstShortfall, 0.9, 1e-9);

    const line = describeCrewShortfalls(byRoom);
    assert.equal(
      line,
      "[CREW] W1N0 -1.40 (2 ops, worst spawn:upgrade:u -0.90) | " +
        "W2N0 -0.50 (1 ops, worst spawn:mine:m -0.50) | " +
        "W0N0 -0.28 (1 ops, worst spawn:repair:W0N0 -0.28)"
    );
  });

  it("breaks ties alphabetically by room name and respects limit", () => {
    const byRoom: Record<string, Variance[]> = {
      W2N0: [crewRow("spawn:b", 1, 0.5)],
      W1N0: [crewRow("spawn:a", 1, 0.5)],
      W0N0: [crewRow("spawn:c", 2, 1)]
    };
    const limited = crewShortfalls(byRoom, 2);
    assert.deepEqual(
      limited.map(r => r.room),
      ["W0N0", "W1N0"]
    );
    assert.equal(
      describeCrewShortfalls(byRoom, 2),
      "[CREW] W0N0 -1.00 (1 ops, worst spawn:c -1.00) | W1N0 -0.50 (1 ops, worst spawn:a -0.50)"
    );
    assert.isUndefined(describeCrewShortfalls(byRoom, 0));
  });
});
