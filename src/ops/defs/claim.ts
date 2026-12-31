import { INTENT_CPU, INVADER, crewed, nodeRange, nowCpu, scoreSpawn, signIfOther } from "./shared";
import type { OpScore, OpsBodyShape, WorldNode } from "../types";
import { Report, amount } from "../flow";
import type { CreepOpType } from "../contract";
import { moveToward } from "./move";

export function scoreClaim(body: OpsBodyShape, walkDist: number): OpScore {
  const born = scoreSpawn(body, walkDist);
  const ok = (body.claim ?? 0) > 0 && born.ok;
  return {
    ...born,
    ok,
    outputEt: ok ? 1 / Math.max(1, born.deliveryTicks ?? 1) : 0,
    consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: INTENT_CPU },
    note: `claim after ${born.deliveryTicks ?? 0}t`
  };
}

export function runClaim(controllerNode: WorldNode, creep: Creep): Report<"room"> {
  const c0 = nowCpu();
  const done = (rooms = 0, deliveredTtl?: number): Report<"room"> => ({
    gave: [amount("room", controllerNode.id, rooms)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  const ctrl = controllerNode.controller;
  if (!ctrl || creep.room.name !== controllerNode.room || nodeRange(creep, controllerNode) > 1) {
    moveToward(creep, controllerNode, 1);
    return done();
  }
  const first = !creep.memory.arrived;
  creep.memory.arrived = true;
  signIfOther(creep, ctrl);
  if (ctrl.reservation?.username === INVADER) {
    creep.attackController(ctrl);
    return done(0, first ? creep.ticksToLive ?? 0 : undefined);
  }
  return done(creep.claimController(ctrl) === OK ? 1 : 0, first ? creep.ticksToLive ?? 0 : undefined);
}

export const claimOp: CreepOpType<"claim"> = {
  actor: "creep",
  traits: { domain: "territory", boundary: true },
  station: i => i.controllerNodeId,
  id: i => `claim:${i.controllerNodeId}`,
  score: i => crewed("room", i.controllerNodeId, i.crew, () => scoreClaim(i.crew.body, i.crew.walk)),
  run: ({ graph }, i, creep) => {
    const ctrl = graph.nodes[i.controllerNodeId];
    return ctrl ? runClaim(ctrl, creep) : null;
  }
};
