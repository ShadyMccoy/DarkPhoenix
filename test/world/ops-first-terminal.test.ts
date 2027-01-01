/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, find, findAll, objects, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ENERGY, RAWS } = require("../sim/market");

const ROOM = "W0N0";
const TICKS = 2000;
const INITIAL_BANK = 50000;
const MINERAL_DEPOSIT = 50000;
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2]
];

interface BookQuote {
  bid?: number;
  bidRange?: number;
  ask?: number;
  askRange?: number;
  history: number[];
  volume?: number;
  days?: number;
  flow?: number;
  offered?: number;
}

const BOOK: Record<string, BookQuote> = {
  energy: {
    bid: 92,
    bidRange: 1,
    ask: 145,
    askRange: 5,
    history: Array(14).fill(145),
    volume: 500000,
    flow: ENERGY.flow
  },
  Z: {
    bid: 10,
    bidRange: 30,
    ask: 20,
    askRange: 30,
    history: Array(14).fill(15),
    volume: 500000,
    flow: RAWS.Z.flow,
    offered: RAWS.Z.offered
  },
  O: {
    bid: 260,
    bidRange: 10,
    ask: 250,
    askRange: 5,
    history: Array(14).fill(255),
    volume: 500000,
    flow: RAWS.O.flow,
    offered: RAWS.O.offered
  },
  H: {
    bid: RAWS.H.bid,
    bidRange: 15,
    ask: RAWS.H.ask,
    askRange: RAWS.H.from,
    history: Array(14).fill((RAWS.H.bid + RAWS.H.ask) / 2),
    volume: 500000,
    flow: RAWS.H.flow,
    offered: RAWS.H.offered
  },
  K: {
    bid: RAWS.K.bid,
    bidRange: 15,
    ask: RAWS.K.ask,
    askRange: RAWS.K.from,
    history: Array(14).fill((RAWS.K.bid + RAWS.K.ask) / 2),
    volume: 500000,
    flow: RAWS.K.flow,
    offered: RAWS.K.offered
  },
  U: {
    bid: RAWS.U.bid,
    bidRange: 10,
    ask: RAWS.U.ask,
    askRange: RAWS.U.from,
    history: Array(14).fill((RAWS.U.bid + RAWS.U.ask) / 2),
    volume: 500000,
    flow: RAWS.U.flow,
    offered: RAWS.U.offered
  },
  L: {
    bid: RAWS.L.bid,
    bidRange: 15,
    ask: RAWS.L.ask,
    askRange: RAWS.L.from,
    history: Array(14).fill((RAWS.L.bid + RAWS.L.ask) / 2),
    volume: 500000,
    flow: RAWS.L.flow,
    offered: RAWS.L.offered
  },
  // Sparse, thinly traded boost (< THIN_VOLUME = 100000) with NO standing bids or asks.
  GH: {
    history: Array(5).fill(2800),
    volume: 3310,
    days: 5
  }
};

function setCustomHistory(sim: any, resourceType: string, prices: number[], volume: number): void {
  const days = prices.map((avgPrice, i) => ({
    resourceType,
    date: `2026-01-${String(i + 1).padStart(2, "0")}`,
    transactions: volume >= 100000 ? 10 : 2,
    volume,
    avgPrice,
    stddevPrice: 0
  }));
  sim.marketHistory[resourceType] = days;
  sim.marketHistory.all = sim.marketHistory.all.filter((d: any) => d.resourceType !== resourceType).concat(days);
}

function makeWorld(botFile: string, credits: number): any {
  const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: INITIAL_BANK },
    { type: "terminal", ...TERMINAL_POS, energy: 0, store: {} },
    ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
    ...extensions(40, { energy: 50, level: 6 }),
    { type: "mineral", x: 34, y: 19, mineralType: "Z", mineralAmount: MINERAL_DEPOSIT },
    { type: "extractor", owned: true, x: 34, y: 19 }
  ]);
  sim.user.money = Math.round(credits * 1000);

  for (const [res, q] of Object.entries(BOOK)) {
    setCustomHistory(sim, res, q.history, q.volume ?? 5000);
    if (q.bid !== undefined) {
      sim.addOrder({
        type: "buy",
        resourceType: res,
        price: q.bid,
        amount: res === "energy" ? 1e6 : 50000,
        roomName: `W${q.bidRange ?? 10}N0`
      });
    }
    if (q.ask !== undefined) {
      sim.addOrder({
        type: "sell",
        resourceType: res,
        price: q.ask,
        amount: 50000,
        roomName: `W${q.askRange ?? 10}N0`
      });
    }
  }
  // Extra competing energy bid slightly further away so the book looks realistic.
  sim.addOrder({ type: "buy", resourceType: "energy", price: 95, amount: 500000, roomName: "W3N0" });
  return sim;
}

