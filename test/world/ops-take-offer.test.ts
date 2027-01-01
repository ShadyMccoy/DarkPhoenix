/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, find, objects, opsBot, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SIX = [
  [1, 0],
  [2, 0],
  [1, 2],
  [0, 0],
  [0, 1],
  [0, 2]
];
const ENERGY_BID = 100;
const BIDS: Record<string, number> = { H: 375, K: 80, U: 60, L: 16, Z: 2, O: 300, X: 600 };
const ASKS: Record<string, number> = { H: 490, K: 90, U: 70, L: 490, Z: 5, O: 250, X: 700 };

function world(
  botFile: string,
  opts: {
    credits?: number;
    bank?: number;
    termEnergy?: number;
    store?: Record<string, number>;
    bids?: Record<string, number>;
    asks?: Record<string, number>;
    askRoom?: string;
    extraOrders?: any[];
  } = {}
): any {
  const {
    credits = 12e6,
    bank = 50000,
    termEnergy = 5000,
    store = {},
    bids = BIDS,
    asks = ASKS,
    askRoom = "W5N5",
    extraOrders = []
  } = opts;
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const at = (x: number, y: number) => ({ x: 32 + x, y: 27 + y });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: bank },
    { type: "terminal", ...at(2, 2), energy: termEnergy, store },
    ...SIX.map(([x, y]) => ({ type: "lab", ...at(x, y) })),
    ...extensions(40, { energy: 100, level: 7 })
  ]);
  sim.user.money = credits * 1000;
  sim.setHistory("energy", Array(14).fill(150));
  for (const r of Object.keys(BIDS)) sim.setHistory(r, Array(14).fill((BIDS[r] + ASKS[r]) / 2));
  sim.addOrder({ type: "buy", resourceType: "energy", price: ENERGY_BID, amount: 1e6, roomName: "W10N0" });
  for (const r of Object.keys(bids)) {
    sim.addOrder({ type: "buy", resourceType: r, price: bids[r], amount: 50000, roomName: "W5N5" });
  }
  for (const r of Object.keys(asks)) {
    sim.addOrder({ type: "sell", resourceType: r, price: asks[r], amount: 50000, roomName: askRoom });
  }
  for (const o of extraOrders) sim.addOrder(o);
  return sim;
}

const mine = (sim: any): any[] => Object.values(sim.marketOrders).filter((o: any) => o.user);
const sellOrder = (sim: any, res: string): any =>
  Object.values(sim.marketOrders).find((o: any) => !o.user && o.type === "sell" && o.resourceType === res);

