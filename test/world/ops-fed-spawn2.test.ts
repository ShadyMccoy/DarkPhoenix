/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { objects, opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { makeClusterTerrain, makeOwnedRoomObjects } = require("../sim/expandGyms");

describe("ops donor-fed 1-source RCL7 Spawn2", function () {
  this.timeout(180000);
  const bot = opsBot("ops-fed-spawn2");

  it("places and builds Spawn2 when steady donor inflow saturates a 1-source RCL7 room", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 4, logConsole: false });
    const rooms = ["W1N1", "W0N1", "W1N0", "W2N1"];
    sim.addRoom(
      "W1N1",
      makeClusterTerrain("W1N1", rooms),
      makeOwnedRoomObjects("W1N1", { rcl: 7, spawns: 1, sources: [[14, 21]], storageEnergy: 5000 })
    );
    for (const d of ["W0N1", "W1N0", "W2N1"]) {
      sim.addRoom(d, makeClusterTerrain(d, rooms), makeOwnedRoomObjects(d, { rcl: 8, storageEnergy: 500000 }));
    }

    let placed = false;
    for (let t = 1; t <= 2000; t++) {
      sim.tick();
      for (const o of objects(sim)) {
        if (o.room !== "W1N1") continue;
        if (o.type === "controller") {
          o.progress = 0;
          o.downgradeTime = sim.gameTime + 100000;
        }
        if (o.type === "constructionSite" && o.structureType === "spawn") placed = true;
      }
    }

    const spawns = objects(sim).filter(o => o.room === "W1N1" && o.type === "spawn");
    assert.deepEqual(sim.errors, []);
    assert.isTrue(placed || spawns.length >= 2, "saturated donor-fed 1-source RCL7 never placed Spawn2");
    assert.equal(spawns.length, 2, "saturated donor-fed 1-source RCL7 did not finish Spawn2 within 2000t");
  });
});
