import { BodyShape, boostMult } from "../../sizing";
import type { BoostInput, CreepOpType } from "../contract";
import { BoostSpec, boostMinerals, stepBoost } from "./react";
import { HARVEST_POWER, SOURCE_RATE, SOURCE_REGEN_TICKS } from "../../primitives";
import {
  INTENT_CPU,
  biggestPile,
  bodyAmort,
  boostOf,
  claimHarvest,
  crewed,
  invalidScore,
  isObstacle,
  markArrived,
  near,
  nowCpu,
  range
} from "./shared";
import type { OpScore, Refill, WorldNode } from "../types";
import { Report, amount } from "../flow";
import { moveToward } from "./move";

function harvestBoostMult(boost?: BoostInput): number {
  let mult = 1;
  for (const m of boostMinerals(boost)) mult = Math.max(mult, boostMult("harvest", m));
  return mult;
}

function workHarvest(creep: Creep, workParts: number): number {
  if (workParts <= 0 || !creep.body?.length) return workParts * HARVEST_POWER;
  let total = 0;
  let boosted = false;
  for (const p of creep.body) {
    if (p.type !== WORK || p.hits <= 0) continue;
    const mult = boostOf(p).harvest;
    if (mult && mult > 1) {
      total += HARVEST_POWER * mult;
      boosted = true;
    } else {
      total += HARVEST_POWER;
    }
  }
  return boosted ? total : workParts * HARVEST_POWER;
}

// =========================================================================
// 2. sourceMining — static miner at sourceNode -> energyAt(sourceNode)
// =========================================================================
export function scoreMine(body: BodyShape, arrivalTtl: number, maxRate = SOURCE_RATE, boost?: BoostInput): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0) return invalidScore("no arrival ttl or WORK");
  const gross = Math.min(body.work * HARVEST_POWER * harvestBoostMult(boost), maxRate);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  // Static miner spends ~1 harvest intent/tick (0.2 CPU) + tiny overhead
  const cpuPerTick = INTENT_CPU + 0.05;
  return {
    ok: gross > energyEt,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: gross - energyEt,
    note: `${body.work}W yields ${gross.toFixed(1)} e/t (body ${energyEt.toFixed(2)} e/t @ ttl ${arrivalTtl})`
  };
}

/** One miner emptying several sources each refill: it saves the intents of the miners it stands in for. */
export function scoreMineRound(body: BodyShape, arrivalTtl: number, energy: number, lap: number): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0) return invalidScore("no arrival ttl or WORK");
  const busy = energy / (body.work * HARVEST_POWER) + lap;
  const gross = energy / Math.max(SOURCE_REGEN_TICKS, busy);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  return {
    ok: gross > energyEt,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick: INTENT_CPU * Math.min(1, busy / SOURCE_REGEN_TICKS) + 0.05 },
    value: gross - energyEt,
    note: `${body.work}W empties ${energy} on a ${lap}-tick lap (${gross.toFixed(1)} e/t)`
  };
}

/** Who beside a full miner can take its load, so it never lies on the ground: a spawn or extension with room,
 * a hauler loading here, else the one crew mate that drops for all (a pile loses 1 e/t however small it is). */
