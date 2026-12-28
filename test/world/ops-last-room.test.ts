/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { makeClusterTerrain, makeOwnedRoomObjects } = require("../sim/expandGyms");

const R1 = "W1N1";
const R2 = "W1N2";

function seedFinished(sim: any, room: string, hasTwoSources: boolean): void {
  for (const [i, [x, y]] of [
    [27, 27],
    [28, 27]
  ].entries()) {
    const _id = `twr_${room}_${i}`;
    sim.roomObjects[_id] = {
      _id,
      type: "tower",
      room,
      x,
      y,
      user: "bot",
      hits: 3000,
      hitsMax: 3000,
      store: { energy: 1000 },
      storeCapacityResource: { energy: 1000 },
      notifyWhenAttacked: true
    };
  }
  const conts = hasTwoSources
    ? [
        [15, 22],
        [35, 35]
      ]
    : [[15, 22]];
  for (const [i, [x, y]] of conts.entries()) {
    const _id = `cnt_${room}_${i}`;
    sim.roomObjects[_id] = {
      _id,
      type: "container",
      room,
      x,
      y,
      hits: 250000,
      hitsMax: 250000,
      store: { energy: 0 },
      storeCapacity: 2000,
      nextDecayTime: 5000,
      notifyWhenAttacked: true
    };
  }
}

describe("ops LAST-ROOM and DONOR-RING guards", function () {
  this.timeout(180000);
  const bot = opsBot("ops-last-room");

  it("RCL8 at stor=0 yields self-upgrade and forwards >=10 e/t to climbing RCL7 without starving mining", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(R1, makeClusterTerrain(R1, [R1, R2]), makeOwnedRoomObjects(R1, { rcl: 8, storageEnergy: 0 }));
    sim.addRoom(
      R2,
      makeClusterTerrain(R2, [R1, R2]),
      makeOwnedRoomObjects(R2, { rcl: 7, sources: [[14, 21]], storageEnergy: 0 })
    );
    seedFinished(sim, R1, true);
    seedFinished(sim, R2, false);

    let selfUp = 0;
    let arrived = 0;
    sim.onCreepAction = (creep: any, action: string, delta: number) => {
      if (action === "upgradeController" && creep.room === R1) selfUp -= delta;
      if (action === "transfer" || action === "drop") {
        const job = sim.memoryData.creeps?.[creep.name]?.job || "";
        const m = /^haul:spawn:(W\d+N\d+)->/.exec(job);
        if (creep.room === R2 && m && m[1] === R1) arrived -= delta;
      }
    };

    sim.run(1500);
    selfUp = 0;
    arrived = 0;
    sim.resetAudit();
    const win = 1500;
    sim.run(win);

    const selfUpEt = selfUp / win;
    const arrivedEt = arrived / win;
    const harvEt = (sim.getEnergyAudit(R1).harvested || 0) / win;
    console.log(`LAST-ROOM: selfUp=${selfUpEt.toFixed(1)}/t arrived=${arrivedEt.toFixed(1)}/t harv=${harvEt.toFixed(1)}/t`);
    assert.equal(sim.errors.length, 0, "no bot errors");
    assert.isBelow(selfUpEt, 5, `RCL8 self-upgrade ${selfUpEt.toFixed(1)} e/t should stay below 5 e/t`);
    assert.isAtLeast(arrivedEt, 10, `RCL8 delivered ${arrivedEt.toFixed(1)} e/t to RCL7 (expected >= 10 e/t)`);
    assert.isAtLeast(harvEt, 18, `RCL8 mining ${harvEt.toFixed(1)} e/t starved (expected >= 18 e/t)`);
  });

  it("two RCL8 rooms with 16k vs 14k storage send 0 energy to each other and both keep upgrading", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(R1, makeClusterTerrain(R1, [R1, R2]), makeOwnedRoomObjects(R1, { rcl: 8, storageEnergy: 16000 }));
    sim.addRoom(R2, makeClusterTerrain(R2, [R1, R2]), makeOwnedRoomObjects(R2, { rcl: 8, storageEnergy: 14000 }));
    seedFinished(sim, R1, true);
    seedFinished(sim, R2, true);

    let sent = 0;
    const up: Record<string, number> = { [R1]: 0, [R2]: 0 };
    sim.onCreepAction = (creep: any, action: string, delta: number) => {
      if (action === "upgradeController" && up[creep.room] !== undefined) up[creep.room] -= delta;
      if (action === "transfer" || action === "drop") {
        const job = sim.memoryData.creeps?.[creep.name]?.job || "";
        const m = /^haul:spawn:(W\d+N\d+)->/.exec(job);
        if (m && m[1] !== creep.room) sent -= delta;
      }
    };

    sim.run(1500);
    sent = 0;
    up[R1] = 0;
    up[R2] = 0;
    const win = 1500;
    sim.run(win);

    const up1 = up[R1] / win;
    const up2 = up[R2] / win;
    console.log(`DONOR-RING: sent=${sent} W1N1_up=${up1.toFixed(1)}/t W1N2_up=${up2.toFixed(1)}/t`);
    assert.equal(sim.errors.length, 0, "no bot errors");
    assert.equal(sent, 0, `expected 0 cross-room energy sent between RCL8 rooms, got ${sent}`);
    assert.isAtLeast(up1, 5, `W1N1 RCL8 upgrade ${up1.toFixed(1)} e/t dropped below 5 e/t`);
    assert.isAtLeast(up2, 5, `W1N2 RCL8 upgrade ${up2.toFixed(1)} e/t dropped below 5 e/t`);
  });
});
