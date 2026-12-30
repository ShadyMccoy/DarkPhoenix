import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, findAll, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

function terminalIn(sim: any, room: string): any {
  return findAll(sim, "terminal").find(o => o.room === room);
}

function withTempDir(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-market-snap-"));
  try {
    fn(dir);
  } finally {
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  }
}

const INSPECT_AND_DEAL_BOT = `module.exports.loop = () => {
  Memory.credits = Game.market.credits;
  Memory.allOrders = Game.market.getAllOrders().map(o => ({
    id: o.id,
    type: o.type,
    resourceType: o.resourceType,
    price: o.price,
    remainingAmount: o.remainingAmount,
    roomName: o.roomName
  })).sort((a, b) => a.id.localeCompare(b.id));
  Memory.myOrders = Object.values(Game.market.orders).map(o => ({
    id: o.id,
    type: o.type,
    resourceType: o.resourceType,
    price: o.price,
    amount: o.amount,
    remainingAmount: o.remainingAmount,
    totalAmount: o.totalAmount,
    active: o.active,
    roomName: o.roomName
  })).sort((a, b) => a.id.localeCompare(b.id));
  Memory.historyZ = Game.market.getHistory("Z").map(d => ({ date: d.date, avgPrice: d.avgPrice }));
  Memory.historyAll = Game.market.getHistory().map(d => ({ resourceType: d.resourceType, date: d.date, avgPrice: d.avgPrice }));
  Memory.incoming = Game.market.incomingTransactions.map(t => ({
    transactionId: t.transactionId,
    resourceType: t.resourceType,
    amount: t.amount,
    from: t.from,
    to: t.to,
    order: t.order
  }));
  if (Memory.createOrderSpec) {
    Memory.createOrderRc = Game.market.createOrder(Memory.createOrderSpec);
    delete Memory.createOrderSpec;
  }
  if (Memory.dealOrderId) {
    Memory.dealRc = Game.market.deal(Memory.dealOrderId, Memory.dealAmount, "W0N0");
    delete Memory.dealOrderId;
  }
};`;

