import { BodyShape, boostMult } from "../../sizing";
import type { BoostInput, CreepOpType } from "../contract";
import { BoostSpec, boostMinerals, stepBoost } from "./react";
import { HARVEST_POWER, SOURCE_RATE, SOURCE_REGEN_TICKS } from "../../primitives";
import {
  INTENT_CPU,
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

const LOADING_JOB = /^(haul|roadHaul):(src|spawn):/;

/** Who beside a full miner can take its load, so it never lies on the ground: a spawn or extension with room,
 * a hauler loading here, else the one crew mate that drops for all (a pile loses 1 e/t however small it is). */
function besideMiner(creep: Creep, crew: Creep[], refills: Refill[]) {
  for (const r of refills) {
    if (near(creep, r) && r.store.getFreeCapacity(RESOURCE_ENERGY) > 0) return r;
  }
  let fallback: Creep | undefined;
  const myJob = creep.memory.job;
  const myName = creep.name;
  for (const c of crew) {
    if (c === creep || !near(creep, c) || c.store.getFreeCapacity(RESOURCE_ENERGY) <= 0) continue;
    const job = c.memory.job;
    if (LOADING_JOB.test(job ?? "") && !c.memory.d && !c.memory.retired) return c;
    if (!fallback && job === myJob && c.memory.arrived && c.getActiveBodyparts(CARRY) > 0 && c.name < myName) {
      fallback = c;
    }
  }
  return fallback;
}

function energyReport(handTo: string, output: number, c0: number, deliveredTtl?: number): Report<"energy"> {
  return {
    gave: [amount("energy", handTo, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  };
}

function findStrongerBeside(
  creep: Creep,
  workHarvestPower: number,
  src: Source,
  link: StructureLink | undefined,
  park: { pos: RoomPosition } | undefined,
  mode: 0 | 1 | 2
): Creep | undefined {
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
  const selfId = creep.id;
  for (const entry of entries) {
    const other = entry.creep;
    if (
      other.id === selfId ||
      !other.my ||
      other.spawning ||
      other.memory.job !== job ||
      other.fatigue !== 0 ||
      other.getActiveBodyparts(MOVE) === 0
    ) {
      continue;
    }
    if (mode === 0) {
      if (near(other, src) && near(other, link!)) continue;
    } else if (mode === 1) {
      if (other.pos.x === park!.pos.x && other.pos.y === park!.pos.y) continue;
    } else if (near(other, src)) {
      continue;
    }
    if (workHarvest(other, other.getActiveBodyparts(WORK)) > workHarvestPower) return other;
  }
  return undefined;
}

function hasObstacleStructOrSite(room: Room, tx: number, ty: number, checkHostileRampart: boolean): boolean {
  const structs = room.lookForAt(LOOK_STRUCTURES, tx, ty);
  for (const st of structs) {
    if (isObstacle(st.structureType)) return true;
    if (
      checkHostileRampart &&
      st.structureType === STRUCTURE_RAMPART &&
      !(st as StructureRampart).my &&
      !(st as StructureRampart).isPublic
    ) {
      return true;
    }
  }
  const sites = room.lookForAt(LOOK_CONSTRUCTION_SITES, tx, ty);
  for (const cs of sites) {
    if (isObstacle(cs.structureType)) return true;
  }
  return false;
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
  if (stepBoost(creep, boost, boost?.labNode?.labs, boost?.labNode?.posts)) {
    return energyReport(handTo, output, c0, deliveredTtl);
  }
  const src = sourceNode.source;
  if (!src || creep.room.name !== sourceNode.room) {
    moveToward(creep, sourceNode, 1);
    return energyReport(handTo, output, c0, deliveredTtl);
  }
  if (src) {
    const link = sourceNode.link;
    const workParts = creep.getActiveBodyparts(WORK);
    const workHarvestPower = workHarvest(creep, workParts);
    if (link && creep.getActiveBodyparts(CARRY) > 0) {
      const atSrc = near(creep, src);
      const atLink = near(creep, link);
      if (atSrc && atLink) {
        const replacement = findStrongerBeside(creep, workHarvestPower, src, link, undefined, 0);
        if (replacement) {
          delete creep.memory.arrived;
          creep.move(creep.pos.getDirectionTo(replacement));
          return energyReport(handTo, output, c0, deliveredTtl);
        }
        deliveredTtl = markArrived(creep);
        const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
        const carried = creep.store[RESOURCE_ENERGY];
        const linkFree = link.store.getFreeCapacity(RESOURCE_ENERGY);
        const harvestRate = workHarvestPower;
        if ((creep.ticksToLive ?? CREEP_LIFE_TIME) <= 1 && carried > 0 && linkFree > 0) {
          creep.transfer(link, RESOURCE_ENERGY);
          return energyReport(handTo, output, c0, deliveredTtl);
        }
        const harvestAmt = src.energy > 0 ? Math.min(src.energy, harvestRate) : 0;
        let pile: Resource<RESOURCE_ENERGY> | undefined;
        let cont: NonNullable<WorldNode["stores"]>[number] | undefined;
        if (free > 0 && linkFree > 0) {
          const piles = sourceNode.piles;
          if (piles) {
            for (const p of piles) {
              if (p.amount > 0 && near(creep, p)) {
                pile = p;
                break;
              }
            }
          }
          if (!pile && sourceNode.stores) {
            const stores = sourceNode.stores;
            for (const st of stores) {
              if (
                st.structureType === STRUCTURE_CONTAINER &&
                st.store[RESOURCE_ENERGY] > 0 &&
                near(creep, st) &&
                !(free <= harvestRate && st.store[RESOURCE_ENERGY] > free)
              ) {
                cont = st;
                break;
              }
            }
          }
        }
        const willTransfer = carried > 0 && linkFree > 0 && (free <= harvestRate || Boolean(pile) || Boolean(cont));
        const sent = willTransfer ? Math.min(carried, linkFree) : 0;
        const roomBeforeHarvest = free + sent - harvestAmt;
        let skipHarvest = false;
        let transferred = false;
        if (free > 0 && linkFree > 0 && (pile || cont)) {
          if (pile) {
            const sameTile = pile.pos.x === creep.pos.x && pile.pos.y === creep.pos.y;
            const pickupAmt = Math.min(free + sent, pile.amount);
            if (harvestAmt === 0) {
              if (!transferred && willTransfer) {
                creep.transfer(link, RESOURCE_ENERGY);
                transferred = true;
              }
              creep.pickup(pile);
            } else if (roomBeforeHarvest > 0 && (pile.amount <= roomBeforeHarvest || sameTile)) {
              if (!transferred && willTransfer) {
                creep.transfer(link, RESOURCE_ENERGY);
                transferred = true;
              }
              creep.pickup(pile);
            } else if (!sameTile && pickupAmt > harvestAmt / 0.97) {
              if (!transferred && willTransfer) {
                creep.transfer(link, RESOURCE_ENERGY);
                transferred = true;
              }
              creep.pickup(pile);
              skipHarvest = true;
            }
          } else if (cont && roomBeforeHarvest > 0) {
            const amt = Math.min(free, roomBeforeHarvest, cont.store[RESOURCE_ENERGY]);
            if (amt > 0) {
              if (!transferred && willTransfer) {
                creep.transfer(link, RESOURCE_ENERGY);
                transferred = true;
              }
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
        return energyReport(handTo, output, c0, deliveredTtl);
      }
      if (creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0 && link.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
        if (!atLink) creep.moveTo(link, { reusePath: 5 });
        else creep.transfer(link, RESOURCE_ENERGY);
        return energyReport(handTo, output, c0, deliveredTtl);
      }
      const terrain = Game.map.getRoomTerrain(sourceNode.room);
      let bestX = -1;
      let bestY = -1;
      let bestD = Infinity;
      const sx = src.pos.x;
      const sy = src.pos.y;
      const lx = link.pos.x;
      const ly = link.pos.y;
      const cx = creep.pos.x;
      const cy = creep.pos.y;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const tx = sx + dx;
          const ty = sy + dy;
          if (tx <= 0 || tx >= 49 || ty <= 0 || ty >= 49) continue;
          if (terrain.get(tx, ty) === TERRAIN_MASK_WALL) continue;
          if (range(tx, ty, lx, ly) > 1 || range(tx, ty, sx, sy) > 1) continue;
          if (hasObstacleStructOrSite(creep.room, tx, ty, false)) continue;
          const d = range(cx, cy, tx, ty);
          if (d < bestD) {
            bestD = d;
            bestX = tx;
            bestY = ty;
          }
        }
      }
      if (bestX >= 0) {
        creep.moveTo(new RoomPosition(bestX, bestY, sourceNode.room), { reusePath: 10 });
        return energyReport(handTo, output, c0, deliveredTtl);
      }
    }
    let park: NonNullable<WorldNode["stores"]>[number] | undefined;
    if (sourceNode.stores) {
      const stores = sourceNode.stores;
      const sx = src.pos.x;
      const sy = src.pos.y;
      for (const st of stores) {
        if (st.structureType === STRUCTURE_CONTAINER && range(st.pos.x, st.pos.y, sx, sy) <= 1) {
          park = st;
          break;
        }
      }
    }
    if (park) {
      if (creep.pos.x === park.pos.x && creep.pos.y === park.pos.y) {
        const replacement = findStrongerBeside(creep, workHarvestPower, src, undefined, park, 1);
        if (replacement) {
          delete creep.memory.arrived;
          creep.move(creep.pos.getDirectionTo(replacement));
          return energyReport(handTo, output, c0, deliveredTtl);
        }
      } else if (creep.getActiveBodyparts(CARRY) === 0) {
        const occ = creep.room.lookForAt(LOOK_CREEPS, park.pos.x, park.pos.y)[0];
        const sameJob = Boolean(occ && occ.my && occ.memory.job === creep.memory.job);
        const occPower = sameJob ? workHarvest(occ, occ.getActiveBodyparts(WORK)) : 0;
        if (sameJob && occPower > workHarvestPower) {
          return energyReport(handTo, output, c0, deliveredTtl);
        }
        if (!(sameJob && occPower === workHarvestPower && near(creep, park))) {
          creep.moveTo(park, { reusePath: 10 });
        }
        if (near(creep, src) && src.energy > 0) {
          if (creep.harvest(src) === OK) output = claimHarvest(src, workHarvestPower);
        }
        return energyReport(handTo, output, c0, deliveredTtl);
      }
    }
    if (!park && !link && creep.getActiveBodyparts(MOVE) > 0) {
      if (near(creep, src)) {
        const replacement = findStrongerBeside(creep, workHarvestPower, src, undefined, undefined, 2);
        if (replacement) {
          delete creep.memory.arrived;
          creep.move(creep.pos.getDirectionTo(replacement));
          return energyReport(handTo, output, c0, deliveredTtl);
        }
      }
      let mainPile: Resource<RESOURCE_ENERGY> | undefined;
      let herePile: Resource<RESOURCE_ENERGY> | undefined;
      if (sourceNode.piles) {
        const piles = sourceNode.piles;
        const sx = src.pos.x;
        const sy = src.pos.y;
        const cx = creep.pos.x;
        const cy = creep.pos.y;
        for (const p of piles) {
          if (p.amount <= 0) continue;
          if (!herePile && p.pos.x === cx && p.pos.y === cy) herePile = p;
          if (range(p.pos.x, p.pos.y, sx, sy) <= 1 && (!mainPile || p.amount > mainPile.amount)) {
            mainPile = p;
          }
        }
      }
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
          hasObstacleStructOrSite(creep.room, tx, ty, true);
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
          return energyReport(handTo, output, c0, deliveredTtl);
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
        const selfId = creep.id;
        for (const entry of entries) {
          const other = entry.creep;
          if (
            other.id !== selfId &&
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
  return energyReport(handTo, output, c0, deliveredTtl);
}

let cachedMineTick = -1;
let cachedMineRoom = "";
let cachedMineRaw: Creep[] | undefined;
let cachedMineCrew: Creep[] = [];

function getLiveCrew(creeps: Creep[], roomName: string): Creep[] {
  const tick = Game.time;
  if (cachedMineTick === tick && cachedMineRoom === roomName && cachedMineRaw === creeps) {
    return cachedMineCrew;
  }
  const crew: Creep[] = [];
  for (const c of creeps) {
    if (!c.spawning) crew.push(c);
  }
  cachedMineTick = tick;
  cachedMineRoom = roomName;
  cachedMineRaw = creeps;
  cachedMineCrew = crew;
  return crew;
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
    if (!source) return null;
    const crew = getLiveCrew(graph.rooms[graph.roomName].creeps, graph.roomName);
    const labNode = i.boost?.labNodeId ? graph.nodes[i.boost.labNodeId] : graph.labNode ?? undefined;
    const boost = i.boost && labNode ? { mineral: i.boost.mineral, minerals: i.boost.minerals, labNode } : undefined;
    return runSourceMining(source, creep, crew, graph.spawnNode?.refills, i.handTo, boost);
  }
};
