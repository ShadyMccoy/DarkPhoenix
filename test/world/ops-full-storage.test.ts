/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
const { runStrip } = require("../sim/strip");

const TICKS = 5000;
const EXTENSIONS: Record<number, number> = { 6: 40, 7: 50, 8: 60 };
const FLOOR: Record<number, number> = { 6: 600000, 7: 580000, 8: 68000 };

describe("ops full storage: how much upgrading a full bank buys in 5k ticks", function () {
  this.timeout(600000);
  const bot = opsBot("ops-full-storage");
  const rooms = [6, 7, 8].map(rcl => ({ name: "full", rcl, exts: EXTENSIONS[rcl], stock: 900000, links: true }));
  let result: any;

  before(() => {
    result = runStrip(bot.file, rooms, TICKS);
  });

  it("runs without errors", () => assert.deepEqual(result.errors, []));

  rooms.forEach((room, i) => {
    it(`RCL${room.rcl}: upgrades at least ${FLOOR[room.rcl]} in ${TICKS} ticks`, () => {
      const points = result.rooms[i].cpEt * TICKS;
      console.log(`RCL${room.rcl} ${Math.round(points)} points, ${result.rooms[i].cpEt.toFixed(1)}/t`);
      assert.isAtLeast(points, FLOOR[room.rcl]);
    });
  });

  it("RCL8 stays at the 15 a tick its controller takes", () => {
    assert.isAtMost(result.rooms[2].cpEt, 15.01);
  });
});
