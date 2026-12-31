import { BodyShape, upgraderBody } from "../sizing";
import { CREEP_LIFE, LONG_WALK, UPGRADE_POWER, partCount, walkPace } from "../primitives";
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
  const withdrawEvery = Math.max(1, Math.floor(burnTicks));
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

const MAX_BODY_SLOTS = 15;
const SCRATCH_ARRIVAL_TTL = new Float64Array(MAX_BODY_SLOTS);
const SCRATCH_SUSTAINED = new Float64Array(MAX_BODY_SLOTS);
const SCRATCH_BODY_ENERGY_ET = new Float64Array(MAX_BODY_SLOTS);
const SCRATCH_CPU_PENALTY = new Float64Array(MAX_BODY_SLOTS);
const SCRATCH_WORK_POWER = new Float64Array(MAX_BODY_SLOTS);
const SCRATCH_BODIES: (BodyShape | null)[] = [];

/** The crew that nets most. After a long walk each body has its own life, and where CPU has no price one more must net over 1% more. */
export function planUpgraders(
  flowEt: number,
  budget: number,
  supplyDist: number,
  walk: number,
  maxCount: number,
  linkFed = false
): UpgraderPlan | null {
  const lastBody = upgraderBody(budget, MAX_BODY_SLOTS, walk);
  if (!lastBody) return null;
  const maxWork = lastBody.work;
  const fullBody = maxWork === MAX_BODY_SLOTS;
  const cpuPrice = fullBody ? CPU_PRICE : 0;
  const far = walk >= LONG_WALK;
  const slack = far && !fullBody ? 1.01 : 1;
  const sharedPace = far ? 0 : walkPace(lastBody);
  const limit = Math.max(1, Math.min(maxCount, Math.ceil(flowEt)));
  const canSteady = fullBody && supplyDist <= 0;
  const steadyAlways = canSteady && linkFed;
  const steadyHighBudget = canSteady && budget >= 5000;
  const supplyPad = supplyDist <= 0 ? 0 : 2 * supplyDist + 1;

  let validCount = 0;
  for (let i = 0; i < maxWork; i++) {
    const body = i === maxWork - 1 ? lastBody : upgraderBody(budget, i + 1, walk)!;
    if (body.work <= 0 || body.carry <= 0) continue;
    const arrivalTtl = CREEP_LIFE - walk * (far ? walkPace(body) : sharedPace);
    if (arrivalTtl <= 0) continue;
    const cap = body.carry * 50;
    const workPower = body.work * UPGRADE_POWER;
    const burnTicks = cap / workPower;
    const cycle = burnTicks + supplyPad;
    const sustained = (cap / cycle) * (arrivalTtl / CREEP_LIFE);
    const cost = body.work * 100 + body.carry * 50 + body.move * 50;
    const bodyEnergyEt = cost / arrivalTtl;
    const withdrawEvery = Math.max(1, Math.floor(burnTicks));
    const cpuPerTick = INTENT_CPU + INTENT_CPU / withdrawEvery;
    SCRATCH_BODIES[validCount] = body;
    SCRATCH_ARRIVAL_TTL[validCount] = arrivalTtl;
    SCRATCH_SUSTAINED[validCount] = sustained;
    SCRATCH_BODY_ENERGY_ET[validCount] = bodyEnergyEt;
    SCRATCH_CPU_PENALTY[validCount] = cpuPrice * cpuPerTick;
    SCRATCH_WORK_POWER[validCount] = workPower;
    validCount++;
  }
  if (validCount === 0) return null;

  let bestCount = 0;
  let bestIdx = -1;
  let bestNet = -Infinity;
  for (let count = 1; count <= limit; count++) {
    const perCap = flowEt / count;
    const steady = steadyAlways || (canSteady && count === 1) || (steadyHighBudget && count <= 6);
    let countSlack = count > bestCount ? slack : 1;
    for (let i = 0; i < validCount; i++) {
      const sustained = SCRATCH_SUSTAINED[i];
      const eachCpEt = sustained < perCap ? sustained : perCap;
      const bodyEnergyEt = SCRATCH_BODY_ENERGY_ET[i];
      if (!(eachCpEt > bodyEnergyEt)) continue;
      const workPower = SCRATCH_WORK_POWER[i];
      const cpEt = steady ? (workPower < perCap ? workPower : perCap) : eachCpEt;
      const energyEt = eachCpEt + bodyEnergyEt;
      const net = count * (cpEt - (energyEt - eachCpEt) - SCRATCH_CPU_PENALTY[i]);
      const bar = bestIdx >= 0 ? bestNet * countSlack : -Infinity;
      if (net > bar + 1e-9) {
        bestCount = count;
        bestIdx = i;
        bestNet = net;
        countSlack = 1;
      }
    }
  }
  if (bestIdx < 0) return null;
  const bestBody = SCRATCH_BODIES[bestIdx]!;
  return {
    count: bestCount,
    body: bestBody,
    each: scoreUpgrade(bestBody, supplyDist, SCRATCH_ARRIVAL_TTL[bestIdx], flowEt / bestCount),
    net: bestNet
  };
}
