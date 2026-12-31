/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

const { FastSim } = require("../sim/fastSim");
const { makeClusterTerrain, makeOwnedRoomObjects, makeUnownedRoomObjects } = require("../sim/expandGyms");

function ctrlUser(sim: any, room: string): string | null {
  const ctrl = Object.values(sim.roomObjects).find((o: any) => o.type === "controller" && o.room === room) as any;
  return ctrl?.user ?? null;
}

describe("ops unclaim weak (UNCLAIM-WEAK)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-unclaim-weak");

  it("unclaims the weakest standing room at GCL limit and claims the highest-ranked open room", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false });
    const rooms = ["W1N1", "W1N0", "W1N2", "W1N3", "W2N3", "W0N3", "W1N4"];
    sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 4, storageEnergy: 20000 }));
    sim.addRoom(
      "W1N0",
      makeClusterTerrain("W1N0", rooms),
      makeOwnedRoomObjects("W1N0", { rcl: 4, storageEnergy: 5000, sources: [[14, 22]] })
    );
    sim.addRoom(
      "W1N2",
      makeClusterTerrain("W1N2", rooms),
      makeUnownedRoomObjects({ sources: [[14, 22]], controller: [25, 42] })
    );
    for (const r of ["W1N3", "W2N3", "W0N3", "W1N4"]) {
      sim.addRoom(
        r,
        makeClusterTerrain(r, rooms),
        makeUnownedRoomObjects({ sources: [[14, 22], [36, 34]], controller: [25, 25] })
      );
    }

    let tShed: number | null = null;
    let tClaimed: number | null = null;
    for (let t = 1; t <= 450; t++) {
      sim.tick();
      if (tShed === null && ctrlUser(sim, "W1N0") !== "bot") tShed = t;
      if (tClaimed === null && ctrlUser(sim, "W1N3") === "bot") tClaimed = t;
      if (tShed !== null && tClaimed !== null) break;
    }

    assert.equal(sim.errors?.length ?? 0, 0, "no bot errors");
    assert.isNotNull(tShed, "weak standing room W1N0 should be unclaimed");
    assert.isNotNull(tClaimed, "highest-ranked open room W1N3 should be claimed");
    assert.isAtMost(tClaimed! - tShed!, 1, "should not unclaim W1N0 until claimer is ready to claim W1N3");
    assert.equal(ctrlUser(sim, "W1N1"), "bot", "strong home W1N1 stays owned");
  });

  it("stays put when no reachable open room ranks clearly above the weakest standing room", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false });
    const rooms = ["W1N1", "W0N1", "W1N2", "W1N3"];
    sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 4, storageEnergy: 20000 }));
    sim.addRoom(
      "W0N1",
      makeClusterTerrain("W0N1", rooms),
      makeOwnedRoomObjects("W0N1", { rcl: 4, storageEnergy: 5000, sources: [[14, 22]] })
    );
    for (const r of ["W1N2", "W1N3"]) {
      sim.addRoom(
        r,
        makeClusterTerrain(r, rooms),
        makeUnownedRoomObjects({ sources: [[14, 22], [36, 34]], controller: [25, 42] })
      );
    }

    for (let t = 1; t <= 120; t++) {
      sim.tick();
    }

    assert.equal(sim.errors?.length ?? 0, 0, "no bot errors");
    assert.equal(ctrlUser(sim, "W1N1"), "bot", "W1N1 stays owned");
    assert.equal(ctrlUser(sim, "W0N1"), "bot", "W0N1 stays owned when no open room beats it cleanly");
    assert.isNull(ctrlUser(sim, "W1N2"), "W1N2 stays unowned");
    assert.isNull(ctrlUser(sim, "W1N3"), "W1N3 stays unowned");
  });
});
