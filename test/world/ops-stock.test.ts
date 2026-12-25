import { assert } from "chai";
import { upgraderBody } from "../../src/sizing";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runStrip, UPGRADE_ROOMS } = require("../sim/strip");

const TICKS = 2000;
/** Owner 2026-12-25: a crew is sized to spend the storage, or 80% of it, in its lifetime. */
const SPENT = 0.8;
const RCL8_CAP = 15;

const pick = (rcl: number, name: string): any => UPGRADE_ROOMS.find((c: any) => c.rcl === rcl && c.name === name);
const BESIDE = pick(4, "100k, controller beside");
const SPENT_ROOMS = [
  pick(4, "20k"),
  pick(4, "100k"),
  pick(3, "20k on the ground"),
  pick(5, "100k, linked"),
  pick(7, "100k, linked"),
  BESIDE,
  pick(5, "100k, hauled")
];
const EMPTY = pick(4, "empty bank");
const HEAVY = pick(4, "300k");
const CAPPED = pick(8, "100k, linked, capped at 15");

describe("ops stock: banked energy is spent on the controller", function () {
  this.timeout(300000);
  const bot = opsBot("ops-stock");
  let result: any;
  const room = (c: any): any => result.rooms.find((r: any) => r.rcl === c.rcl && r.name === c.name);

  before(() => {
    result = runStrip(bot.file, [EMPTY, ...SPENT_ROOMS, HEAVY, CAPPED], TICKS);
  });

  it("runs without errors", () => assert.deepEqual(result.errors, []));

  for (const c of SPENT_ROOMS) {
    it(`RCL${c.rcl} ${c.name}: at least 80% of the bank is gone after ${TICKS} ticks`, () => {
      assert.isAtLeast(room(c).drawn, SPENT, `${room(c).stockLeft} of ${c.stock} still banked`);
    });
  }

  it(`RCL4 300k: spends at least 62% of the bank on one spawn and turns it into CP`, () => {
    const { drawn, stockLeft, stock, cpEt, bodies } = room(HEAVY);
    assert.isAtLeast(drawn, 0.62, `${stockLeft} of ${stock} still banked`);
    assert.isAtLeast(cpEt, 75, `only ${cpEt.toFixed(1)} cp/t`);
    assert.isAtLeast((cpEt * TICKS) / (stock * drawn), 0.8, `low CP yield per drained energy`);
    const bridgeKinds = new Set(
      Object.values<string>(bodies)
        .filter(b => /^(haul|roadHaul) 0W(1[0-9]|2[0-5])C/.test(b))
        .map(b => b.split(" ")[0])
    );
    assert.deepEqual([...bridgeKinds], ["roadHaul"], `bridge flipped kinds: ${[...bridgeKinds].join(", ")}`);
  });

  it("a bigger bank buys a bigger crew", () => {
    const [none, some, lots] = [EMPTY, SPENT_ROOMS[0], SPENT_ROOMS[1]].map(c => room(c).meanWork);
    assert.isAbove(some, none * 1.5);
    assert.isAbove(lots, some * 1.5);
  });

  it("what leaves the bank becomes control points, not rot or bodies", () => {
    const { cpEt, stock, drawn } = room(SPENT_ROOMS[1]);
    assert.isAtLeast((cpEt * TICKS) / (stock * drawn), 0.8);
  });

  it("with the controller beside the bank, the crew is a few upgraders of the size the budget buys", () => {
    const { bodies, capacity } = room(BESIDE);
    const works = Object.values<string>(bodies)
      .filter(b => b.startsWith("upgrade"))
      .map(b => Number(/ (\d+)W/.exec(b)![1]));
    const mean = works.reduce((s, w) => s + w, 0) / works.length;
    assert.isAtLeast(mean, 0.75 * upgraderBody(capacity)!.work, works.join(", "));
  });

  it("at RCL8 the crew stays at the 15 a tick the controller takes", () => {
    const { cpEt, bodies } = room(CAPPED);
    assert.isAtLeast(cpEt, RCL8_CAP * 0.85);
    const upgraders = Object.values<string>(bodies).filter(b => b.startsWith("upgrade"));
    assert.isAtMost(upgraders.length, 4, upgraders.join(", "));
  });
});
