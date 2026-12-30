import { assert } from "chai";
import { bidOp, runBidding as defRunBidding } from "../../src/ops/defs/bid";
import { sellOp, runSelling as defRunSelling } from "../../src/ops/defs/sell";
import { DEAL_CPU, PLAN_INTERVAL as SHARED_PLAN_INTERVAL, nowCpu } from "../../src/ops/defs/shared";
import { OP_TYPES, PLAN_INTERVAL, makeOp, runOp, typeOf } from "../../src/ops/kinds";
import { runBidding, runSelling } from "../../src/ops/ops";
import type { NodeGraph, WorldNode } from "../../src/ops/types";
import { MIN_LOT } from "../../src/ops/worth";

Object.assign(global, require("@screeps/common/lib/constants"));

function withGame(fakeGame: any, fn: () => void): void {
  const prev = (global as any).Game;
  (global as any).Game = fakeGame;
  try {
    fn();
  } finally {
    if (prev === undefined) delete (global as any).Game;
    else (global as any).Game = prev;
  }
}

function makeTerminalNode(store: Record<string, number>, cooldown = 0, room = "W0N0"): WorldNode {
  return {
    id: `term:${room}`,
    kind: "terminal",
    room,
    x: 25,
    y: 25,
    terminal: { store, cooldown } as any
  } as WorldNode;
}

