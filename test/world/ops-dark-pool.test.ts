/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, findAll, objects, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const DONOR = "W0N0";
const GROWTH = "W1N0";
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2]
];

const sumBalances = (ledger: { accounts: Record<string, { balance: number }> }): number =>
  Object.values(ledger.accounts).reduce((s, a) => s + a.balance, 0);

describe("gym: dark pool credits runtime conservation and clearing (DARK-POOL-CREDITS)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-dark-pool");

  it("conserves credits strictly across an RCL8 donor and RCL6 growth room, clears GH/energy, and avoids ping-pong", () => {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(DONOR, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 8, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnD", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 250000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 50000, GH: 3000 } },
      ...extensions(60, { energy: 200, level: 8 })
    ]);
    sim.addRoom(GROWTH, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnG", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 250000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 20000 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.user.money = 500_000 * 1000;
    sim.setHistory("energy", Array(14).fill(100));
    sim.setHistory("H", Array(14).fill(400));
    sim.setHistory("Z", Array(14).fill(10));
    sim.addOrder({ type: "buy", resourceType: "energy", price: 95, amount: 1e6, roomName: "W5N0" });

    const roomGH = (room: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room)
        .reduce((sum: number, o: any) => sum + (o.store?.GH || 0), 0);

    let maxLedgerError = 0;
    let firstGhTick: number | null = null;
    let peakDonorBalance = 0;
    let donorSends = 0;
    let growthSends = 0;
    let sawLedger = false;

    runFor(sim, 300, tick => {
      const ledger = sim.memoryData.opsCredits;
      if (ledger) {
        sawLedger = true;
        const err = Math.abs(ledger.treasury + sumBalances(ledger) - sim.credits);
        if (err > maxLedgerError) maxLedgerError = err;
        peakDonorBalance = Math.max(peakDonorBalance, ledger.accounts[DONOR]?.balance ?? 0);
      }
      if (firstGhTick === null && roomGH(GROWTH) > 0) firstGhTick = tick;
      donorSends = sim.audit?.[DONOR]?.terminalSends ?? 0;
      growthSends = sim.audit?.[GROWTH]?.terminalSends ?? 0;
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(sawLedger, "Memory.opsCredits must be populated");
    assert.isBelow(maxLedgerError, 1e-3, `credit conservation violated (max error=${maxLedgerError})`);
    assert.isAtLeast(donorSends, 1, "RCL 8 donor must send GH via dark pool");
    assert.equal(growthSends, 0, "RCL 6 growth room must not ping-pong resources back to donor");
    assert.isNotNull(firstGhTick, "RCL 6 growth room must receive GH from donor");

    const ledger = sim.memoryData.opsCredits;
    assert.isOk(ledger.accounts[DONOR], "donor room must have a credit account");
    assert.isOk(ledger.accounts[GROWTH], "growth room must have a credit account");
    assert.equal(ledger.accounts[DONOR].floor, 500_000, "RCL 8 donor gets positive reserve floor");
    assert.isBelow(ledger.accounts[GROWTH].floor, 0, "RCL 6 climbing room gets negative overdraft floor");
    assert.isAbove(peakDonorBalance, 500_000, "donor must earn credits above ceiling from dark-pool sale");
    assert.isAtMost(ledger.accounts[DONOR].balance, 500_000, "treasury sweep must cap donor at ceiling");

    const termD = findAll(sim, "terminal").find((t: any) => t.room === DONOR);
    const termG = findAll(sim, "terminal").find((t: any) => t.room === GROWTH);
    assert.isOk(termD && termG);
  });

  it("keeps strict zero-credit conservation in a no-market 2-room colony while sharing GH", () => {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(DONOR, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnD", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 10000, GH: 3000 } },
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(GROWTH, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnG", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 10000 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...extensions(40, { energy: 50, level: 6 })
    ]);

    const roomGH = (room: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room)
        .reduce((sum: number, o: any) => sum + (o.store?.GH || 0), 0);

    let maxErr = 0;
    let firstGhTick: number | null = null;
    runFor(sim, 300, tick => {
      const ledger = sim.memoryData.opsCredits;
      if (ledger) {
        const err = Math.abs(ledger.treasury + sumBalances(ledger) - sim.credits);
        if (err > maxErr) maxErr = err;
      }
      if (firstGhTick === null && roomGH(GROWTH) > 0) firstGhTick = tick;
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isBelow(maxErr, 1e-6);
    assert.isNotNull(firstGhTick, "no-market colony must share GH via dark pool");
    assert.equal(sim.audit?.[GROWTH]?.terminalSends ?? 0, 0, "receiver must not ping-pong GH back");
  });
});
