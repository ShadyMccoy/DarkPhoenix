import { assert } from "chai";
import {
  CLAIM_REFRESH_MARGIN,
  CLAIMER_COST,
  Land,
  claimMineTargets,
  needsClaimRefresh,
  sponsorColonies
} from "../../src/ops/colonies";

const makeLand = (room: string, sources: number, owned: boolean): Land => ({
  room,
  controllerNodeId: `ctrl:${room}`,
  sources,
  owned
});

const roomsOf = (targets: Record<string, Land[]>): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const home of Object.keys(targets)) out[home] = targets[home].map(l => l.room);
  return out;
};

describe("CLAIM-MINE-PREREQ (claimMineTargets & needsClaimRefresh)", () => {
  const homes = [{ room: "W1N1", budget: CLAIMER_COST }];
  const dists: Record<string, number> = {
    W0N1: 40,
    W1N2: 35,
    W2N1: 120,
    W0N2: 45,
    W2N2: 60
  };
  const walk = (_home: string, land: Land): number | null => dists[land.room] ?? null;

  it("claim-shed-gcl3: picks W1N2 when slots=1 and W0N1 is owned+spawnless (sponsored)", () => {
    const lands = [makeLand("W0N1", 2, true), makeLand("W1N2", 2, false)];
    const sponsored = sponsorColonies(homes, lands, 1, walk);
    assert.deepEqual(
      Object.keys(sponsored).map(h => sponsored[h].room),
      ["W0N1"]
    );
    const targets = claimMineTargets(homes, lands, 1, walk, sponsored);
    assert.deepEqual(roomsOf(targets), { W1N1: ["W1N2"] });
  });

  it("deducts slots already reserved by unowned sponsored colonies", () => {
    const lands = [makeLand("W1N2", 2, false), makeLand("W0N2", 2, false), makeLand("W2N2", 2, false)];
    const sponsored = { W1N1: lands[0] };
    assert.deepEqual(roomsOf(claimMineTargets(homes, lands, 1, walk, sponsored)), {});
    assert.deepEqual(roomsOf(claimMineTargets(homes, lands, 2, walk, sponsored)), { W1N1: ["W0N2"] });
  });

  it("does not double-pick a sponsored room even when slots remain", () => {
    const lands = [makeLand("W1N2", 2, false), makeLand("W0N2", 2, false)];
    const sponsored = { W1N1: lands[0] };
    assert.deepEqual(roomsOf(claimMineTargets(homes, lands, 3, walk, sponsored)), { W1N1: ["W0N2"] });
  });

  it("respects slots <= 0, budget < CLAIMER_COST, and claimEnabled=false", () => {
    const lands = [makeLand("W1N2", 2, false)];
    assert.deepEqual(claimMineTargets(homes, lands, 0, walk), {});
    assert.deepEqual(claimMineTargets(homes, lands, -1, walk), {});
    assert.deepEqual(claimMineTargets([{ room: "W1N1", budget: CLAIMER_COST - 1 }], lands, 1, walk), {});
    assert.deepEqual(claimMineTargets(homes, lands, 1, walk, {}, { claimEnabled: false }), {});
  });

  it("skips unreachable, owned, zero-source, and blocked lands", () => {
    const lands = [
      makeLand("W9N9", 2, false),
      makeLand("W0N1", 2, true),
      makeLand("W1N2", 0, false),
      makeLand("W0N2", 2, false),
      makeLand("W2N2", 2, false)
    ];
    const targets = claimMineTargets(homes, lands, 3, walk, {}, { blocked: new Set(["W1N1", "W0N2"]) });
    assert.deepEqual(roomsOf(targets), { W1N1: ["W2N2"] });
  });

  it("prefers mined remote rooms over unmined rooms, then highest landWorth", () => {
    const lands = [makeLand("W1N2", 2, false), makeLand("W0N2", 2, false), makeLand("W2N2", 2, false)];
    const targets = claimMineTargets(homes, lands, 2, walk, {}, { miningRooms: new Set(["W2N2"]) });
    assert.deepEqual(roomsOf(targets), { W1N1: ["W2N2", "W1N2"] });
  });

  it("prefers highest landWorth across multiple sources and walks", () => {
    const lands = [makeLand("W1N2", 1, false), makeLand("W0N2", 2, false)];
    assert.deepEqual(roomsOf(claimMineTargets(homes, lands, 1, walk)), { W1N1: ["W0N2"] });
  });

  it("assigns to the closest able home and breaks ties deterministically", () => {
    const twoHomes = [
      { room: "H2", budget: CLAIMER_COST },
      { room: "H1", budget: CLAIMER_COST }
    ];
    const byHome: Record<string, Record<string, number>> = {
      H1: { R2: 50, R1: 50, R3: 20 },
      H2: { R2: 50, R1: 50, R3: 40 }
    };
    const multiWalk = (home: string, land: Land): number | null => byHome[home]?.[land.room] ?? null;
    const lands = [makeLand("R2", 2, false), makeLand("R1", 2, false), makeLand("R3", 2, false)];
    const targets = claimMineTargets(twoHomes, lands, 3, multiWalk);
    assert.deepEqual(roomsOf(targets), { H1: ["R3", "R1", "R2"] });

    const reversed = claimMineTargets([twoHomes[1], twoHomes[0]], [lands[2], lands[0], lands[1]], 3, multiWalk);
    assert.deepEqual(roomsOf(reversed), roomsOf(targets));
  });

  it("checks needsClaimRefresh boundary at walk + 50", () => {
    assert.equal(CLAIM_REFRESH_MARGIN, 50);
    assert.isTrue(needsClaimRefresh(0, 40));
    assert.isTrue(needsClaimRefresh(90, 40));
    assert.isFalse(needsClaimRefresh(91, 40));
    assert.isTrue(needsClaimRefresh(50, 0));
    assert.isFalse(needsClaimRefresh(51, 0));
  });
});
