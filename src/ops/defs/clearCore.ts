import { Report, amount, flow } from "../flow";
import { crewTake, nowCpu, range } from "./shared";
import { ATTACK_HIT } from "../../primitives";
import type { CreepOpType } from "../contract";
import { moveToward } from "./move";

export function runCoreBuster(room: string, at: { x: number; y: number }, creep: Creep): Report<"damage"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  if (creep.room.name !== room) {
    moveToward(creep, { x: at.x, y: at.y, room }, 1);
  } else {
    if (!creep.memory.arrived) {
      creep.memory.arrived = true;
      deliveredTtl = creep.ticksToLive ?? 0;
    }
    const core = creep.room
      .find(FIND_HOSTILE_STRUCTURES)
      .find(s => s.structureType === STRUCTURE_INVADER_CORE && ((s as StructureInvaderCore).level ?? 0) === 0);
    if (core) {
      if (range(creep.pos.x, creep.pos.y, core.pos.x, core.pos.y) <= 1) {
        if (creep.attack(core) === OK) output = ATTACK_HIT * creep.getActiveBodyparts(ATTACK);
      } else {
        moveToward(creep, { x: core.pos.x, y: core.pos.y, room }, 1, { reusePath: 4, maxRooms: 1 });
      }
    } else {
      moveToward(creep, { x: at.x, y: at.y, room }, 2, { reusePath: 4, maxRooms: 1 });
    }
  }
  return { gave: [amount("damage", room, output)], cpu: nowCpu() - c0, deliveredTtl };
}

export const clearCoreOp: CreepOpType<"clearCore"> = {
  actor: "creep",
  traits: { domain: "defense" },
  station: i => i.room,
  id: i => `clearCore:${i.room}`,
  score: i => ({
    gives: [flow("damage", i.room, 30 * (i.crew.body.attack ?? 0) * i.crew.rate)],
    takes: [crewTake(i.crew)],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: 0.3
  }),
  run: (_ctx, i, creep) => runCoreBuster(i.room, { x: i.x, y: i.y }, creep)
};
