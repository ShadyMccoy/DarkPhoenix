import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runStrip, UPGRADE_ROOMS } = require("../sim/strip");

const TICKS = 2000;
/** Owner 2026-12-25: a crew is sized to spend the storage, or 80% of it, in its lifetime. */
const SPENT = 0.8;
const RCL8_CAP = 15;

const pick = (rcl: number, name: string): any => UPGRADE_ROOMS.find((c: any) => c.rcl === rcl && c.name === name);
const SPENT_ROOMS = [pick(4, "20k"), pick(4, "100k"), pick(3, "20k on the ground"), pick(5, "100k, linked"), pick(7, "100k, linked")];
const EMPTY = pick(4, "empty bank");
const CAPPED = pick(8, "100k, linked, capped at 15");

describe("ops stock: banked energy is spent on the controller", function () {
  this.timeout(300000);
  const bot = opsBot("ops-stock");
  let result: any;
  const room = (c: any): any => result.rooms.find((r: any) => r.rcl === c.rcl && r.name === c.name);

  before(() => {
    result = runStrip(bot.file, [EMPTY, ...SPENT_ROOMS, CAPPED], TICKS);
  });

  it("runs without errors", () => assert.deepEqual(result.errors, []));

  for (const c of SPENT_ROOMS) {
    it(`RCL${c.rcl} ${c.name}: at least 80% of the bank is gone after ${TICKS} ticks`, () => {
      assert.isAtLeast(room(c).drawn, SPENT, `${room(c).stockLeft} of ${c.stock} still banked`);
    });
  }

  it("a bigger bank buys a bigger crew", () => {
    const [none, some, lots] = [EMPTY, SPENT_ROOMS[0], SPENT_ROOMS[1]].map(c => room(c).meanWork);
    assert.isAbove(some, none * 1.5);
    assert.isAbove(lots, some * 1.5);
  });

  it("what leaves the bank becomes control points, not rot or bodies", () => {
    const { cpEt, stock, drawn } = room(SPENT_ROOMS[1]);
    assert.isAtLeast((cpEt * TICKS) / (stock * drawn), 0.8);
  });

  it("at RCL8 the crew stays at the 15 a tick the controller takes", () => {
    const { cpEt, bodies } = room(CAPPED);
    assert.isAtLeast(cpEt, RCL8_CAP * 0.85);
    const upgraders = Object.values<string>(bodies).filter(b => b.startsWith("upgrade"));
    assert.isAtMost(upgraders.length, 4, upgraders.join(", "));
  });
});
