import { CREEP_LIFE, UPGRADE_POWER, partCount } from "../primitives";
import { BodyShape, upgraderBody } from "../sizing";
import type { OpScore } from "./types";

const INTENT_CPU = 0.2;
export const CPU_PRICE = 3;

export function scoreUpgrade(body: BodyShape, supplyDist: number, arrivalTtl: number, maxEnergyEt: number): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0 || body.carry <= 0) {
    return {
      ok: false,
      outputEt: 0,
      cpEt: 0,
      consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: 0 },
      value: 0,
      note: "no ttl or WORK/CARRY"
    };
  }
  // Cycle: when parked at controller (supplyDist === 0), Screeps executes
  // withdraw/pickup BEFORE upgradeController on the same tick -> 100% WORK
  // utilization (zero pause tick!). When walking, pay 2*dist + 1 fill tick.
  const cap = body.carry * 50;
  const burnTicks = cap / (body.work * UPGRADE_POWER);
  const cycle = supplyDist <= 0 ? burnTicks : burnTicks + 2 * supplyDist + 1;
  const sustained = (cap / cycle) * (arrivalTtl / CREEP_LIFE);
  const cpEt = Math.min(sustained, maxEnergyEt);
  const parts = partCount(body);
  const cost = body.work * 100 + body.carry * 50 + body.move * 50;
  const bodyEnergyEt = cost / arrivalTtl;
  const spawnPartsEt = parts / arrivalTtl;
  const withdrawEvery = Math.max(1, Math.floor(cap / (body.work * UPGRADE_POWER)));
  const cpuPerTick = INTENT_CPU + INTENT_CPU / withdrawEvery;
  return {
    ok: cpEt > bodyEnergyEt,
    outputEt: cpEt,
    arrivalTtl,
    cpEt,
    consumes: { energyEt: cpEt + bodyEnergyEt, spawnPartsEt, cpuPerTick },
    value: cpEt - bodyEnergyEt,
    note: `${body.work}W${body.carry}C @ d=${supplyDist} => ${cpEt.toFixed(2)} cp/t`
  };
}

export interface UpgraderPlan {
  count: number;
  body: BodyShape;
  each: OpScore;
  /** Points less bodies and CPU, as ranked here. Compare crews by this: it grows evenly with the flow. */
  net: number;
}

export function planUpgraders(
  flowEt: number,
  budget: number,
  supplyDist: number,
  arrivalTtl: number,
  maxCount: number,
  walk?: number,
  linkFed = false
): UpgraderPlan | null {
  let best: UpgraderPlan | null = null;
  const fullBody = upgraderBody(budget, 15, walk)?.work === 15;
  const cpuPrice = fullBody ? CPU_PRICE : 0;
  const limit = Math.max(1, Math.min(maxCount, Math.ceil(flowEt)));
  for (let count = 1; count <= limit; count++) {
    for (let work = 1; work <= 15; work++) {
      const body = upgraderBody(budget, work, walk);
      if (!body || body.work !== work) break;
      const each = scoreUpgrade(body, supplyDist, arrivalTtl, flowEt / count);
      if (!each.ok) continue;
      const steady = fullBody && supplyDist <= 0 && (count === 1 || budget >= 5000 || linkFed);
      const cpEt = steady ? Math.min(body.work * UPGRADE_POWER, flowEt / count) : each.cpEt;
      const net = count * (cpEt - (each.consumes.energyEt - each.cpEt) - cpuPrice * each.consumes.cpuPerTick);
      if (net > (best?.net ?? -Infinity) + 1e-9) {
        best = { count, body, each, net };
      }
    }
  }
  return best;
}
