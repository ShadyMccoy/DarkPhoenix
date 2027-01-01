/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planMineralSends, RoomMineralState } from "../../src/ops/boostShare";

function makeRoom(
  room: string,
  term: Record<string, number>,
  opts: Partial<RoomMineralState> = {}
): RoomMineralState {
  return {
    room,
    rcl: 8,
    terminalNodeId: `term:${room}`,
    terminalStore: { energy: 20000, ...term },
    terminalFree: 100000,
    terminalCooldown: 0,
    hasTerminal: true,
    allowSend: true,
    ...opts
  };
}

describe("FIX BOOST-SHARE-PINGPONG: prevent urgent raw-reactant oscillation", () => {
  it("never flips 450/0 <-> 0/450 between two needy rooms across consecutive ticks", () => {
    const rooms = [
      makeRoom("W1N0", { K: 450 }, { needs: { K: 1000 } }),
      makeRoom("W1N1", { K: 0 }, { needs: { K: 450 }, urgentResources: { K: true } })
    ];
    const first = planMineralSends(rooms);
    assert.lengthOf(first, 1);
    assert.equal(first[0].fromRoom, "W1N0");
    assert.equal(first[0].toRoom, "W1N1");
    assert.isAtMost(first[0].amount, 225, "must not flip W1N0 below W1N1");

    const afterA = 450 - first[0].amount;
    const afterB = first[0].amount;
    const second = planMineralSends([
      makeRoom("W1N0", { K: afterA }, { needs: { K: 1000 }, urgentResources: { K: afterA < 450 } }),
      makeRoom("W1N1", { K: afterB }, { needs: { K: 450 }, urgentResources: { K: afterB < 450 } })
    ]);
    assert.lengthOf(second, 0, "must converge to 0 reverse sends on the next tick");
  });

  it("never flips 450/0 <-> 0/450 even when sender.needs is 0 (exact W1N2<->W2N1 t=51/t=52 bug)", () => {
    const first = planMineralSends([
      makeRoom("W1N2", { H: 450 }, { rcl: 8 }),
      makeRoom("W2N1", { H: 0 }, { rcl: 8, needs: { H: 450 } })
    ]);
    assert.lengthOf(first, 1);
    assert.equal(first[0].amount, 225);
    const second = planMineralSends([
      makeRoom("W1N2", { H: 225 }, { rcl: 8, needs: { H: 450 } }),
      makeRoom("W2N1", { H: 225 }, { rcl: 8 })
    ]);
    assert.lengthOf(second, 0);
  });

  it("still ships full urgent RCL6 raw H/U from a donor holding >= 900 H", () => {
    const sends = planMineralSends([
      makeRoom("W2N1", { H: 1000 }, { rcl: 6 }),
      makeRoom("W1N1", { H: 0 }, { rcl: 6, needs: { H: 450 }, urgentResources: { H: true } })
    ]);
    assert.lengthOf(sends, 1);
    assert.equal(sends[0].amount, 450);
  });

  it("preserves split sub-dose UH2O attack-boost consolidation (245 + 155 -> 400/0)", () => {
    const sends = planMineralSends([
      makeRoom("W1N1", { UH2O: 245 }, { rcl: 6, needs: { UH2O: 660 } }),
      makeRoom("W1N2", { UH2O: 155 }, { rcl: 6, needs: { UH2O: 660 } })
    ]);
    assert.lengthOf(sends, 1);
    assert.equal(sends[0].fromRoom, "W1N2");
    assert.equal(sends[0].toRoom, "W1N1");
    assert.equal(sends[0].amount, 155);
  });
});
