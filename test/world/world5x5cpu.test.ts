/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
const { FastSim } = require("../sim/fastSim");
const { add5x5cpu, world5x5cpuStats, HUB_ROOMS, REMOTE_ROOMS, ALL_ROOMS } = require("../sim/world5x5cpu");
const { parseArgs, resolveOwned, summarizeWorld, DEFAULT_SNAP } = require("../../scripts/gym-cpu");

const BOT_FILE = path.resolve(__dirname, "../../dist/ops-main.js");

describe("5x5 CPU scaling gym world", () => {
  it("populates 25 rooms with 13 owned hub colonies and 12 remote interstitial rooms", () => {
    const sim = new FastSim({ botFile: BOT_FILE, gclLevel: HUB_ROOMS.length, logConsole: false });
    const rooms = add5x5cpu(sim);
    assert.sameMembers(rooms, ALL_ROOMS);
    assert.equal(HUB_ROOMS.length, 13);
    assert.equal(REMOTE_ROOMS.length, 12);

    const s = summarizeWorld(sim);
    assert.equal(s.ownedRooms, 13);
    assert.equal(s.spawns, 13);

    const objects = Object.values(sim.roomObjects).filter(Boolean) as any[];
    for (const room of HUB_ROOMS) {
      const inRoom = objects.filter(o => o.room === room);
      const ctrl = inRoom.find(o => o.type === "controller");
      assert.equal(ctrl.user, "bot", `${room} should be owned`);
      assert.equal(ctrl.level, 5, `${room} should start at RCL 5`);
      assert.equal(inRoom.filter(o => o.type === "spawn").length, 1, `${room} spawn`);
      assert.equal(inRoom.filter(o => o.type === "source").length, 2, `${room} sources`);
      assert.equal(inRoom.filter(o => o.type === "mineral").length, 1, `${room} mineral`);
    }
    for (const room of REMOTE_ROOMS) {
      const inRoom = objects.filter(o => o.room === room);
      const ctrl = inRoom.find(o => o.type === "controller");
      assert.isNull(ctrl.user, `${room} should be unowned`);
      assert.equal(inRoom.filter(o => o.type === "spawn").length, 0, `${room} should have no spawn`);
    }
  });

  it("reports stats covering all 7 raw minerals across the 13 hubs", () => {
    const stats = world5x5cpuStats();
    assert.equal(stats.roomCount, 25);
    assert.equal(stats.ownedCount, 13);
    assert.equal(stats.remoteCount, 12);
    assert.equal(stats.totalSources, 38);
    assert.sameMembers(Object.keys(stats.minerals), ["H", "O", "U", "L", "K", "Z", "X"]);
  });

  it("supports configurable owned room selection and CLI parsing", () => {
    assert.equal(resolveOwned("5").length, 5);
    assert.equal(resolveOwned("all").length, 25);
    assert.deepEqual(resolveOwned("W2N2,W1N1"), ["W2N2", "W1N1"]);

    const opts = parseArgs(["--save", "tmp.json", "--grow", "200", "--level", "6", "--owned", "8"]);
    assert.equal(opts.mode, "save");
    assert.equal(opts.grow, 200);
    assert.equal(opts.level, 6);
    assert.equal(opts.owned, "8");
  });

  it("loads the stored 5x5 CPU snapshot and ticks cleanly with zero errors", function () {
    this.timeout(60000);
    if (!fs.existsSync(DEFAULT_SNAP)) this.skip();
    const sim = FastSim.loadSnapshot(DEFAULT_SNAP, { botFile: BOT_FILE, logConsole: false });
    const s = summarizeWorld(sim);
    assert.equal(s.ownedRooms, 13);
    assert.isAbove(s.creeps, 0);
    for (let t = 0; t < 5; t++) sim.tick();
    assert.equal(sim.errors.length, 0, sim.errors[0] || "unexpected sim error");
  });
});
