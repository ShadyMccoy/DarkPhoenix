import { INTENT_CPU, crewTake, nodeRange, nowCpu } from "./shared";
import { Report, amount } from "../flow";
import { crossId, gateTo } from "../shards";
import type { CreepOpType } from "../contract";
import { moveToward } from "./move";

export function runCrossing(to: string, creep: Creep): Report<"crew"> | null {
  const c0 = nowCpu();
  const gate = gateTo(to);
  if (!gate) return null;
  const through = !creep.memory.arrived && nodeRange(creep, gate) <= 1;
  if (through) creep.memory.arrived = true;
  moveToward(creep, gate, 0);
  return { gave: [amount("crew", to, through ? 1 : 0)], cpu: nowCpu() - c0 };
}

export const crossOp: CreepOpType<"cross"> = {
  actor: "creep",
  traits: { domain: "logistics", boundary: true },
  station: i => i.to,
  id: i => crossId(i.trade, i.to),
  score: i => ({ gives: [i.crew], takes: [crewTake(i.crew)], energyEt: 0, spawnPartsEt: 0, cpuPerBody: INTENT_CPU }),
  run: (_ctx, i, creep) => runCrossing(i.to, creep)
};
