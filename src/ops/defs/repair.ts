import {
  INTENT_CPU,
  adjacentEnergySource,
  bodyAmort,
  crewed,
  invalidScore,
  markArrived,
  moveToSupply,
  nodeRange,
  nowCpu,
  roadMoveOpts,
  syncDelivery,
  takeEnergyAt
} from "./shared";
import type { OpScore, WorldNode } from "../types";
import { Report, amount } from "../flow";
import type { BodyShape } from "../../sizing";
import { CREEP_LIFE } from "../../primitives";
import type { CreepOpType } from "../contract";
import { moveToward } from "./move";
import { nextRepair } from "../upkeep";

export function scoreRepair(body: BodyShape, supplyDist: number, arrivalTtl: number, maxEnergyEt: number): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0 || body.carry <= 0) return invalidScore("no ttl or WORK/CARRY");
  const cap = body.carry * 50;
  const burnTicks = cap / Math.max(1, body.work);
  const loadedTicksPerTile = body.move > 0 ? Math.max(1, Math.ceil((body.work + body.carry) / body.move)) : 99;
  const emptyTicksPerTile = body.move > 0 ? Math.max(1, Math.ceil(body.work / body.move)) : 99;
  const cycle = burnTicks + Math.max(supplyDist, 0) * (loadedTicksPerTile + emptyTicksPerTile) + 1;
  const sustained = (cap / cycle) * (arrivalTtl / CREEP_LIFE);
  const rate = Math.min(sustained, maxEnergyEt);
  const { energyEt: bodyEnergyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  return {
    ok: rate > 0,
    outputEt: rate,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt: rate + bodyEnergyEt, spawnPartsEt, cpuPerTick: INTENT_CPU + 0.05 },
    value: rate - bodyEnergyEt,
    note: `repair ${body.work}W${body.carry}C @ d=${supplyDist} => ${rate.toFixed(1)} e/t`
  };
}

const LARDER_TICKS = 10;

export function runRepair(
  supplyNode: WorldNode,
  target: StructureRoad | StructureContainer,
  creep: Creep
): Report<"upkeep"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"upkeep"> => ({
    gave: [amount("upkeep", supplyNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });

  const carried = creep.store[RESOURCE_ENERGY];
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const workParts = creep.getActiveBodyparts(WORK);
  const targetPos = { x: target.pos.x, y: target.pos.y, room: target.pos.roomName };
  const atTarget = nodeRange(creep, targetPos) <= 3;
  const repairNeedEnergy = Math.ceil(Math.max(0, target.hitsMax - target.hits) / REPAIR_POWER);
  const tryRepair = (avail: number): number => {
    if (!atTarget || avail <= 0 || repairNeedEnergy <= 0) return avail;
    deliveredTtl = markArrived(creep);
    if (creep.repair(target) === OK) {
      output = Math.min(avail, workParts, repairNeedEnergy);
      return Math.max(0, avail - output);
    }
    return avail;
  };
  const larder =
    target.structureType === STRUCTURE_CONTAINER &&
    target.store[RESOURCE_ENERGY] >= Math.min(cap - carried, workParts * LARDER_TICKS) &&
    creep.room.name === targetPos.room &&
    nodeRange(creep, targetPos) <= nodeRange(creep, supplyNode)
      ? target
      : undefined;
  const stepToSupply = (): void => {
    if (larder) moveToward(creep, targetPos, 1, roadMoveOpts(creep, 5, 0));
    else moveToSupply(creep, supplyNode, 50, cap);
  };

  syncDelivery(creep);

  if (larder && carried <= workParts * 2) {
    const drawn =
      moveToward(creep, targetPos, 1, roadMoveOpts(creep, 5, carried)) &&
      creep.withdraw(larder, RESOURCE_ENERGY) === OK;
    if (drawn) creep.memory.d = true;
    tryRepair(drawn ? Math.min(cap, carried + larder.store[RESOURCE_ENERGY]) : carried);
    return done();
  }

  if (!creep.memory.d) {
    if (creep.room.name !== supplyNode.room) {
      moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
      return done();
    }
    const { found, took } = takeEnergyAt(creep, supplyNode, 50, roadMoveOpts(creep, 5, carried));
    if (!found) {
      if (carried > 0) creep.memory.d = true;
      else moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
    } else if (took > 0) {
      const expected = Math.min(cap, carried + took);
      if (atTarget) {
        if (tryRepair(expected) === 0 && output > 0) stepToSupply();
      } else if (expected >= cap) {
        moveToward(creep, targetPos, 3, roadMoveOpts(creep, 8, expected));
      }
    }
    return done();
  }

  if (!moveToward(creep, targetPos, 3, roadMoveOpts(creep, 8, carried))) {
    return done();
  }
  let energy = carried;
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  if (free > 0 && carried <= workParts * 2 && repairNeedEnergy > carried) {
    const adj = adjacentEnergySource(creep, supplyNode, 1, free);
    if (adj) {
      const rc = "amount" in adj.target ? creep.pickup(adj.target) : creep.withdraw(adj.target, RESOURCE_ENERGY);
      if (rc === OK) {
        supplyNode.bufferedEnergy = Math.max(0, supplyNode.bufferedEnergy - adj.draw);
        energy = Math.min(cap, carried + adj.draw);
      }
    }
  }
  if (tryRepair(energy) === 0 && output > 0) stepToSupply();
  return done();
}

export const repairOp: CreepOpType<"repair"> = {
  actor: "creep",
  traits: { domain: "build", boundary: true },
  station: i => i.supply.at,
  id: (_, room) => `repair:${room}`,
  score: i =>
    crewed(
      "upkeep",
      i.supply.at,
      i.crew,
      ttl => scoreRepair(i.crew.body, i.dist, ttl, i.supply.rate),
      Infinity,
      i.supply
    ),
  run: ({ graph }, i, creep) => {
    const from = graph.nodes[i.supply.at];
    const worn = nextRepair(creep, graph.damagedRoads);
    return from && worn ? runRepair(from, worn, creep) : null;
  }
};