const myOrders = (sim: any): any[] => Object.values(sim.marketOrders).filter((o: any) => o.user);
const totalResource = (sim: any, resource: string): number =>
  objects(sim).reduce((sum, o) => sum + (o.store?.[resource] || 0), 0);

interface Telemetry {
  label: string;
  creditsStart: number;
  creditsMin: number;
  creditsEnd: number;
  firstTermEnergyTick: number | null;
  termEnergyMax: number;
  termEnergyEnd: number;
  firstBidTick: number | null;
  firstSellTick: number | null;
  firstEnergySellTick: number | null;
  firstMineralSellTick: number | null;
  firstOfferTick: number | null;
  energySold: number;
  zSold: number;
  zMined: number;
  ghMade: number;
  ghUsed: number;
  ghEnd: number;
  ghOffersPosted: number;
  ghSold: number;
  bought: Record<string, number>;
  soldByRes: Record<string, number>;
  offersByRes: Record<string, number>;
  boostedUpgraderTicks: number;
  firstBoostTick: number | null;
  bankMin: number;
  bankEnd: number;
  bankZeroTick: number | null;
  firstOBidTick: number | null;
  targetSwitches: string[];
  spawnStallTicks: number;
  spawnIdleLowEnergyTicks: number;
  spawnedTotal: number;
  harvestedTotal: number;
  cpGained: number;
  upgradeEnergy: number;
  cpPerEnergy: number;
  maxBidOrders: number;
  finalBidResources: string[];
  errors: string[];
}

