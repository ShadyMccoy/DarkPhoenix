import { CREEP_LIFE, HARVEST_POWER, UPGRADE_POWER, workmanCycleRate } from "../../primitives";
import {
  INTENT_CPU,
  bodyAmort,
  claimHarvest,
  crewed,
  invalidScore,
  markArrived,
  moveOrPickup,
  near,
  nearest,
  nowCpu,
  opsBodyCost,
  roadMoveOpts,
  syncDelivery
} from "./shared";
import type { OpScore, WorldNode } from "../types";
import { Report, amount, flow } from "../flow";
import type { BodyShape } from "../../sizing";
import type { CreepOpType } from "../contract";
import { cachedMoveTo, moveToward } from "./move";

function moveToObj(creep: Creep, target: { pos: RoomPosition }, opts: MoveToOpts): ScreepsReturnCode {
  // eslint-disable-next-line no-underscore-dangle
  if (creep.memory?._move) return cachedMoveTo(creep, target.pos, opts);
  return creep.moveTo(target, opts);
}

export function scoreWork(body: BodyShape, distToBank: number, arrivalTtl: number): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0 || body.carry <= 0) return invalidScore("no ttl or WORK/CARRY");
  const rate = workmanCycleRate(body, Math.max(distToBank, 1)) * (arrivalTtl / CREEP_LIFE);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  return {
    ok: rate > energyEt,
    outputEt: rate,
    arrivalTtl,
    cpEt: Math.max(0, rate - energyEt),
    consumes: { energyEt, spawnPartsEt, cpuPerTick: INTENT_CPU + 0.05 },
    value: rate - energyEt,
    note: `workman ${body.work}W${body.carry}C @ d=${distToBank} => ${rate.toFixed(2)} e/t`
  };
}

