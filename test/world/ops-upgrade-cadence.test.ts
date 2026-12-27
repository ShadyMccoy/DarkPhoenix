import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, opsBot, runFor } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const CTRL_POS = { x: 25, y: 10 };
const LINK_POS = { x: 24, y: 10 };
const CONT_POS = { x: 26, y: 10 };
const UPG_POS = { x: 25, y: 11 };

interface CadenceResult {
  withdraws: number;
  upgrades: number;
  cp: number;
  missedUpgradeTicks: number;
  zeroCarryTicks: number;
  errors: string[];
}

/**
 * Place one parked upgrader right between the controller and a stocked supply
 * (`link` or `container`), keep the supply topped up every tick, and record
 * every `withdraw` and `upgradeController` intent processed by FastSim.
 */
function measureCadence(
  botFile: string,
  opts: {
    work: number;
    carry: number;
    move?: number;
    rcl?: number;
    supply: "link" | "container";
    ticks: number;
    blinkOnTick?: number;
  }
): CadenceResult {
  const move = opts.move ?? 1;
  const rcl = opts.rcl ?? 6;
  const body: string[] = [
    ...Array(opts.work).fill("work"),
    ...Array(opts.carry).fill("carry"),
    ...Array(move).fill("move")
  ];
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const supplyObjs =
    opts.supply === "link"
      ? [
          { type: "link", ...LINK_POS, energy: 800 },
          { type: "link", x: 27, y: 25, energy: 800 }
        ]
      : [{ type: "container", ...CONT_POS, energy: 2000, freezeDecay: true }];

  const added = sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", ...CTRL_POS, owned: true, level: rcl, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(20, { level: rcl }),
    { type: "storage", x: 25, y: 23, energy: 100000 },
    ...supplyObjs
  ]);
  const ctrlId: string = added.find((o: any) => o.type === "controller")._id;
  const supplyId: string = added.find((o: any) => o.type === opts.supply && o.y === CTRL_POS.y)._id;
  const [creepObj] = sim.addRoomObjects(ROOM, [
    {
      type: "creep",
      name: "upgrade_cadence_1",
      body,
      x: UPG_POS.x,
      y: UPG_POS.y,
      energy: opts.carry * 50,
      ttl: 1400
    }
  ]);
  const creepId: string = creepObj._id;
  const jobId = `upgrade:ctrl:${ctrlId}`;
  sim.memoryData.creeps = { ...(sim.memoryData.creeps ?? {}), upgrade_cadence_1: { job: jobId } };

  let withdraws = 0;
  let upgrades = 0;
  let missedUpgradeTicks = 0;
  let zeroCarryTicks = 0;
  const misses: string[] = [];
  const origProcess = sim._processRooms.bind(sim);
  sim._processRooms = (intentList: Record<string, any>) => {
    const c = sim.roomObjects[creepId];
    if (c) {
      if ((c.store?.energy ?? 0) === 0) zeroCarryTicks++;
      const it = intentList[creepId];
      if (it?.withdraw) withdraws++;
      if (it?.upgradeController) upgrades++;
      else {
        missedUpgradeTicks++;
        if (misses.length < 3) {
          misses.push(
            `t=${sim.gameTime}@(${c.x},${c.y}) e=${c.store?.energy ?? 0} wd=${!!it?.withdraw} mv=${!!it?.move}`
          );
        }
      }
    }
    return origProcess(intentList);
  };

  // Stands in for a finished estate (matching ops-upgrade.test.ts): otherwise
  // the bot places an extension site mid-run and reassigns the upgrader to build it.
  const tick = sim.tick.bind(sim);
  sim.tick = () => {
    for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
      if (o?.type === "constructionSite") delete sim.roomObjects[id];
    }
    tick();
  };

  sim.resetAudit();
  const gclStart = sim.users?.bot?.gcl ?? 0;
  const fullSupply = opts.supply === "link" ? 800 : 2000;
  let step = 0;
  runFor(sim, opts.ticks, () => {
    const s = sim.roomObjects[supplyId];
    if (s?.store) s.store.energy = opts.blinkOnTick === step ? 0 : fullSupply;
    const c = sim.roomObjects[creepId];
    if (c) c.ageTime = sim.gameTime + 1000;
    if (sim.memoryData.creeps?.upgrade_cadence_1) sim.memoryData.creeps.upgrade_cadence_1.job = jobId;
    step++;
  });
  sim._processRooms = origProcess;
  const cp =
    rcl >= 8 ? ((sim.users?.bot?.gcl ?? 0) - gclStart) / opts.ticks : (sim.getEnergyAudit(ROOM).upgraded ?? 0) / opts.ticks;

  return { withdraws, upgrades, cp, missedUpgradeTicks, zeroCarryTicks, errors: sim.errors, misses } as CadenceResult & { misses: string[] };
}

