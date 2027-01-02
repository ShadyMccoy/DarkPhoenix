/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import {
  DEFAULT_CREDIT_TARGET,
  DEFAULT_DEBT_TILT,
  DEFAULT_DONOR_RESERVE_FLOOR,
  DEFAULT_MIN_TERM_ENERGY_BATCH,
  DEFAULT_OVERDRAFT_FLOOR,
  DEFAULT_PILE_FLOAT,
  EnergyHaulDemand,
  HaulRoomState,
  RoomDarkState,
  applyDarkPoolHaul,
  banklessTargetFloat,
  buildSpawnlessHaulTarget,
  defaultRoomCreditPolicy,
  haulAskBreakdown,
  isTerminalFullForEnergy,
  planDarkPool,
  planDarkPoolHauls,
  resolveTerminalEnergyBatch,
  roomCreditRate,
  settleCreditLedger,
  shouldSendTerminalEnergyBatch
} from "../../src/ops/darkPool";
import { scoreHaul } from "../../src/ops/defs/haul";
import { scoreRoadHaul } from "../../src/ops/defs/roadHaul";
import { scoreSpawn } from "../../src/ops/defs/shared";
import { shipShare } from "../../src/ops/worth";
import { haulerFleetFor } from "../../src/sizing";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants: Record<string, any> = { ...require("@screeps/common/lib/constants") };

const sumBalances = (accounts: Record<string, { balance: number }>): number =>
  Object.values(accounts).reduce((s, a) => s + a.balance, 0);

function makeHaulRoom(room: string, opts: Partial<HaulRoomState> = {}): HaulRoomState {
  return {
    room,
    rcl: 6,
    energyCapacity: 2300,
    hasBank: true,
    hasTerminal: true,
    terminalCooldown: 0,
    terminalFree: 150000,
    terminalStore: { energy: 50000 },
    storageStore: { energy: 180000 },
    energyReserve: 1000,
    exportFlowEt: 100,
    spawnSparePartsEt: 0.2,
    spawnTickWorth: 0,
    allowSend: true,
    allowHaul: true,
    allowReceive: true,
    uses: { energy: [{ worth: 0.4, amount: 1_000_000 }] },
    account: { balance: 0, floor: DEFAULT_DONOR_RESERVE_FLOOR, target: DEFAULT_CREDIT_TARGET, dripWeight: 0 },
    ...opts
  };
}

function makeRecipient(room: string, opts: Partial<HaulRoomState> = {}): HaulRoomState {
  return makeHaulRoom(room, {
    storageStore: { energy: 5000 },
    terminalStore: { energy: 0 },
    exportFlowEt: 0,
    spawnSparePartsEt: 0,
    uses: { energy: [{ worth: 1.2, amount: 100_000 }] },
    account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET, dripWeight: 1 },
    ...opts
  });
}

