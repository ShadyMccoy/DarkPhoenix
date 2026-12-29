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
    objects.push({ type: "container", x: 15, y: 22, energy: 0 });
    objects.push({ type: "container", x: 35, y: 36, energy: 0 });
  }
  return objects;
}

describe("ops terminal build", function () {
  this.timeout(120000);
  const bot = opsBot("ops-terminal-build");

  it("places a terminal site within 300 ticks in an RCL6 empire room with towers and containers standing", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(
      ROOM,
      makeClusterTerrain(ROOM, [ROOM, "W5N1"]),
      roomWith({ rcl: 6, storageEnergy: 100000, towers: 2, sourceContainers: true })
    );
    sim.addRoom("W5N1", makeClusterTerrain("W5N1", [ROOM, "W5N1"]), makeOwnedRoomObjects("W5N1", { rcl: 6, storageEnergy: 0 }));
    sim.run(300);
    const site = Object.values(sim.roomObjects).find(
      (o: any) => o && o.room === ROOM && (o.type === "terminal" || o.structureType === "terminal")
    ) as any;
    assert.isOk(site, "finished RCL6 empire room never placed a terminal construction site in 300 ticks");
    assert.equal(sim.errors.length, 0, "bot threw errors while placing terminal");
  });

  const placesAlone = (rcl: number, energyPrices: number[]): boolean => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 1, logConsole: false, audit: true });
    sim.addRoom(
      ROOM,
      makeClusterTerrain(ROOM, [ROOM]),
      roomWith({ rcl, storageEnergy: 126000, towers: 2, sourceContainers: true })
    );
    if (energyPrices.length > 0) sim.setHistory("energy", energyPrices);
    sim.run(300);
    assert.equal(sim.errors.length, 0, "bot threw errors in a lone room");
    return Object.values(sim.roomObjects).some(
      (o: any) => o && o.room === ROOM && (o.type === "terminal" || o.structureType === "terminal")
    );
  };

  it("never places a terminal site in a lone room while the market has no energy price", () => {
    assert.isFalse(placesAlone(8, []));
  });

  it("places a terminal site in a lone level 6 room once energy has a price", () => {
    assert.isTrue(placesAlone(6, [0.02, 0.02, 0.02]));
  });

  it("never places a terminal site at RCL6 when the only other owned room is adjacent and connected (lin=1)", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(
      ROOM,
      makeClusterTerrain(ROOM, [ROOM, "W1N2"]),
      roomWith({ rcl: 6, storageEnergy: 100000, towers: 2, sourceContainers: true })
    );
    sim.addRoom(
      "W1N2",
      makeClusterTerrain("W1N2", [ROOM, "W1N2"]),
      makeOwnedRoomObjects("W1N2", { rcl: 6, storageEnergy: 0 })
    );
    sim.run(300);
    const site = Object.values(sim.roomObjects).find(
      (o: any) => o && o.room === ROOM && (o.type === "terminal" || o.structureType === "terminal")
    ) as any;
    assert.isNotOk(site, "adjacent connected lin=1 room should not place a premature 100k terminal at RCL6");
    assert.equal(sim.errors.length, 0, "bot threw errors on adjacent lin=1 pair");
  });
});