describe("op-defs slice 1 (sell & bid vertical slices)", () => {
  it("keeps OP_TYPES descriptors, traits, and public re-exports identical", () => {
    assert.strictEqual(OP_TYPES.sell, sellOp);
    assert.strictEqual(OP_TYPES.bid, bidOp);
    assert.strictEqual(typeOf("sell"), sellOp);
    assert.strictEqual(typeOf("bid"), bidOp);
    assert.strictEqual(PLAN_INTERVAL, SHARED_PLAN_INTERVAL);
    assert.strictEqual(PLAN_INTERVAL, 25);
    assert.strictEqual(runSelling, defRunSelling);
    assert.strictEqual(runBidding, defRunBidding);
    assert.strictEqual(sellOp.actor, "structure");
    assert.strictEqual(bidOp.actor, "structure");
    assert.deepEqual(sellOp.traits, { domain: "mineral", boundary: true });
    assert.deepEqual(bidOp.traits, { domain: "mineral", boundary: true });
  });

  it("nowCpu delegates to Game.cpu.getUsed", () => {
    withGame({ cpu: { getUsed: () => 12.34 } }, () => {
      assert.strictEqual(nowCpu(), 12.34);
    });
  });

  it("scores and constructs sell ops identically across mineral and energy inputs", () => {
    const mineralShip = {
      terminalNodeId: "term:W0N0",
      resource: "Z",
      orderId: "ord1",
      price: 7.5,
      amount: 500,
      leave: 0,
      shipEach: 0.2
    };
    assert.strictEqual(sellOp.id(mineralShip, "W0N0"), "sell:Z->ord1");
    assert.deepEqual(sellOp.score(mineralShip), {
      gives: [{ good: "credits", at: "term:W0N0", rate: (500 * 7.5) / 25 }],
      takes: [
        { good: "mineral", at: "term:W0N0", rate: 500 / 25 },
        { good: "energy", at: "term:W0N0", rate: (500 * 0.2) / 25 }
      ],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: DEAL_CPU / 25
    });

    const mineralFree = { ...mineralShip, shipEach: 0 };
    assert.deepEqual(sellOp.score(mineralFree).takes, [{ good: "mineral", at: "term:W0N0", rate: 500 / 25 }]);

    const energySale = { ...mineralShip, resource: "energy", orderId: "ordE", shipEach: 0.5 };
    assert.deepEqual(sellOp.score(energySale).takes, [{ good: "energy", at: "term:W0N0", rate: (500 * 1.5) / 25 }]);

    const op = makeOp("sell", "W0N0", mineralShip, { priority: 1, replaceLead: 0 });
    assert.strictEqual(op.id, "sell:Z->ord1");
    assert.deepEqual(op.score, sellOp.score(mineralShip));
  });

  it("scores and constructs bid ops identically", () => {
    const bidInputs = {
      terminalNodeId: "term:W0N0",
      resource: "H",
      price: 4.2,
      amount: 1000,
      rate: 12,
      planned: 100
    };
    assert.strictEqual(bidOp.id(bidInputs, "W0N0"), "bid:H");
    assert.deepEqual(bidOp.score(bidInputs), {
      gives: [{ good: "mineral", at: "term:W0N0", rate: 12 }],
      takes: [{ good: "credits", at: "term:W0N0", rate: 12 * 4.2 }],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: DEAL_CPU / 25
    });

    const op = makeOp("bid", "W0N0", bidInputs, { priority: 2, replaceLead: 0 });
    assert.strictEqual(op.id, "bid:H");
    assert.deepEqual(op.score, bidOp.score(bidInputs));
  });

  it("executes runSelling and runOp('sell') with exact guards and lot sizing", () => {
    let clock = 1;
    const deals: [string, number, string][] = [];
    const orders: Record<string, any> = {
      ord1: { id: "ord1", price: 8, amount: 1000 },
      low: { id: "low", price: 5, amount: 1000 }
    };
    const market = {
      getOrderById: (id: string) => orders[id] ?? null,
      deal: (id: string, lot: number, room: string) => {
        deals.push([id, lot, room]);
        return OK;
      }
    };
    const sale = {
      terminalNodeId: "term:W0N0",
      resource: "Z",
      orderId: "ord1",
      price: 7.5,
      amount: 500,
      leave: 100,
      shipEach: 0.5
    };

    withGame({ cpu: { getUsed: () => ++clock }, market }, () => {
      assert.isNull(runSelling({ id: "term:W0N0", kind: "terminal", room: "W0N0", x: 0, y: 0 } as WorldNode, sale, market as any));
      const missingCtx = { graph: { nodes: {}, tick: 10 } as unknown as NodeGraph, sacs: [], onStation: new Map() };
      assert.isNull(runOp(makeOp("sell", "W0N0", sale, { priority: 1, replaceLead: 0 }), missingCtx));

      const cooldownNode = makeTerminalNode({ Z: 600, energy: 1000 }, 2);
      const cdReport = runSelling(cooldownNode, sale, market as any);
      assert.deepEqual(cdReport?.gave, [{ good: "credits", at: "term:W0N0", amount: 0 }]);
      assert.lengthOf(deals, 0);

      const lowReport = runSelling(makeTerminalNode({ Z: 600, energy: 1000 }), { ...sale, orderId: "low" }, market as any);
      assert.deepEqual(lowReport?.gave, [{ good: "credits", at: "term:W0N0", amount: 0 }]);
      assert.lengthOf(deals, 0);

      const tinyReport = runSelling(
        makeTerminalNode({ Z: 100 + MIN_LOT - 1, energy: 1000 }),
        sale,
        market as any
      );
      assert.deepEqual(tinyReport?.gave, [{ good: "credits", at: "term:W0N0", amount: 0 }]);
      assert.lengthOf(deals, 0);

      const cappedNode = makeTerminalNode({ Z: 600, energy: 120 });
      const cappedReport = runOp(makeOp("sell", "W0N0", sale, { priority: 1, replaceLead: 0 }), {
        graph: { nodes: { "term:W0N0": cappedNode }, tick: 10 } as unknown as NodeGraph,
        sacs: [],
        onStation: new Map()
      });
      assert.deepEqual(deals, [["ord1", 240, "W0N0"]]);
      assert.deepEqual(cappedReport?.gave, [{ good: "credits", at: "term:W0N0", amount: 240 * 8 }]);
      assert.strictEqual(cappedReport?.cpu, 1);

      deals.length = 0;
      const energySale = { ...sale, resource: "energy", leave: 50, shipEach: 0.5 };
      const energyReport = runSelling(makeTerminalNode({ energy: 350 }), energySale, market as any);
      assert.deepEqual(deals, [["ord1", 200, "W0N0"]]);
      assert.deepEqual(energyReport?.gave, [{ good: "credits", at: "term:W0N0", amount: 200 * 8 }]);
    });
  });

  it("executes runBidding and runOp('bid') with exact transaction filtering and order hysteresis", () => {
    let clock = 10;
    const created: any[] = [];
    const repriced: [string, number][] = [];
    const extended: [string, number][] = [];
    const bid = {
      terminalNodeId: "term:W0N0",
      resource: "H",
      price: 10,
      amount: 500,
      rate: 5,
      planned: 100
    };
    const market = {
      incomingTransactions: [
        { time: 99, order: { id: "a" }, to: "W0N0", resourceType: "H", amount: 120 },
        { time: 99, order: { id: "b" }, to: "W0N0", resourceType: "H", amount: 80 },
        { time: 98, order: { id: "c" }, to: "W0N0", resourceType: "H", amount: 999 },
        { time: 99, order: null, to: "W0N0", resourceType: "H", amount: 999 },
        { time: 99, order: { id: "d" }, to: "W1N0", resourceType: "H", amount: 999 },
        { time: 99, order: { id: "e" }, to: "W0N0", resourceType: "Z", amount: 999 }
      ],
      orders: {} as Record<string, any>,
      createOrder: (spec: any) => created.push(spec),
      changeOrderPrice: (id: string, price: number) => repriced.push([id, price]),
      extendOrder: (id: string, delta: number) => extended.push([id, delta])
    };
    const node = makeTerminalNode({});

    withGame({ cpu: { getUsed: () => ++clock }, market }, () => {
      assert.isNull(runBidding({ id: "term:W0N0", kind: "terminal", room: "W0N0", x: 0, y: 0 } as WorldNode, bid, market as any, 100));

      const nonPlanned = runBidding(node, { ...bid, planned: 101 }, market as any, 100);
      assert.deepEqual(nonPlanned?.gave, [{ good: "mineral", at: "term:W0N0", amount: 200 }]);
      assert.lengthOf(created, 0);

      const createdReport = runOp(makeOp("bid", "W0N0", bid, { priority: 1, replaceLead: 0 }), {
        graph: { nodes: { "term:W0N0": node }, tick: 100 } as unknown as NodeGraph,
        sacs: [],
        onStation: new Map()
      });
      assert.deepEqual(createdReport?.gave, [{ good: "mineral", at: "term:W0N0", amount: 200 }]);
      assert.strictEqual(createdReport?.cpu, 1);
      assert.deepEqual(created, [
        { type: ORDER_BUY, resourceType: "H", price: 10, totalAmount: 500, roomName: "W0N0" }
      ]);

      market.orders = {
        o1: { id: "o1", type: ORDER_BUY, resourceType: "H", roomName: "W0N0", price: 10, remainingAmount: 450 }
      };
      runBidding(node, { ...bid, price: 9.6, amount: 450 + MIN_LOT - 1 }, market as any, 100);
      assert.lengthOf(repriced, 0);
      assert.lengthOf(extended, 0);

      runBidding(node, { ...bid, price: 9.4, amount: 450 + MIN_LOT }, market as any, 100);
      assert.deepEqual(repriced, [["o1", 9.4]]);
      assert.deepEqual(extended, [["o1", MIN_LOT]]);

      repriced.length = 0;
      extended.length = 0;
      runBidding(node, { ...bid, price: 10.1, amount: 450 }, market as any, 100);
      assert.deepEqual(repriced, [["o1", 10.1]]);
      assert.lengthOf(extended, 0);
    });
  });
});