export function runWork(
  sourceNode: WorldNode,
  spawnNode: WorldNode,
  controllerNode: WorldNode,
  creep: Creep
): Report<"energy" | "control"> {
  const c0 = nowCpu();
  let output = 0;
  let cp = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy" | "control"> => ({
    gave: [amount("energy", sourceNode.id, output), amount("control", controllerNode.id, cp)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });

  const carried = creep.store[RESOURCE_ENERGY];
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const workParts = creep.getActiveBodyparts(WORK);
  const refills = spawnNode.refills;
  const hasRefills = Boolean(refills && refills.length > 0);
  const ctrl = controllerNode.controller;

  const tryUpgrade = (energy: number): number => {
    if (!ctrl || energy <= 0 || !near(creep, ctrl, 3)) return energy;
    if (creep.upgradeController(ctrl) === OK) {
      cp = Math.min(workParts * UPGRADE_POWER, energy, ctrl.level === 8 ? 15 : Infinity);
      return Math.max(0, energy - cp);
    }
    return energy;
  };
  const stepToDelivery = (expectedEnergy: number): void => {
    if (hasRefills) {
      if (creep.room.name !== spawnNode.room) {
        moveToward(creep, spawnNode, 1, roadMoveOpts(creep, 10, expectedEnergy));
      } else {
        const best = nearest(creep, refills!)!.item;
        if (!near(creep, best)) moveToObj(creep, best, roadMoveOpts(creep, 10, expectedEnergy));
      }
      return;
    }
    if (ctrl && !near(creep, ctrl, 3)) {
      moveToward(creep, controllerNode, 3, roadMoveOpts(creep, 10, expectedEnergy));
    }
  };
  const stepToHarvest = (expectedEnergy: number): void => {
    const need = Math.max(1, cap - expectedEnergy);
    const bigPile = sourceNode.piles?.find(p => p.amount >= need);
    if (bigPile && creep.room.name === sourceNode.room) {
      if (!near(creep, bigPile)) moveToObj(creep, bigPile, roadMoveOpts(creep, 10, expectedEnergy));
      return;
    }
    if (sourceNode.source && !near(creep, sourceNode.source)) {
      moveToward(creep, sourceNode, 1, roadMoveOpts(creep, 10, expectedEnergy));
    }
  };

  syncDelivery(creep);

  if (!creep.memory.d) {
    const piles = sourceNode.piles;
    if (piles && piles.length > 0) {
      const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
      const bigPile = piles.find(p => p.amount >= free);
      if (bigPile) {
        const took = moveOrPickup(creep, bigPile, roadMoveOpts(creep, 10, carried));
        if (took > 0) {
          const expected = Math.min(cap, carried + took);
          if (expected >= cap) {
            if (!hasRefills && ctrl && near(creep, ctrl, 3)) tryUpgrade(expected);
            else stepToDelivery(expected);
          } else if (sourceNode.source && near(creep, sourceNode.source)) {
            deliveredTtl = markArrived(creep);
            if (creep.harvest(sourceNode.source) === OK) {
              output = claimHarvest(sourceNode.source, workParts * HARVEST_POWER);
              const afterHarvest = Math.min(cap, expected + output);
              if (afterHarvest >= cap) stepToDelivery(afterHarvest);
            }
          } else {
            stepToHarvest(expected);
          }
        }
        return done();
      }
    }
    const src = sourceNode.source;
    if (src) {
      if (!near(creep, src)) {
        moveToward(creep, sourceNode, 1, roadMoveOpts(creep, 10, carried));
      } else {
        deliveredTtl = markArrived(creep);
        if (creep.harvest(src) === OK) {
          output = claimHarvest(src, workParts * HARVEST_POWER);
          const expected = Math.min(cap, carried + output);
          if (expected >= cap) {
            if (!hasRefills && ctrl && near(creep, ctrl, 3)) tryUpgrade(expected);
            else stepToDelivery(expected);
          }
        }
      }
    }
    return done();
  }

  if (hasRefills) {
    const { item: best, dist: bestD } = nearest(creep, refills!)!;
    if (creep.room.name !== spawnNode.room) {
      moveToward(creep, spawnNode, 1, roadMoveOpts(creep, 10, carried));
    } else if (bestD > 1) {
      moveToObj(creep, best, roadMoveOpts(creep, 10, carried));
    } else if (creep.transfer(best, RESOURCE_ENERGY) === OK) {
      const transferred = Math.min(carried, best.store.getFreeCapacity(RESOURCE_ENERGY));
      const left = Math.max(0, carried - transferred);
      if (left === 0) {
        stepToHarvest(0);
      } else {
        const rest = refills!.filter(r => r !== best);
        if (rest.length > 0) {
          if (!rest.some(r => near(creep, r))) {
            moveToObj(creep, nearest(creep, rest)!.item, roadMoveOpts(creep, 10, left));
          }
        } else if (ctrl) {
          if (near(creep, ctrl, 3)) {
            if (tryUpgrade(left) === 0) stepToHarvest(0);
          } else {
            moveToward(creep, controllerNode, 3, roadMoveOpts(creep, 10, left));
          }
        }
      }
    }
    return done();
  }

  if (ctrl) {
    if (!near(creep, ctrl, 3)) {
      moveToward(creep, controllerNode, 3, roadMoveOpts(creep, 10, carried));
    } else if (tryUpgrade(carried) === 0 && cp > 0) {
      stepToHarvest(0);
    }
  }
  return done();
}

export const workOp: CreepOpType<"work"> = {
  actor: "creep",
  traits: { domain: "energy", boundary: true },
  station: i => i.sourceNodeId,
  id: i => `work:${i.sourceNodeId}`,
  score: i => {
    const mined = crewed("energy", i.sourceNodeId, i.crew, ttl => scoreWork(i.crew.body, i.dist, ttl));
    const bodies = i.crew.arrivalTtl > 0 ? (i.crew.rate * opsBodyCost(i.crew.body)) / i.crew.arrivalTtl : 0;
    const surplus = Math.max(0, mined.gives[0].rate - bodies);
    return { ...mined, gives: [mined.gives[0], flow("control", i.controllerNodeId, surplus)] };
  },
  run: ({ graph }, i, creep) => {
    const source = graph.nodes[i.sourceNodeId];
    const spawn = graph.nodes[i.spawnNodeId];
    const ctrl = graph.nodes[i.controllerNodeId];
    if (!source || !spawn || !ctrl) return null;
    return runWork(source, i.feedSpawn ? spawn : { ...spawn, refills: undefined }, ctrl, creep);
  }
};