function runScenario(botFile: string, label: string, creditsStart: number, ticks = TICKS): Telemetry {
  const sim = makeWorld(botFile, creditsStart);
  const standingEnergyBids = Object.values(sim.marketOrders).filter(
    (o: any) => !o.user && o.type === "buy" && o.resourceType === "energy"
  ) as any[];
  const initialEnergyBidAmt = new Map(standingEnergyBids.map(o => [o._id, o.remainingAmount]));
  const standingZBids = Object.values(sim.marketOrders).filter(
    (o: any) => !o.user && o.type === "buy" && o.resourceType === "Z"
  ) as any[];
  const initialZBidAmt = new Map(standingZBids.map(o => [o._id, o.remainingAmount]));
  const otherBuyOrders = Object.values(sim.marketOrders).filter((o: any) => !o.user && o.type === "buy") as any[];
  const lastBuyRemaining = new Map(otherBuyOrders.map(o => [o._id, o.remainingAmount]));

  let creditsMin = creditsStart;
  let firstTermEnergyTick: number | null = null;
  let termEnergyMax = 0;
  let firstBidTick: number | null = null;
  let firstSellTick: number | null = null;
  let firstEnergySellTick: number | null = null;
  let firstMineralSellTick: number | null = null;
  let firstOfferTick: number | null = null;
  let firstOBidTick: number | null = null;
  let maxBidOrders = 0;
  let bankMin = INITIAL_BANK;
  let bankZeroTick: number | null = null;
  let spawnStallTicks = 0;
  let spawnIdleLowEnergyTicks = 0;
  let boostedUpgraderTicks = 0;
  let firstBoostTick: number | null = null;
  let cpGained = 0;
  let upgradeEnergy = 0;
  let prevGH = 0;
  let ghMade = 0;
  let ghUsed = 0;
  let prevTargets = "";
  const targetSwitches: string[] = [];

  const bought: Record<string, number> = {};
  const soldByRes: Record<string, number> = {};
  const offersByRes: Record<string, number> = {};
  let ghOffersPosted = 0;

  runFor(sim, ticks, tick => {
    const desk = find(sim, "terminal");
    const deskE = desk?.store?.energy || 0;
    if (deskE > termEnergyMax) termEnergyMax = deskE;
    if (firstTermEnergyTick === null && deskE > 0) firstTermEnergyTick = tick;

    const bankE = find(sim, "storage")?.store?.energy || 0;
    if (bankE < bankMin) bankMin = bankE;
    if (bankZeroTick === null && bankE === 0) bankZeroTick = tick;

    if (sim.credits < creditsMin) creditsMin = sim.credits;

    // Periodic seller fills into our competitive bids (every 50 ticks, capped at 300/lot for liquid determinism).
    if (tick % 50 === 0) {
      for (const o of myOrders(sim)) {
        if (o.type !== "buy" || !o.active) continue;
        const q = BOOK[o.resourceType];
        if (!q || q.bid === undefined) continue;
        if (o.price / 1000 <= q.bid) continue;
        const lot = Math.max(50, Math.min(300, Math.round((q.flow ?? 1) * 50)));
        const got = sim.sellInto(o._id, lot);
        if (got > 0) bought[o.resourceType] = (bought[o.resourceType] || 0) + got;
      }
      // Realistic buyers accept our offers only for liquid resources priced below standing ask.
      for (const o of myOrders(sim)) {
        if (o.type !== "sell" || !o.active) continue;
        const q = BOOK[o.resourceType];
        if (!q || q.ask === undefined) continue;
        if (o.price / 1000 >= q.ask) continue;
        const lot = Math.round((q.offered ?? 1) * 50);
        if (lot > 0) {
          const sold = sim.buyFrom(o._id, lot);
          if (sold > 0) {
            soldByRes[o.resourceType] = (soldByRes[o.resourceType] || 0) + sold;
            if (firstSellTick === null) firstSellTick = tick;
            if (o.resourceType === "energy" && firstEnergySellTick === null) firstEnergySellTick = tick;
            if (o.resourceType !== "energy" && firstMineralSellTick === null) firstMineralSellTick = tick;
          }
        }
      }
    }

    const mine = myOrders(sim);
    const myBids = mine.filter((o: any) => o.type === "buy");
    const myOffers = mine.filter((o: any) => o.type === "sell");
    if (myBids.length > maxBidOrders) maxBidOrders = myBids.length;
    if (firstBidTick === null && myBids.length > 0) firstBidTick = tick;
    if (firstOBidTick === null && myBids.some((o: any) => o.resourceType === "O")) firstOBidTick = tick;
    if (firstOfferTick === null && myOffers.length > 0) firstOfferTick = tick;
    for (const o of myOffers) {
      offersByRes[o.resourceType] = Math.max(offersByRes[o.resourceType] || 0, o.totalAmount || o.amount || 0);
      if (o.resourceType === "GH") ghOffersPosted++;
    }

    const bidChains: string[] = (sim.memoryData.opsPlans?.[ROOM]?.chains || []).filter((c: string) =>
      c.startsWith("bid:")
    );
    const targets = [...new Set(bidChains.map(c => c.match(/for (\S+)/)?.[1]).filter(Boolean))].join(",");
    if (targets !== prevTargets) {
      prevTargets = targets;
      if (targets) targetSwitches.push(`t${tick}:${targets}`);
    }

    // Track direct deals into standing buy orders.
    for (const o of otherBuyOrders) {
      const prev = lastBuyRemaining.get(o._id) ?? o.remainingAmount;
      const delta = prev - o.remainingAmount;
      if (delta > 0) {
        soldByRes[o.resourceType] = (soldByRes[o.resourceType] || 0) + delta;
        if (firstSellTick === null) firstSellTick = tick;
        if (o.resourceType === "energy" && firstEnergySellTick === null) firstEnergySellTick = tick;
        if (o.resourceType !== "energy" && firstMineralSellTick === null) firstMineralSellTick = tick;
        lastBuyRemaining.set(o._id, o.remainingAmount);
      }
    }

    // Track GH stock delta (made vs used in boosts).
    const nowGH = totalResource(sim, "GH");
    if (nowGH > prevGH) ghMade += nowGH - prevGH;
    if (nowGH < prevGH) ghUsed += prevGH - nowGH;
    prevGH = nowGH;

    // Track spawn availability stalls (spawn not spawning while room energy < 300).
    const spawn = find(sim, "spawn");
    if (spawn && !spawn.spawning) {
      const roomCapE = objects(sim)
        .filter(o => o.type === "spawn" || o.type === "extension")
        .reduce((s, o) => s + (o.store?.energy || 0), 0);
      if (roomCapE < 300) spawnIdleLowEnergyTicks++;
      const totalC = objects(sim).filter(o => o.type === "creep").length;
      if (tick > 200 && totalC === 0) spawnStallTicks++;
    }

    // Track boosted upgraders & upgrade events.
    const hasBoostedUpgrader = objects(sim).some(
      o =>
        o.type === "creep" &&
        (sim.memoryData.creeps?.[o.name]?.job || "").startsWith("upgrade") &&
        (o.body || []).some((p: any) => p.type === "work" && p.boost)
    );
    if (hasBoostedUpgrader) {
      boostedUpgraderTicks++;
      if (firstBoostTick === null) firstBoostTick = tick;
    }

    const events: any[] = sim.eventLogs?.[ROOM] || [];
    for (const ev of events) {
      if (ev.event === C.EVENT_UPGRADE_CONTROLLER) {
        cpGained += ev.data.amount;
        upgradeEnergy += ev.data.energySpent;
      }
    }
  });

  const energySold = standingEnergyBids.reduce(
    (s, o) => s + ((initialEnergyBidAmt.get(o._id) ?? o.remainingAmount) - o.remainingAmount),
    0
  );
  const zSold = standingZBids.reduce(
    (s, o) => s + ((initialZBidAmt.get(o._id) ?? o.remainingAmount) - o.remainingAmount),
    0
  );
  const zMined = MINERAL_DEPOSIT - (find(sim, "mineral")?.mineralAmount ?? MINERAL_DEPOSIT);
  const { spawnedTotal, harvested } = sim._ensureAudit(ROOM);

  return {
    label,
    creditsStart,
    creditsMin,
    creditsEnd: sim.credits,
    firstTermEnergyTick,
    termEnergyMax,
    termEnergyEnd: find(sim, "terminal")?.store?.energy || 0,
    firstBidTick,
    firstSellTick,
    firstEnergySellTick,
    firstMineralSellTick,
    firstOfferTick,
    energySold,
    zSold,
    zMined,
    ghMade,
    ghUsed,
    ghEnd: totalResource(sim, "GH"),
    ghOffersPosted,
    ghSold: soldByRes.GH || 0,
    bought,
    soldByRes,
    offersByRes,
    boostedUpgraderTicks,
    firstBoostTick,
    bankMin,
    bankEnd: find(sim, "storage")?.store?.energy || 0,
    bankZeroTick,
    firstOBidTick,
    targetSwitches,
    spawnStallTicks,
    spawnIdleLowEnergyTicks,
    spawnedTotal,
    harvestedTotal: harvested,
    cpGained,
    upgradeEnergy,
    cpPerEnergy: upgradeEnergy > 0 ? cpGained / upgradeEnergy : 0,
    maxBidOrders,
    finalBidResources: myOrders(sim)
      .filter((o: any) => o.type === "buy")
      .map((o: any) => o.resourceType)
      .sort(),
    errors: sim.errors.slice()
  };
}

