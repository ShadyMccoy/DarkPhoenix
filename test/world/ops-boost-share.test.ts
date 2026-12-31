/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, findAll, objects, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM_A = "W0N0";
const ROOM_B = "W1N0";
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2]
];

describe("gym: empire terminal mineral sharing boosts RCL6 receiver with no market (BOOST-EMPIRE-SEND)", function () {
  this.timeout(60000);
  const bot = opsBot("ops-boost-share");

  function runScenario(donorGH: number, ticks: number) {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const donorTermStore: Record<string, number> = { energy: 10000 };
    if (donorGH > 0) donorTermStore.GH = donorGH;

    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(ROOM_A, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnA", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { type: "terminal", ...TERMINAL_POS, store: donorTermStore },
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(ROOM_B, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnB", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 10000 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...extensions(40, { energy: 50, level: 6 })
    ]);

    const roomGH = (room: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room)
        .reduce((sum: number, o: any) => sum + (o.store?.GH || 0), 0);

    let firstReceivedTick: number | null = null;
    let firstBoostTick: number | null = null;
    let cpGainedB = 0;
    let energySpentB = 0;
    let boostedCpB = 0;
    let boostedEnergyB = 0;
    let prevTotalGH = donorGH;

    runFor(sim, ticks, tick => {
      const ghB = roomGH(ROOM_B);
      if (firstReceivedTick === null && donorGH > 0 && ghB > 0) firstReceivedTick = tick;
      const totalGH = roomGH(ROOM_A) + ghB;
      if (firstBoostTick === null && donorGH > 0 && totalGH < prevTotalGH) firstBoostTick = tick;
      prevTotalGH = totalGH;
      const logs: any[] = sim.eventLogs?.[ROOM_B] || [];
      for (const ev of logs) {
        if (ev.event === C.EVENT_UPGRADE_CONTROLLER) {
          cpGainedB += ev.data.amount;
          energySpentB += ev.data.energySpent;
          if (firstBoostTick !== null) {
            boostedCpB += ev.data.amount;
            boostedEnergyB += ev.data.energySpent;
          }
        }
      }
    });

    const ghLeftA = roomGH(ROOM_A);
    const ghLeftB = roomGH(ROOM_B);
    const ghConsumed = donorGH - ghLeftA - ghLeftB;
    const auditA = sim.audit?.[ROOM_A] ?? {};
    const auditB = sim.audit?.[ROOM_B] ?? {};
    const labsB = findAll(sim, "lab").filter((l: any) => l.room === ROOM_B);

    return {
      sim,
      firstReceivedTick,
      firstBoostTick,
      cpGainedB,
      energySpentB,
      cpPerEnergyB: energySpentB > 0 ? cpGainedB / energySpentB : 0,
      boostedCpB,
      boostedEnergyB,
      boostedCpPerEnergyB: boostedEnergyB > 0 ? boostedCpB / boostedEnergyB : 0,
      ghLeftA,
      ghLeftB,
      ghConsumed,
      terminalSendsA: auditA.terminalSends ?? 0,
      energySentA: auditA.terminalSent ?? 0,
      energyReceivedB: auditB.terminalReceived ?? 0,
      labsB
    };
  }

  it("Room A ships surplus GH via terminal to Room B with 3 labs and no market, boosting upgraders past control CP/energy", () => {
    const TICKS = 1600;
    const control = runScenario(0, TICKS);
    const shared = runScenario(3000, TICKS);

    assert.equal(control.sim.errors.length, 0, control.sim.errors[0]);
    assert.equal(shared.sim.errors.length, 0, shared.sim.errors[0]);
    assert.equal(shared.energySentA, 0, "equal-energy rooms must not send energy");
    assert.equal(shared.energyReceivedB, 0, "receiver must not receive energy sends");
    assert.isAtLeast(shared.terminalSendsA, 1, "Room A terminal must ship GH to Room B");
    assert.isNotNull(shared.firstReceivedTick, "Room B must receive GH from Room A");
    assert.isNotNull(shared.firstBoostTick, "Room B must consume GH to boost an upgrader");
    assert.isAtLeast(shared.ghConsumed, 300, "expected >= 300 GH consumed by boostCreep");
    assert.isAbove(control.energySpentB, 5000, "control upgraded too little");
    assert.isAbove(shared.boostedEnergyB, 5000, "shared upgraded too little after boosting");
    assert.isAtLeast(shared.boostedCpPerEnergyB, control.cpPerEnergyB * 1.4);

    // eslint-disable-next-line no-console
    console.log(
      `[ops-boost-share] control: cp=${control.cpGainedB} e=${control.energySpentB} cp/e=${control.cpPerEnergyB.toFixed(
        4
      )} | ` +
        `shared: sends=${shared.terminalSendsA} recvTick=${shared.firstReceivedTick} boostTick=${
          shared.firstBoostTick
        } ghConsumed=${shared.ghConsumed} leftA=${shared.ghLeftA} leftB=${shared.ghLeftB} ` +
        `postBoost=${shared.boostedCpPerEnergyB.toFixed(4)} gain=+${(
          (shared.boostedCpPerEnergyB / control.cpPerEnergyB - 1) *
          100
        ).toFixed(1)}%`
    );
  });

  it("primes a donor terminal starting at 200e when storage has 50000e so runMineralSharing acts", () => {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(ROOM_A, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnA", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 200, GH: 3000 } },
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(ROOM_B, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnB", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 200 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...extensions(40, { energy: 50, level: 6 })
    ]);

    const roomGH = (room: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room)
        .reduce((sum: number, o: any) => sum + (o.store?.GH || 0), 0);

    let firstReceivedTick: number | null = null;
    runFor(sim, 1200, tick => {
      if (firstReceivedTick === null && roomGH(ROOM_B) > 0) firstReceivedTick = tick;
    });

    const auditA = sim.audit?.[ROOM_A] ?? {};
    const termA = findAll(sim, "terminal").find((t: any) => t.room === ROOM_A);
    const termB = findAll(sim, "terminal").find((t: any) => t.room === ROOM_B);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAtLeast(auditA.terminalSends ?? 0, 1, "Room A must prime fuel and ship GH to Room B");
    assert.isNotNull(firstReceivedTick, "Room B must receive GH from Room A");
    assert.isAbove(termA?.store?.energy ?? 0, 1000, "Room A terminal must stay primed above DEFAULT_ENERGY_RESERVE");
    assert.isAbove(termB?.store?.energy ?? 0, 1000, "Room B terminal must stay primed above DEFAULT_ENERGY_RESERVE");
    // eslint-disable-next-line no-console
    console.log(
      `[ops-boost-share/prime] sends=${auditA.terminalSends ?? 0} recvTick=${firstReceivedTick} termA=${
        termA?.store?.energy ?? 0
      } termB=${termB?.store?.energy ?? 0} ghA=${roomGH(ROOM_A)} ghB=${roomGH(ROOM_B)}`
    );
  });
});