describe("dark-pool-haul: pure overland hauling pricing and channel selection", () => {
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

  describe("haulAskBreakdown formula", () => {
    it("matches ((1 + haulLoss) * V_S(energy) + partsPerEnergy * V_S(spawn)) / c_S exactly", () => {
      const acct = { balance: 0, floor: DEFAULT_DONOR_RESERVE_FLOOR, target: DEFAULT_CREDIT_TARGET };
      const cS = roomCreditRate(acct, 85, 140, DEFAULT_DEBT_TILT);

      const slack = haulAskBreakdown({
        haulLoss: 2 / 7,
        partsPerEnergy: 2 / 350,
        energyWorth: 0.4,
        spawnTickWorth: 0,
        creditValue: cS
      });
      const busy = haulAskBreakdown({
        haulLoss: 2 / 7,
        partsPerEnergy: 2 / 350,
        energyWorth: 0.4,
        spawnTickWorth: 25,
        creditValue: cS
      });

      const expectedTransport = (1 + 2 / 7) * 0.4;
      const expectedSpawn = (2 / 350) * 25;
      assert.closeTo(slack.transportEnergy, expectedTransport, 1e-12);
      assert.equal(slack.spawnEnergy, 0);
      assert.closeTo(slack.askEnergy, expectedTransport, 1e-12);
      assert.closeTo(slack.askCredits, expectedTransport / cS, 1e-9);

      assert.closeTo(busy.transportEnergy, expectedTransport, 1e-12);
      assert.closeTo(busy.spawnEnergy, expectedSpawn, 1e-12);
      assert.closeTo(busy.askEnergy, expectedTransport + expectedSpawn, 1e-12);
      assert.closeTo(busy.askCredits, (expectedTransport + expectedSpawn) / cS, 1e-9);
      assert.closeTo(busy.askCredits - slack.askCredits, expectedSpawn / cS, 1e-9);
    });

    it("clamps negative inputs to 0 and returns Infinity credits when creditValue <= 0", () => {
      const zeroTerm = haulAskBreakdown({
        haulLoss: -0.2,
        partsPerEnergy: -1,
        energyWorth: -0.5,
        spawnTickWorth: -10,
        creditValue: 0.01
      });
      assert.equal(zeroTerm.askEnergy, 0);
      assert.equal(zeroTerm.askCredits, 0);

      const badCredit = haulAskBreakdown({
        haulLoss: 0.1,
        partsPerEnergy: 0.002,
        energyWorth: 0.5,
        spawnTickWorth: 5,
        creditValue: 0
      });
      assert.closeTo(badCredit.askEnergy, 1.1 * 0.5 + 0.01, 1e-12);
      assert.equal(badCredit.askCredits, Infinity);
    });
  });

  describe("channel selection: terminal.send vs overland haul", () => {
    it("picks terminal.send at d=2 when shipShare(2) (~6.45%) < plain haulLoss (~28.6%) and target terminal has room", () => {
      const donor = makeHaulRoom("W1N1");
      const recipient = makeRecipient("W1N3");
      const demands: EnergyHaulDemand[] = [{ recipientRoom: "W1N3", flowEt: 15 }];

      const res = planDarkPoolHauls([donor, recipient], demands, { soldAt: 85, boughtAt: 140 });
      assert.lengthOf(res.orders, 1);
      const order = res.orders[0];
      assert.equal(order.channel, "terminal");
      assert.equal(order.donorRoom, "W1N1");
      assert.equal(order.recipientRoom, "W1N3");
      assert.equal(order.range, 2);
      assert.closeTo(order.flowEt, 15, 1e-9);
      assert.closeTo(order.haulLoss, shipShare(2), 1e-9);
      assert.equal(order.partsPerEnergy, 0);
      assert.equal(order.spawnPartsEt, 0);
      assert.isAtLeast(order.creditRateEt, 0);
      assert.isEmpty(res.residualDemands);
    });

    it("falls back to overland haul when recipient terminal is full (H: 300000 / terminalFree: 0)", () => {
      const donor = makeHaulRoom("W1N1");
      const recipient = makeRecipient("W1N3", { terminalFree: 0, terminalStore: { H: 300000 } as any });
      const demands: EnergyHaulDemand[] = [{ recipientRoom: "W1N3", flowEt: 10 }];

      const res = planDarkPoolHauls([donor, recipient], demands, { soldAt: 85, boughtAt: 140 });
      assert.lengthOf(res.orders, 1);
      const order = res.orders[0];
      assert.equal(order.channel, "haul");
      assert.equal(order.donorRoom, "W1N1");
      assert.equal(order.recipientRoom, "W1N3");
      assert.closeTo(order.flowEt, 10, 1e-9);
      assert.closeTo(order.haulLoss, 2 / 7, 1e-6);
      assert.closeTo(order.partsPerEnergy, 2 / 350, 1e-6);
      assert.isAbove(order.spawnPartsEt, 0);
      assert.isEmpty(res.residualDemands);
    });

    it("falls back to overland haul when either donor or recipient lacks a terminal", () => {
      const donorNoTerm = makeHaulRoom("W1N1", { rcl: 5, hasTerminal: false, terminalStore: undefined });
      const recvWithTerm = makeRecipient("W1N3");
      const r1 = planDarkPoolHauls([donorNoTerm, recvWithTerm], [{ recipientRoom: "W1N3", flowEt: 5 }], {
        soldAt: 85,
        boughtAt: 140
      });
      assert.lengthOf(r1.orders, 1);
      assert.equal(r1.orders[0].channel, "haul");

      const donorWithTerm = makeHaulRoom("W1N1");
      const recvNoTerm = makeRecipient("W1N3", { rcl: 4, hasTerminal: false, terminalStore: undefined });
      const r2 = planDarkPoolHauls([donorWithTerm, recvNoTerm], [{ recipientRoom: "W1N3", flowEt: 5 }], {
        soldAt: 85,
        boughtAt: 140
      });
      assert.lengthOf(r2.orders, 1);
      assert.equal(r2.orders[0].channel, "haul");
    });

    it("splits overflow to overland haul when target terminal has partial free capacity", () => {
      const donor = makeHaulRoom("W1N1");
      const recipient = makeRecipient("W1N3", { terminalFree: 200 });
      const demands: EnergyHaulDemand[] = [{ recipientRoom: "W1N3", flowEt: 30 }];

      const res = planDarkPoolHauls([donor, recipient], demands, { soldAt: 85, boughtAt: 140, terminalCooldown: 10 });
      assert.lengthOf(res.orders, 2);
      const termOrder = res.orders.find(o => o.channel === "terminal");
      const haulOrder = res.orders.find(o => o.channel === "haul");
      assert.isDefined(termOrder);
      assert.isDefined(haulOrder);
      assert.closeTo(termOrder!.flowEt, 20, 1e-9);
      assert.closeTo(haulOrder!.flowEt, 10, 1e-9);
      assert.isEmpty(res.residualDemands);
    });

    it("picks overland haul over terminal.send when haulLoss < shipShare(range) (short route or explicit loss)", () => {
      const donor = makeHaulRoom("W1N1", { spawnTickWorth: 0 });
      const recipient = makeRecipient("W1N3");
      const shortRes = planDarkPoolHauls([donor, recipient], [{ recipientRoom: "W1N3", flowEt: 10 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N3", dist: 20 }]
      });
      assert.lengthOf(shortRes.orders, 1);
      assert.equal(shortRes.orders[0].channel, "haul");
      assert.isBelow(shortRes.orders[0].haulLoss, shipShare(2));

      const explicitRes = planDarkPoolHauls([donor, recipient], [{ recipientRoom: "W1N3", flowEt: 10 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N3", dist: 100, haulLoss: 0.04, partsPerEnergy: 0.001 }]
      });
      assert.lengthOf(explicitRes.orders, 1);
      assert.equal(explicitRes.orders[0].channel, "haul");
      assert.closeTo(explicitRes.orders[0].haulLoss, 0.04, 1e-9);
    });

    it("prices paved road routes using scoreRoadHaul and yields lower haulLoss than plain haul", () => {
      const donor = makeHaulRoom("W1N1", { spawnTickWorth: 0 });
      const recipient = makeRecipient("W1N3", { hasTerminal: false, rcl: 5, terminalStore: undefined });
      const plainRes = planDarkPoolHauls([donor, recipient], [{ recipientRoom: "W1N3", flowEt: 5 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N3", dist: 100, roaded: false }]
      });
      const roadRes = planDarkPoolHauls([donor, recipient], [{ recipientRoom: "W1N3", flowEt: 5 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N3", dist: 100, roaded: true, tileCount: 100, swampTiles: 0 }]
      });

      const fleet = haulerFleetFor(5, 100, 2300, true)!;
      const hire = scoreSpawn(fleet.body, 100);
      const expectedRoad = scoreRoadHaul(fleet.body, 100, hire.arrivalTtl ?? 0, 5 / fleet.count, true, 100, 0, fleet.count);
      const plainFleet = haulerFleetFor(5, 100, 2300, false)!;
      const plainHire = scoreSpawn(plainFleet.body, 100);
      const expectedPlain = scoreHaul(plainFleet.body, 100, plainHire.arrivalTtl ?? 0, 5 / plainFleet.count);

      assert.lengthOf(plainRes.orders, 1);
      assert.lengthOf(roadRes.orders, 1);
      assert.closeTo(plainRes.orders[0].haulLoss, expectedPlain.consumes.energyEt / expectedPlain.outputEt, 1e-9);
      assert.closeTo(roadRes.orders[0].haulLoss, expectedRoad.consumes.energyEt / expectedRoad.outputEt, 1e-9);
      assert.isBelow(roadRes.orders[0].haulLoss, plainRes.orders[0].haulLoss);
    });

    it("shifts from short overland haul to terminal.send when donor spawnTickWorth > 0 raises haul ask above shipShare", () => {
      const busyDonor = makeHaulRoom("W1N1", { spawnTickWorth: 20 });
      const recipient = makeRecipient("W1N3");
      const res = planDarkPoolHauls([busyDonor, recipient], [{ recipientRoom: "W1N3", flowEt: 10 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N3", dist: 20 }]
      });
      assert.lengthOf(res.orders, 1);
      assert.equal(res.orders[0].channel, "terminal");
    });
  });

  describe("equal-RCL anti-ping-pong without hardcoded +5000e peer lead", () => {
    it("emits zero transfers in either direction between near-equal rooms despite credit-rate spread", () => {
      const curve = [
        { worth: 1.0, amount: 200000 },
        { worth: 0.4, amount: 400000 }
      ];
      const roomA = makeHaulRoom("W1N1", {
        rcl: 6,
        storageStore: { energy: 172000 },
        terminalStore: { energy: 30000 },
        uses: { energy: curve },
        account: { balance: 0, floor: DEFAULT_DONOR_RESERVE_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });
      const roomB = makeHaulRoom("W1N3", {
        rcl: 6,
        storageStore: { energy: 168000 },
        terminalStore: { energy: 30000 },
        uses: { energy: curve },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });

      const res = planDarkPoolHauls(
        [roomA, roomB],
        [
          { recipientRoom: "W1N3", flowEt: 20 },
          { recipientRoom: "W1N1", flowEt: 20 }
        ],
        { soldAt: 85, boughtAt: 140, debtTilt: DEFAULT_DEBT_TILT }
      );
      assert.isEmpty(res.orders);
      assert.closeTo(sumBalances(res.accounts), 0, 1e-6);

      const flatA = makeHaulRoom("W1N1", {
        uses: { energy: [{ worth: 1.0, amount: 500000 }] },
        account: { balance: 0, floor: DEFAULT_DONOR_RESERVE_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });
      const flatB = makeHaulRoom("W1N3", {
        uses: { energy: [{ worth: 1.0, amount: 500000 }] },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });
      const flatRes = planDarkPoolHauls(
        [flatA, flatB],
        [
          { recipientRoom: "W1N3", flowEt: 20 },
          { recipientRoom: "W1N1", flowEt: 20 }
        ],
        { soldAt: 85, boughtAt: 140 }
      );
      assert.isEmpty(flatRes.orders);
    });

    it("still transfers between equal-RCL rooms when genuine energy-worth gap exceeds transport loss", () => {
      const curve = [
        { worth: 1.2, amount: 100000 },
        { worth: 0.4, amount: 400000 }
      ];
      const rich = makeHaulRoom("W1N1", {
        rcl: 6,
        storageStore: { energy: 250000 },
        terminalStore: { energy: 50000 },
        uses: { energy: curve }
      });
      const poor = makeHaulRoom("W1N3", {
        rcl: 6,
        storageStore: { energy: 5000 },
        terminalStore: { energy: 0 },
        exportFlowEt: 0,
        spawnSparePartsEt: 0,
        uses: { energy: curve },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });

      const res = planDarkPoolHauls([rich, poor], [{ recipientRoom: "W1N3", flowEt: 15 }], {
        soldAt: 85,
        boughtAt: 140
      });
      assert.lengthOf(res.orders, 1);
      assert.equal(res.orders[0].donorRoom, "W1N1");
      assert.equal(res.orders[0].recipientRoom, "W1N3");
      assert.equal(res.orders[0].channel, "terminal");
    });
  });

  describe("hard maxPhys caps on bankless RCL 1-3 recipients and donors", () => {
    it("caps bankless RCL 1-2 to default 3000 float and RCL 3 to default 6000 float, and enforces maxInflowEt", () => {
      const donor = makeHaulRoom("W1N1", { exportFlowEt: 200, spawnSparePartsEt: 1.0 });
      const r2 = makeRecipient("W1N2", {
        rcl: 2,
        hasBank: false,
        hasTerminal: false,
        storageStore: undefined,
        terminalStore: undefined,
        bufferedEnergy: 1000
      });
      const resR2 = planDarkPoolHauls([donor, r2], [{ recipientRoom: "W1N2", flowEt: 60 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N2", dist: 50 }]
      });
      assert.lengthOf(resR2.orders, 1);
      assert.closeTo(resR2.orders[0].flowEt, 20, 1e-9);

      const r2Full = makeRecipient("W1N2", {
        rcl: 2,
        hasBank: false,
        hasTerminal: false,
        storageStore: undefined,
        terminalStore: undefined,
        bufferedEnergy: 3000
      });
      const resFull = planDarkPoolHauls([donor, r2Full], [{ recipientRoom: "W1N2", flowEt: 60 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N2", dist: 50 }]
      });
      assert.isEmpty(resFull.orders);

      const r3 = makeRecipient("W1N2", {
        rcl: 3,
        hasBank: false,
        hasTerminal: false,
        storageStore: undefined,
        terminalStore: undefined,
        bufferedEnergy: 0,
        maxInflowEt: 18
      });
      const resR3 = planDarkPoolHauls([donor, r3], [{ recipientRoom: "W1N2", flowEt: 80 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N2", dist: 50 }]
      });
      assert.lengthOf(resR3.orders, 1);
      assert.closeTo(resR3.orders[0].flowEt, 18, 1e-9);

      const r3NoMax = makeRecipient("W1N2", {
        rcl: 3,
        hasBank: false,
        hasTerminal: false,
        storageStore: undefined,
        terminalStore: undefined,
        bufferedEnergy: 0
      });
      const resR3Float = planDarkPoolHauls([donor, r3NoMax], [{ recipientRoom: "W1N2", flowEt: 80 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N2", dist: 50 }]
      });
      assert.lengthOf(resR3Float.orders, 1);
      assert.closeTo(resR3Float.orders[0].flowEt, 60, 1e-9);
    });

    it("respects donor energyReserve, exportFlowEt, and spawnSparePartsEt caps", () => {
      const reserveBlocked = makeHaulRoom("W1N1", {
        storageStore: { energy: 5000 },
        terminalStore: { energy: 0 },
        energyReserve: 5000,
        exportFlowEt: 50,
        spawnSparePartsEt: 0.5
      });
      const noSpawnTermDonor = makeHaulRoom("W2N1", {
        storageStore: { energy: 100000 },
        terminalStore: { energy: 50000 },
        spawnSparePartsEt: 0
      });
      const recvNoTerm = makeRecipient("W1N2", { rcl: 4, hasTerminal: false, terminalStore: undefined });
      const blocked = planDarkPoolHauls(
        [reserveBlocked, noSpawnTermDonor, recvNoTerm],
        [{ recipientRoom: "W1N2", flowEt: 10 }],
        { soldAt: 85, boughtAt: 140 }
      );
      assert.isEmpty(blocked.orders);

      const recvWithTerm = makeRecipient("W2N2");
      const termStillWorks = planDarkPoolHauls([noSpawnTermDonor, recvWithTerm], [{ recipientRoom: "W2N2", flowEt: 10 }], {
        soldAt: 85,
        boughtAt: 140
      });
      assert.lengthOf(termStillWorks.orders, 1);
      assert.equal(termStillWorks.orders[0].channel, "terminal");
    });

    it("enforces combined targetFloat and maxInflowEt across multiple donors without overshooting", () => {
      const donorA = makeHaulRoom("W1N1", { exportFlowEt: 100, spawnSparePartsEt: 0.5 });
      const donorB = makeHaulRoom("W0N2", { exportFlowEt: 100, spawnSparePartsEt: 0.5 });
      const recipient = makeRecipient("W1N2", {
        rcl: 2,
        hasBank: false,
        hasTerminal: false,
        storageStore: undefined,
        terminalStore: undefined,
        bufferedEnergy: 1000,
        targetFloat: 3000,
        maxInflowEt: 15
      });

      const res = planDarkPoolHauls([donorA, donorB, recipient], [{ recipientRoom: "W1N2", flowEt: 50 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [
          { fromRoom: "W1N1", toRoom: "W1N2", dist: 50, haulLoss: 0.14, partsPerEnergy: 0.002 },
          { fromRoom: "W0N2", toRoom: "W1N2", dist: 50, haulLoss: 0.15, partsPerEnergy: 0.002 }
        ]
      });
      const totalFlow = res.orders.reduce((s, o) => s + o.flowEt, 0);
      assert.isAtMost(totalFlow, 15 + 1e-9);
      assert.closeTo(totalFlow, 15, 1e-9);
      assert.equal(res.orders[0].donorRoom, "W1N1");
    });
  });

  describe("multi-donor splitting, residual demand deduction, and atomic credit settlement", () => {
    it("splits energy demand in merit order (cheaper ask first) and deducts residuals without mutating inputs", () => {
      const cheapDonor = makeHaulRoom("W1N1", { exportFlowEt: 12, spawnSparePartsEt: 0.2 });
      const dearDonor = makeHaulRoom("W2N1", { exportFlowEt: 30, spawnSparePartsEt: 0.2 });
      const recipient = makeRecipient("W1N2", {
        rcl: 4,
        hasBank: true,
        hasTerminal: false,
        terminalStore: undefined
      });
      const demands: EnergyHaulDemand[] = [{ recipientRoom: "W1N2", flowEt: 25 }];
      const snapshot = JSON.stringify({ rooms: [cheapDonor, dearDonor, recipient], demands });

      const res = planDarkPoolHauls([cheapDonor, dearDonor, recipient], demands, {
        soldAt: 85,
        boughtAt: 140,
        routes: [
          { fromRoom: "W1N1", toRoom: "W1N2", dist: 50, haulLoss: 0.12, partsPerEnergy: 0.002 },
          { fromRoom: "W2N1", toRoom: "W1N2", dist: 100, haulLoss: 0.28, partsPerEnergy: 0.005 }
        ]
      });

      assert.strictEqual(JSON.stringify({ rooms: [cheapDonor, dearDonor, recipient], demands }), snapshot);
      assert.lengthOf(res.orders, 2);
      assert.equal(res.orders[0].donorRoom, "W1N1");
      assert.closeTo(res.orders[0].flowEt, 12 / 1.12, 1e-9);
      assert.equal(res.orders[1].donorRoom, "W2N1");
      const expectedSecond = 25 - 12 / 1.12;
      assert.closeTo(res.orders[1].flowEt, expectedSecond, 1e-9);

      assert.isEmpty(res.residualDemands);
      assert.closeTo(res.residualDonorExportEt.W1N1, 0, 1e-9);
      assert.closeTo(res.residualDonorExportEt.W2N1, 30 - expectedSecond * 1.28, 1e-9);
      assert.closeTo(res.residualDonorSpawnPartsEt.W1N1, 0.2 - res.orders[0].spawnPartsEt, 1e-9);
      assert.closeTo(res.residualDonorSpawnPartsEt.W2N1, 0.2 - res.orders[1].spawnPartsEt, 1e-9);
      assert.closeTo(sumBalances(res.accounts), 0, 1e-6);
    });

    it("returns partial residualDemands when donors run out of exportFlowEt or spawnSparePartsEt", () => {
      const donor = makeHaulRoom("W1N1", { exportFlowEt: 50, spawnSparePartsEt: 0.01 });
      const recipient = makeRecipient("W1N2", { rcl: 4, hasTerminal: false, terminalStore: undefined });
      const res = planDarkPoolHauls([donor, recipient], [{ recipientRoom: "W1N2", flowEt: 20 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N2", dist: 50, haulLoss: 0.14, partsPerEnergy: 0.002 }]
      });
      assert.lengthOf(res.orders, 1);
      assert.closeTo(res.orders[0].flowEt, 5, 1e-9);
      assert.closeTo(res.residualDonorSpawnPartsEt.W1N1, 0, 1e-9);
      assert.lengthOf(res.residualDemands, 1);
      assert.closeTo(res.residualDemands[0].flowEt, 15, 1e-9);
    });

    it("prefers a slack far donor (V_S(spawn) === 0) over a busy close donor (V_S(spawn) > 0) and prices out excessive spawnTickWorth", () => {
      const busyClose = makeHaulRoom("W1N1", { spawnTickWorth: 80, hasTerminal: false });
      const slackFar = makeHaulRoom("W2N1", { spawnTickWorth: 0, hasTerminal: false });
      const recipient = makeRecipient("W1N2", { rcl: 4, hasTerminal: false, terminalStore: undefined });

      const choice = planDarkPoolHauls([busyClose, slackFar, recipient], [{ recipientRoom: "W1N2", flowEt: 5 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [
          { fromRoom: "W1N1", toRoom: "W1N2", dist: 50, haulLoss: 0.14, partsPerEnergy: 0.003 },
          { fromRoom: "W2N1", toRoom: "W1N2", dist: 100, haulLoss: 0.28, partsPerEnergy: 0.005 }
        ]
      });
      assert.lengthOf(choice.orders, 1);
      assert.equal(choice.orders[0].donorRoom, "W2N1");
      assert.equal(choice.orders[0].spawnTickWorth, 0);

      const pricedOut = makeHaulRoom("W1N1", { spawnTickWorth: 300, hasTerminal: false });
      const blocked = planDarkPoolHauls([pricedOut, recipient], [{ recipientRoom: "W1N2", flowEt: 5 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N2", dist: 50, haulLoss: 0.14, partsPerEnergy: 0.003 }]
      });
      assert.isEmpty(blocked.orders);
    });

    it("never books 1,500t upfront in planDarkPoolHauls and conserves credits strictly via applyDarkPoolHaul at 0 and positive credits", () => {
      const rooms = ["W1N1", "W1N2"];
      const policies = {
        W1N1: defaultRoomCreditPolicy(8, false, true),
        W1N2: defaultRoomCreditPolicy(4, true, true)
      };

      const zeroLedger = settleCreditLedger(undefined, { credits: 0 }, rooms, 1, policies);
      assert.closeTo(zeroLedger.treasury + sumBalances(zeroLedger.accounts), 0, 1e-6);

      const donor = makeHaulRoom("W1N1", {
        rcl: 8,
        account: { ...zeroLedger.accounts.W1N1 }
      });
      const recipient = makeRecipient("W1N2", {
        rcl: 4,
        hasTerminal: false,
        terminalStore: undefined,
        account: { ...zeroLedger.accounts.W1N2 }
      });

      const res = planDarkPoolHauls([donor, recipient], [{ recipientRoom: "W1N2", flowEt: 20 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N2", dist: 100 }]
      });
      assert.lengthOf(res.orders, 1);
      const order = res.orders[0];
      assert.isBelow(Math.abs(res.accounts.W1N2.balance), 10_000, "must never book 1,500t upfront");
      assert.isAtLeast(res.accounts.W1N2.balance, DEFAULT_OVERDRAFT_FLOOR);
      assert.closeTo(res.accounts.W1N1.balance, order.creditRateEt, 1e-6);
      assert.closeTo(res.accounts.W1N2.balance, -order.creditRateEt, 1e-6);
      assert.closeTo(zeroLedger.treasury + sumBalances(res.accounts), 0, 1e-6);

      const afterDelivery = applyDarkPoolHaul(zeroLedger, {
        donorRoom: order.donorRoom,
        recipientRoom: order.recipientRoom,
        amount: 500,
        unitPrice: order.unitPrice
      });
      assert.closeTo(afterDelivery.treasury + sumBalances(afterDelivery.accounts), 0, 1e-6);
      assert.closeTo(afterDelivery.accounts.W1N1.balance, 500 * order.unitPrice, 1e-6);
      assert.closeTo(afterDelivery.accounts.W1N2.balance, -500 * order.unitPrice, 1e-6);

      const posLedger = settleCreditLedger(undefined, { credits: 250_000 }, rooms, 2, policies);
      const afterDirect = applyDarkPoolHaul(posLedger, {
        donorRoom: "W1N1",
        recipientRoom: "W1N2",
        creditAmount: 12_345
      });
      assert.closeTo(afterDirect.treasury + sumBalances(afterDirect.accounts), 250_000, 1e-6);
      assert.equal(afterDirect.accounts.W1N1.balance, 12_345);
      assert.equal(afterDirect.accounts.W1N2.balance, 237_655);

      const unchangedSame = applyDarkPoolHaul(posLedger, {
        donorRoom: "W1N1",
        recipientRoom: "W1N1",
        amount: 500,
        unitPrice: 50
      });
      assert.strictEqual(unchangedSame, posLedger);

      const unchangedZero = applyDarkPoolHaul(posLedger, {
        donorRoom: "W1N1",
        recipientRoom: "W1N2",
        amount: 0,
        unitPrice: 50
      });
      assert.strictEqual(unchangedZero, posLedger);
    });
  });

  describe("edge guards", () => {
    it("respects allowReceive, allowSend, allowHaul, allowTerminal, and terminalCooldown guards", () => {
      const donor = makeHaulRoom("W1N1", { terminalCooldown: 5 });
      const recipient = makeRecipient("W1N3");

      const cooldownRes = planDarkPoolHauls([donor, recipient], [{ recipientRoom: "W1N3", flowEt: 10 }], {
        soldAt: 85,
        boughtAt: 140
      });
      assert.lengthOf(cooldownRes.orders, 1);
      assert.equal(cooldownRes.orders[0].channel, "haul");

      const noHaulRes = planDarkPoolHauls([donor, recipient], [{ recipientRoom: "W1N3", flowEt: 10, allowHaul: false }], {
        soldAt: 85,
        boughtAt: 140
      });
      assert.isEmpty(noHaulRes.orders);

      const noTermRes = planDarkPoolHauls(
        [makeHaulRoom("W1N1"), recipient],
        [{ recipientRoom: "W1N3", flowEt: 10, allowTerminal: false }],
        { soldAt: 85, boughtAt: 140 }
      );
      assert.lengthOf(noTermRes.orders, 1);
      assert.equal(noTermRes.orders[0].channel, "haul");

      const noRecvRes = planDarkPoolHauls(
        [makeHaulRoom("W1N1"), makeRecipient("W1N3", { allowReceive: false })],
        [{ recipientRoom: "W1N3", flowEt: 10 }],
        { soldAt: 85, boughtAt: 140 }
      );
      assert.isEmpty(noRecvRes.orders);

      const noSendRes = planDarkPoolHauls(
        [makeHaulRoom("W1N1", { allowSend: false }), recipient],
        [{ recipientRoom: "W1N3", flowEt: 10 }],
        { soldAt: 85, boughtAt: 140 }
      );
      assert.isEmpty(noSendRes.orders);
    });
  });

  describe("terminal energy batching and full-terminal fallback", () => {
    it("batches haul-vs-term-d2 low-flow sends to fullLot(minBatch) instead of 99 tiny 158e sends while keeping term-3to1 fast", () => {
      assert.equal(DEFAULT_MIN_TERM_ENERGY_BATCH, 1000);

      const d2Batch = resolveTerminalEnergyBatch({
        flowEt: 15.8,
        range: 2,
        maxSendable: 45000,
        terminalFree: 300000,
        haveEnergy: 50000,
        terminalCooldown: 10,
        minBatch: DEFAULT_MIN_TERM_ENERGY_BATCH
      });
      assert.isNotNull(d2Batch);
      assert.equal(d2Batch!.amount, 1007);
      assert.equal(d2Batch!.cost, 65);
      assert.equal(d2Batch!.cadenceTicks, 64);
      assert.isTrue(d2Batch!.batched);

      let sends = 0;
      let sentEnergy = 0;
      let lastSend = -Infinity;
      for (let t = 0; t < 1000; t++) {
        if (shouldSendTerminalEnergyBatch(t - lastSend, d2Batch!, 50000, 300000, 0)) {
          sends++;
          sentEnergy += d2Batch!.amount;
          lastSend = t;
        }
      }
      assert.equal(sends, 16);
      assert.isAtMost(sends, 20);
      assert.isAtLeast(sentEnergy, 15000);

      const fastBatch = resolveTerminalEnergyBatch({
        flowEt: 120,
        range: 2,
        maxSendable: 45000,
        terminalFree: 300000,
        haveEnergy: 50000,
        terminalCooldown: 10,
        minBatch: DEFAULT_MIN_TERM_ENERGY_BATCH
      });
      assert.isNotNull(fastBatch);
      assert.isAtLeast(fastBatch!.amount, 1200);
      assert.equal(fastBatch!.cadenceTicks, 10);
      assert.isFalse(fastBatch!.batched);

      const waiting = resolveTerminalEnergyBatch({
        flowEt: 15.8,
        range: 2,
        maxSendable: 45000,
        terminalFree: 300000,
        haveEnergy: 500,
        terminalCooldown: 10,
        minBatch: DEFAULT_MIN_TERM_ENERGY_BATCH
      });
      assert.isNull(waiting);

      assert.isFalse(shouldSendTerminalEnergyBatch(64, d2Batch!, 1000, 300000, 0));
      assert.isFalse(shouldSendTerminalEnergyBatch(64, d2Batch!, 50000, 300000, 3));
      assert.isFalse(shouldSendTerminalEnergyBatch(63, d2Batch!, 50000, 300000, 0));
      assert.isFalse(shouldSendTerminalEnergyBatch(64, d2Batch!, 50000, 1006, 0));
      assert.isTrue(shouldSendTerminalEnergyBatch(64, d2Batch!, 50000, 1007, 0));
    });

    it("detects full or sub-batch terminals and falls back cleanly to overland haul in planDarkPoolHauls", () => {
      assert.isTrue(isTerminalFullForEnergy(0));
      assert.isTrue(isTerminalFullForEnergy(DEFAULT_MIN_TERM_ENERGY_BATCH - 1));
      assert.isFalse(isTerminalFullForEnergy(DEFAULT_MIN_TERM_ENERGY_BATCH));
      assert.isFalse(isTerminalFullForEnergy(undefined));
      assert.isFalse(isTerminalFullForEnergy(Infinity));
      assert.isTrue(isTerminalFullForEnergy(250, 500));

      const donor = makeHaulRoom("W1N1");
      const openRecv = makeRecipient("W1N3");
      const batchedRes = planDarkPoolHauls([donor, openRecv], [{ recipientRoom: "W1N3", flowEt: 15.8 }], {
        soldAt: 85,
        boughtAt: 140,
        terminalCooldown: 10,
        minTermEnergyBatch: DEFAULT_MIN_TERM_ENERGY_BATCH
      });
      assert.lengthOf(batchedRes.orders, 1);
      assert.equal(batchedRes.orders[0].channel, "terminal");
      assert.equal(batchedRes.orders[0].lotAmount, 1007);
      assert.equal(batchedRes.orders[0].sendEveryTicks, 64);
      assert.closeTo(batchedRes.orders[0].flowEt, 15.8, 1e-9);

      const fullRecv = makeRecipient("W1N3", { terminalFree: 0, terminalStore: { H: 300000 } as any });
      const fullRes = planDarkPoolHauls([donor, fullRecv], [{ recipientRoom: "W1N3", flowEt: 10 }], {
        soldAt: 85,
        boughtAt: 140,
        minTermEnergyBatch: DEFAULT_MIN_TERM_ENERGY_BATCH
      });
      assert.lengthOf(fullRes.orders, 1);
      assert.equal(fullRes.orders[0].channel, "haul");
      assert.closeTo(fullRes.orders[0].flowEt, 10, 1e-9);

      const partialRecv = makeRecipient("W1N3", { terminalFree: 500 });
      const partialRes = planDarkPoolHauls([donor, partialRecv], [{ recipientRoom: "W1N3", flowEt: 10 }], {
        soldAt: 85,
        boughtAt: 140,
        minTermEnergyBatch: DEFAULT_MIN_TERM_ENERGY_BATCH
      });
      assert.lengthOf(partialRes.orders, 1);
      assert.equal(partialRes.orders[0].channel, "haul");
      assert.closeTo(partialRes.orders[0].flowEt, 10, 1e-9);

      const dryTermDonor = makeHaulRoom("W1N1", {
        terminalStore: { energy: 1500 },
        storageStore: { energy: 180000 },
        energyReserve: 1000
      });
      const dryTermRes = planDarkPoolHauls([dryTermDonor, openRecv], [{ recipientRoom: "W1N3", flowEt: 10 }], {
        soldAt: 85,
        boughtAt: 140,
        minTermEnergyBatch: DEFAULT_MIN_TERM_ENERGY_BATCH
      });
      assert.lengthOf(dryTermRes.orders, 1);
      assert.equal(dryTermRes.orders[0].channel, "haul");

      const curve = [
        { worth: 1.0, amount: 200000 },
        { worth: 0.4, amount: 400000 }
      ];
      const peerA = makeHaulRoom("W1N1", {
        storageStore: { energy: 200000 },
        terminalStore: { energy: 50000 },
        uses: { energy: curve }
      });
      const peerB = makeHaulRoom("W1N2", {
        storageStore: { energy: 215000 },
        terminalStore: { energy: 50000 },
        uses: { energy: curve },
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET }
      });
      const nopong = planDarkPoolHauls(
        [peerA, peerB],
        [
          { recipientRoom: "W1N2", flowEt: 15 },
          { recipientRoom: "W1N1", flowEt: 15 }
        ],
        { soldAt: 85, boughtAt: 140, minTermEnergyBatch: DEFAULT_MIN_TERM_ENERGY_BATCH }
      );
      assert.isEmpty(nopong.orders);
    });

    it("enforces optional minEnergyBatch in planDarkPool for energy without blocking mineral minLot sends", () => {
      const donor: RoomDarkState = {
        room: "W1N1",
        rcl: 8,
        terminalNodeId: "term:W1N1",
        terminalStore: { energy: 50000, H: 1000 } as any,
        storageStore: { energy: 200000 },
        terminalFree: 100000,
        energyReserve: 1000,
        uses: { energy: [{ worth: 0.4, amount: 1_000_000 }] },
        account: { balance: 0, floor: DEFAULT_DONOR_RESERVE_FLOOR, target: DEFAULT_CREDIT_TARGET, dripWeight: 0 }
      };
      const recvSmallFree: RoomDarkState = {
        room: "W1N3",
        rcl: 6,
        terminalNodeId: "term:W1N3",
        terminalStore: { energy: 0 },
        storageStore: { energy: 5000 },
        terminalFree: 500,
        uses: { energy: [{ worth: 1.2, amount: 100_000 }], H: [{ worth: 3, amount: 200 }] } as any,
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET, dripWeight: 1 }
      };

      const res = planDarkPool([donor, recvSmallFree], {
        soldAt: 85,
        boughtAt: 140,
        minEnergyBatch: DEFAULT_MIN_TERM_ENERGY_BATCH
      });
      assert.isUndefined(res.sends.find(s => s.resource === "energy"));
      const hSend = res.sends.find(s => s.resource === "H");
      assert.isDefined(hSend);
      assert.equal(hSend!.amount, 200);
    });
  });

  describe("spawnless colony overland energy hauling", () => {
    it("scales banklessTargetFloat with distance like planner.ts and clamps to DEFAULT_PILE_FLOAT", () => {
      assert.equal(banklessTargetFloat(1, 0), 3000);
      assert.equal(banklessTargetFloat(1, 50), 3000);
      assert.equal(banklessTargetFloat(2, 100), 6000);
      assert.equal(banklessTargetFloat(2, 200), DEFAULT_PILE_FLOAT);
      assert.equal(banklessTargetFloat(3, 50), 6000);
      assert.equal(banklessTargetFloat(3, 100), DEFAULT_PILE_FLOAT);

      const donor = makeHaulRoom("W1N1", { exportFlowEt: 200, spawnSparePartsEt: 2 });
      const recvD100 = makeRecipient("W1N3", {
        rcl: 2,
        hasBank: false,
        hasTerminal: false,
        storageStore: undefined,
        terminalStore: undefined,
        bufferedEnergy: 0
      });
      const resD100 = planDarkPoolHauls([donor, recvD100], [{ recipientRoom: "W1N3", flowEt: 80 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N3", dist: 100, haulLoss: 0.28, partsPerEnergy: 0.005 }]
      });
      assert.lengthOf(resD100.orders, 1);
      assert.closeTo(resD100.orders[0].flowEt, 30, 1e-9);

      const resD200 = planDarkPoolHauls([donor, recvD100], [{ recipientRoom: "W1N3", flowEt: 80 }], {
        soldAt: 85,
        boughtAt: 140,
        routes: [{ fromRoom: "W1N1", toRoom: "W1N3", dist: 200, haulLoss: 0.28, partsPerEnergy: 0.005 }]
      });
      assert.lengthOf(resD200.orders, 1);
      assert.closeTo(resD200.orders[0].flowEt, 25, 1e-9);
    });

    it("builds spawnless haul target and coordinates boot-multi-3x8 donors inside maxInflowEt and targetFloat caps", () => {
      const done = buildSpawnlessHaulTarget({
        room: "W1N2",
        rcl: 1,
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET },
        buildEnergyEt: 20,
        remainingBuildProgress: 0
      });
      assert.isNull(done);

      const target = buildSpawnlessHaulTarget({
        room: "W1N2",
        rcl: 1,
        account: { balance: 0, floor: DEFAULT_OVERDRAFT_FLOOR, target: DEFAULT_CREDIT_TARGET },
        buildEnergyEt: 25,
        remainingBuildProgress: 15000,
        bufferedEnergy: 500,
        existingInflowEt: 5,
        dist: 50
      });
      assert.isNotNull(target);
      assert.isFalse(target!.state.hasBank);
      assert.isFalse(target!.state.hasTerminal);
      assert.isFalse(target!.demand.allowTerminal);
      assert.isTrue(target!.demand.allowHaul);
      assert.equal(target!.demand.targetFloat, 3000);
      assert.equal(target!.demand.maxInflowEt, 25);

      const donors = [
        makeHaulRoom("W1N1", { rcl: 8, exportFlowEt: 10, spawnSparePartsEt: 0.5 }),
        makeHaulRoom("W0N1", { rcl: 8, exportFlowEt: 10, spawnSparePartsEt: 0.5 }),
        makeHaulRoom("W2N2", { rcl: 8, exportFlowEt: 15, spawnSparePartsEt: 0.5 })
      ];
      const res = planDarkPoolHauls([...donors, target!.state], [target!.demand], {
        soldAt: 85,
        boughtAt: 140,
        routes: [
          { fromRoom: "W1N1", toRoom: "W1N2", dist: 50, haulLoss: 0.14, partsPerEnergy: 0.002 },
          { fromRoom: "W0N1", toRoom: "W1N2", dist: 50, haulLoss: 0.15, partsPerEnergy: 0.002 },
          { fromRoom: "W2N2", toRoom: "W1N2", dist: 50, haulLoss: 0.16, partsPerEnergy: 0.002 }
        ]
      });
      assert.isTrue(res.orders.every(o => o.channel === "haul"));
      assert.isAtLeast(res.orders.length, 2);
      const addedFlow = res.orders.reduce((s, o) => s + o.flowEt, 0);
      assert.closeTo(addedFlow, 20, 1e-9);
      assert.isAtMost(5 + addedFlow, target!.demand.maxInflowEt! + 1e-9);
      assert.isAtMost(500 + (5 + addedFlow) * 100, target!.demand.targetFloat! + 1e-9);
      assert.closeTo(sumBalances(res.accounts), 0, 1e-6);
    });
  });
});