describe("gym: accepting cheap sell offers for raw boost ingredients", function () {
  this.timeout(120000);
  const bot = opsBot("ops-take-offer");

  it("accepts cheap O sell offers immediately without double-bidding and boosts upgraders with GH2O", () => {
    const sim = world(bot.file, {
      credits: 12e6,
      bank: 50000,
      termEnergy: 5000,
      store: { GH: 3000, H: 3000 }
    });
    const oAsk = sellOrder(sim, "O");
    const worn = new Set<string>();
    let boughtO = 0;
    let bookedBuy = false;
    runUntil(sim, 3000, () => {
      find(sim, "storage")!.store.energy = 6000;
      boughtO = 50000 - oAsk.remainingAmount;
      bookedBuy =
        bookedBuy || Boolean(sim.memoryData.opsVariance?.[ROOM]?.some((v: any) => v.kind === "buy" && v.actual > 0));
      for (const o of objects(sim)) {
        for (const p of (o.body ?? []) as any[]) if (p.boost) worn.add(p.boost);
      }
      return worn.has("GH2O") && boughtO > 0;
    });
    const myOBids = mine(sim).filter(o => o.type === "buy" && o.resourceType === "O");
    assert.isAbove(boughtO, 0, "expected cheap O sell offer to be accepted immediately");
    assert.isTrue(bookedBuy, "expected buy op to be booked in ledger variance");
    assert.isTrue(worn.has("GH2O"), `expected upgraders boosted with GH2O, saw ${[...worn].join(",")}`);
    assert.equal(myOBids.length, 0, "must not double-order O with a bid after buy covered it");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("rejects expensive asks above V", () => {
    const sim = world(bot.file, {
      credits: 12e6,
      bank: 50000,
      termEnergy: 5000,
      store: { GH: 3000, H: 3000 },
      bids: { ...BIDS, O: 50000 },
      asks: { ...ASKS, O: 60000 }
    });
    const oAsk = sellOrder(sim, "O");
    let bookedBuy = false;
    runFor(sim, 150, () => {
      bookedBuy =
        bookedBuy || Boolean(sim.memoryData.opsVariance?.[ROOM]?.some((v: any) => v.kind === "buy" && v.actual > 0));
    });
    assert.equal(oAsk.remainingAmount, 50000, "expensive ask above V must not be accepted");
    assert.isFalse(bookedBuy, "no buy op should execute for an ask above V");
    assert.equal(find(sim, "terminal")!.store.O || 0, 0);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("respects the credit cap (BID_SHARE) when buying offers", () => {
    const sim = world(bot.file, {
      credits: 50000,
      bank: 50000,
      termEnergy: 5000,
      store: { GH: 3000, H: 3000 },
      bids: { ...BIDS, O: 300 },
      asks: { ...ASKS, O: 250 }
    });
    const oAsk = sellOrder(sim, "O");
    let bookedBuy = false;
    runFor(sim, 150, () => {
      bookedBuy =
        bookedBuy || Boolean(sim.memoryData.opsVariance?.[ROOM]?.some((v: any) => v.kind === "buy" && v.actual > 0));
    });
    assert.equal(oAsk.remainingAmount, 50000, "must not spend beyond BID_SHARE credit cap");
    assert.isFalse(bookedBuy, "no buy op should execute beyond BID_SHARE");
    assert.equal(find(sim, "terminal")!.store.O || 0, 0);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("respects BOOST_FUEL terminal energy reserve when bank is empty", () => {
    const sim = world(bot.file, {
      credits: 12e6,
      bank: 0,
      termEnergy: 2000,
      store: { GH: 3000, H: 3000 }
    });
    const oAsk = sellOrder(sim, "O");
    runFor(sim, 150);
    assert.equal(oAsk.remainingAmount, 50000, "must not dip into BOOST_FUEL for shipping energy");
    assert.isAtLeast(find(sim, "terminal")!.store.energy, 2000);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("never buys ready-made boost compounds", () => {
    const sim = world(bot.file, {
      credits: 12e6,
      bank: 50000,
      termEnergy: 5000,
      store: { GH: 3000, H: 3000, O: 3000 },
      extraOrders: [
        { type: "sell", resourceType: "GH2O", price: 1, amount: 50000, roomName: "W5N5" },
        { type: "sell", resourceType: "XGH2O", price: 1, amount: 50000, roomName: "W5N5" }
      ]
    });
    const gh2oAsk = sellOrder(sim, "GH2O");
    const xgh2oAsk = sellOrder(sim, "XGH2O");
    runFor(sim, 200);
    assert.equal(gh2oAsk.remainingAmount, 50000, "must never buy ready-made GH2O");
    assert.equal(xgh2oAsk.remainingAmount, 50000, "must never buy ready-made XGH2O");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("does not conflict with sell:energy on the same terminal when credits are short", () => {
    const sim = world(bot.file, {
      credits: 0,
      bank: 50000,
      termEnergy: 8000,
      store: { GH: 3000, H: 3000 }
    });
    const energyBid = Object.values(sim.marketOrders).find(
      (o: any) => !o.user && o.type === "buy" && o.resourceType === "energy"
    ) as any;
    runFor(sim, 100);
    assert.isBelow(energyBid.remainingAmount, 1e6, "expected energy sale to execute while credits are 0");
    assert.isAtLeast(find(sim, "terminal")!.store.energy, 2000, "must keep BOOST_FUEL reserve");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
