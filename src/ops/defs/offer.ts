import { BOOST_FUEL, MARKET_CUT } from "../trade";
import { DEAL_CPU, PLAN_INTERVAL, nowCpu } from "./shared";
import type { Inputs, StructureOpType } from "../contract";
import { Report, amount, flow } from "../flow";
import { MIN_LOT } from "../worth";
import type { WorldNode } from "../types";
import { resolveOrder } from "./bid";

/** Reprice an existing sell offer only when the target shifts past this share either way. */
export const OFFER_DEADBAND = 0.05;

export function runOffering(
  node: WorldNode,
  offer: Inputs["offer"],
  market: typeof Game.market,
  tick: number
): Report<"credits"> | null {
  const c0 = nowCpu();
  if (!node.terminal) return null;
  const { price, amount: wanted } = offer;
  const resourceType = offer.resource as MarketResourceConstant;
  const earned = market.outgoingTransactions
    .filter(t => t.time === tick - 1 && t.order && t.from === node.room && t.resourceType === resourceType)
    .reduce((sum, t) => sum + t.amount * t.order!.price * (1 - MARKET_CUT), 0);
  if (resourceType === RESOURCE_ENERGY && (node.terminal.store[RESOURCE_ENERGY] ?? 0) <= BOOST_FUEL) {
    const order = resolveOrder(market, ORDER_SELL, resourceType, node.room);
    if (order && typeof market.cancelOrder === "function") market.cancelOrder(order.id);
    return { gave: [amount("credits", node.id, earned)], cpu: nowCpu() - c0 };
  }
  if (tick === offer.planned && price > 0 && wanted >= MIN_LOT) {
    const order = resolveOrder(market, ORDER_SELL, resourceType, node.room);
    if (!order) {
      const fee = Math.ceil(price * wanted * MARKET_CUT);
      if (market.credits >= fee) {
        market.createOrder({ type: ORDER_SELL, resourceType, price, totalAmount: wanted, roomName: node.room });
      }
    } else if (order.remainingAmount <= 0 && market.credits < Math.ceil(price * wanted * MARKET_CUT)) {
      if (typeof market.cancelOrder === "function") market.cancelOrder(order.id);
    } else {
      const lower = price < order.price * (1 - OFFER_DEADBAND);
      const raise = price > order.price * (1 + OFFER_DEADBAND);
      if (lower) {
        market.changeOrderPrice(order.id, price);
      } else if (raise) {
        const fee = Math.ceil((price - order.price) * order.remainingAmount * MARKET_CUT);
        if (market.credits >= fee) market.changeOrderPrice(order.id, price);
      }
      const add = wanted - order.remainingAmount;
      if (add >= MIN_LOT) {
        const fee = Math.ceil(price * add * MARKET_CUT);
        if (market.credits >= fee) market.extendOrder(order.id, add);
      }
    }
  }
  return { gave: [amount("credits", node.id, earned)], cpu: nowCpu() - c0 };
}

export const offerOp: StructureOpType<"offer"> = {
  actor: "structure",
  traits: { domain: "mineral", boundary: true },
  id: i => `offer:${i.resource}`,
  score: i => ({
    gives: [flow("credits", i.terminalNodeId, i.rate * i.price * (1 - MARKET_CUT))],
    takes:
      i.resource === "energy"
        ? [flow("energy", i.terminalNodeId, i.rate)]
        : [flow("mineral", i.terminalNodeId, i.rate)],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: DEAL_CPU / PLAN_INTERVAL
  }),
  run: ({ graph }, i) => {
    const node = graph.nodes[i.terminalNodeId];
    return node ? runOffering(node, i, Game.market, graph.tick) : null;
  }
};
