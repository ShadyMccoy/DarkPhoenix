/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { extensions, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findCase, makeClusterTerrain, runClusterCase } = require("../sim/expandGyms");

const sumBalances = (ledger: { accounts: Record<string, { balance: number }> }): number =>
  Object.values(ledger.accounts).reduce((s, a) => s + a.balance, 0);

function loadMain(): any {
  const g = globalThis as any;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [k, v] of Object.entries({ ...C, TERRAIN_MASK_WALL: 1, TERRAIN_MASK_SWAMP: 2 })) {
    saved.set(k, Object.getOwnPropertyDescriptor(g, k));
    Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
  }
  const prevCreep = g.Creep;
  const prevPos = g.RoomPosition;
  if (g.Creep === undefined) {
    g.Creep = class MockCreep {
      public move() {
        return 0;
      }
      public moveTo() {
        return 0;
      }
    };
  }
  if (g.RoomPosition === undefined) {
    g.RoomPosition = class MockPos {
      public constructor(public x: number, public y: number, public roomName: string) {}
    };
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("../../src/ops/main");
  } finally {
    if (prevCreep === undefined) delete g.Creep;
    else g.Creep = prevCreep;
    if (prevPos === undefined) delete g.RoomPosition;
    else g.RoomPosition = prevPos;
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(g, k, d);
      else delete g[k];
    }
  }
}