function logTelemetry(t: Telemetry): void {
  // eslint-disable-next-line no-console
  console.log(
    `[first-terminal-gym:${t.label}] ` +
      `termE_tick=${t.firstTermEnergyTick} (max=${t.termEnergyMax} end=${t.termEnergyEnd}) | ` +
      `bid_tick=${t.firstBidTick} oBid_tick=${t.firstOBidTick} sell_tick=${t.firstSellTick} eSell_tick=${t.firstEnergySellTick} mSell_tick=${t.firstMineralSellTick} offer_tick=${t.firstOfferTick} | ` +
      `credits=${t.creditsStart}->min:${Math.round(t.creditsMin)}->end:${Math.round(t.creditsEnd)} | ` +
      `GH made=${t.ghMade} used=${t.ghUsed} end=${t.ghEnd} offers=${t.ghOffersPosted} sold=${t.ghSold} | ` +
      `boostTick=${t.firstBoostTick} boostTicks=${t.boostedUpgraderTicks} | ` +
      `Z mined=${t.zMined} sold=${t.zSold} | eSold=${t.energySold} | ` +
      `bank=${INITIAL_BANK}->min:${t.bankMin}(zero:${t.bankZeroTick})->end:${t.bankEnd} | ` +
      `spawned=${t.spawnedTotal} stalls=${t.spawnStallTicks} idleLowE=${t.spawnIdleLowEnergyTicks} | ` +
      `cp=${t.cpGained} e=${t.upgradeEnergy} cp/e=${t.cpPerEnergy.toFixed(4)} | ` +
      `targets=[${t.targetSwitches.join("->")}] bids=${t.maxBidOrders}[${t.finalBidResources.join(",")}] ` +
      `bought=${JSON.stringify(t.bought)} sold=${JSON.stringify(t.soldByRes)} offers=${JSON.stringify(t.offersByRes)}`
  );
}

