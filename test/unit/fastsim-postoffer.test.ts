/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, findAll, runFor } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { syntheticMarket, RAWS } = require("../sim/market");

function terminalIn(sim: any, room: string): any {
  return findAll(sim, "terminal").find(o => o.room === room);
}

function withTempDir(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-postoffer-"));
  try {
    fn(dir);
  } finally {
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  }
}

const OFFER_BOT = `module.exports.loop = () => {
  if (Memory.createOrderSpec) {
    Memory.createOrderRc = Game.market.createOrder(Memory.createOrderSpec);
    delete Memory.createOrderSpec;
  }
  Memory.outgoing = Game.market.outgoingTransactions.map(t => ({
    transactionId: t.transactionId,
    time: t.time,
    resourceType: t.resourceType,
    amount: t.amount,
    from: t.from,
    to: t.to,
    order: t.order
  }));
  Memory.credits = Game.market.credits;
};`;

function makeSim(rooms: Array<{ room: string; store: Record<string, number> }>, credits = 10000): any {
  const sim = new FastSim({ botCode: OFFER_BOT });
  for (const r of rooms) {
    sim.addRoom(r.room, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6 },
      { type: "terminal", x: 25, y: 25, energy: 5000, store: r.store }
    ]);
  }
  sim.user.money = Math.round(credits * 1000);
  return sim;
}

