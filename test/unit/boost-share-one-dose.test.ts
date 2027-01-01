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
    rcl: 6,
    terminalNodeId: `term:${room}`,
    terminalStore: { energy: 20000, ...term },
    terminalFree: 100000,
    terminalCooldown: 0,
    hasTerminal: true,
    allowSend: true,
    ...opts
  };
}

describe("FIX BOOST-SHARE-ONE-DOSE: spare attack boost down to 1 dose for starved sibling", () => {
  it("spares UH down to 450 (one dose) so W1N1 (895) revives W1N0 (105) without ping-pong", () => {
    const rooms = [
      makeRoom("W1N0", { UH: 105 }, { needs: { UH: 900 } }),
      makeRoom("W1N1", { UH: 895 }, { needs: { UH: 900 } }),
      makeRoom("W1N2", { UH: 845 }, { needs: { UH: 900 } })
    ];
    const sends = planMineralSends(rooms);
    assert.lengthOf(sends, 1);
    assert.equal(sends[0].fromRoom, "W1N1");
    assert.equal(sends[0].toRoom, "W1N0");
    assert.equal(sends[0].resource, "UH");
    assert.equal(sends[0].amount, 445);

    const after = planMineralSends([
      makeRoom("W1N0", { UH: 105 + sends[0].amount }, { needs: { UH: 900 } }),
      makeRoom("W1N1", { UH: 895 - sends[0].amount }, { needs: { UH: 900 } }),
      makeRoom("W1N2", { UH: 845 }, { needs: { UH: 900 } })
    ]);
    assert.lengthOf(after, 0, "all three rooms now hold >= 450 UH; no follow-up or reverse send");
  });

  it("respects higher ownReserve and never drains a sender holding <= one dose", () => {
    const reserved = planMineralSends([
      makeRoom("W1N0", { UH: 105 }, { needs: { UH: 900 } }),
      makeRoom("W1N1", { UH: 895 }, { needs: { UH: 900 }, ownReserve: { UH: 900 } })
    ]);
    assert.lengthOf(reserved, 0);

    const atOneDose = planMineralSends([
      makeRoom("W1N0", { UH: 105 }, { needs: { UH: 900 } }),
      makeRoom("W1N1", { UH: 450 }, { needs: { UH: 900 } })
    ]);
    assert.lengthOf(atOneDose, 0);
  });

  it("accounts for storage stock when computing terminal keep for oneDoseSpare", () => {
    const sends = planMineralSends([
      makeRoom("W1N0", { UH: 0 }, { needs: { UH: 900 } }),
      makeRoom("W1N1", { UH: 400 }, { storageStore: { UH: 450 }, needs: { UH: 900 } })
    ]);
    assert.lengthOf(sends, 1);
    assert.equal(sends[0].fromRoom, "W1N1");
    assert.equal(sends[0].amount, 400);
  });

  it("does not trigger for non-attack boosts like GH", () => {
    const sends = planMineralSends([
      makeRoom("W1N0", { GH: 100 }, { needs: { GH: 900 } }),
      makeRoom("W1N1", { GH: 850 }, { needs: { GH: 900 } })
    ]);
    assert.lengthOf(sends, 0);
  });
});
