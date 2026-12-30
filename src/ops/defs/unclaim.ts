import { amount, flow } from "../flow";
import { INTENT_CPU } from "./shared";
import type { StructureOpType } from "../contract";

export function runUnclaim(ctrl: StructureController | undefined, nodeId = `ctrl:${ctrl?.id ?? ""}`): boolean {
  if (!ctrl?.my || ctrl.unclaim() !== OK) return false;
  const known = Memory.opsWorld?.[nodeId];
  if (known) known.owned = false;
  return true;
}

export const unclaimOp: StructureOpType<"unclaim"> = {
  actor: "structure",
  traits: { domain: "territory", boundary: true },
  id: i => `unclaim:${i.room}`,
  score: i => ({
    gives: [flow("room", i.controllerNodeId, 0)],
    takes: [],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: INTENT_CPU
  }),
  run: (_ctx, i) =>
    runUnclaim(Game.rooms[i.room]?.controller, i.controllerNodeId)
      ? { gave: [amount("room", i.controllerNodeId, 1)], cpu: INTENT_CPU }
      : null
};