describe("ops upgrader withdraw cadence", function () {
  this.timeout(120000);
  const bot = opsBot("ops-upgrade-cadence");

  const CASES = [
    // cap=50, 15W: 50 -> 35 -> 20 -> 5 (wd 45 + upg 15 -> 35) => 1 withdraw / 3 ticks
    { name: "15W1C1M at container", work: 15, carry: 1, supply: "container" as const, ticks: 60, maxWithdraws: 20, expectedCp: 15 },
    // cap=50, 14W: 50 -> 36 -> 22 -> 8 (wd 42 + upg 14 -> 36) => 1 withdraw / 3 ticks
    { name: "14W1C1M at link", work: 14, carry: 1, supply: "link" as const, ticks: 60, maxWithdraws: 20, expectedCp: 14 },
    // cap=100, 15W: 100 -> 85 -> 70 -> 55 -> 40 -> 25 -> 10 (wd 90 + upg 15 -> 85) => 1 withdraw / 6 ticks
    // (48t = 8 full cycles, ending before the room's t=51 extension-site placement reassigns the 2C creep to build.)
    { name: "15W2C1M at link", work: 15, carry: 2, supply: "link" as const, ticks: 48, maxWithdraws: 8, expectedCp: 15 },
    // cap=50, 10W (cap % work === 0): withdraws at carry=10 (<= work), never hits 0 (ERR_NOT_ENOUGH_RESOURCES).
    { name: "10W1C1M boundary (cap % work === 0)", work: 10, carry: 1, supply: "container" as const, ticks: 60, maxWithdraws: 15, expectedCp: 10 },
    // RCL8 cap=15/t with 20W1C1M: spend is 15, so withdraws every 3 ticks (50 -> 35 -> 20 -> 5), not every 2.
    { name: "20W1C1M at RCL8 (15/t cap)", work: 20, carry: 1, rcl: 8, supply: "link" as const, ticks: 60, maxWithdraws: 20, expectedCp: 15 },
    // Blink during tick 3 (set after step 1) when 15W1C1M is at carry=20 (above spend=15): upgrades 15 -> 5, refills next tick with 0 missed ticks.
    {
      name: "15W1C1M survives 1-tick supply blink at carry=20",
      work: 15,
      carry: 1,
      supply: "container" as const,
      ticks: 21,
      blinkOnTick: 1,
      maxWithdraws: 7,
      expectedCp: 15
    }
  ];

  for (const c of CASES) {
    it(`${c.name}: skips redundant withdraws and upgrades ${c.expectedCp} CP/t every tick`, () => {
      const r = measureCadence(bot.file, c);
      assert.deepEqual(r.errors, []);
      assert.equal(
        r.missedUpgradeTicks,
        0,
        `missed ${r.missedUpgradeTicks} upgradeController ticks (${(r as any).misses?.join("; ")})`
      );
      assert.equal(r.zeroCarryTicks, 0, `hit zero carry on ${r.zeroCarryTicks} ticks`);
      assert.equal(r.upgrades, c.ticks, `expected ${c.ticks} upgradeController intents`);
      assert.equal(r.cp, c.expectedCp, `expected ${c.expectedCp} CP/t, got ${r.cp}`);
      assert.isAtMost(
        r.withdraws,
        c.maxWithdraws,
        `issued ${r.withdraws} withdraws in ${c.ticks} ticks (expected <= ${c.maxWithdraws})`
      );
    });
  }

  it("15W1C1M beside a rotting ground pile keeps 2x spend pickup cadence", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    const added = sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL_POS, owned: true, level: 4, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(20, { level: 4 }),
      { type: "storage", x: 25, y: 23, energy: 100000 },
      { type: "container", ...CONT_POS, energy: 2000, freezeDecay: true }
    ]);
    const ctrlId: string = added.find((o: any) => o.type === "controller")._id;
    const contId: string = added.find((o: any) => o.type === "container")._id;
    const [creepObj, pileObj] = sim.addRoomObjects(ROOM, [
      {
        type: "creep",
        name: "upgrade_pile_1",
        body: [...Array(15).fill("work"), "carry", "move"],
        x: UPG_POS.x,
        y: UPG_POS.y,
        energy: 50,
        ttl: 1400
      },
      { type: "energy", x: UPG_POS.x + 1, y: UPG_POS.y, energy: 1500 }
    ]);
    const creepId: string = creepObj._id;
    const pileId: string = pileObj._id;
    const jobId = `upgrade:ctrl:${ctrlId}`;
    sim.memoryData.creeps = { ...(sim.memoryData.creeps ?? {}), upgrade_pile_1: { job: jobId } };

    let pickups = 0;
    let upgrades = 0;
    const origProcess = sim._processRooms.bind(sim);
    sim._processRooms = (intentList: Record<string, any>) => {
      const it = intentList[creepId];
      if (it?.pickup) pickups++;
      if (it?.upgradeController) upgrades++;
      return origProcess(intentList);
    };
    const tick = sim.tick.bind(sim);
    sim.tick = () => {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o?.type === "constructionSite") delete sim.roomObjects[id];
      }
      tick();
    };

    runFor(sim, 60, () => {
      const cont = sim.roomObjects[contId];
      if (cont?.store) cont.store.energy = 2000;
      const p = sim.roomObjects[pileId];
      if (p) p.energy = 1500;
      else sim.addRoomObjects(ROOM, [{ type: "energy", x: UPG_POS.x + 1, y: UPG_POS.y, energy: 1500 }]);
      const c = sim.roomObjects[creepId];
      if (c) c.ageTime = sim.gameTime + 1000;
      if (sim.memoryData.creeps?.upgrade_pile_1) sim.memoryData.creeps.upgrade_pile_1.job = jobId;
    });
    sim._processRooms = origProcess;

    assert.deepEqual(sim.errors, []);
    assert.equal(upgrades, 60, `expected 60 upgrades, got ${upgrades}`);
    assert.isAtLeast(pickups, 28, `expected 2x spend pickup cadence (~29 in 60t), got ${pickups}`);
  });
});
