import { DISMANTLE_ENERGY, DISMANTLE_HITS } from "../../primitives";
import { INTENT_CPU, crewed, markArrived, nodeRange, nowCpu } from "./shared";
import type { OpScore, WorldNode } from "../types";
import { Report, amount, flow } from "../flow";
import type { BodyShape } from "../../sizing";
import type { CreepOpType } from "../contract";
import { moveToward } from "./move";

export const salvageOf = (hits: number): number => Math.floor(hits * DISMANTLE_ENERGY);

export function scoreBreach(body: BodyShape): OpScore {
  const outputEt = body.work * DISMANTLE_HITS;
  return {
    ok: outputEt > 0,
    outputEt,
    cpEt: 0,
    consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: INTENT_CPU },
    value: outputEt,
    note: `${body.work}W breaks ${outputEt} hits a tick`
  };
}

const isBreachTarget = (s: Structure): boolean =>
  s.structureType === STRUCTURE_WALL ||
  (s.structureType === STRUCTURE_RAMPART && !(s as StructureRampart).my && !(s as StructureRampart).isPublic);

export function runBreach(node: WorldNode, at: { x: number; y: number }, creep: Creep): Report<"damage" | "energy"> {
  const c0 = nowCpu();
  let hits = 0;
  let deliveredTtl: number | undefined;
  if (nodeRange(creep, { ...at, room: node.room }) > 1) {
    moveToward(creep, { ...at, room: node.room }, 1);
  } else {
    deliveredTtl = markArrived(creep);
    const wall = creep.room.lookForAt(LOOK_STRUCTURES, at.x, at.y).find(isBreachTarget);
    if (wall && creep.dismantle(wall) === OK) {
      hits = Math.min(wall.hits, creep.getActiveBodyparts(WORK) * DISMANTLE_HITS);
    }
  }
  return {
    gave: [amount("damage", node.id, hits), amount("energy", node.id, salvageOf(hits))],
    cpu: nowCpu() - c0,
    deliveredTtl
  };
}

export const breachOp: CreepOpType<"breach"> = {
  actor: "creep",
  traits: { domain: "defense" },
  station: i => i.nodeId,
  id: i => `breach:${i.nodeId}`,
  score: i => {
    const broken = crewed("damage", i.nodeId, i.crew, () => scoreBreach(i.crew.body));
    const salvage = i.crew.rate * salvageOf(scoreBreach(i.crew.body).outputEt);
    return { ...broken, gives: [broken.gives[0], flow("energy", i.nodeId, salvage)] };
  },
  run: ({ graph }, i, creep) => {
    const node = graph.nodes[i.nodeId];
    return node ? runBreach(node, i.wall, creep) : null;
  }
};
