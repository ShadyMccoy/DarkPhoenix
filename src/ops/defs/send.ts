import { INTENT_CPU, nowCpu } from "./shared";
import type { Inputs, StructureOpType } from "../contract";
import { Report, amount, flow } from "../flow";
import type { WorldNode } from "../types";

export function runSending(node: WorldNode, req: Inputs["send"]): Report<"energy"> | null {
  const c0 = nowCpu();
  const desk = node.terminal;
  if (!desk) return null;
  let output = 0;
  const have = desk.store[RESOURCE_ENERGY] ?? 0;
  if (!desk.cooldown && req.amount > 0 && have >= req.amount + req.cost) {
    if (desk.send(RESOURCE_ENERGY, req.amount, req.toRoom) === OK) output = req.amount;
  }
  return { gave: [amount("energy", req.toRoom, output)], cpu: nowCpu() - c0 };
}

export const sendOp: StructureOpType<"send"> = {
  actor: "structure",
  traits: { domain: "logistics", boundary: true },
  id: i => `send:${i.toRoom}`,
  score: i => ({
    gives: [flow("energy", i.toRoom, i.amount / TERMINAL_COOLDOWN)],
    takes: [flow("energy", i.terminalNodeId, (i.amount + i.cost) / TERMINAL_COOLDOWN)],
    energyEt: i.cost / TERMINAL_COOLDOWN,
    spawnPartsEt: 0,
    cpuPerBody: INTENT_CPU / TERMINAL_COOLDOWN
  }),
  run: ({ graph }, i) => {
    const node = graph.nodes[i.terminalNodeId];
    return node ? runSending(node, i) : null;
  }
};