describe("FastSim market snapshot round-trip", () => {
  it("preserves NPC/player orders, history, credits, farTerminals, incoming transactions, and pending terminal.send", () => {
    withTempDir(dir => {
      const snapFile = path.join(dir, "market.json");
      const sim = new FastSim({ botCode: INSPECT_AND_DEAL_BOT });
      sim.addRoom("W0N0", BORDERED_TERRAIN, [
        { type: "controller", x: 25, y: 10, owned: true, level: 6 },
        { type: "terminal", x: 25, y: 25, energy: 5000, store: { Z: 1000 } }
      ]);
      sim.addRoom("W1N0", BORDERED_TERRAIN, [
        { type: "controller", x: 25, y: 10, owned: true, level: 6 },
        { type: "terminal", x: 25, y: 25, energy: 5000, store: { O: 500 } }
      ]);
      sim.user.money = 1_000_000;
      const npcBuyId = sim.addOrder({
        type: C.ORDER_BUY,
        resourceType: C.RESOURCE_ZYNTHIUM,
        price: 2.5,
        amount: 1000,
        roomName: "W10N0"
      });
      const npcSellId = sim.addOrder({
        type: C.ORDER_SELL,
        resourceType: C.RESOURCE_OXYGEN,
        price: 1.25,
        amount: 400,
        roomName: "W12N0"
      });
      sim.setHistory(C.RESOURCE_ZYNTHIUM, [2, 3, 4]);
      sim.setHistory(C.RESOURCE_OXYGEN, [1.1, 1.4]);

      // Create and activate a player buy order on tick 1
      sim.memoryData.createOrderSpec = {
        type: C.ORDER_BUY,
        resourceType: C.RESOURCE_HYDROGEN,
        price: 0.5,
        totalAmount: 200,
        roomName: "W0N0"
      };
      runFor(sim, 1);
      assert.equal(sim.memoryData.createOrderRc, C.OK);
      const myOrder = Object.values(sim.marketOrders).find((o: any) => o.user === "bot") as any;
      assert.ok(myOrder, "player order should be created");
      const sold = sim.sellInto(myOrder._id, 50);
      assert.equal(sold, 50);

      // Queue an in-flight terminal.send directly on the terminal object
      const termW1 = terminalIn(sim, "W1N0");
      termW1.send = { targetRoomName: "W0N0", resourceType: C.RESOURCE_OXYGEN, amount: 100 };

      const origOrders = JSON.parse(JSON.stringify(sim.marketOrders));
      const origHistory = JSON.parse(JSON.stringify(sim.marketHistory));
      const origIncoming = JSON.parse(JSON.stringify(sim.incoming));
      const origFarTerminals = JSON.parse(JSON.stringify(sim.farTerminals));
      const origMoney = sim.user.money;
      const origCredits = sim.credits;

      sim.saveSnapshot(snapFile);
      const rawBefore = fs.readFileSync(snapFile, "utf8");

      const loaded = FastSim.loadSnapshot(snapFile, { botCode: INSPECT_AND_DEAL_BOT });
      assert.strictEqual(loaded.user, loaded.users.bot);
      assert.equal(loaded.user.money, origMoney);
      assert.equal(loaded.credits, origCredits);
      assert.deepEqual(loaded.marketOrders, origOrders);
      assert.deepEqual(loaded.marketHistory, origHistory);
      assert.deepEqual(loaded.incoming, origIncoming);
      assert.deepEqual(loaded.farTerminals, origFarTerminals);
      assert.notStrictEqual(loaded.marketOrders, sim.marketOrders);
      assert.notStrictEqual(loaded.marketHistory, sim.marketHistory);
      assert.notStrictEqual(loaded.incoming, sim.incoming);
      assert.notStrictEqual(loaded.farTerminals, sim.farTerminals);

      // Execute the exact same deal & inspection on both original and loaded sims
      sim.memoryData.dealOrderId = npcBuyId;
      sim.memoryData.dealAmount = 100;
      loaded.memoryData.dealOrderId = npcBuyId;
      loaded.memoryData.dealAmount = 100;

      runFor(sim, 1);
      runFor(loaded, 1);

      assert.equal(loaded.errors.length, 0);
      assert.equal(loaded.memoryData.dealRc, C.OK);
      assert.deepEqual(loaded.memoryData.allOrders, sim.memoryData.allOrders);
      assert.deepEqual(loaded.memoryData.myOrders, sim.memoryData.myOrders);
      assert.deepEqual(loaded.memoryData.historyZ, sim.memoryData.historyZ);
      assert.deepEqual(loaded.memoryData.historyAll, sim.memoryData.historyAll);
      assert.deepEqual(loaded.memoryData.incoming, sim.memoryData.incoming);
      assert.equal(loaded.memoryData.credits, sim.memoryData.credits);
      assert.closeTo(loaded.credits, origCredits + 250, 1e-9);
      assert.equal(loaded.marketOrders[npcBuyId].remainingAmount, 900);
      assert.equal(loaded.marketOrders[npcSellId].remainingAmount, 400);
      assert.deepEqual(loaded.marketOrders[myOrder._id], sim.marketOrders[myOrder._id]);
      assert.equal(loaded.marketOrders[myOrder._id].active, true);
      assert.deepEqual(terminalIn(loaded, "W0N0").store, terminalIn(sim, "W0N0").store);
      assert.deepEqual(terminalIn(loaded, "W1N0").store, terminalIn(sim, "W1N0").store);
      assert.equal(terminalIn(loaded, "W0N0").store.O, 100);
      assert.equal(terminalIn(loaded, "W1N0").store.O, 400);
      assert.isNull(terminalIn(loaded, "W1N0").send);
      assert.equal(terminalIn(loaded, "W0N0").cooldownTime, terminalIn(sim, "W0N0").cooldownTime);

      // Adding a new order after load must not collide with restored IDs or clobber farTerminals
      const extraId = loaded.addOrder({
        type: C.ORDER_SELL,
        resourceType: C.RESOURCE_KEANIUM,
        price: 3,
        amount: 200,
        roomName: "W15N0"
      });
      assert.notProperty(origOrders, extraId);
      assert.property(loaded.farTerminals, "W10N0");
      assert.property(loaded.farTerminals, "W15N0");

      // Mutating loaded state must not alias snapshot file or fresh reload or internal history.all
      loaded.marketHistory.Z[0].avgPrice = 999;
      assert.equal(loaded.marketHistory.all.find((d: any) => d.resourceType === C.RESOURCE_ZYNTHIUM).avgPrice, 2);
      loaded.marketOrders[npcSellId].remainingAmount = 1;
      loaded.incoming.push({ _id: "mutated" });
      loaded.farTerminals.W10N0.store.energy = 777;
      loaded.user.money = 0;

      assert.equal(fs.readFileSync(snapFile, "utf8"), rawBefore);
      const reloaded = FastSim.loadSnapshot(snapFile, { botCode: INSPECT_AND_DEAL_BOT });
      assert.deepEqual(reloaded.marketOrders, origOrders);
      assert.deepEqual(reloaded.marketHistory, origHistory);
      assert.deepEqual(reloaded.incoming, origIncoming);
      assert.deepEqual(reloaded.farTerminals, origFarTerminals);
      assert.equal(reloaded.user.money, origMoney);
    });
  });

  it("loads legacy snapshots missing market fields and user.money with safe empty defaults", () => {
    withTempDir(dir => {
      const legacyFile = path.join(dir, "legacy.json");
      const base = new FastSim({ botCode: INSPECT_AND_DEAL_BOT });
      base.addRoom("W0N0", BORDERED_TERRAIN, [
        { type: "controller", x: 25, y: 10, owned: true, level: 6 },
        { type: "terminal", x: 25, y: 25, energy: 1000 }
      ]);
      base.saveSnapshot(legacyFile);

      const snap = JSON.parse(fs.readFileSync(legacyFile, "utf8"));
      delete snap.marketOrders;
      delete snap.marketHistory;
      delete snap.incoming;
      delete snap.farTerminals;
      delete snap.user.money;
      delete snap.users.bot.money;
      fs.writeFileSync(legacyFile, JSON.stringify(snap));

      const loaded = FastSim.loadSnapshot(legacyFile, { botCode: INSPECT_AND_DEAL_BOT });
      assert.deepEqual(loaded.marketOrders, {});
      assert.deepEqual(loaded.marketHistory, { all: [] });
      assert.deepEqual(loaded.incoming, []);
      assert.deepEqual(loaded.farTerminals, {});
      assert.equal(loaded.user.money, 0);
      assert.equal(loaded.credits, 0);

      loaded.setHistory(C.RESOURCE_ZYNTHIUM, [1.5, 2.0]);
      loaded.addOrder({
        type: C.ORDER_BUY,
        resourceType: C.RESOURCE_ZYNTHIUM,
        price: 1,
        amount: 50,
        roomName: "W10N0"
      });
      runFor(loaded, 1);
      assert.equal(loaded.errors.length, 0);
      assert.equal(loaded.memoryData.credits, 0);
      assert.equal(loaded.memoryData.allOrders.length, 1);
      assert.deepEqual(
        loaded.memoryData.historyZ.map((d: any) => d.avgPrice),
        [1.5, 2.0]
      );
      assert.deepEqual(loaded.memoryData.incoming, []);

      // Partial legacy history missing `all` still supports setHistory safely.
      snap.marketHistory = { O: [{ resourceType: "O", date: "2026-01-01", avgPrice: 1.2 }] };
      fs.writeFileSync(legacyFile, JSON.stringify(snap));
      const partial = FastSim.loadSnapshot(legacyFile, { botCode: INSPECT_AND_DEAL_BOT });
      assert.deepEqual(partial.marketHistory.all, []);
      partial.setHistory(C.RESOURCE_OXYGEN, [3.4]);
      assert.deepEqual(
        partial.marketHistory.all.map((d: any) => d.avgPrice),
        [3.4]
      );
    });
  });

  it("loads an existing checked-in fixture snapshot with empty market defaults and numeric credits", () => {
    const fixture = path.resolve(__dirname, "../fixtures/3x3-rcl5.json");
    const loaded = FastSim.loadSnapshot(fixture, { botCode: "module.exports.loop = () => {};" });
    assert.deepEqual(loaded.marketOrders, {});
    assert.deepEqual(loaded.marketHistory, { all: [] });
    assert.deepEqual(loaded.incoming, []);
    assert.deepEqual(loaded.farTerminals, {});
    assert.equal(loaded.user.money, 0);
    assert.equal(loaded.credits, 0);
  });
});
