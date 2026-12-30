import { DEAL_CPU, PLAN_INTERVAL, nowCpu } from "./shared";
import type { Inputs, StructureOpType } from "../contract";
import { Report, amount, flow } from "../flow";
import { MIN_LOT } from "../worth";
import type { WorldNode } from "../types";

export function runSelling(
  node: WorldNode,
  sale: Inputs["sell"],
  market: typeof Game.market
): Report<"credits"> | null {
  const c0 = nowCpu();
  const desk = node.terminal;
  if (!desk) return null;
  let output = 0;
  const order = desk.cooldown ? null : market.getOrderById(sale.orderId);
  if (order && order.price >= sale.price) {
    const resource = sale.resource as ResourceConstant;
    const spare = desk.store[resource] - sale.leave;
    const ships =
      resource === RESOURCE_ENERGY
        ? spare / (1 + sale.shipEach)
        : sale.shipEach > 0
        ? desk.store[RESOURCE_ENERGY] / sale.shipEach
        : Infinity;
    const lot = Math.floor(Math.min(order.amount, spare, ships));
    if (lot >= MIN_LOT && market.deal(order.id, lot, node.room) === OK) output = lot * order.price;
  }
  return { gave: [amount("credits", node.id, output)], cpu: nowCpu() - c0 };
}

export const sellOp: StructureOpType<"sell"> = {
  actor: "structure",
  traits: { domain: "mineral", boundary: true },
  id: i => `sell:${i.resource}->${i.orderId}`,
  score: i => ({
    gives: [flow("credits", i.terminalNodeId, (i.amount * i.price) / PLAN_INTERVAL)],
    takes:
      i.resource === "energy"
        ? [flow("energy", i.terminalNodeId, (i.amount * (1 + i.shipEach)) / PLAN_INTERVAL)]
        : [
            flow("mineral", i.terminalNodeId, i.amount / PLAN_INTERVAL),
            ...(i.shipEach > 0 ? [flow("energy", i.terminalNodeId, (i.amount * i.shipEach) / PLAN_INTERVAL)] : [])
          ],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: DEAL_CPU / PLAN_INTERVAL
  }),
  run: ({ graph }, i) => {
    const node = graph.nodes[i.terminalNodeId];
    return node ? runSelling(node, i, Game.market) : null;
  }
};
