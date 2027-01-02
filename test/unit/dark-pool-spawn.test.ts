/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { CREEP_LIFE, SPAWN_TICKS_PER_PART, walkPace } from "../../src/primitives";
import { builderBodyFor, hunterBody, upgraderBody } from "../../src/sizing";
import {
  DEFAULT_CREDIT_TARGET,
  DEFAULT_DEBT_TILT,
  DEFAULT_DONOR_RESERVE_FLOOR,
  DEFAULT_FOCUS_DRIP_WEIGHT,
  DEFAULT_GROWTH_DRIP_WEIGHT,
  DEFAULT_OVERDRAFT_FLOOR,
  OpsCreditMemory,
  RoomDarkState,
  SpawnLendDemand,
  SpawnLendRoomState,
  applyDarkPoolSpawn,
  defaultRoomCreditPolicy,
  planDarkPool,
  planDarkPoolSpawns,
  roomCreditRate,
  settleCreditLedger,
  spawnAskBreakdown
} from "../../src/ops/darkPool";
import { labBoostEnergyPerPart, labBoostMineralPerPart, lendCreepCost, lendPartCount } from "../../src/ops/boostLend";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants: Record<string, any> = { ...require("@screeps/common/lib/constants") };

const sumBalances = (accounts: Record<string, { balance: number }>): number =>
  Object.values(accounts).reduce((s, a) => s + a.balance, 0);

function makeTermRoom(room: string, term: Record<string, number>, opts: Partial<RoomDarkState> = {}): RoomDarkState {
  return {
    room,
    rcl: 7,
    terminalNodeId: `term:${room}`,
    terminalStore: { energy: 30000, ...term },
    terminalFree: 150000,
    terminalCooldown: 0,
    hasTerminal: true,
    allowSend: true,
    allowReceive: true,
    account: { balance: 100000, floor: 0, target: DEFAULT_CREDIT_TARGET },
    ...opts
  };
}

function makeSpawnRoom(room: string, opts: Partial<SpawnLendRoomState> = {}): SpawnLendRoomState {
  return {
    room,
    rcl: 8,
    energyCapacity: 12900,
    hasLabs: false,
    labCount: 0,
    hasTerminal: true,
    spawnSparePartsEt: 0.1,
    spawnTickWorth: 0,
    energyAvailable: 100000,
    energyReserve: 1000,
    uses: { energy: [{ worth: 0.4, amount: 1_000_000 }] },
    account: { balance: 0, floor: DEFAULT_DONOR_RESERVE_FLOOR, target: DEFAULT_CREDIT_TARGET, dripWeight: 0 },
    ...opts
  };
}

