/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

const { FastSim } = require("../sim/fastSim");
const { makeClusterTerrain, makeOwnedRoomObjects } = require("../sim/expandGyms");

function ctrlUser(sim: any, room: string): string | null {
  const ctrl = Object.values(sim.roomObjects).find((o: any) => o.type === "controller" && o.room === room) as any;
  return ctrl?.user ?? null;
}

describe("ops rebuild hopeless (REBUILD-HOPELESS)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-rebuild-hopeless");

  it("unclaims an isolated hopeless spawnless room at GCL limit while keeping a live sponsored room", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 3, logConsole: false });
    const cluster = ["W1N1", "W1N2"];
    sim.addRoom("W1N1", makeClusterTerrain("W1N1", cluster), makeOwnedRoomObjects("W1N1", { rcl: 4, storageEnergy: 20000 }));
    sim.addRoom(
      "W1N2",
      makeClusterTerrain("W1N2", cluster),
      makeOwnedRoomObjects("W1N2", {
        rcl: 1,
        spawns: 0,
        extensions: 0,
        storage: false,
        links: false,
        ctrlContainer: false,
        sources: [[14, 22]]
      })
    );
    sim.addRoom(
      "W9N9",
      makeClusterTerrain("W9N9", ["W9N9"]),
      makeOwnedRoomObjects("W9N9", {
        rcl: 1,
        spawns: 0,
        extensions: 0,
        storage: false,
        links: false,
        ctrlContainer: false,
        sources: [[14, 22]]
      })
    );

    for (let t = 1; t <= 20; t++) sim.tick();

    assert.equal(sim.errors?.length ?? 0, 0, "no bot errors");
    assert.deepEqual(sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")), []);
    assert.equal(ctrlUser(sim, "W1N1"), "bot", "standing home stays owned");
    assert.equal(ctrlUser(sim, "W1N2"), "bot", "live sponsored spawnless room stays owned");
    assert.notEqual(ctrlUser(sim, "W9N9"), "bot", "isolated hopeless spawnless room is unclaimed at GCL limit");
  });

  it("keeps an isolated hopeless spawnless room when below GCL limit", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 4, logConsole: false });
    const cluster = ["W1N1", "W1N2"];
    sim.addRoom("W1N1", makeClusterTerrain("W1N1", cluster), makeOwnedRoomObjects("W1N1", { rcl: 4, storageEnergy: 20000 }));
    sim.addRoom(
      "W1N2",
      makeClusterTerrain("W1N2", cluster),
      makeOwnedRoomObjects("W1N2", {
        rcl: 1,
        spawns: 0,
        extensions: 0,
        storage: false,
        links: false,
        ctrlContainer: false,
        sources: [[14, 22]]
      })
    );
    sim.addRoom(
      "W9N9",
      makeClusterTerrain("W9N9", ["W9N9"]),
      makeOwnedRoomObjects("W9N9", {
        rcl: 1,
        spawns: 0,
        extensions: 0,
        storage: false,
        links: false,
        ctrlContainer: false,
        sources: [[14, 22]]
      })
    );

    for (let t = 1; t <= 20; t++) sim.tick();

    assert.equal(sim.errors?.length ?? 0, 0, "no bot errors");
    assert.deepEqual(sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")), []);
    assert.equal(ctrlUser(sim, "W1N1"), "bot", "standing home stays owned");
    assert.equal(ctrlUser(sim, "W1N2"), "bot", "live sponsored spawnless room stays owned");
    assert.equal(ctrlUser(sim, "W9N9"), "bot", "hopeless spawnless room stays owned below GCL limit");
  });

  it("unclaims a 0-source spawnless room adjacent to a standing home at GCL limit", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false });
    const cluster = ["W1N1", "W1N2"];
    sim.addRoom("W1N1", makeClusterTerrain("W1N1", cluster), makeOwnedRoomObjects("W1N1", { rcl: 4, storageEnergy: 20000 }));
    sim.addRoom(
      "W1N2",
      makeClusterTerrain("W1N2", cluster),
      makeOwnedRoomObjects("W1N2", {
        rcl: 1,
        spawns: 0,
        extensions: 0,
        storage: false,
        links: false,
        ctrlContainer: false,
        sources: []
      })
    );

    for (let t = 1; t <= 20; t++) sim.tick();

    assert.equal(sim.errors?.length ?? 0, 0, "no bot errors");
    assert.deepEqual(sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")), []);
    assert.equal(ctrlUser(sim, "W1N1"), "bot", "standing home stays owned");
    assert.notEqual(ctrlUser(sim, "W1N2"), "bot", "0-source spawnless room cannot be rebuilt and is unclaimed at GCL limit");
  });
});
