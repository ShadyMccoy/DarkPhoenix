import { DEAL_CPU, PLAN_INTERVAL, nowCpu } from "./shared";
import type { Inputs, StructureOpType } from "../contract";
import { Report, amount, flow } from "../flow";
import { MIN_LOT } from "../worth";
import type { WorldNode } from "../types";

const LOWER_BY = 0.05;
const ORDER_PRUNE_HEADROOM = 10;

export function resolveOrder(
  market: typeof Game.market,
  type: ORDER_BUY | ORDER_SELL,
  resourceType: MarketResourceConstant,
  roomName: string
): Order | undefined {
  const orders = Object.values(market.orders);
  let keep: Order | undefined;
  for (const o of orders) {
    if (o.type !== type || o.resourceType !== resourceType || o.roomName !== roomName) continue;
    if (
      !keep ||
      o.remainingAmount > keep.remainingAmount ||
      (o.remainingAmount === keep.remainingAmount && o.active !== false && keep.active === false)
    ) {
      keep = o;
    }
  }
  if (typeof market.cancelOrder === "function") {
    const maxOrders = typeof MARKET_MAX_ORDERS !== "undefined" ? MARKET_MAX_ORDERS : 300;
    const pruneEmpire = orders.length >= maxOrders - ORDER_PRUNE_HEADROOM;
    for (const o of orders) {
      if (o.id === keep?.id || o.remainingAmount > 0) continue;
      if (o.roomName === roomName || pruneEmpire) market.cancelOrder(o.id);
    }
  }
  return keep;
}

export function runBidding(
  node: WorldNode,
  bid: Inputs["bid"],
  market: typeof Game.market,
  tick: number
): Report<"mineral"> | null {
  const c0 = nowCpu();
  if (!node.terminal) return null;
  const { price, amount: wanted } = bid;
  const resourceType = bid.resource as MarketResourceConstant;
  const bought = market.incomingTransactions
    .filter(t => t.time === tick - 1 && t.order && t.to === node.room && t.resourceType === resourceType)
    .reduce((sum, t) => sum + t.amount, 0);
  if (tick === bid.planned) {
    const order = resolveOrder(market, ORDER_BUY, resourceType, node.room);
    if (!order) market.createOrder({ type: ORDER_BUY, resourceType, price, totalAmount: wanted, roomName: node.room });
    else {
      if (price > order.price || price < order.price * (1 - LOWER_BY)) market.changeOrderPrice(order.id, price);
      if (wanted - order.remainingAmount >= MIN_LOT) market.extendOrder(order.id, wanted - order.remainingAmount);
    }
  }
  return { gave: [amount("mineral", node.id, bought)], cpu: nowCpu() - c0 };
}

export const bidOp: StructureOpType<"bid"> = {
  actor: "structure",
  traits: { domain: "mineral", boundary: true },
  id: i => `bid:${i.resource}`,
  score: i => ({
    gives: [flow("mineral", i.terminalNodeId, i.rate)],
    takes: [flow("credits", i.terminalNodeId, i.rate * i.price)],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: DEAL_CPU / PLAN_INTERVAL
  }),
  run: ({ graph }, i) => {
    const node = graph.nodes[i.terminalNodeId];
    return node ? runBidding(node, i, Game.market, graph.tick) : null;
  }
};
