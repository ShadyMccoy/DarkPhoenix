import { INTENT_CPU, nowCpu } from "./shared";
import type { Inputs, StructureOpType } from "../contract";
import { Report, amount, flow } from "../flow";
import type { WorldNode } from "../types";
import { recipeOf } from "../labs";

type SendGood = "energy" | "mineral" | "compound";

function resourceOf(req: Inputs["send"]): ResourceConstant {
  return req.resource ?? RESOURCE_ENERGY;
}

function sendGoodOf(resource: ResourceConstant): SendGood {
  if (resource === RESOURCE_ENERGY) return "energy";
  return typeof REACTIONS !== "undefined" && recipeOf(resource) !== null ? "compound" : "mineral";
}

export function runSending(node: WorldNode, req: Inputs["send"]): Report<SendGood> | null {
  const c0 = nowCpu();
  const desk = node.terminal;
  if (!desk) return null;
  const resource = resourceOf(req);
  const good = sendGoodOf(resource);
  let output = 0;
  const haveEnergy = desk.store[RESOURCE_ENERGY] ?? 0;
  const canSend =
    resource === RESOURCE_ENERGY
      ? haveEnergy >= req.amount + req.cost
      : (desk.store[resource] ?? 0) >= req.amount && haveEnergy >= req.cost;
  if (!desk.cooldown && node.sentAt !== Game.time && req.amount > 0 && canSend) {
    if (desk.send(resource, req.amount, req.toRoom) === OK) {
      output = req.amount;
      node.sentAt = Game.time;
    }
  }
  return { gave: [amount(good, req.toRoom, output)], cpu: nowCpu() - c0 };
}

export const sendOp: StructureOpType<"send"> = {
  actor: "structure",
  traits: { domain: "logistics", boundary: true },
  id: i => {
    const resource = resourceOf(i);
    return resource === RESOURCE_ENERGY ? `send:${i.toRoom}` : `send:${i.toRoom}:${resource}`;
  },
  score: i => {
    const resource = resourceOf(i);
    const good = sendGoodOf(resource);
    const rate = i.amount / TERMINAL_COOLDOWN;
    const energyEt = i.cost / TERMINAL_COOLDOWN;
    const takes =
      resource === RESOURCE_ENERGY
        ? [flow("energy", i.terminalNodeId, (i.amount + i.cost) / TERMINAL_COOLDOWN)]
        : [flow(good, i.terminalNodeId, rate), ...(i.cost > 0 ? [flow("energy", i.terminalNodeId, energyEt)] : [])];
    return {
      gives: [flow(good, i.toRoom, rate)],
      takes,
      energyEt,
      spawnPartsEt: 0,
      cpuPerBody: INTENT_CPU / TERMINAL_COOLDOWN
    };
  },
  run: ({ graph }, i) => {
    const node = graph.nodes[i.terminalNodeId];
    return node ? runSending(node, i) : null;
  }
};