describe("gym: RCL6 first terminal coming online (W8S26-like)", function () {
  this.timeout(60000);
  const bot = opsBot("ops-first-terminal");

  it("Case A (1M cr): primes terminal, avoids negative-net Z sales and speculative GH resale, and starts boosting", () => {
    const t = runScenario(bot.file, "A-rich", 1_000_000, 2500);
    logTelemetry(t);

    assert.deepEqual(t.errors, [], t.errors[0]);
    assert.isNotNull(t.firstTermEnergyTick, "terminal was never primed with energy");
    assert.isAtLeast(t.termEnergyMax, 2000, "terminal was never primed to BOOST_FUEL");
    assert.isNotNull(t.firstBidTick, "colony never placed ingredient buy orders");
    assert.equal(t.zSold, 0, "negative-net Z must not be sold at range 30");
    assert.equal(t.bought.Z || 0, 0, "home room should not buy Z while its standing extractor covers it");
    assert.isAbove(t.zMined, 0, "home room must mine its own Z when skipping Z bids");
    assert.equal(t.ghOffersPosted, 0, "thinly traded GH with no book should not be offered for resale");
    assert.equal(t.ghSold, 0, "GH should not be sold away");
    assert.isAbove(t.bought.H || 0, 0, "expected H bids to fill");
    assert.isAbove(t.ghMade, 0, "expected labs to synthesize GH");
    assert.isTrue(
      t.targetSwitches.every(s => !s.includes("GH2O")),
      `3 labs switched prematurely to GH2O: ${t.targetSwitches.join("->")}`
    );
    assert.equal(t.spawnStallTicks, 0, "spawning should not stall");
    assert.equal(t.spawnIdleLowEnergyTicks, 0, "spawn should not sit idle below 300 energy");
    assert.isAbove(t.upgradeEnergy, 5000, "upgrading stalled");
    assert.isAbove(t.creditsEnd, 0, "credits went negative");
  });

  it("Case B (5k cr): sells energy cleanly to fund bids without stalling spawns or draining terminal fuel", () => {
    const t = runScenario(bot.file, "B-poor", 5_000, TICKS);
    logTelemetry(t);

    assert.deepEqual(t.errors, [], t.errors[0]);
    assert.isNotNull(t.firstTermEnergyTick, "terminal was never primed with energy");
    assert.isAtLeast(t.termEnergyMax, 2000, "terminal was never primed to BOOST_FUEL");
    assert.isAbove(t.energySold, 0, "expected energy sales to fund ingredient bids when credits are short");
    assert.isNotNull(t.firstEnergySellTick, "first energy sell tick should be recorded");
    assert.isNotNull(t.firstBidTick, "expected bids to be placed after energy sales fund credits");
    assert.equal(t.zSold, 0, "negative-net Z must not be sold at range 30");
    assert.equal(t.bought.Z || 0, 0, "home room should not buy Z while its standing extractor covers it");
    assert.isAbove(t.zMined, 0, "home room must mine its own Z when skipping Z bids");
    assert.equal(t.ghOffersPosted, 0, "thinly traded GH with no book should not be offered for resale");
    assert.isAbove(t.bought.H || 0, 0, "expected H bids to fill after selling energy");
    assert.isTrue(
      t.targetSwitches.every(s => !s.includes("GH2O")),
      `3 labs switched prematurely to GH2O: ${t.targetSwitches.join("->")}`
    );
    assert.equal(t.spawnStallTicks, 0, "spawning should not stall while funding market bids");
    assert.equal(t.spawnIdleLowEnergyTicks, 0, "spawn should not sit idle below 300 energy while funding bids");
    assert.isAtLeast(t.termEnergyEnd, 2000, "energy sales must not drain terminal below BOOST_FUEL");
    assert.isAbove(t.upgradeEnergy, 5000, "upgrading stalled under credit pressure");
    assert.isAtLeast(t.creditsMin, 0, "credits dropped below zero");
  });
});