function besideMiner(creep: Creep, crew: Creep[], refills: Refill[]) {
  const refill = refills.find(r => near(creep, r) && r.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
  if (refill) return refill;
  const loading = /^(haul|roadHaul):(src|spawn):/;
  const close = crew.filter(c => c !== creep && near(creep, c) && c.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
  const hauler = close.find(c => loading.test(c.memory.job ?? "") && !c.memory.d && !c.memory.retired);
  if (hauler) return hauler;
  return close.find(
    c => c.memory.job === creep.memory.job && c.memory.arrived && c.getActiveBodyparts(CARRY) > 0 && c.name < creep.name
  );
}

export function runSourceMining(
  sourceNode: WorldNode,
  creep: Creep,
  crew: Creep[] = [],
  refills: Refill[] = [],
  handTo = sourceNode.id,
  boost?: BoostSpec
): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", handTo, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  if (stepBoost(creep, boost, boost?.labNode?.labs, boost?.labNode?.posts)) return done();
  const src = sourceNode.source;
  if (!src || creep.room.name !== sourceNode.room) {
    moveToward(creep, sourceNode, 1);
    return done();
  }
  if (src) {
    // If a link stands at this source and this miner has CARRY, transfer full
    // cargo straight into the link (zero tender creep, zero ground decay!).
    const link = sourceNode.link;
    const workParts = creep.getActiveBodyparts(WORK);
    const workHarvestPower = workHarvest(creep, workParts);
    const strongerBeside = (spot: (c: Creep) => boolean): Creep | undefined => {
      const job = creep.memory.job;
      if (!job || creep.fatigue > 0 || creep.getActiveBodyparts(MOVE) === 0) return undefined;
      const { x, y } = creep.pos;
      const entries = creep.room.lookForAtArea(
        LOOK_CREEPS,
        Math.max(0, y - 1),
        Math.max(0, x - 1),
        Math.min(49, y + 1),
        Math.min(49, x + 1),
        true
      );
      for (const e of entries) {
        const other = e.creep;
        if (
          other.id !== creep.id &&
          other.my &&
          !other.spawning &&
          other.memory.job === job &&
          other.fatigue === 0 &&
          other.getActiveBodyparts(MOVE) > 0 &&
          !spot(other) &&
          workHarvest(other, other.getActiveBodyparts(WORK)) > workHarvestPower
        ) {
          return other;
        }
      }
      return undefined;
    };
    const yieldTo = (other: Creep): Report<"energy"> => {
      delete creep.memory.arrived;
      creep.move(creep.pos.getDirectionTo(other));
      return done();
    };
    if (link && creep.getActiveBodyparts(CARRY) > 0) {
      const atSrc = near(creep, src);
      const atLink = near(creep, link);
      if (atSrc && atLink) {
        const replacement = strongerBeside(c => near(c, src) && near(c, link));
        if (replacement) return yieldTo(replacement);
        deliveredTtl = markArrived(creep);
        // Screeps executes transfer BEFORE harvest with no conflict: batch until
        // the next harvest would overflow CARRY so we get 100% harvest uptime
        // (10.0 e/t instead of 8.33 e/t!) at only 1 transfer intent per 5 ticks.
        const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
        const carried = creep.store[RESOURCE_ENERGY];
        const linkFree = link.store.getFreeCapacity(RESOURCE_ENERGY);
        const harvestRate = workHarvestPower;
        if ((creep.ticksToLive ?? CREEP_LIFE_TIME) <= 1 && carried > 0 && linkFree > 0) {
          creep.transfer(link, RESOURCE_ENERGY);
          return done();
        }
        const harvestAmt = src.energy > 0 ? Math.min(src.energy, harvestRate) : 0;
        const pile = free > 0 && linkFree > 0 ? sourceNode.piles?.find(p => p.amount > 0 && near(creep, p)) : undefined;
        const cont =
          free > 0 && linkFree > 0 && !pile
            ? sourceNode.stores?.find(
                st =>
                  st.structureType === STRUCTURE_CONTAINER &&
                  st.store[RESOURCE_ENERGY] > 0 &&
                  near(creep, st) &&
                  !(free <= harvestRate && st.store[RESOURCE_ENERGY] > free)
              )
            : undefined;
        const willTransfer = carried > 0 && linkFree > 0 && (free <= harvestRate || Boolean(pile) || Boolean(cont));
        const sent = willTransfer ? Math.min(carried, linkFree) : 0;
        const roomBeforeHarvest = free + sent - harvestAmt;
        let skipHarvest = false;
        let transferred = false;
        const sendToLink = () => {
          if (!transferred && willTransfer) {
            creep.transfer(link, RESOURCE_ENERGY);
            transferred = true;
          }
        };
        if (free > 0 && linkFree > 0 && (pile || cont)) {
          if (pile) {
            const sameTile = pile.pos.x === creep.pos.x && pile.pos.y === creep.pos.y;
            const pickupAmt = Math.min(free + sent, pile.amount);
            if (harvestAmt === 0) {
              sendToLink();
              creep.pickup(pile);
            } else if (roomBeforeHarvest > 0 && (pile.amount <= roomBeforeHarvest || sameTile)) {
              sendToLink();
              creep.pickup(pile);
            } else if (!sameTile && pickupAmt > harvestAmt / 0.97) {
              sendToLink();
              creep.pickup(pile);
              skipHarvest = true;
            }
          } else if (cont && roomBeforeHarvest > 0) {
            const amt = Math.min(free, roomBeforeHarvest, cont.store[RESOURCE_ENERGY]);
            if (amt > 0) {
              sendToLink();
              creep.withdraw(cont, RESOURCE_ENERGY, amt);
            }
          }
        }
        if (!transferred && free <= harvestRate && carried > 0 && linkFree > 0) {
          creep.transfer(link, RESOURCE_ENERGY);
        }
        if (!skipHarvest && src.energy > 0 && creep.harvest(src) === OK) {
          output = claimHarvest(src, harvestRate);
        }
        return done();
      }
      if (creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0 && link.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
        if (!atLink) creep.moveTo(link, { reusePath: 5 });
        else creep.transfer(link, RESOURCE_ENERGY);
        return done();
      }
      // Walk to a walkable tile adjacent to BOTH source and link.
      const terrain = Game.map.getRoomTerrain(sourceNode.room);
      let bestX = -1;
      let bestY = -1;
      let bestD = Infinity;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const tx = src.pos.x + dx;
          const ty = src.pos.y + dy;
          if (tx <= 0 || tx >= 49 || ty <= 0 || ty >= 49) continue;
          if (terrain.get(tx, ty) === TERRAIN_MASK_WALL) continue;
          if (
            creep.room.lookForAt(LOOK_STRUCTURES, tx, ty).some(st => isObstacle(st.structureType)) ||
            creep.room.lookForAt(LOOK_CONSTRUCTION_SITES, tx, ty).some(cs => isObstacle(cs.structureType))
          ) {
            continue;
          }
          if (range(tx, ty, link.pos.x, link.pos.y) <= 1 && range(tx, ty, src.pos.x, src.pos.y) <= 1) {
            const d = range(creep.pos.x, creep.pos.y, tx, ty);
            if (d < bestD) {
              bestD = d;
              bestX = tx;
              bestY = ty;
            }
          }
        }
      }
      if (bestX >= 0) {
        creep.moveTo(new RoomPosition(bestX, bestY, sourceNode.room), { reusePath: 10 });
        return done();
      }
    }
    // Container parking: stand directly on an adjacent container so energy drops
    // into it with zero ground decay! (2nd/3rd miners with CARRY transfer into it!)
    const park = sourceNode.stores?.find(
      st => st.structureType === STRUCTURE_CONTAINER && range(st.pos.x, st.pos.y, src.pos.x, src.pos.y) <= 1
    );
    if (park) {
      if (creep.pos.x === park.pos.x && creep.pos.y === park.pos.y) {
        const replacement = strongerBeside(c => c.pos.x === park.pos.x && c.pos.y === park.pos.y);
        if (replacement) return yieldTo(replacement);
      } else if (creep.getActiveBodyparts(CARRY) === 0) {
        const occ = creep.room.lookForAt(LOOK_CREEPS, park.pos.x, park.pos.y)[0];
        const sameJob = Boolean(occ && occ.my && occ.memory.job === creep.memory.job);
        const occPower = sameJob ? workHarvest(occ, occ.getActiveBodyparts(WORK)) : 0;
        if (sameJob && occPower > workHarvestPower) {
          return done();
        }
        if (!(sameJob && occPower === workHarvestPower && near(creep, park))) {
          creep.moveTo(park, { reusePath: 10 });
        }
        if (near(creep, src) && src.energy > 0) {
          if (creep.harvest(src) === OK) output = claimHarvest(src, workHarvestPower);
        }
        return done();
      }
    }
    // Bare-source pile consolidation: step onto an unoccupied mainPile tile instead of creating a 2nd pile.
    if (!park && !link && creep.getActiveBodyparts(MOVE) > 0) {
      if (near(creep, src)) {
        const replacement = strongerBeside(c => near(c, src));
        if (replacement) return yieldTo(replacement);
      }
      const mainPile = biggestPile(
        sourceNode.piles,
        p => p.amount > 0 && range(p.pos.x, p.pos.y, src.pos.x, src.pos.y) <= 1
      );
      const herePile = sourceNode.piles?.find(p => p.amount > 0 && p.pos.x === creep.pos.x && p.pos.y === creep.pos.y);
      if (mainPile && (!herePile || mainPile.amount > herePile.amount)) {
        const tx = mainPile.pos.x;
        const ty = mainPile.pos.y;
        const blocked =
          tx <= 0 ||
          tx >= 49 ||
          ty <= 0 ||
          ty >= 49 ||
          Game.map.getRoomTerrain(sourceNode.room).get(tx, ty) === TERRAIN_MASK_WALL ||
          creep.room.lookForAt(LOOK_CREEPS, tx, ty).length > 0 ||
          creep.room
            .lookForAt(LOOK_STRUCTURES, tx, ty)
            .some(
              st =>
                isObstacle(st.structureType) ||
                (st.structureType === STRUCTURE_RAMPART &&
                  !(st as StructureRampart).my &&
                  !(st as StructureRampart).isPublic)
            ) ||
          creep.room.lookForAt(LOOK_CONSTRUCTION_SITES, tx, ty).some(cs => isObstacle(cs.structureType));
        if (!blocked) {
          if (creep.fatigue === 0) creep.moveTo(mainPile, { reusePath: 5 });
          if (near(creep, src)) {
            deliveredTtl = markArrived(creep);
            if (creep.getActiveBodyparts(CARRY) > 0 && creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
              const taker = besideMiner(creep, crew, refills);
              if (taker) creep.transfer(taker, RESOURCE_ENERGY);
            }
            if (src.energy > 0 && creep.harvest(src) === OK) {
              output = claimHarvest(src, workHarvestPower);
            }
          }
          return done();
        }
      }
    }
    if (!near(creep, src)) {
      const job = creep.memory.job;
      let weakOcc: Creep | undefined;
      if (job && creep.getActiveBodyparts(MOVE) > 0 && range(creep.pos.x, creep.pos.y, src.pos.x, src.pos.y) <= 3) {
        const entries = creep.room.lookForAtArea(
          LOOK_CREEPS,
          Math.max(0, src.pos.y - 1),
          Math.max(0, src.pos.x - 1),
          Math.min(49, src.pos.y + 1),
          Math.min(49, src.pos.x + 1),
          true
        );
        for (const e of entries) {
          const other = e.creep;
          if (
            other.id !== creep.id &&
            other.my &&
            !other.spawning &&
            other.memory.job === job &&
            other.fatigue === 0 &&
            other.getActiveBodyparts(MOVE) > 0 &&
            workHarvest(other, other.getActiveBodyparts(WORK)) < workHarvestPower
          ) {
            weakOcc = other;
            break;
          }
        }
      }
      if (weakOcc) {
        if (near(creep, weakOcc)) {
          if (creep.fatigue === 0) creep.move(creep.pos.getDirectionTo(weakOcc));
        } else {
          creep.moveTo(weakOcc, { range: 1, reusePath: 10 });
        }
      } else {
        moveToward(creep, sourceNode, 1);
      }
    } else {
      deliveredTtl = markArrived(creep);
      // If this miner has CARRY (no link): transfer to adjacent container or taker
      // before harvesting; otherwise chunk-drop when workParts < 5, or let harvest
      // auto-overflow full CARRY to ground at zero extra intent CPU (keeping 50e in CARRY).
      const carryParts = creep.getActiveBodyparts(CARRY);
      if (carryParts > 0) {
        const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
        const nearFull = free <= workHarvestPower;
        const carried = creep.store[RESOURCE_ENERGY];
        if (carryParts > 1 && carried > 0) {
          if (park && park.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && near(creep, park)) {
            if (nearFull) creep.transfer(park, RESOURCE_ENERGY);
          } else {
            const taker = besideMiner(creep, crew, refills);
            if (taker) {
              const takerFree = taker.store.getFreeCapacity(RESOURCE_ENERGY);
              const takerTtl = "ticksToLive" in taker ? taker.ticksToLive ?? CREEP_LIFE_TIME : CREEP_LIFE_TIME;
              const dying = (creep.ticksToLive ?? CREEP_LIFE_TIME) <= 2;
              if (nearFull || carried >= takerFree || dying || takerTtl <= 150) {
                creep.transfer(taker, RESOURCE_ENERGY);
              }
            } else if (nearFull && workParts < 5) {
              creep.drop(RESOURCE_ENERGY);
            }
          }
        } else if (nearFull) {
          if (park && park.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && near(creep, park)) {
            creep.transfer(park, RESOURCE_ENERGY);
          } else {
            const taker = besideMiner(creep, crew, refills);
            if (taker) creep.transfer(taker, RESOURCE_ENERGY);
            else if (workParts < 5) creep.drop(RESOURCE_ENERGY);
          }
        }
      }
      if (src.energy > 0) {
        const rc = creep.harvest(src);
        if (rc === OK) {
          output = claimHarvest(src, workHarvestPower);
        }
      }
    }
  }
  return done();
}

export const mineOp: CreepOpType<"mine"> = {
  actor: "creep",
  traits: { domain: "energy", boundary: true },
  station: i => i.sourceNodeId,
  id: i => `mine:${i.sourceNodeId}`,
  score: i =>
    crewed(
      "energy",
      i.handTo ?? i.sourceNodeId,
      i.crew,
      ttl => scoreMine(i.crew.body, ttl, i.sourceRate, i.boost),
      i.sourceRate
    ),
  run: ({ graph }, i, creep) => {
    const source = graph.nodes[i.sourceNodeId];
    const crew = graph.rooms[graph.roomName].creeps.filter(c => !c.spawning);
    const labNode = i.boost?.labNodeId ? graph.nodes[i.boost.labNodeId] : graph.labNode ?? undefined;
    const boost = i.boost && labNode ? { mineral: i.boost.mineral, minerals: i.boost.minerals, labNode } : undefined;
    return source ? runSourceMining(source, creep, crew, graph.spawnNode?.refills, i.handTo, boost) : null;
  }
};
