import { assert } from "chai";
import { nearer } from "../../src/ops/stock";
import { planUpgraders } from "../../src/ops/upgradeScore";
import { upgraderBody } from "../../src/sizing";

const spot = (x: number, y: number, roomName = "W0N0") => ({ x, y, roomName });
const store = (x: number, y: number, roomName = "W0N0") => ({ pos: spot(x, y, roomName) });

describe("ops stock: a store within reach of spawn and controller has one owner", () => {
  const spawn = spot(25, 25);
  const ctrl = spot(25, 19);
  const bank = store(25, 23);
  const ctrlBox = store(25, 21);

  it("the spawn keeps what is nearer it, the controller what is nearer it", () => {
    assert.deepEqual(nearer([bank, ctrlBox], spawn, ctrl, true), [bank]);
    assert.deepEqual(nearer([bank, ctrlBox], ctrl, spawn, false), [ctrlBox]);
  });

  it("a tie goes to the spawn, so no store is in both nodes and none is in neither", () => {
    const all = [bank, ctrlBox, store(24, 22), store(26, 21)];
    const atSpawn = nearer(all, spawn, ctrl, true);
    const atCtrl = nearer(all, ctrl, spawn, false);
    assert.include(atSpawn, all[2]);
    assert.isEmpty(atSpawn.filter(s => atCtrl.includes(s)));
    assert.equal(atSpawn.length + atCtrl.length, all.length);
  });

  it("a controller right beside the bank does not take the spawn's own ring", () => {
    const close = spot(25, 22);
    assert.deepEqual(nearer([bank], spawn, close, true), [bank]);
    assert.isEmpty(nearer([bank], close, spawn, false));
  });

  it("another room's anchor takes nothing", () => {
    assert.deepEqual(nearer([bank, ctrlBox], spawn, spot(25, 21, "W1N0"), true), [bank, ctrlBox]);
    assert.deepEqual(nearer([bank], spawn, null, true), [bank]);
  });
});

describe("ops upgrade: a short bridge to parked upgraders beats one-CARRY walkers", () => {
  const BUDGET = 1300;
  const TTL = 1450;
  const FLOW = 66;

  it("three tiles from the bank, walkers net less from the same flow than a parked crew", () => {
    const walk = planUpgraders(FLOW, BUDGET, 3, TTL, 40)!;
    const parked = planUpgraders(FLOW, BUDGET, 0, TTL, 40)!;
    const net = (p: typeof walk): number => p.count * (2 * p.each.cpEt - p.each.consumes.energyEt);
    assert.isAbove(net(parked), net(walk));
    assert.isBelow(parked.count, walk.count);
    assert.isAbove(parked.body.work, walk.body.work);
    assert.isAtMost(parked.body.work, upgraderBody(BUDGET)!.work);
  });
});
