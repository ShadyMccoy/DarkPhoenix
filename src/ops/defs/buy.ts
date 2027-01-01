import { DEAL_CPU, PLAN_INTERVAL, nowCpu } from "./shared";
import type { Inputs, StructureOpType } from "../contract";
import { Report, amount, flow } from "../flow";
import { MIN_LOT } from "../worth";
import type { WorldNode } from "../types";

export function runBuying(node: WorldNode, buy: Inputs["buy"], market: typeof Game.market): Report<"mineral"> | null {
  const c0 = nowCpu();
  const desk = node.terminal;
  if (!desk) return null;
  let bought = 0;
  const order = desk.cooldown ? null : market.getOrderById(buy.orderId);
  if (order && (!order.type || order.type === ORDER_SELL) && order.price > 0 && order.price <= buy.price) {
    const resource = buy.resource as ResourceConstant;
    const spareEnergy = Math.max(0, desk.store[RESOURCE_ENERGY] - (buy.leaveEnergy ?? 0));
    const ships = buy.shipEach > 0 ? spareEnergy / buy.shipEach : Infinity;
    const afford = market.credits / order.price;
    const freeCap = typeof desk.store.getFreeCapacity === "function" ? desk.store.getFreeCapacity(resource) : Infinity;
    let lot = Math.floor(Math.min(order.amount, buy.amount, ships, afford, freeCap));
    if (buy.shipEach > 0) {
      while (lot > 0 && Math.ceil(lot * buy.shipEach) > spareEnergy) lot--;
    }
    if (lot >= MIN_LOT && market.deal(order.id, lot, node.room) === OK) bought = lot;
  }
  return { gave: [amount("mineral", node.id, bought)], cpu: nowCpu() - c0 };
}

export const buyOp: StructureOpType<"buy"> = {
  actor: "structure",
  traits: { domain: "mineral", boundary: true },
  id: i => `buy:${i.resource}->${i.orderId}`,
  score: i => ({
    gives: [flow("mineral", i.terminalNodeId, i.amount / PLAN_INTERVAL)],
    takes: [
      flow("credits", i.terminalNodeId, (i.amount * i.price) / PLAN_INTERVAL),
      ...(i.shipEach > 0 ? [flow("energy", i.terminalNodeId, (i.amount * i.shipEach) / PLAN_INTERVAL)] : [])
    ],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: DEAL_CPU / PLAN_INTERVAL
  }),
  run: ({ graph }, i) => {
    const node = graph.nodes[i.terminalNodeId];
    return node ? runBuying(node, i, Game.market) : null;
  }
};
