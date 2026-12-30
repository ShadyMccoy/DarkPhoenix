import { DEAL_CPU, PLAN_INTERVAL, nowCpu } from "./shared";
import type { Inputs, StructureOpType } from "../contract";
import { Report, amount, flow } from "../flow";
import { MIN_LOT } from "../worth";
import type { WorldNode } from "../types";

const LOWER_BY = 0.05;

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
    const order = Object.values(market.orders).find(
      o => o.type === ORDER_BUY && o.resourceType === resourceType && o.roomName === node.room
    );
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