describe("gym: dark pool spawn lending and sub-RCL 6 credit accounts (DARK-POOL-SPAWN-PH2A)", function () {
  this.timeout(180000);
  const bot = opsBot("ops-dark-pool-spawn");

  it("lend-unboosted-r4: RCL8 donor lends unboosted creeps to spawn-capped RCL4 and lifts R<8/t", () => {
    const r = runClusterCase(findCase("lend-unboosted-r4"), { botFile: bot.file });
    // eslint-disable-next-line no-console
    console.log(
      `[lend-unboosted-r4] lent=${r.lentCreeps} unboosted=${r.lentUnboosted} R<8/t=${r.rclCpPerTick} donorBusy=${r.donorSpawnBusyPct}% targetBusy=${r.targetSpawnBusyPct}%`
    );
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAtLeast(r.lentUnboosted, 1, "donor must lend >= 1 unboosted creep to RCL4 room");
    assert.isAbove(r.rclCpPerTick, 25, "unboosted lent upgraders must lift R<8/t above unlent baseline (22.0)");
  });

  it("boot-multi-3x8: 3x RCL8 donors finish Spawn1 cleanly and coordinate multi-donor unboosted lending", () => {
    const single = runClusterCase(findCase("boot-high-r8"), { botFile: bot.file });
    const multi = runClusterCase(findCase("boot-multi-3x8"), { botFile: bot.file });
    // eslint-disable-next-line no-console
    console.log(
      `[boot-spawn] single: sp1=${single.tSpawnBuilt}t lent=${single.lentCreeps} | multi: sp1=${multi.tSpawnBuilt}t lent=${multi.lentCreeps}`
    );
    assert.equal(single.errors, 0, "no bot errors in single-mother bootstrap");
    assert.equal(multi.errors, 0, "no bot errors in multi-mother bootstrap");
    assert.isNotNull(single.tSpawnBuilt, "single mother finishes Spawn1");
    assert.isNotNull(multi.tSpawnBuilt, "multi donors finish Spawn1");
    assert.isAtMost(multi.tSpawnBuilt, 1050, "3x RCL8 donors finish Spawn1 within local-source regen bound");
    assert.isAtLeast(multi.lentUnboosted, 2, "multi-donor cluster must lend unboosted creeps across donors");
  });

  it("conserves credits strictly across RCL4 (no terminal) + RCL8 and settles lent creep payment", () => {
    const donor = "W0N0";
    const child = "W1N0";
    const rooms = [donor, child];
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(donor, makeClusterTerrain(donor, rooms), [
      { type: "controller", x: 25, y: 10, owned: true, level: 8, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnD1", x: 25, y: 25, energy: 300 },
      { type: "spawn", name: "SpawnD2", x: 23, y: 25, energy: 300 },
      { type: "spawn", name: "SpawnD3", x: 27, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 250000 },
      { type: "terminal", x: 34, y: 29, store: { energy: 50000 } },
      ...extensions(60, { energy: 200, level: 8 })
    ]);
    sim.addRoom(child, makeClusterTerrain(child, rooms), [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnC", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 200000 },
      ...extensions(20, { energy: 50, level: 4 })
    ]);
    sim.user.money = 300_000 * 1000;
    sim.setHistory("energy", Array(14).fill(100));

    let maxLedgerError = 0;
    let sawLedger = false;
    let sawBothAccounts = false;
    let sawChildDebit = false;
    let sawLentCreep = false;

    runFor(sim, 300, () => {
      const ledger = sim.memoryData.opsCredits;
      if (ledger) {
        sawLedger = true;
        const err = Math.abs(ledger.treasury + sumBalances(ledger) - sim.credits);
        if (err > maxLedgerError) maxLedgerError = err;
        if (ledger.accounts[donor] && ledger.accounts[child]) {
          sawBothAccounts = true;
          if (ledger.accounts[child].balance < 300_000) sawChildDebit = true;
        }
      }
      const memCreeps = sim.memoryData?.creeps ?? {};
      for (const name of Object.keys(memCreeps)) {
        if (memCreeps[name]?.lendTo === child) sawLentCreep = true;
      }
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(sawLedger, "Memory.opsCredits must be populated");
    assert.isTrue(sawBothAccounts, "both RCL8 donor and sub-RCL6 child must have credit accounts");
    assert.isBelow(maxLedgerError, 1e-3, `credit conservation violated (max error=${maxLedgerError})`);
    assert.isTrue(sawLentCreep, "RCL8 donor must lend an unboosted creep to RCL4 child");
    assert.isTrue(sawChildDebit, "RCL4 child account must be debited when paying for a lent creep");
    assert.isAtLeast(sim.memoryData.opsCredits.accounts[donor].balance, 0);
    assert.isBelow(sim.memoryData.opsCredits.accounts[child].floor, 0, "RCL4 gets negative overdraft floor");
    assert.isAbove(sim.memoryData.opsCredits.accounts[child].dripWeight, 0, "RCL4 gets positive dripWeight");
  });

  it("opens sub-RCL6 accounts without diluting terminal climbingCeiling and clamps externalBudgets[RCL4] === 0", () => {
    const main = loadMain();
    const g = globalThis as any;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const setG = (k: string, v: any): void => {
      saved.set(k, Object.getOwnPropertyDescriptor(g, k));
      Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
    };
    const makeStore = (data: Record<string, number>, cap = 300000): any => {
      const store: Record<string, any> = { ...data };
      store.getUsedCapacity = (r?: string) =>
        r ? store[r] ?? 0 : Object.keys(data).reduce((s, k) => s + (store[k] || 0), 0);
      store.getFreeCapacity = () => Math.max(0, cap - store.getUsedCapacity());
      store.getCapacity = () => cap;
      return store;
    };
    const mkTermHome = (name: string, rcl: number, termData: Record<string, number>): any => {
      const desk: any = {
        id: `term:${name}`,
        room: { name },
        cooldown: 0,
        store: makeStore(termData, 300000),
        send: () => C.ERR_TIRED
      };
      const storage: any = { id: `stor:${name}`, structureType: C.STRUCTURE_STORAGE, store: makeStore({ energy: 200000 }, 1000000) };
      const termNode = { id: `term:${name}`, kind: "terminal", room: name, x: 26, y: 25, spots: 8, edges: {}, bufferedEnergy: termData.energy ?? 0, terminal: desk };
      const spawnNode = { id: `spawn:${name}`, kind: "spawn", room: name, x: 25, y: 25, spots: 8, edges: {}, bufferedEnergy: 200000, stores: [storage] };
      const room = { name, controller: { my: true, level: rcl }, terminal: desk, storage };
      return {
        room,
        graph: {
          roomName: name,
          tick: 10,
          rooms: { [name]: { rcl, rclProgress: 0, rclProgressTotal: 100000, energyAvailable: 300, energyCapacityAvailable: rcl >= 8 ? 12900 : 2300, creeps: [] } },
          nodes: { [termNode.id]: termNode, [spawnNode.id]: spawnNode },
          spawnNode,
          terminalNode: termNode,
          labNode: null,
          sourceNodes: [],
          controllerNode: null,
          openSites: [],
          raids: {}
        },
        plan: { room: name, tick: 10, ops: [], expectedCpEt: 0 },
        idle: []
      };
    };
    const mkSubHome = (name: string, rcl: number): any => {
      const storage: any = { id: `stor:${name}`, structureType: C.STRUCTURE_STORAGE, store: makeStore({ energy: 100000 }, 1000000) };
      const spawnNode = { id: `spawn:${name}`, kind: "spawn", room: name, x: 25, y: 25, spots: 8, edges: {}, bufferedEnergy: 100000, stores: [storage] };
      const room = { name, controller: { my: true, level: rcl }, storage };
      return {
        room,
        graph: {
          roomName: name,
          tick: 10,
          rooms: { [name]: { rcl, rclProgress: 0, rclProgressTotal: 100000, energyAvailable: 300, energyCapacityAvailable: 1300, creeps: [] } },
          nodes: { [spawnNode.id]: spawnNode },
          spawnNode,
          terminalNode: null,
          labNode: null,
          sourceNodes: [],
          controllerNode: null,
          openSites: [],
          raids: {}
        },
        plan: { room: name, tick: 10, ops: [], expectedCpEt: 0 },
        idle: []
      };
    };
    try {
      for (const [k, v] of Object.entries(C)) setG(k, v);
      const mem: any = {};
      setG("Memory", mem);
      const h8 = mkTermHome("W0N0", 8, { energy: 50000 });
      const h6a = mkTermHome("W1N0", 6, { energy: 20000 });
      const h6b = mkTermHome("W2N0", 6, { energy: 20000 });
      const h4 = mkSubHome("W3N0", 4);
      setG("Game", {
        time: 10,
        cpu: { getUsed: () => 0 },
        rooms: { W0N0: h8.room, W1N0: h6a.room, W2N0: h6b.room, W3N0: h4.room },
        market: {
          credits: 200_000,
          orders: {},
          incomingTransactions: [],
          outgoingTransactions: [],
          getHistory: () => [],
          getAllOrders: () => [],
          calcTransactionCost: (amt: number) => Math.ceil(amt * 0.05)
        },
        map: { getRoomLinearDistance: (a: string, b: string) => Math.abs(Number(a[1]) - Number(b[1])) }
      });
      const led = main.settleEmpireCredits([h8.room, h6a.room, h6b.room, h4.room], [h8, h6a, h6b, h4]);
      assert.isOk(led.accounts.W3N0, "sub-RCL6 room gets an account");
      assert.equal(led.accounts.W1N0.ceiling, 100_000, "climbingCeiling must split across 2 terminal climbing rooms, not 3");
      assert.equal(led.accounts.W2N0.ceiling, 100_000, "climbingCeiling must split across 2 terminal climbing rooms, not 3");
      assert.isUndefined(led.accounts.W3N0.ceiling, "sub-RCL6 room has no terminal climbingCeiling");
      assert.closeTo(led.treasury + sumBalances(led), 200_000, 1e-6);

      main.runMineralSharing([h8, h6a, h6b, h4]);
      const budgets = main.getDarkPoolExternalBudgets();
      assert.equal(budgets.W3N0, 0, "externalBudgets[RCL4] must be 0");
      assert.closeTo(main.getDarkPoolExternalBudgets().W0N0 + budgets.W1N0 + budgets.W2N0, 200_000, 1e-6);
      assert.isOk(mem.opsCredits.accounts.W3N0, "runMineralSharing must preserve sub-RCL6 account");
      assert.closeTo(mem.opsCredits.treasury + sumBalances(mem.opsCredits), 200_000, 1e-6);
    } finally {
      main.setDarkPoolExternalBudgets({});
      main.setDarkPoolResidualUses({});
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(g, k, d);
        else delete g[k];
      }
    }
  });
});
