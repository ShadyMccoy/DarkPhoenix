import { assert } from "chai";
import { RoomMineralState, planMineralSends } from "../../src/ops/boostShare";

function makeRoom(
  room: string,
  opts: {
    uh2o?: number;
    uh?: number;
    needUh2o?: number;
    needUh?: number;
    reserveUh2o?: number;
    reserveUh?: number;
    energy?: number;
    storUh2o?: number;
  }
): RoomMineralState {
  const terminalStore: Partial<Record<ResourceConstant, number>> = {
    energy: opts.energy ?? 10000
  };
  if (opts.uh2o) terminalStore.UH2O = opts.uh2o;
  if (opts.uh) terminalStore.UH = opts.uh;
  const storageStore: Partial<Record<ResourceConstant, number>> = {};
  if (opts.storUh2o) storageStore.UH2O = opts.storUh2o;
  const needs: Partial<Record<ResourceConstant, number>> = {};
  if (opts.needUh2o) needs.UH2O = opts.needUh2o;
  if (opts.needUh) needs.UH = opts.needUh;
  const ownReserve: Partial<Record<ResourceConstant, number>> = {};
  if (opts.reserveUh2o) ownReserve.UH2O = opts.reserveUh2o;
  if (opts.reserveUh) ownReserve.UH = opts.reserveUh;
  return {
    room,
    rcl: 6,
    terminalNodeId: `term:${room}`,
    terminalStore,
    storageStore,
    needs,
    ownReserve,
    terminalCooldown: 0,
    hasTerminal: true,
    allowSend: true
  };
}

describe("boostShare attack boost sub-dose consolidation (BOOST-SHARE-CONSOLIDATE)", () => {
  it("consolidates 2-room sub-dose UH2O (245 + 155 = 400 >= 330) into the larger holder", () => {
    const a = makeRoom("W1N2", { uh2o: 245, needUh2o: 660 });
    const b = makeRoom("W1N0", { uh2o: 155, needUh2o: 660 });
    const plans = planMineralSends([a, b], {
      distance: () => 2,
      costFn: amt => Math.ceil(amt * 0.2)
    });
    assert.lengthOf(plans, 1);
    assert.equal(plans[0].fromRoom, "W1N0");
    assert.equal(plans[0].toRoom, "W1N2");
    assert.equal(plans[0].resource, "UH2O");
    assert.equal(plans[0].amount, 155);
  });

  it("consolidates 3-room sub-dose UH2O (150 + 120 + 100 = 370 >= 330) into the largest holder", () => {
    const r1 = makeRoom("W1N2", { uh2o: 150, needUh2o: 660 });
    const r2 = makeRoom("W1N1", { uh2o: 120, needUh2o: 660 });
    const r3 = makeRoom("W1N0", { uh2o: 100, needUh2o: 660 });
    const plans = planMineralSends([r1, r2, r3], {
      distance: () => 1,
      costFn: amt => Math.ceil(amt * 0.1)
    });
    assert.lengthOf(plans, 2);
    assert.isTrue(plans.every(p => p.toRoom === "W1N2" && p.resource === "UH2O"));
    const sent = plans.reduce((sum, p) => sum + p.amount, 0);
    assert.equal(sent, 220);
  });

  it("does not churn when combined sub-dose pool cannot form a single dose (100 + 100 < 330)", () => {
    const a = makeRoom("W1N2", { uh2o: 100, needUh2o: 660 });
    const b = makeRoom("W1N0", { uh2o: 100, needUh2o: 660 });
    const plans = planMineralSends([a, b], {
      distance: () => 1,
      costFn: amt => Math.ceil(amt * 0.1)
    });
    assert.deepEqual(plans, []);
  });

  it("never drains a >= oneDose holder or a room with an active ownReserve", () => {
    const ready = makeRoom("W1N1", { uh2o: 405, needUh2o: 660 });
    const sub = makeRoom("W1N0", { uh2o: 255, needUh2o: 660 });
    const plans1 = planMineralSends([ready, sub], {
      distance: () => 1,
      costFn: amt => Math.ceil(amt * 0.1)
    });
    assert.isTrue(plans1.every(p => p.fromRoom !== "W1N1"));

    const reserved = makeRoom("W1N2", { uh2o: 245, needUh2o: 660, reserveUh2o: 330 });
    const other = makeRoom("W1N0", { uh2o: 155, needUh2o: 660, reserveUh2o: 330 });
    const plans2 = planMineralSends([reserved, other], {
      distance: () => 1,
      costFn: amt => Math.ceil(amt * 0.1)
    });
    assert.deepEqual(plans2, []);
  });
});
