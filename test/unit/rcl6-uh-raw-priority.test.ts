import { assert } from "chai";
import { planMineralSends, RoomMineralState } from "../../src/ops/boostShare";

describe("RCL6 UH raw priority (RCL6-UH-RAW-PRIORITY)", () => {
  it("ships urgent H ahead of non-urgent GH reserves from back-row donor to UH-starved SK hub", () => {
    const rooms: RoomMineralState[] = [
      {
        room: "W2N1",
        rcl: 6,
        terminalNodeId: "t1",
        terminalStore: { energy: 5000, H: 734 },
        ownReserve: { H: 734 },
        needs: { H: 734 }
      },
      {
        room: "W1N1",
        rcl: 6,
        terminalNodeId: "t2",
        terminalStore: { energy: 5000, U: 57, UH: 445 },
        needs: { H: 100, U: 100 },
        urgentResources: { H: true, U: true }
      }
    ];
    const plans = planMineralSends(rooms);
    assert.lengthOf(plans, 1);
    assert.equal(plans[0].fromRoom, "W2N1");
    assert.equal(plans[0].toRoom, "W1N1");
    assert.equal(plans[0].resource, "H");
    assert.equal(plans[0].amount, 100);
  });

  it("does not let one urgent UH room drain H from another urgent UH room", () => {
    const rooms: RoomMineralState[] = [
      {
        room: "W1N0",
        rcl: 6,
        terminalNodeId: "t1",
        terminalStore: { energy: 5000, H: 200 },
        ownReserve: { H: 200 },
        needs: { H: 200 },
        urgentResources: { H: true }
      },
      {
        room: "W1N1",
        rcl: 6,
        terminalNodeId: "t2",
        terminalStore: { energy: 5000, H: 0 },
        needs: { H: 100 },
        urgentResources: { H: true }
      }
    ];
    assert.deepEqual(planMineralSends(rooms), []);
  });
});
