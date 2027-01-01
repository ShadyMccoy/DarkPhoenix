import { assert } from "chai";
import { planMineralSends, RoomMineralState } from "../../src/ops/boostShare";
import { effectiveWorth, gainOf } from "../../src/ops/trade";
import { creditWorth, Market, shipShare } from "../../src/ops/worth";

function makeMarket(usuals: Record<string, number>, bids: Record<string, { price: number; amount: number; range: number }[]> = {}): Market {
  return {
    usual: res => usuals[res] ?? null,
    bids: res => (bids[res] ?? []).map((b, i) => ({ id: `${res}-${i}`, ...b }))
  };
}

function makeRoom(
  room: string,
  term: Record<string, number>,
  opts: Partial<RoomMineralState> = {}
): RoomMineralState {
  return {
    room,
    rcl: 8,
    terminalNodeId: `term:${room}`,
    terminalStore: { energy: 50000, ...term },
    terminalFree: 100000,
    terminalCooldown: 0,
    hasTerminal: true,
    allowSend: true,
    ...opts
  };
}

describe("UNIFY-VC-SEND: gainOf('send', ...) gating and ranking in boostShare", () => {
  const market = makeMarket({ energy: 140, U: 53, L: 20, X: 794, H: 414, UH: 1400, UH2O: 3000, XGH2O: 8000 });
  const credit = creditWorth(market)!;

  it("blocks unprofitable inter-room raw mineral sends when gainOf('send', ...) <= 0", () => {
    const sender = makeRoom("W0N0", { U: 5000 });
    const receiver = makeRoom("W30N0", {}, { needs: { U: 1000 }, needWorth: { U: 0.5 } });
    const here = effectiveWorth("U", market);
    const expectedGain = gainOf("send", { price: 0, credit, range: 30, here, there: 0.5 });
    assert.isBelow(expectedGain, 0);

    const plans = planMineralSends([sender, receiver], { market });
    assert.deepEqual(plans, []);
  });

  it("allows profitable short-range sends and exposes exact unitGain from gainOf('send', ...)", () => {
    const sender = makeRoom("W0N0", { U: 5000 });
    const receiver = makeRoom("W1N0", {}, { needs: { U: 1000 }, needWorth: { U: 1.5 } });
    const here = effectiveWorth("U", market);
    const expectedGain = gainOf("send", { price: 0, credit, range: 1, here, there: 1.5 });
    assert.isAbove(expectedGain, 0);

    const plans = planMineralSends([sender, receiver], { market });
    assert.lengthOf(plans, 1);
    assert.equal(plans[0].fromRoom, "W0N0");
    assert.equal(plans[0].toRoom, "W1N0");
    assert.equal(plans[0].resource, "U");
    assert.equal(plans[0].amount, 1000);
    assert.closeTo(plans[0].unitGain!, expectedGain, 1e-9);
  });

  it("ranks higher-gain farther compound send ahead of closer low-gain raw send when terminal cooldown is shared", () => {
    const sender = makeRoom("W0N0", { U: 5000, UH2O: 1000 }, { localWorth: { U: 0.4, UH2O: 2 } });
    const closeLow = makeRoom("W1N0", {}, { needs: { U: 1000 }, needWorth: { U: 1.0 } });
    const farHigh = makeRoom("W2N0", {}, { needs: { UH2O: 360 }, needWorth: { UH2O: 25 } });

    const plans = planMineralSends([sender, closeLow, farHigh], { market });
    assert.lengthOf(plans, 1);
    assert.equal(plans[0].toRoom, "W2N0");
    assert.equal(plans[0].resource, "UH2O");
    assert.equal(plans[0].amount, 360);
    assert.closeTo(plans[0].unitGain!, 25 - 2 - shipShare(2), 1e-9);
  });

  it("ranks higher-gain compound ahead of larger-deficit raw mineral for the same receiver", () => {
    const sender = makeRoom("W0N0", { L: 5000, XGH2O: 1000 }, { localWorth: { L: 0.2, XGH2O: 5 } });
    const receiver = makeRoom(
      "W1N0",
      {},
      { needs: { L: 1000, XGH2O: 360 }, needWorth: { L: 0.8, XGH2O: 40 } }
    );

    const plans = planMineralSends([sender, receiver], { market });
    assert.lengthOf(plans, 1);
    assert.equal(plans[0].resource, "XGH2O");
    assert.equal(plans[0].amount, 360);
  });

  it("breaks shared cooldown ties by total send energy gain (unitGain * sendable) rather than raw unit count", () => {
    const sender = makeRoom("W0N0", { U: 5000, X: 2000 }, { localWorth: { U: 0.4, X: 5 } });
    const lowTotal = makeRoom("W1N0", {}, { needs: { U: 2000 }, needWorth: { U: 0.9 } });
    const highTotal = makeRoom("W1N1", {}, { needs: { X: 400 }, needWorth: { X: 12 } });

    const plans = planMineralSends([sender, lowTotal, highTotal], { market });
    assert.lengthOf(plans, 1);
    assert.equal(plans[0].resource, "X");
    assert.equal(plans[0].toRoom, "W1N1");
  });

  it("supports worthOf callback without requiring a market object", () => {
    const plans = planMineralSends(
      [makeRoom("W0N0", { U: 5000 }), makeRoom("W20N0", {}, { needs: { U: 1000 } })],
      {
        worthOf: (_room, res, side) => (res === "U" ? (side === "here" ? 0.5 : 0.9) : undefined)
      }
    );
    assert.deepEqual(plans, []);
  });

  it("ranks valued positive-gain candidates ahead of unvalued candidates without breaking transitivity", () => {
    const sender = makeRoom("W0N0", { U: 5000, H: 5000, UH: 1000 }, { localWorth: { UH: 1 } });
    const unvaluedClose = makeRoom("W1N0", {}, { needs: { U: 1000 } });
    const valuedLow = makeRoom("W3N0", {}, { needs: { H: 1000 }, needWorth: { H: 5 } });
    const valuedHigh = makeRoom("W4N0", {}, { needs: { UH: 400 }, needWorth: { UH: 30 } });

    const plans = planMineralSends([sender, unvaluedClose, valuedLow, valuedHigh], { market });
    assert.lengthOf(plans, 1);
    assert.equal(plans[0].resource, "UH");
    assert.equal(plans[0].toRoom, "W4N0");
  });

  it("keeps market-without-needWorth backward compatible instead of blocking sends at -shipShare(range)", () => {
    const plans = planMineralSends(
      [makeRoom("W0N0", { UH: 1000 }), makeRoom("W2N0", {}, { needs: { UH: 450 } })],
      { market }
    );
    assert.lengthOf(plans, 1);
    assert.equal(plans[0].resource, "UH");
    assert.equal(plans[0].amount, 450);
    assert.isUndefined(plans[0].unitGain);
  });

  it("preserves BOOST-SHARE-PINGPONG invariant when market and needWorth are active", () => {
    const first = planMineralSends(
      [
        makeRoom("W1N0", { K: 450 }, { needs: { K: 1000 }, localWorth: { K: 0 } }),
        makeRoom("W1N1", { K: 0 }, { needs: { K: 450 }, needWorth: { K: 10 }, urgentResources: { K: true } })
      ],
      { market }
    );
    assert.lengthOf(first, 1);
    assert.isAtMost(first[0].amount, 225);

    const afterA = 450 - first[0].amount;
    const afterB = first[0].amount;
    const second = planMineralSends(
      [
        makeRoom("W1N0", { K: afterA }, { needs: { K: 1000 }, needWorth: { K: 10 }, urgentResources: { K: afterA < 450 } }),
        makeRoom("W1N1", { K: afterB }, { needs: { K: 450 }, needWorth: { K: 10 }, urgentResources: { K: afterB < 450 } })
      ],
      { market }
    );
    assert.lengthOf(second, 0);
  });

  it("preserves BOOST-SHARE-ONE-DOSE invariant when market and needWorth are active", () => {
    const sends = planMineralSends(
      [
        makeRoom("W1N0", { UH: 105 }, { rcl: 6, needs: { UH: 900 }, needWorth: { UH: 20 } }),
        makeRoom("W1N1", { UH: 895 }, { rcl: 6, needs: { UH: 900 }, localWorth: { UH: 1 } }),
        makeRoom("W1N2", { UH: 845 }, { rcl: 6, needs: { UH: 900 }, localWorth: { UH: 1 } })
      ],
      { market }
    );
    assert.lengthOf(sends, 1);
    assert.equal(sends[0].fromRoom, "W1N1");
    assert.equal(sends[0].toRoom, "W1N0");
    assert.equal(sends[0].amount, 445);

    const after = planMineralSends(
      [
        makeRoom("W1N0", { UH: 550 }, { rcl: 6, needs: { UH: 900 }, needWorth: { UH: 20 } }),
        makeRoom("W1N1", { UH: 450 }, { rcl: 6, needs: { UH: 900 }, needWorth: { UH: 20 } }),
        makeRoom("W1N2", { UH: 845 }, { rcl: 6, needs: { UH: 900 }, needWorth: { UH: 20 } })
      ],
      { market }
    );
    assert.lengthOf(after, 0);
  });

  it("gates attack-boost consolidation by gainOf('send', ...) when valuation is provided", () => {
    const unprofitable = planMineralSends(
      [
        makeRoom("W1N1", { UH2O: 245 }, { rcl: 6, needs: { UH2O: 660 }, needWorth: { UH2O: 1 } }),
        makeRoom("W1N2", { UH2O: 155 }, { rcl: 6, needs: { UH2O: 660 }, localWorth: { UH2O: 1 } })
      ],
      { market }
    );
    assert.deepEqual(unprofitable, []);

    const profitable = planMineralSends(
      [
        makeRoom("W1N1", { UH2O: 245 }, { rcl: 6, needs: { UH2O: 660 }, needWorth: { UH2O: 25 } }),
        makeRoom("W1N2", { UH2O: 155 }, { rcl: 6, needs: { UH2O: 660 }, localWorth: { UH2O: 2 } })
      ],
      { market }
    );
    assert.lengthOf(profitable, 1);
    assert.equal(profitable[0].fromRoom, "W1N2");
    assert.equal(profitable[0].toRoom, "W1N1");
    assert.equal(profitable[0].amount, 155);
  });
});
