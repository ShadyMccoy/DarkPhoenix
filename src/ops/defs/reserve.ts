import {
  CLAIM_LIFE,
  INTENT_CPU,
  INVADER,
  crewTake,
  invalidScore,
  markArrived,
  nodeRange,
  nowCpu,
  opsBodyCost,
  opsPartCount,
  signIfOther
} from "./shared";
import type { OpScore, OpsBodyShape, WorldNode } from "../types";
import { Report, amount, flow } from "../flow";
import type { CreepOpType } from "../contract";
import { moveToward } from "./move";

export function scoreReserve(body: OpsBodyShape, walkDist: number, numSources: number): OpScore {
  const claims = body.claim ?? 0;
  const arrivalTtl = Math.max(0, CLAIM_LIFE - walkDist);
  if (claims <= 0 || arrivalTtl <= 0 || numSources <= 0) return invalidScore("no CLAIM, no ttl, or no sources");
  const parts = opsPartCount(body);
  const cost = opsBodyCost(body);
  const sustainedTicks = claims * arrivalTtl;
  const energyEt = cost / sustainedTicks;
  const spawnPartsEt = parts / sustainedTicks;
  const upliftEt = numSources * 5;
  const cpuPerTick = (INTENT_CPU + 0.05) / claims;
  return {
    ok: upliftEt > energyEt,
    outputEt: upliftEt,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: upliftEt - energyEt,
    note: `${claims}C -> +${upliftEt} e/t (${numSources} src) for ${energyEt.toFixed(2)} e/t`
  };
}

export function runReserve(controllerNode: WorldNode, creep: Creep): Report<"claim"> {
  const c0 = nowCpu();
  let output = 0;
  const done = (ttl?: number): Report<"claim"> => ({
    gave: [amount("claim", controllerNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl: ttl
  });
  const ctrl = controllerNode.controller;
  if (!ctrl || creep.room.name !== controllerNode.room || nodeRange(creep, controllerNode) > 1) {
    moveToward(creep, controllerNode, 1);
    return done();
  }
  const deliveredTtl = markArrived(creep);
  signIfOther(creep, ctrl);
  if (ctrl.reservation && ctrl.reservation.username === creep.owner?.username && ctrl.reservation.ticksToEnd >= 4996) {
    return done(deliveredTtl);
  }
  const isInvaders = ctrl.reservation?.username === INVADER;
  if ((isInvaders ? creep.attackController(ctrl) : creep.reserveController(ctrl)) === OK) {
    output = creep.getActiveBodyparts(CLAIM);
  }
  return done(deliveredTtl);
}

export const reserveOp: CreepOpType<"reserve"> = {
  actor: "creep",
  traits: { domain: "territory", dutyCycle: true },
  station: i => i.controllerNodeId,
  id: i => `reserve:${i.controllerNodeId}`,
  score: i => ({
    gives: [flow("claim", i.controllerNodeId, (i.crew.body.claim ?? 0) * i.crew.rate)],
    takes: [crewTake(i.crew)],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: scoreReserve(i.crew.body, i.crew.walk, i.sources).consumes.cpuPerTick
  }),
  run: ({ graph }, i, creep) => {
    const ctrl = graph.nodes[i.controllerNodeId];
    return ctrl ? runReserve(ctrl, creep) : null;
  }
};