describe("dark-pool-spawn: sub-RCL6 credit accounts and pure donor spawn lending", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(constants)) setGlobal(k, v);
  });

  afterEach(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  describe("sub-RCL 6 credit accounts", () => {
    it("gives RCL 1-5 rooms overdraft floor and positive dripWeight even if isDonor is passed", () => {
      for (const rcl of [1, 2, 3, 4, 5]) {
        const growth = defaultRoomCreditPolicy(rcl, false, true);
        assert.equal(growth.floor, DEFAULT_OVERDRAFT_FLOOR);
        assert.equal(growth.target, DEFAULT_CREDIT_TARGET);
        assert.equal(growth.dripWeight, DEFAULT_GROWTH_DRIP_WEIGHT);
        assert.isAbove(growth.dripWeight, 0);

        const focus = defaultRoomCreditPolicy(rcl, true, true);
        assert.equal(focus.floor, DEFAULT_OVERDRAFT_FLOOR);
        assert.equal(focus.dripWeight, DEFAULT_FOCUS_DRIP_WEIGHT);
        assert.isAbove(focus.dripWeight, 0);

        const forcedDonor = defaultRoomCreditPolicy(rcl, false, true, true);
        assert.equal(forcedDonor.floor, DEFAULT_OVERDRAFT_FLOOR);
        assert.isAbove(forcedDonor.dripWeight, 0);
      }

      const rcl6Donor = defaultRoomCreditPolicy(6, false, true, true);
      assert.equal(rcl6Donor.floor, DEFAULT_DONOR_RESERVE_FLOOR);
      assert.equal(rcl6Donor.dripWeight, 0);
    });

    it("clamps externalBudgets to 0 without terminal or below RCL 6 and redistributes strictly to terminal rooms", () => {
      const r8 = makeTermRoom("W0N0", { energy: 50000 }, { rcl: 8, account: { balance: 0, floor: DEFAULT_DONOR_RESERVE_FLOOR, target: DEFAULT_CREDIT_TARGET } });
      const r6 = makeTermRoom("W1N0", { energy: 10000 }, { rcl: 6, account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET } });
      const r7 = makeTermRoom("W2N0", { energy: 10000 }, { rcl: 7, account: { balance: 200000, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET } });
      const r4 = makeTermRoom("W3N0", { energy: 10000 }, { rcl: 4, hasTerminal: false, account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET } });
      const r2 = makeTermRoom("W4N0", { energy: 10000 }, { rcl: 2, hasTerminal: false, account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET } });

      const positive = planDarkPool([r8, r6, r7, r4, r2], { liquidCredits: 240_000 });
      assert.equal(positive.externalBudgets.W0N0, 0);
      assert.equal(positive.externalBudgets.W3N0, 0);
      assert.equal(positive.externalBudgets.W4N0, 0);
      assert.closeTo(positive.externalBudgets.W1N0, 100_000, 1e-6);
      assert.closeTo(positive.externalBudgets.W2N0, 140_000, 1e-6);
      assert.closeTo(sumBalances(Object.fromEntries(Object.entries(positive.externalBudgets).map(([k, v]) => [k, { balance: v }]))), 240_000, 1e-6);

      const zero = planDarkPool([r8, r6, r7, r4, r2], { liquidCredits: 0 });
      for (const room of ["W0N0", "W1N0", "W2N0", "W3N0", "W4N0"]) {
        assert.equal(zero.externalBudgets[room], 0);
      }
      assert.closeTo(sumBalances(zero.accounts), 200_000, 1e-6);
    });

    it("conserves treasury + sum(balances) === gameCredits strictly at gameCredits === 0 and positive credits", () => {
      const rooms = ["W0N0", "W1N0", "W2N0"];
      const policies = {
        W0N0: defaultRoomCreditPolicy(8, false, true),
        W1N0: defaultRoomCreditPolicy(4, true, true),
        W2N0: defaultRoomCreditPolicy(2, false, true)
      };

      const zeroLedger = settleCreditLedger(undefined, { credits: 0 }, rooms, 1, policies);
      assert.equal(zeroLedger.treasury, 0);
      assert.closeTo(zeroLedger.treasury + sumBalances(zeroLedger.accounts), 0, 1e-6);

      const posLedger = settleCreditLedger(undefined, { credits: 400_000 }, rooms, 2, policies);
      const totalDripWeight = DEFAULT_FOCUS_DRIP_WEIGHT + DEFAULT_GROWTH_DRIP_WEIGHT;
      const expectedFocus = (400_000 * DEFAULT_FOCUS_DRIP_WEIGHT) / totalDripWeight;
      const expectedGrowth = (400_000 * DEFAULT_GROWTH_DRIP_WEIGHT) / totalDripWeight;
      assert.closeTo(posLedger.treasury + sumBalances(posLedger.accounts), 400_000, 1e-6);
      assert.equal(posLedger.accounts.W0N0.balance, 0);
      assert.closeTo(posLedger.accounts.W1N0.balance, expectedFocus, 1e-6);
      assert.closeTo(posLedger.accounts.W2N0.balance, expectedGrowth, 1e-6);

      const afterSpawn = applyDarkPoolSpawn(posLedger, {
        donorRoom: "W0N0",
        recipientRoom: "W1N0",
        creditAmount: 123_456
      });
      assert.closeTo(afterSpawn.treasury + sumBalances(afterSpawn.accounts), 400_000, 1e-6);
      assert.equal(afterSpawn.accounts.W0N0.balance, 123_456);
      assert.closeTo(afterSpawn.accounts.W1N0.balance, expectedFocus - 123_456, 1e-6);
    });

    it("never picks sub-RCL 6 or terminal-less rooms as terminal senders or receivers", () => {
      const senderNoTerm = makeTermRoom(
        "W0N0",
        { energy: 90000, H: 5000 },
        { rcl: 5, hasTerminal: false, uses: {} }
      );
      const senderRcl5FlagTrue = makeTermRoom(
        "W1N0",
        { energy: 90000, H: 5000 },
        { rcl: 5, hasTerminal: true, uses: {} }
      );
      const donorRcl8 = makeTermRoom(
        "W2N0",
        { energy: 90000, H: 5000 },
        { rcl: 8, uses: {} }
      );
      const recvRcl4 = makeTermRoom(
        "W3N0",
        { energy: 0, H: 0 },
        {
          rcl: 4,
          hasTerminal: true,
          uses: { energy: [{ worth: 2.0, amount: 50000 }], H: [{ worth: 90, amount: 1000 }] }
        }
      );
      const recvNoTerm = makeTermRoom(
        "W4N0",
        { energy: 0, H: 0 },
        {
          rcl: 6,
          hasTerminal: false,
          uses: { energy: [{ worth: 2.0, amount: 50000 }], H: [{ worth: 90, amount: 1000 }] }
        }
      );

      const res = planDarkPool([senderNoTerm, senderRcl5FlagTrue, donorRcl8, recvRcl4, recvNoTerm], {
        liquidCredits: 100_000
      });
      assert.isEmpty(res.sends);
      assert.equal(res.externalBudgets.W0N0, 0);
      assert.equal(res.externalBudgets.W1N0, 0);
      assert.equal(res.externalBudgets.W3N0, 0);
      assert.equal(res.externalBudgets.W4N0, 0);
      assert.closeTo(res.externalBudgets.W2N0, 100_000, 1e-6);
    });
  });

  describe("unboosted multi-donor spawn lending", () => {
    it("splits unboosted upgrader demand across 3x RCL 8 donors feeding a 1-spawn RCL 4 room without double-bidding", () => {
      const donors = [
        makeSpawnRoom("W1N0", { spawnSparePartsEt: 0.02, energyAvailable: 80000 }),
        makeSpawnRoom("W0N1", { spawnSparePartsEt: 0.02, energyAvailable: 80000 }),
        makeSpawnRoom("W2N0", { spawnSparePartsEt: 0.02, energyAvailable: 80000 })
      ];
      const recipient = makeSpawnRoom("W0N0", {
        rcl: 4,
        energyCapacity: 1300,
        hasTerminal: false,
        spawnSparePartsEt: 0,
        spawnTickWorth: 12,
        energyAvailable: 5000,
        uses: { energy: [{ worth: 1.2, amount: 50000 }] },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET, dripWeight: 1 }
      });
      const demands: SpawnLendDemand[] = [
        { kind: "upgrade", recipientRoom: "W0N0", upgradeFlowEt: 45, ctrlSpots: 3 }
      ];
      const snapshot = JSON.stringify({ rooms: [...donors, recipient], demands });

      const result = planDarkPoolSpawns([...donors, recipient], demands, {
        soldAt: 85,
        boughtAt: 140,
        debtTilt: DEFAULT_DEBT_TILT
      });

      assert.strictEqual(JSON.stringify({ rooms: [...donors, recipient], demands }), snapshot, "inputs must not mutate");
      assert.lengthOf(result.orders, 3);
      assert.deepEqual(
        result.orders.map(o => o.donorRoom).sort(),
        ["W0N1", "W1N0", "W2N0"]
      );
      for (const order of result.orders) {
        assert.equal(order.kind, "upgrade");
        assert.equal(order.recipientRoom, "W0N0");
        assert.isUndefined(order.boost);
        assert.equal(order.count, 1);
        assert.equal(order.body.work, 15);
        assert.equal(order.activeLife, CREEP_LIFE - order.walk * walkPace(order.body));
        assert.isAtLeast(order.creditAmount, order.askCredits - 1e-6);
        assert.isAtMost(order.creditAmount, order.bidCredits + 1e-6);
      }
      assert.isEmpty(result.residualDemands);
      assert.closeTo(sumBalances(result.accounts), 0, 1e-6);
      assert.isBelow(result.accounts.W0N0.balance, 0);
      assert.isAtLeast(result.accounts.W0N0.balance, DEFAULT_OVERDRAFT_FLOOR);
    });

    it("splits unboosted builder demand across multiple donors while deducting remaining energy flow and progress", () => {
      const donorA = makeSpawnRoom("W1N0", { spawnSparePartsEt: 0.03, energyAvailable: 80000 });
      const donorB = makeSpawnRoom("W0N1", { spawnSparePartsEt: 0.03, energyAvailable: 80000 });
      const recipient = makeSpawnRoom("W0N0", {
        rcl: 4,
        energyCapacity: 1300,
        hasTerminal: false,
        spawnSparePartsEt: 0,
        spawnTickWorth: 15,
        energyAvailable: 5000,
        uses: { energy: [{ worth: 1.4, amount: 50000 }] },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET, dripWeight: 1 }
      });
      const demands: SpawnLendDemand[] = [
        {
          kind: "build",
          recipientRoom: "W0N0",
          remainingProgress: 100000,
          structureType: STRUCTURE_STORAGE,
          buildEnergyEt: 35,
          buildSupplyDist: 4
        }
      ];

      const result = planDarkPoolSpawns([donorA, donorB, recipient], demands, { soldAt: 85, boughtAt: 140 });
      assert.lengthOf(result.orders, 2);
      assert.deepEqual(
        result.orders.map(o => o.donorRoom).sort(),
        ["W0N1", "W1N0"]
      );
      assert.closeTo(sumBalances(result.accounts), 0, 1e-6);
      const residual = result.residualDemands[0];
      if (residual && residual.kind === "build") {
        assert.isBelow(residual.remainingProgress, 100000);
        assert.isBelow(residual.buildEnergyEt ?? 0, 35);
      }
    });

    it("blocks net-energy-destroying unboosted lends across equal-cost rooms despite credit-rate spread", () => {
      const donor = makeSpawnRoom("W1N0", {
        spawnTickWorth: 0,
        uses: { energy: [{ worth: 1.0, amount: 1_000_000 }] },
        account: { balance: 0, floor: DEFAULT_DONOR_RESERVE_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });
      const recipient = makeSpawnRoom("W0N0", {
        rcl: 4,
        energyCapacity: 1300,
        hasTerminal: false,
        spawnTickWorth: 0,
        uses: { energy: [{ worth: 1.0, amount: 1_000_000 }] },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });
      const res = planDarkPoolSpawns(
        [donor, recipient],
        [{ kind: "upgrade", recipientRoom: "W0N0", upgradeFlowEt: 15 }],
        { soldAt: 85, boughtAt: 140 }
      );
      assert.isEmpty(res.orders);
      assert.closeTo(sumBalances(res.accounts), 0, 1e-6);
    });
  });

  describe("spawn shadow-price gating", () => {
    it("prefers a farther slack donor (V_S(spawn) === 0) over a closer busy donor (V_S(spawn) > 0)", () => {
      const busyNear = makeSpawnRoom("W1N0", { spawnTickWorth: 60, uses: { energy: [{ worth: 0.4, amount: 1_000_000 }] } });
      const slackFar = makeSpawnRoom("W2N0", { spawnTickWorth: 0, uses: { energy: [{ worth: 0.4, amount: 1_000_000 }] } });
      const recipient = makeSpawnRoom("W0N0", {
        rcl: 4,
        energyCapacity: 1300,
        hasTerminal: false,
        spawnTickWorth: 15,
        energyAvailable: 5000,
        uses: { energy: [{ worth: 1.2, amount: 50000 }] },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });

      const res = planDarkPoolSpawns(
        [busyNear, slackFar, recipient],
        [{ kind: "upgrade", recipientRoom: "W0N0", upgradeFlowEt: 15, maxCreeps: 1 }],
        { soldAt: 85, boughtAt: 140 }
      );
      assert.lengthOf(res.orders, 1);
      assert.equal(res.orders[0].donorRoom, "W2N0");
      assert.equal(res.orders[0].spawnTickWorth, 0);
    });

    it("prices out marginal lends when donor V_S(spawn) exceeds surplus and matches exact Ask_S formula", () => {
      const body = upgraderBody(12900, 10, 50, { upgrade: "GH" })!;
      const acct = { balance: 0, floor: DEFAULT_DONOR_RESERVE_FLOOR, target: DEFAULT_CREDIT_TARGET };
      const cS = roomCreditRate(acct, 85, 140, DEFAULT_DEBT_TILT);

      const slackAsk = spawnAskBreakdown({
        body,
        boost: { upgrade: "GH" },
        energyWorth: 0.4,
        spawnTickWorth: 0,
        creditValue: cS,
        mineralWorth: { GH: 6 }
      });
      const busyAsk = spawnAskBreakdown({
        body,
        boost: { upgrade: "GH" },
        energyWorth: 0.4,
        spawnTickWorth: 25,
        creditValue: cS,
        mineralWorth: { GH: 6 }
      });

      const expectedBodyE = lendCreepCost(body);
      const expectedParts = lendPartCount(body);
      const expectedSpawnTicks = expectedParts * SPAWN_TICKS_PER_PART;
      const expectedQm = body.work * labBoostMineralPerPart();
      const expectedLabE = body.work * labBoostEnergyPerPart();
      const expectedSlackEnergy = expectedBodyE * 0.4 + expectedQm * 6 + expectedLabE * 0.4;
      const expectedBusyEnergy = expectedSlackEnergy + expectedSpawnTicks * 25;

      assert.closeTo(slackAsk.askEnergy, expectedSlackEnergy, 1e-9);
      assert.closeTo(slackAsk.askCredits, expectedSlackEnergy / cS, 1e-6);
      assert.closeTo(busyAsk.askEnergy, expectedBusyEnergy, 1e-9);
      assert.closeTo(busyAsk.askCredits, expectedBusyEnergy / cS, 1e-6);
      assert.closeTo(busyAsk.askCredits - slackAsk.askCredits, (expectedSpawnTicks * 25) / cS, 1e-6);

      const pricedOutDonor = makeSpawnRoom("W1N0", {
        hasLabs: true,
        labCount: 3,
        spawnTickWorth: 200,
        storageStore: { energy: 100000, GH: 5000 },
        uses: { energy: [{ worth: 0.4, amount: 1_000_000 }] }
      });
      const recipient = makeSpawnRoom("W0N0", {
        rcl: 4,
        energyCapacity: 1300,
        hasTerminal: false,
        energyAvailable: 5000,
        uses: { energy: [{ worth: 1.0, amount: 50000 }] },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });
      const res = planDarkPoolSpawns(
        [pricedOutDonor, recipient],
        [{ kind: "upgrade", recipientRoom: "W0N0", upgradeFlowEt: 15, allowUnboosted: false, boosts: ["GH"] }],
        { soldAt: 85, boughtAt: 140, mineralCosts: { GH: 6 } }
      );
      assert.isEmpty(res.orders);
    });
  });

  describe("boosted upgrade, build, SK-hunter, and generic lending", () => {
    it("prices boosted GH upgrader with exact Ask_S, honors donor boost ownReserve and energyReserve, and settles via applyDarkPoolSpawn", () => {
      const ghBody = upgraderBody(12900, 10, 50, { upgrade: "GH" })!;
      const dose = ghBody.work * labBoostMineralPerPart();
      const labE = ghBody.work * labBoostEnergyPerPart();
      const totalE = lendCreepCost(ghBody) + labE;

      const blockedReserve = makeSpawnRoom("W1N0", {
        hasLabs: true,
        labCount: 3,
        energyAvailable: 5000 + 219,
        energyReserve: 5000,
        storageStore: { GH: 5000 },
        uses: { energy: [{ worth: 0.5, amount: 1_000_000 }] }
      });
      const blockedBoostReserve = makeSpawnRoom("W2N0", {
        hasLabs: true,
        labCount: 3,
        energyAvailable: 100000,
        energyReserve: 1000,
        storageStore: { GH: 400 + labBoostMineralPerPart() - 1 },
        ownReserve: { GH: 400 },
        uses: { energy: [{ worth: 0.5, amount: 1_000_000 }] }
      });
      const recipient = makeSpawnRoom("W0N0", {
        rcl: 4,
        energyCapacity: 1300,
        hasTerminal: false,
        energyAvailable: 5000,
        uses: { energy: [{ worth: 1.0, amount: 50000 }] },
        account: { balance: 100_000, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });

      assert.isEmpty(
        planDarkPoolSpawns(
          [blockedReserve, blockedBoostReserve, recipient],
          [{ kind: "upgrade", recipientRoom: "W0N0", upgradeFlowEt: 15, allowUnboosted: false, boosts: ["GH"] }],
          { soldAt: 85, boughtAt: 140, mineralCosts: { GH: 6 } }
        ).orders
      );

      const partialBoostDonor = makeSpawnRoom("W2N0", {
        hasLabs: true,
        labCount: 3,
        energyAvailable: 100000,
        energyReserve: 1000,
        storageStore: { GH: 400 + dose - 1 },
        ownReserve: { GH: 400 },
        uses: { energy: [{ worth: 0.5, amount: 1_000_000 }] }
      });
      const downsized = planDarkPoolSpawns(
        [partialBoostDonor, recipient],
        [{ kind: "upgrade", recipientRoom: "W0N0", upgradeFlowEt: 15, allowUnboosted: false, boosts: ["GH"] }],
        { soldAt: 85, boughtAt: 140, mineralCosts: { GH: 6 } }
      );
      assert.lengthOf(downsized.orders, 1);
      assert.equal(downsized.orders[0].body.work, 8);
      assert.isAtLeast(400 + dose - 1 - downsized.orders[0].mineralCost, 400);

      const donor = makeSpawnRoom("W1N0", {
        hasLabs: true,
        labCount: 3,
        spawnTickWorth: 2,
        energyAvailable: totalE + 1000,
        energyReserve: 1000,
        storageStore: { GH: 400 + dose },
        ownReserve: { GH: 400 },
        uses: { energy: [{ worth: 0.5, amount: 1_000_000 }] }
      });
      const res = planDarkPoolSpawns(
        [donor, recipient],
        [{ kind: "upgrade", recipientRoom: "W0N0", upgradeFlowEt: 15, allowUnboosted: false, boosts: ["GH"] }],
        { soldAt: 85, boughtAt: 140, mineralCosts: { GH: 6 } }
      );
      assert.lengthOf(res.orders, 1);
      const order = res.orders[0];
      assert.equal(order.compound, "GH");
      assert.deepEqual(order.body, ghBody);
      assert.equal(order.mineralCost, dose);
      assert.equal(order.labEnergyCost, labE);
      assert.equal(order.bodyEnergyCost, lendCreepCost(ghBody));
      assert.equal(order.activeLife, CREEP_LIFE - 50 * walkPace(ghBody));

      const cS = roomCreditRate(donor.account, 85, 140, DEFAULT_DEBT_TILT);
      const expectedAskEnergy =
        lendCreepCost(ghBody) * 0.5 + lendPartCount(ghBody) * SPAWN_TICKS_PER_PART * 2 + dose * 6 + labE * 0.5;
      assert.closeTo(order.askCredits, expectedAskEnergy / cS, 1e-6);

      const ledger: OpsCreditMemory = {
        treasury: 50_000,
        settledTick: 10,
        accounts: {
          W1N0: { ...donor.account },
          W0N0: { ...recipient.account }
        }
      };
      const before = ledger.treasury + sumBalances(ledger.accounts);
      const settled = applyDarkPoolSpawn(ledger, order);
      assert.closeTo(settled.treasury + sumBalances(settled.accounts), before, 1e-6);
      assert.closeTo(settled.accounts.W1N0.balance, donor.account.balance + order.creditAmount, 1e-6);
      assert.closeTo(settled.accounts.W0N0.balance, recipient.account.balance - order.creditAmount, 1e-6);
      assert.strictEqual(applyDarkPoolSpawn(settled, { donorRoom: "W1N0", recipientRoom: "W1N0", creditAmount: 500 }), settled);
      assert.strictEqual(applyDarkPoolSpawn(settled, { donorRoom: "W1N0", recipientRoom: "W0N0", creditAmount: 0 }), settled);
    });

    it("prices boosted build lends, honors ownBuildWork fallback reserve, and ignores tiny sites", () => {
      const lhBody = builderBodyFor(12900, 4, 15, 50, { build: "LH" })!;
      const dose = lhBody.work * labBoostMineralPerPart();
      const donorShort = makeSpawnRoom("W1N0", {
        hasLabs: true,
        labCount: 3,
        storageStore: { LH: 5 * labBoostMineralPerPart() + dose - 1 },
        ownBuildWork: 5
      });
      const donorOk = makeSpawnRoom("W2N0", {
        hasLabs: true,
        labCount: 3,
        storageStore: { LH: 5 * labBoostMineralPerPart() + dose },
        ownBuildWork: 5
      });
      const recipient = makeSpawnRoom("W0N0", {
        rcl: 5,
        energyCapacity: 1800,
        hasTerminal: false,
        energyAvailable: 5000,
        uses: { energy: [{ worth: 1.0, amount: 50000 }] },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });

      const res = planDarkPoolSpawns(
        [donorShort, donorOk, recipient],
        [
          {
            kind: "build",
            recipientRoom: "W0N0",
            remainingProgress: 45000,
            structureType: STRUCTURE_SPAWN,
            buildEnergyEt: 15,
            buildSupplyDist: 4,
            allowUnboosted: false,
            boosts: ["LH"]
          }
        ],
        { soldAt: 85, boughtAt: 140, mineralCosts: { LH: 6 } }
      );
      assert.lengthOf(res.orders, 1);
      assert.equal(res.orders[0].donorRoom, "W2N0");
      assert.equal(res.orders[0].compound, "LH");

      const tiny = planDarkPoolSpawns(
        [donorOk, recipient],
        [
          {
            kind: "build",
            recipientRoom: "W0N0",
            remainingProgress: 200,
            structureType: STRUCTURE_ROAD,
            buildEnergyEt: 15,
            buildSupplyDist: 4,
            allowUnboosted: false,
            boosts: ["LH"]
          }
        ],
        { soldAt: 85, boughtAt: 140, mineralCosts: { LH: 6 } }
      );
      assert.isEmpty(tiny.orders);
    });

    it("lends boosted or unboosted SK hunters from RCL 7/8 donors to a 1-spawn RCL 6 neighbor", () => {
      const donorR7 = makeSpawnRoom("W1N0", {
        rcl: 7,
        energyCapacity: 5600,
        hasLabs: true,
        labCount: 6,
        spawnSparePartsEt: 0.1,
        spawnTickWorth: 0,
        energyAvailable: 100000,
        storageStore: { UH: 3000, energy: 100000 },
        uses: { energy: [{ worth: 0.4, amount: 1_000_000 }] }
      });
      const recipientR6 = makeSpawnRoom("W0N0", {
        rcl: 6,
        energyCapacity: 2300,
        hasLabs: false,
        spawnSparePartsEt: 0,
        energyAvailable: 5000,
        uses: { energy: [{ worth: 1.0, amount: 50000 }] },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });

      const uhBody = hunterBody(5600, 3, 60, { attack: "UH" })!;
      const unboostedBody = hunterBody(5600, 3, 60)!;

      const boostedRes = planDarkPoolSpawns(
        [donorR7, recipientR6],
        [
          {
            kind: "hunter",
            recipientRoom: "W0N0",
            lairs: 3,
            lap: 60,
            worthEt: 30,
            allowUnboosted: false,
            boostProfiles: [{ attack: "UH" }]
          }
        ],
        { soldAt: 85, boughtAt: 140, mineralCosts: { UH: 6 } }
      );
      assert.lengthOf(boostedRes.orders, 1);
      assert.equal(boostedRes.orders[0].kind, "hunter");
      assert.equal(boostedRes.orders[0].donorRoom, "W1N0");
      assert.deepEqual(boostedRes.orders[0].body, uhBody);
      assert.equal(boostedRes.orders[0].mineralCost, uhBody.attack! * labBoostMineralPerPart());
      assert.equal(boostedRes.orders[0].labEnergyCost, uhBody.attack! * labBoostEnergyPerPart());
      assert.equal(boostedRes.orders[0].activeLife, CREEP_LIFE - 50 * walkPace(uhBody));
      assert.closeTo(sumBalances(boostedRes.accounts), 0, 1e-6);

      const unboostedRes = planDarkPoolSpawns(
        [donorR7, recipientR6],
        [{ kind: "hunter", recipientRoom: "W0N0", lairs: 3, lap: 60, worthEt: 30, boostProfiles: [] }],
        { soldAt: 85, boughtAt: 140 }
      );
      assert.lengthOf(unboostedRes.orders, 1);
      assert.deepEqual(unboostedRes.orders[0].body, unboostedBody);
      assert.equal(unboostedRes.orders[0].mineralCost, 0);
    });

    it("supports generic role lending across multiple donors with activeLife scaling", () => {
      const donorA = makeSpawnRoom("W1N0", { spawnSparePartsEt: 0.015 });
      const donorB = makeSpawnRoom("W0N1", { spawnSparePartsEt: 0.015 });
      const recipient = makeSpawnRoom("W0N0", {
        rcl: 3,
        energyCapacity: 800,
        hasTerminal: false,
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });
      const pioneer = { work: 4, carry: 4, move: 8 };
      const res = planDarkPoolSpawns(
        [donorA, donorB, recipient],
        [
          {
            kind: "generic",
            recipientRoom: "W0N0",
            role: "pioneer",
            body: pioneer,
            countNeeded: 2,
            worthPerCreep: 5000
          }
        ],
        { soldAt: 85, boughtAt: 140 }
      );
      assert.lengthOf(res.orders, 2);
      assert.deepEqual(
        res.orders.map(o => o.donorRoom).sort(),
        ["W0N1", "W1N0"]
      );
      assert.equal(res.orders[0].role, "pioneer");
      assert.equal(res.orders[0].activeLife, CREEP_LIFE - 50 * walkPace(pioneer));
      assert.isEmpty(res.residualDemands);
    });
  });

  describe("funded flow, controller spots, and credit-floor gating", () => {
    it("blocks upgrade and build WORK when funded flow is 0 or omitted", () => {
      const donor = makeSpawnRoom("W1N0", { hasLabs: true, labCount: 3, storageStore: { GH: 5000, LH: 5000 } });
      const recipient = makeSpawnRoom("W0N0", {
        rcl: 4,
        energyCapacity: 1300,
        hasTerminal: false,
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });

      const res = planDarkPoolSpawns(
        [donor, recipient],
        [
          { kind: "upgrade", recipientRoom: "W0N0", workNeeded: 30, upgradeFlowEt: 0 },
          { kind: "upgrade", recipientRoom: "W0N0", workNeeded: 30 },
          { kind: "build", recipientRoom: "W0N0", remainingProgress: 50000, buildEnergyEt: 0 },
          { kind: "build", recipientRoom: "W0N0", remainingProgress: 50000 }
        ],
        { soldAt: 85, boughtAt: 140, mineralCosts: { GH: 6, LH: 6 } }
      );
      assert.isEmpty(res.orders);
    });

    it("caps lent upgraders by ctrlSpots and sizes boosted GH WORK to fit upgradeFlowEt", () => {
      const donor = makeSpawnRoom("W1N0", {
        hasLabs: true,
        labCount: 3,
        spawnSparePartsEt: 0.5,
        storageStore: { GH: 10000 },
        uses: { energy: [{ worth: 0.4, amount: 1_000_000 }] }
      });
      const recipient = makeSpawnRoom("W0N0", {
        rcl: 4,
        energyCapacity: 1300,
        hasTerminal: false,
        spawnTickWorth: 15,
        energyAvailable: 5000,
        uses: { energy: [{ worth: 1.2, amount: 50000 }] },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });

      const spotCapped = planDarkPoolSpawns(
        [donor, recipient],
        [{ kind: "upgrade", recipientRoom: "W0N0", upgradeFlowEt: 90, ctrlSpots: 2 }],
        { soldAt: 85, boughtAt: 140 }
      );
      const totalCreeps = spotCapped.orders.reduce((s, o) => s + o.count, 0);
      assert.equal(totalCreeps, 2);

      const alreadyFull = planDarkPoolSpawns(
        [donor, recipient],
        [{ kind: "upgrade", recipientRoom: "W0N0", upgradeFlowEt: 90, ctrlSpots: 2, existingLentCreeps: 2 }],
        { soldAt: 85, boughtAt: 140 }
      );
      assert.isEmpty(alreadyFull.orders);

      const ghFlowFit = planDarkPoolSpawns(
        [donor, recipient],
        [{ kind: "upgrade", recipientRoom: "W0N0", upgradeFlowEt: 15, allowUnboosted: false, boosts: ["GH"] }],
        { soldAt: 85, boughtAt: 140, mineralCosts: { GH: 6 } }
      );
      assert.lengthOf(ghFlowFit.orders, 1);
      assert.equal(ghFlowFit.orders[0].body.work, 10);
      assert.equal(ghFlowFit.orders[0].compound, "GH");
    });

    it("never lets a recipient breach its overdraft credit floor", () => {
      const donor = makeSpawnRoom("W1N0", {
        spawnSparePartsEt: 0.5,
        uses: { energy: [{ worth: 0.4, amount: 1_000_000 }] }
      });
      const recipient = makeSpawnRoom("W0N0", {
        rcl: 4,
        energyCapacity: 1300,
        hasTerminal: false,
        spawnTickWorth: 15,
        energyAvailable: 5000,
        uses: { energy: [{ worth: 1.2, amount: 50000 }] },
        account: { balance: -420_000, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });
      const res = planDarkPoolSpawns(
        [donor, recipient],
        [{ kind: "upgrade", recipientRoom: "W0N0", upgradeFlowEt: 45, ctrlSpots: 3 }],
        { soldAt: 85, boughtAt: 140 }
      );
      assert.isAtLeast(res.accounts.W0N0.balance, DEFAULT_OVERDRAFT_FLOOR);
      assert.equal(
        res.orders.reduce((s, o) => s + o.count, 0),
        1
      );
      assert.closeTo(sumBalances(res.accounts), -420_000, 1e-6);
    });
  });
});
