/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import {
  RoomDarkState,
  electRawMineralBuyers,
  getDarkPoolRawBuyers,
  planDarkPool,
  resetDarkPoolRawBuyers,
  setDarkPoolRawBuyers
} from "../../src/ops/darkPool";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants: Record<string, any> = { ...require("@screeps/common/lib/constants") };

function makeRoom(room: string, term: Record<string, number>, opts: Partial<RoomDarkState> = {}): RoomDarkState {
  return {
    room,
    rcl: 6,
    terminalNodeId: `term:${room}`,
    terminalStore: { energy: 30000, ...term },
    terminalFree: 150000,
    terminalCooldown: 0,
    hasTerminal: true,
    allowSend: true,
    allowReceive: true,
    account: { balance: 200_000, floor: -500_000, target: 100_000 },
    ...opts
  };
}

describe("darkPool: BUY-U-EMPIRE Phase 1 raw transfer cap and single-buyer election", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(constants)) setGlobal(k, v);
    resetDarkPoolRawBuyers();
  });

  afterEach(() => {
    resetDarkPoolRawBuyers();
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  describe("rawTransferCap sub-lot dust vs at/above minLot", () => {
    it("removes the (sender - receiver) / 2 cap when receiver holds sub-lot dust (< minLot) and sender has uses", () => {
      const sender = makeRoom("W2N2", { U: 302 }, { uses: { U: [{ worth: 4.87, amount: 1000 }] } });
      const receiver = makeRoom("W1N1", { U: 1 }, { uses: { U: [{ worth: 49.33, amount: 400 }] } });
      const res = planDarkPool([sender, receiver], { soldAt: 85, boughtAt: 140 });
      assert.lengthOf(res.sends, 1);
      assert.equal(res.sends[0].fromRoom, "W2N2");
      assert.equal(res.sends[0].toRoom, "W1N1");
      assert.equal(res.sends[0].resource, "U");
      assert.equal(res.sends[0].amount, 302, "sub-lot receiver must receive full available 302 U instead of halving to 150");
    });

    it("preserves the (sender - receiver) / 2 equalization cap when receiverTotal >= minLot", () => {
      const sameTierSender = makeRoom("W2N2", { U: 500 }, { uses: { U: [{ worth: 20, amount: 250 }] } });
      const sameTierReceiver = makeRoom("W1N1", { U: 100 }, { uses: { U: [{ worth: 20, amount: 1000 }] } });
      const sameTier = planDarkPool([sameTierSender, sameTierReceiver], { soldAt: 85, boughtAt: 140 });
      assert.lengthOf(sameTier.sends, 1);
      assert.equal(
        sameTier.sends[0].amount,
        200,
        "at minLot (100), transfer must cap at floor((500 - 100) / 2) = 200 instead of sending all 250 surplus"
      );

      const crossTierSender = makeRoom("W2N2", { U: 500 }, { uses: { U: [{ worth: 4.87, amount: 1000 }] } });
      const crossTierReceiver = makeRoom("W1N1", { U: 100 }, { uses: { U: [{ worth: 49.33, amount: 1000 }] } });
      const crossTier = planDarkPool([crossTierSender, crossTierReceiver], { soldAt: 85, boughtAt: 140, minLot: 100 });
      assert.lengthOf(crossTier.sends, 1);
      assert.equal(
        crossTier.sends[0].amount,
        200,
        "even cross-tier, receiverTotal >= minLot (100) preserves midpoint equalization cap (200)"
      );
    });
  });

  describe("electRawMineralBuyers", () => {
    it("elects the single room with highest positive needWorth per raw mineral and ignores non-raw resources", () => {
      const res = electRawMineralBuyers([
        { room: "W2N0", needWorth: { U: 12, H: 5, UH: 99 } as any, hasActiveOrder: { U: true } },
        { room: "W1N1", needWorth: { U: 49, H: 0, energy: 50 } as any, hasActiveOrder: { U: true } },
        { room: "W1N2", needWorth: { U: 30, H: 8 }, hasActiveOrder: { U: false } }
      ]);
      assert.deepEqual(res.buyers, { H: "W1N2", U: "W1N1" });
      assert.deepEqual(res.displaced, [{ room: "W2N0", resource: "U" }]);
    });

    it("applies 1.2x hysteresis to keep an incumbent at 1.19x/1.20x and displace at 1.21x", () => {
      const keep119 = electRawMineralBuyers(
        [
          { room: "W1N1", needWorth: { U: 100 }, hasActiveOrder: { U: true } },
          { room: "W1N0", needWorth: { U: 119 }, hasActiveOrder: { U: true } }
        ],
        { U: "W1N1" }
      );
      assert.equal(keep119.buyers.U, "W1N1");
      assert.deepEqual(keep119.displaced, [{ room: "W1N0", resource: "U" }]);

      const keep120 = electRawMineralBuyers(
        [
          { room: "W1N1", needWorth: { U: 100 }, hasActiveOrder: { U: true } },
          { room: "W1N0", needWorth: { U: 120 }, hasActiveOrder: { U: true } }
        ],
        { U: "W1N1" }
      );
      assert.equal(keep120.buyers.U, "W1N1");
      assert.deepEqual(keep120.displaced, [{ room: "W1N0", resource: "U" }]);

      const displace121 = electRawMineralBuyers(
        [
          { room: "W1N1", needWorth: { U: 100 }, hasActiveOrder: { U: true } },
          { room: "W1N0", needWorth: { U: 121 }, hasActiveOrder: { U: true } }
        ],
        { U: "W1N1" }
      );
      assert.equal(displace121.buyers.U, "W1N0");
      assert.deepEqual(displace121.displaced, [{ room: "W1N1", resource: "U" }]);
    });

    it("immediately replaces an incumbent whose needWorth falls to <= 0 and breaks ties deterministically by room name", () => {
      const dropped = electRawMineralBuyers(
        [
          { room: "W1N1", needWorth: { U: 0 }, hasActiveOrder: { U: true } },
          { room: "W2N2", needWorth: { U: 1 } }
        ],
        { U: "W1N1" }
      );
      assert.equal(dropped.buyers.U, "W2N2");
      assert.deepEqual(dropped.displaced, [{ room: "W1N1", resource: "U" }]);

      const noneLeft = electRawMineralBuyers(
        [{ room: "W1N1", needWorth: { U: -5 }, hasActiveOrder: { U: true } }],
        { U: "W1N1" }
      );
      assert.deepEqual(noneLeft.buyers, {});
      assert.deepEqual(noneLeft.displaced, [{ room: "W1N1", resource: "U" }]);

      const tieA = electRawMineralBuyers([
        { room: "W2N2", needWorth: { U: 10 } },
        { room: "W1N0", needWorth: { U: 10 } }
      ]);
      const tieB = electRawMineralBuyers([
        { room: "W1N0", needWorth: { U: 10 } },
        { room: "W2N2", needWorth: { U: 10 } }
      ]);
      assert.equal(tieA.buyers.U, "W1N0");
      assert.equal(tieB.buyers.U, "W1N0");
    });

    it("reports displaced only for non-winning rooms with hasActiveOrder[r]", () => {
      const res = electRawMineralBuyers([
        { room: "W1N0", needWorth: { U: 50 }, hasActiveOrder: { U: true } },
        { room: "W1N1", needWorth: { U: 20 } },
        { room: "W2N0", needWorth: { U: 10 }, hasActiveOrder: { U: true } },
        { room: "W2N1", needWorth: {}, hasActiveOrder: { U: true } }
      ]);
      assert.equal(res.buyers.U, "W1N0");
      assert.deepEqual(res.displaced, [
        { room: "W2N0", resource: "U" },
        { room: "W2N1", resource: "U" }
      ]);
    });
  });

  describe("ephemeral heap registry for raw mineral buyers", () => {
    it("gets, sets (defensively copied), and resets without touching Memory", () => {
      assert.deepEqual(getDarkPoolRawBuyers(), {});
      const input = { U: "W1N1", H: "W2N0" };
      setDarkPoolRawBuyers(input);
      input.U = "W9N9";
      const read = getDarkPoolRawBuyers();
      assert.deepEqual(read, { U: "W1N1", H: "W2N0" });
      read.H = "W8N8";
      assert.deepEqual(getDarkPoolRawBuyers(), { U: "W1N1", H: "W2N0" });
      resetDarkPoolRawBuyers();
      assert.deepEqual(getDarkPoolRawBuyers(), {});
    });
  });
});
