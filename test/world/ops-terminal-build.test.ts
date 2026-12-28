/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { makeClusterTerrain, makeOwnedRoomObjects } = require("../sim/expandGyms");

const ROOM = "W1N1";

function roomWith(opts: { rcl: number; storageEnergy: number; towers?: number; sourceContainers?: boolean }) {
  const objects = makeOwnedRoomObjects(ROOM, { rcl: opts.rcl, storageEnergy: opts.storageEnergy });
  if (opts.towers) {
    const spots = [
      [27, 27],
      [28, 27]
    ];
    for (let i = 0; i < opts.towers; i++) {
      const [x, y] = spots[i];
      objects.push({ type: "tower", x, y, energy: 1000 });
    }
  }
  if (opts.sourceContainers) {
    objects.push({ type: "container", x: 15, y: 21, energy: 0 });
    objects.push({ type: "container", x: 35, y: 36, energy: 0 });
  }
  return objects;
}

describe("ops terminal build", function () {
  this.timeout(120000);
  const bot = opsBot("ops-terminal-build");

  it("places a terminal site within 300 ticks in a rich RCL6 room with towers and containers standing", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 1, logConsole: false, audit: true });
    sim.addRoom(
      ROOM,
      makeClusterTerrain(ROOM, [ROOM]),
      roomWith({ rcl: 6, storageEnergy: 100000, towers: 2, sourceContainers: true })
    );
    sim.run(300);
    const site = Object.values(sim.roomObjects).find(
      (o: any) => o && (o.type === "terminal" || o.structureType === "terminal")
    ) as any;
    assert.isOk(site, "rich finished RCL6 room never placed a terminal construction site in 300 ticks");
    assert.equal(sim.errors.length, 0, "bot threw errors while placing terminal");
  });
});