describe("FastSim passive ORDER_SELL fills (postOffer)", () => {
  it("buyFrom credits seller, decrements remainingAmount and terminal stock, and records outgoingTransactions", () => {
    const sim = makeSim([{ room: "W0N0", store: { U: 120 } }], 10000);
    const price = 10;
    const totalAmount = 200;
    const fee = Math.ceil(price * totalAmount * 0.05);

    sim.memoryData.createOrderSpec = {
      type: C.ORDER_SELL,
      resourceType: C.RESOURCE_UTRIUM,
      price,
      totalAmount,
      roomName: "W0N0"
    };
    // Tick 1 creates the order (active: false); tick 2 lets marketProcessor activate it against terminal stock.
    runFor(sim, 2);
    assert.equal(sim.memoryData.createOrderRc, C.OK);
    const order = Object.values(sim.marketOrders).find((o: any) => o.user === "bot") as any;
    assert.ok(order, "sell order should exist");
    assert.equal(order.active, true, "marketProcessor should activate funded sell order");
    assert.closeTo(sim.credits, 10000 - fee, 1e-6);

    // Request 150 units, capped by terminal stock (120).
    const filled = sim.buyFrom(order._id, 150);
    assert.equal(filled, 120);
    assert.equal(order.remainingAmount, 80);
    assert.equal(terminalIn(sim, "W0N0").store.U, 0);
    assert.closeTo(sim.credits, 10000 - fee + 120 * price, 1e-6);

    // Next tick sees outgoingTransactions with time === tick - 1.
    runFor(sim, 1);
    const tx = sim.memoryData.outgoing.find((t: any) => t.order && t.order.id === order._id);
    assert.ok(tx, "outgoing transaction should be exposed to bot");
    assert.equal(tx.time, sim.gameTime - 2, "tx.time matches tick-1 of the tick that saw it");
    assert.equal(tx.from, "W0N0");
    assert.equal(tx.resourceType, C.RESOURCE_UTRIUM);
    assert.equal(tx.amount, 120);
    assert.equal(tx.order.type, "sell");
    assert.equal(tx.order.price, price);
  });

  it("buyFrom returns 0 for inactive, non-sell, NPC, or empty-stock orders", () => {
    const sim = makeSim([{ room: "W0N0", store: { H: 0 } }], 10000);
    const npcSellId = sim.addOrder({
      type: C.ORDER_SELL,
      resourceType: C.RESOURCE_HYDROGEN,
      price: 5,
      amount: 100,
      roomName: "W10N0"
    });
    assert.equal(sim.buyFrom(npcSellId, 10), 0);

    sim.memoryData.createOrderSpec = {
      type: C.ORDER_SELL,
      resourceType: C.RESOURCE_HYDROGEN,
      price: 5,
      totalAmount: 100,
      roomName: "W0N0"
    };
    runFor(sim, 1);
    const order = Object.values(sim.marketOrders).find((o: any) => o.user === "bot") as any;
    assert.equal(order.active, false);
    assert.equal(sim.buyFrom(order._id, 10), 0);
  });

  it("syntheticMarket passively fills ORDER_SELL below ask at offered flow on 50-tick cadence, cheapest first", () => {
    const sim = makeSim(
      [
        { room: "W0N0", store: { U: 500 } },
        { room: "W1N0", store: { U: 500 } },
        { room: "W2N0", store: { U: 500 } }
      ],
      1e6
    );
    const market = syntheticMarket({ scale: 1 });
    market.open(sim);

    const specs = [
      { roomName: "W0N0", price: RAWS.U.ask + 1, totalAmount: 500 }, // above ask -> never filled
      { roomName: "W1N0", price: RAWS.U.ask - 5, totalAmount: 20 }, // cheapest -> filled first (capped at 20)
      { roomName: "W2N0", price: RAWS.U.ask - 1, totalAmount: 500 } // second cheapest -> gets remainder of flow
    ];
    for (const s of specs) {
      sim.memoryData.createOrderSpec = { type: C.ORDER_SELL, resourceType: C.RESOURCE_UTRIUM, ...s };
      runFor(sim, 1);
    }
    runFor(sim, 1);

    const byRoom = (room: string): any =>
      Object.values(sim.marketOrders).find((o: any) => o.user === "bot" && o.roomName === room);

    // Off-cadence tick does not fill.
    sim.gameTime = 49;
    market.step(sim);
    assert.equal(byRoom("W1N0").remainingAmount, 20);
    assert.equal(byRoom("W2N0").remainingAmount, 500);
    assert.equal(byRoom("W0N0").remainingAmount, 500);

    // On 50-tick cadence, flow = Math.round(RAWS.U.offered * 50) = 66 units.
    const expectedFlow = Math.round(RAWS.U.offered * 50);
    sim.gameTime = 50;
    market.step(sim);
    assert.equal(byRoom("W1N0").remainingAmount, 0);
    assert.equal(terminalIn(sim, "W1N0").store.U, 480);
    assert.equal(byRoom("W2N0").remainingAmount, 500 - (expectedFlow - 20));
    assert.equal(terminalIn(sim, "W2N0").store.U, 500 - (expectedFlow - 20));
    assert.equal(byRoom("W0N0").remainingAmount, 500);
    assert.equal(terminalIn(sim, "W0N0").store.U, 500);
  });

  it("syntheticMarket fills ORDER_SELL even when sellers=false (--market sell)", () => {
    const sim = makeSim([{ room: "W0N0", store: { H: 500 } }], 1e6);
    const market = syntheticMarket({ scale: 1, sellers: false });
    market.open(sim);
    sim.memoryData.createOrderSpec = {
      type: C.ORDER_SELL,
      resourceType: C.RESOURCE_HYDROGEN,
      price: RAWS.H.ask - 1,
      totalAmount: 500,
      roomName: "W0N0"
    };
    runFor(sim, 2);

    const expectedFlow = Math.round(RAWS.H.offered * 50);
    sim.gameTime = 50;
    market.step(sim);
    const order = Object.values(sim.marketOrders).find((o: any) => o.user === "bot") as any;
    assert.ok(order, "order should exist");
    assert.equal(order.active, true);
    assert.equal(order.remainingAmount, 500 - expectedFlow);
    assert.equal(terminalIn(sim, "W0N0").store.H, 500 - expectedFlow);
  });

  it("persists outgoing transactions across saveSnapshot / loadSnapshot", () => {
    withTempDir(dir => {
      const snapFile = path.join(dir, "postoffer.json");
      const sim = makeSim([{ room: "W0N0", store: { U: 100 } }], 10000);
      sim.memoryData.createOrderSpec = {
        type: C.ORDER_SELL,
        resourceType: C.RESOURCE_UTRIUM,
        price: 10,
        totalAmount: 100,
        roomName: "W0N0"
      };
      runFor(sim, 2);
      const order = Object.values(sim.marketOrders).find((o: any) => o.user === "bot") as any;
      assert.equal(sim.buyFrom(order._id, 25), 25);

      const origOutgoing = JSON.parse(JSON.stringify(sim.outgoing));
      sim.saveSnapshot(snapFile);
      const loaded = FastSim.loadSnapshot(snapFile, { botCode: OFFER_BOT });
      assert.deepEqual(loaded.outgoing, origOutgoing);
      assert.notStrictEqual(loaded.outgoing, sim.outgoing);

      // Legacy snapshot missing outgoing defaults safely to [].
      const raw = JSON.parse(fs.readFileSync(snapFile, "utf8"));
      delete raw.outgoing;
      fs.writeFileSync(snapFile, JSON.stringify(raw));
      const legacy = FastSim.loadSnapshot(snapFile, { botCode: OFFER_BOT });
      assert.deepEqual(legacy.outgoing, []);
    });
  });
});
