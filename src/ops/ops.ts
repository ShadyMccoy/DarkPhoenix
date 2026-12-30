/**
 * src/ops/ops.ts — the Operations (docs/OPS_VISION.md).
 *
 * Every op implements the same 3-part face:
 *   1. score(inputs)           — pure hypothetical projection (chains together!)
 *   2. run(inputs)             — literally receives node & creep handles directly
 *   3. reconcile(pred, actual) — per-op variance (output, TTL, CPU)
 *
 * Zero Game.* lookups inside the creep runners: everything enters via the
 * node arguments handed in by the loop.
 */
import {
  CREEP_LIFE,
  HARVEST_POWER,
  ROAD_UPKEEP_ET_PER_TILE,
  ROAD_WEAR_ET_PER_PART,
  SOURCE_RATE,
  SOURCE_REGEN_TICKS,
  bodyCost,
  haulRate,
  partCount
} from "../primitives";
import "./ambient";
import { BodyShape } from "../sizing";
export { planUpgraders, scoreUpgrade } from "./upgradeScore";
export { runBidding } from "./defs/bid";
export { runBreach, salvageOf, scoreBreach } from "./defs/breach";
export { runBuilding, scoreBuild } from "./defs/build";
export { runClaim, scoreClaim } from "./defs/claim";
export { runCoreBuster } from "./defs/clearCore";
export { runCrossing } from "./defs/cross";
export { runGuard } from "./defs/guard";
export { runMineralHauling, scoreHaulMineral } from "./defs/haulMineral";
export type { FuelErrand } from "./defs/haulMineral";
export { runHunting, scoreHunt } from "./defs/hunt";
export { noteIncomingLinkShot, runLink, scoreLink } from "./defs/link";
export { runMinHaul, scoreMinHaul } from "./defs/minHaul";
export type { MinHaulPlaces } from "./defs/minHaul";
export { runMineralMining, scoreMineMineral } from "./defs/mineMineral";
export {
  BOOST_MIN_TTL,
  labWorld,
  moveToBoostLab,
  prepareLabs,
  runTending,
  scoreReact,
  tryBoostCreep,
  unboostedWorkParts
} from "./defs/react";
export { runRepair, scoreRepair } from "./defs/repair";
export { runReserve, scoreReserve } from "./defs/reserve";
export { runScout } from "./defs/scout";
export { runSelling } from "./defs/sell";
export { runSending } from "./defs/send";
export { opsBodyCost, opsPartCount, scoreSpawn } from "./defs/shared";
export { birthDirections, opsBodyList, runCreepSpawning } from "./defs/spawn";
export { STALL, runTowers, towerPower } from "./defs/tower";
export { runUnclaim } from "./defs/unclaim";
export { runUpgrading, upgradeCp } from "./defs/upgrade";
export { runWork, scoreWork } from "./defs/work";
import { Sac } from "./sacs";
import { Amount, Report, amount } from "./flow";
import { runBuilding } from "./defs/build";
import {
  INTENT_CPU,
  STEPS,
  biggestPile,
  bodyAmort,
  boostOf,
  claimHarvest,
  heldForBodies,
  invalidScore,
  isMineJob,
  isObstacle,
  isStationaryCreep,
  markArrived,
  moveOrPickup,
  moveOrTransfer,
  moveOrWithdraw,
  moveToPos,
  moveToSupply,
  near,
  nearest,
  nodeRange,
  nowCpu,
  pickupTargetAt,
  range,
  refillNeed,
  roadMoveOpts,
  storageOf,
  storeRingFull,
  syncDelivery,
  takeEnergyAt
} from "./defs/shared";
import { blockStructures, exitEdgeOf, moveToward, raidersIn, roomRaided, stepAway, stepOffBorder } from "./defs/move";
import { linkExpectingShot, noteLinkInflow } from "./defs/link";
import { OpScore, Refill, WorldNode } from "./types";
import { isClosed, isGuarded } from "./paths";
import { KEEPER_REACH, perilIn } from "./perils";

export { INTENT_CPU, boostOf };

function stepOffExit(creep: Creep, target: { x: number; y: number; room: string }, opts: MoveToOpts): void {
  if (exitEdgeOf(creep.pos)) moveToward(creep, target, 0, { ...opts, maxRooms: 1 });
}

function chokedByStationary(creep: Creep, anchor: { x: number; y: number }): boolean {
  if (range(creep.pos.x, creep.pos.y, anchor.x, anchor.y) !== 2) return false;
  const terrain = Game.map.getRoomTerrain(creep.room.name);
  let walkable = 0;
  let bridges = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const x = anchor.x + dx;
      const y = anchor.y + dy;
      if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (creep.room.lookForAt(LOOK_STRUCTURES, x, y).some(s => isObstacle(s.structureType))) continue;
      walkable++;
      if (range(creep.pos.x, creep.pos.y, x, y) !== 1) continue;
      bridges++;
      const occ = creep.room.lookForAt(LOOK_CREEPS, x, y)[0];
      if (!occ || occ.id === creep.id || !isStationaryCreep(occ)) return false;
    }
  }
  return walkable <= 2 && bridges > 0;
}

function controllerDropSpot(
  room: Room,
  toNode: WorldNode,
  creep: Creep
): { x: number; y: number; room: string } | null {
  const terrain = Game.map.getRoomTerrain(room.name);
  const anchorStore = toNode.stores?.find(s => s.structureType === STRUCTURE_CONTAINER);
  const anchor = anchorStore?.pos ?? toNode.link?.pos ?? { x: toNode.x, y: toNode.y };
  const outerOnly = Boolean(anchorStore && storeRingFull(room, anchorStore));
  let best: { x: number; y: number } | null = null;
  let bestAnchorDist = Infinity;
  let bestCtrlDist = Infinity;
  let bestCenterDist = Infinity;
  for (let x = Math.max(1, toNode.x - 2); x <= Math.min(48, toNode.x + 2); x++) {
    for (let y = Math.max(1, toNode.y - 2); y <= Math.min(48, toNode.y + 2); y++) {
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      const dAnchor = range(x, y, anchor.x, anchor.y);
      if (outerOnly && dAnchor <= 1) continue;
      if (room.lookForAt(LOOK_STRUCTURES, x, y).some(s => isObstacle(s.structureType))) continue;
      const occupant = room.lookForAt(LOOK_CREEPS, x, y)[0];
      if (occupant && occupant.id !== creep.id && isStationaryCreep(occupant)) continue;
      const dCtrl = range(x, y, toNode.x, toNode.y);
      const dCenter = Math.abs(x - 25) + Math.abs(y - 25);
      if (
        dAnchor < bestAnchorDist ||
        (dAnchor === bestAnchorDist && dCtrl < bestCtrlDist) ||
        (dAnchor === bestAnchorDist && dCtrl === bestCtrlDist && dCenter < bestCenterDist) ||
        (dAnchor === bestAnchorDist &&
          dCtrl === bestCtrlDist &&
          dCenter === bestCenterDist &&
          (!best || x < best.x || (x === best.x && y < best.y)))
      ) {
        best = { x, y };
        bestAnchorDist = dAnchor;
        bestCtrlDist = dCtrl;
        bestCenterDist = dCenter;
      }
    }
  }
  return best ? { x: best.x, y: best.y, room: room.name } : null;
}

function hubTermLoadStorage(fromNode: WorldNode, toNode: WorldNode, creep: Creep): StructureStorage | undefined {
  if (fromNode.kind !== "spawn" || toNode.kind !== "terminal" || fromNode.room !== toNode.room) return undefined;
  const storage = storageOf(fromNode);
  if (!storage || range(storage.pos.x, storage.pos.y, toNode.x, toNode.y) > 2) return undefined;
  const room = creep.room.name === fromNode.room ? creep.room : undefined;
  if (!room?.find) return undefined;
  const hasSourceHaul = room.find(FIND_MY_CREEPS).some(c => {
    const job = c.memory?.job ?? "";
    return (job.startsWith("haul:src:") || job.startsWith("roadHaul:src:")) && job.endsWith(`->${fromNode.id}`);
  });
  return hasSourceHaul ? storage : undefined;
}

// =========================================================================
// 2. sourceMining — static miner at sourceNode -> energyAt(sourceNode)
// =========================================================================
export function scoreMine(body: BodyShape, arrivalTtl: number, maxRate = SOURCE_RATE): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0) return invalidScore("no arrival ttl or WORK");
  const gross = Math.min(body.work * HARVEST_POWER, maxRate);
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
  handTo = sourceNode.id
): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", handTo, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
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
          other.getActiveBodyparts(WORK) > workParts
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
        if (free <= workParts * HARVEST_POWER && link.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
          creep.transfer(link, RESOURCE_ENERGY);
        }
        if (src.energy > 0 && creep.harvest(src) === OK) {
          output = claimHarvest(src, workParts * HARVEST_POWER);
        } else if (src.energy === 0 && free > 0 && link.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
          const pile = sourceNode.piles?.find(p => p.amount > 0 && near(creep, p));
          if (pile) {
            creep.pickup(pile);
          } else {
            const cont = sourceNode.stores?.find(
              st => st.structureType === STRUCTURE_CONTAINER && st.store[RESOURCE_ENERGY] > 0 && near(creep, st)
            );
            if (cont) creep.withdraw(cont, RESOURCE_ENERGY);
          }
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
        if (occ && occ.my && occ.memory.job === creep.memory.job && occ.getActiveBodyparts(WORK) > workParts) {
          return done();
        }
        creep.moveTo(park, { reusePath: 10 });
        if (near(creep, src) && src.energy > 0) {
          if (creep.harvest(src) === OK) output = claimHarvest(src, workParts * HARVEST_POWER);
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
              output = claimHarvest(src, workParts * HARVEST_POWER);
            }
          }
          return done();
        }
      }
    }
    if (!near(creep, src)) {
      moveToward(creep, sourceNode, 1);
    } else {
      deliveredTtl = markArrived(creep);
      // If this miner has CARRY (no link): transfer to adjacent container or taker
      // before harvesting; otherwise chunk-drop when workParts < 5, or let harvest
      // auto-overflow full CARRY to ground at zero extra intent CPU (keeping 50e in CARRY).
      const carryParts = creep.getActiveBodyparts(CARRY);
      if (carryParts > 0) {
        const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
        const nearFull = free <= workParts * HARVEST_POWER;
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
          output = claimHarvest(src, workParts * HARVEST_POWER);
        }
      }
    }
  }
  return done();
}

// =========================================================================
// 3. hauling — moves energy fromNode -> toNode (spawn refills first!)
// =========================================================================
export function scoreHaul(body: BodyShape, dist: number, arrivalTtl: number, maxFlow: number): OpScore {
  if (arrivalTtl <= 0 || body.carry <= 0) return invalidScore("no arrival ttl or CARRY");
  const gross = Math.min(haulRate(body.carry, Math.max(dist, 1)), maxFlow);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  // Hauler issues ~1 move intent almost every tick
  const cpuPerTick = INTENT_CPU + 0.05;
  return {
    ok: gross > energyEt,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: gross - energyEt,
    note: `${body.carry}C @ d=${dist} yields ${gross.toFixed(1)} e/t (body ${energyEt.toFixed(2)} e/t)`
  };
}

const ROAD_SWAMP_RATIO = 5;

/** Road-haul op: 2C:1M bodies over a paved corridor (TRANSPORT_NETWORK.md §4.1).
 * Own requirements: edge must be roaded, body must keep <= 2 non-MOVE parts per MOVE.
 * Own costs: amortized body + road wear (0.001 e/t/part) + plain decay upkeep (0.001 e/t/tile).
 * Wins on spawn parts (-25%) and CPU on plains, and 3x on energy across swamps. */
export function scoreRoadHaul(
  body: BodyShape,
  dist: number,
  arrivalTtl: number,
  maxFlow: number,
  roaded: boolean,
  tileCount: number,
  swampTiles = 0,
  upkeepCount = 1
): OpScore {
  if (!roaded) return invalidScore("requires paved road corridor");
  if (arrivalTtl <= 0 || body.carry <= 0 || body.move <= 0 || body.work + body.carry > body.move * 2) {
    return invalidScore("needs arrival ttl and <=2:1 CARRY:MOVE roaded ratio");
  }
  const gross = Math.min(haulRate(body.carry, Math.max(dist, 1)), maxFlow);
  const parts = partCount(body);
  const tiles = Math.max(0, tileCount);
  const swamps = Math.min(tiles, Math.max(0, swampTiles));
  const weightedTiles = tiles + swamps * (ROAD_SWAMP_RATIO - 1);
  const wearScale = tiles > 0 ? weightedTiles / tiles : 1;
  const wearEt = parts * ROAD_WEAR_ET_PER_PART * wearScale;
  const share = upkeepCount > 0 ? 1 / upkeepCount : 1;
  const decayUpkeepEt = weightedTiles * ROAD_UPKEEP_ET_PER_TILE * share;
  const energyEt = bodyCost(body) / arrivalTtl + wearEt + decayUpkeepEt;
  const spawnPartsEt = parts / arrivalTtl;
  const cpuPerTick = INTENT_CPU + 0.05;
  return {
    ok: gross > energyEt,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: gross - energyEt,
    note: `roadHaul ${body.carry}C:${body.move}M @ d=${dist} yields ${gross.toFixed(
      1
    )} e/t (body+wear ${energyEt.toFixed(2)} e/t)`
  };
}

export function runHauling(
  fromNode: WorldNode,
  toNode: WorldNode,
  creep: Creep,
  tripTicks = 0,
  roundTripTicks = tripTicks,
  leave = 0
): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  let refilled = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", toNode.id, output), amount("energy", fromNode.id, refilled)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });

  const carried = creep.store[RESOURCE_ENERGY];
  let capValue: number | undefined;
  const getCap = (): number => capValue ?? (capValue = creep.store.getCapacity(RESOURCE_ENERGY));
  let freeValue: number | undefined;
  const getFree = (): number => freeValue ?? (freeValue = creep.store.getFreeCapacity(RESOURCE_ENERGY));
  let workParts: number | undefined;
  let moveParts: number | undefined;
  const haulMoveOpts = (reusePath: number, expectedEnergy: number | undefined = carried): MoveToOpts => {
    const energy = expectedEnergy ?? 0;
    const used = Math.ceil(energy / 50);
    if (workParts === undefined) workParts = creep.getActiveBodyparts(WORK);
    if (moveParts === undefined) moveParts = creep.getActiveBodyparts(MOVE);
    if (workParts + used > moveParts) return { reusePath, plainCost: 5, swampCost: 25 };
    if (used === 0 && moveParts > 0 && workParts * 5 <= moveParts) {
      return { reusePath, ignoreRoads: true, plainCost: 2, swampCost: 2 };
    }
    return { reusePath };
  };
  const creepRoomName = creep.room.name;
  // A live filler serves the spawn and extensions; haulers only feed its bank.
  const toRefills = toNode.filler ? undefined : toNode.refills;
  const needsUrgentRefill = Boolean(toRefills && toRefills.length > 0);
  const fromRefillNeed = fromNode.kind === "spawn" ? heldForBodies(fromNode) : 0;
  const fromHasSurplus = fromNode.bufferedEnergy > fromRefillNeed;
  const localTender = creepRoomName === fromNode.room && fromRefillNeed > 0 && !fromHasSurplus && !fromNode.filler;
  const ttl = creep.ticksToLive ?? CREEP_LIFE_TIME;
  let atFromVal: boolean | undefined;
  const isAtFrom = (): boolean => {
    if (atFromVal === undefined) {
      atFromVal =
        creepRoomName === fromNode.room &&
        (nodeRange(creep, fromNode) <= 2 || Boolean(fromNode.stores?.some(s => near(creep, s, 1))));
    }
    return atFromVal;
  };
  const lastTrip = tripTicks > 0 && ttl <= tripTicks;
  const noRoundTrip = !localTender && roundTripTicks > 0 && ttl <= roundTripTicks && !isAtFrom();
  const canStartReturn = !(roundTripTicks > 0 && ttl <= roundTripTicks);
  if (carried === 0 && (lastTrip || noRoundTrip)) {
    const wasRetired = Boolean(creep.memory.retired);
    creep.memory.retired = true;
    if (wasRetired && !localTender && toNode.kind !== "relay") {
      const richHub =
        ((storageOf(toNode)?.store[RESOURCE_ENERGY] ?? 0) >= 10000 &&
          (Game.rooms[toNode.room]?.controller?.level ?? 0) === 8) ||
        ((storageOf(fromNode)?.store[RESOURCE_ENERGY] ?? 0) >= 10000 &&
          (Game.rooms[fromNode.room]?.controller?.level ?? 0) === 8);
      if (richHub) {
        creep.suicide();
        return done();
      }
    }
  } else if (creep.memory.retired && carried === 0 && !lastTrip && !noRoundTrip) delete creep.memory.retired;

  if (creep.memory.d && carried === 0) creep.memory.d = false;
  if (!creep.memory.d && !(localTender && lastTrip)) {
    if (getFree() === 0) creep.memory.d = true;
    if ((toNode.short ?? 0) > 0 && carried >= toNode.short!) creep.memory.d = true;
  }

  // Otherwise deposit into a store at toNode if available; a filler draws only from the bank.
  let storesLoaded = false;
  let storesVal: WorldNode["stores"];
  const getStores = (): WorldNode["stores"] => {
    if (!storesLoaded) {
      storesLoaded = true;
      storesVal =
        toNode.filler && (toNode.bank || storageOf(toNode))
          ? toNode.stores?.filter(
              s => s.structureType === STRUCTURE_STORAGE || (s.pos.x === toNode.bank?.x && s.pos.y === toNode.bank?.y)
            )
          : toNode.stores;
    }
    return storesVal;
  };
  let linkLoaded = false;
  let linkFreeVal = 0;
  let depositLinkVal: StructureLink | undefined;
  const loadLink = (): void => {
    if (linkLoaded) return;
    linkLoaded = true;
    const link = toNode.link;
    if (!link || (toNode.kind !== "relay" && toNode.kind !== "controller")) return;
    linkFreeVal = link.store.getFreeCapacity(RESOURCE_ENERGY);
    if (toNode.kind === "relay") {
      depositLinkVal = link;
      return;
    }
    const storeCount = toNode.stores?.length ?? 0;
    const ctrlLinkMinFree = storeCount > 0 && ttl > 5 ? Math.min(carried, 200) : 1;
    const bareCtrlLinkDeposit = fromNode.kind !== "spawn" && storeCount === 0 && linkFreeVal >= Math.min(carried, 200);
    if ((!toNode.linkFed && linkFreeVal >= ctrlLinkMinFree) || bareCtrlLinkDeposit) depositLinkVal = link;
  };
  const getDepositLink = (): StructureLink | undefined => {
    loadLink();
    return depositLinkVal;
  };
  const getLinkFree = (): number => {
    loadLink();
    return linkFreeVal;
  };
  const bank = toNode.bank;
  let ctrlContLoaded = false;
  let ctrlContVal: NonNullable<WorldNode["stores"]>[number] | undefined;
  const getCtrlCont = (): NonNullable<WorldNode["stores"]>[number] | undefined => {
    if (!ctrlContLoaded) {
      ctrlContLoaded = true;
      ctrlContVal =
        toNode.kind === "controller" && (toNode.linkFed || fromNode.kind === "source")
          ? getStores()?.find(s => s.structureType === STRUCTURE_CONTAINER)
          : undefined;
    }
    return ctrlContVal;
  };
  const ctrlMinFree = (qty: number): number => (ttl <= 5 ? 1 : Math.min(qty, 200));
  let hubLoaded = false;
  let hubTermStorageVal: StructureStorage | undefined;
  let supplyNodeVal: WorldNode = fromNode;
  const loadHub = (): void => {
    if (hubLoaded) return;
    hubLoaded = true;
    hubTermStorageVal = hubTermLoadStorage(fromNode, toNode, creep);
    if (hubTermStorageVal) {
      const hx = hubTermStorageVal.pos.x;
      const hy = hubTermStorageVal.pos.y;
      supplyNodeVal = {
        ...fromNode,
        stores: [hubTermStorageVal],
        piles: fromNode.piles?.filter(p => range(p.pos.x, p.pos.y, hx, hy) <= 1)
      };
    }
  };
  const waitAtHub = (): void => {
    loadHub();
    if (!hubTermStorageVal || creepRoomName !== fromNode.room) {
      moveToward(creep, fromNode, 2, haulMoveOpts(10));
      return;
    }
    if (!near(creep, hubTermStorageVal)) {
      moveToPos(creep, hubTermStorageVal, 1, haulMoveOpts(10));
    } else if (range(creep.pos.x, creep.pos.y, toNode.x, toNode.y) > 1) {
      moveToward(creep, toNode, 1, haulMoveOpts(10));
    }
  };

  const moveToReturn = (): void => {
    if (creepRoomName !== fromNode.room) {
      moveToward(creep, fromNode, 2, haulMoveOpts(10, 0));
      return;
    }
    if (fromRefillNeed > 0 && !fromHasSurplus && fromNode.filler) {
      loadHub();
      if (hubTermStorageVal) waitAtHub();
      else moveToward(creep, fromNode, 2, haulMoveOpts(10, 0));
      return;
    }
    loadHub();
    if (hubTermStorageVal) {
      const target = pickupTargetAt(creep, supplyNodeVal, fromRefillNeed > 0 && !fromHasSurplus ? 1 : 50, getCap());
      if (target) {
        if (!near(creep, target)) creep.moveTo(target, haulMoveOpts(5, 0));
      } else {
        waitAtHub();
      }
      return;
    }
    moveToSupply(creep, fromNode, fromRefillNeed > 0 && !fromHasSurplus ? 1 : 50, getCap());
  };

  let relayScavengeLoaded = false;
  let relayScavengePileVal: Resource<RESOURCE_ENERGY> | null = null;
  const getRelayScavengePile = (): Resource<RESOURCE_ENERGY> | null => {
    if (!relayScavengeLoaded) {
      relayScavengeLoaded = true;
      relayScavengePileVal =
        toNode.kind === "relay" &&
        creepRoomName === toNode.room &&
        !lastTrip &&
        !noRoundTrip &&
        nodeRange(creep, toNode) <= 2 &&
        getDepositLink() !== undefined &&
        getLinkFree() > 0 &&
        (Game.rooms[toNode.room]?.controller?.level ?? 0) >= 7
          ? biggestPile(toNode.piles, p => p.amount >= 20 && range(p.pos.x, p.pos.y, toNode.x, toNode.y) <= 2)
          : null;
    }
    return relayScavengePileVal;
  };

  const finishDeliveryReturn = (): void => {
    if (canStartReturn && getRelayScavengePile()) {
      stepOffExit(creep, toNode, { reusePath: 4 });
      return;
    }
    if (canStartReturn) moveToReturn();
    else {
      creep.memory.retired = true;
      stepOffExit(creep, toNode, { reusePath: 4 });
    }
  };

  const moveToDelivery = (expectedEnergy: number, skipRefills = false): void => {
    if (creepRoomName !== toNode.room) {
      moveToward(creep, toNode, 2, haulMoveOpts(10, expectedEnergy));
      return;
    }
    if (!skipRefills && toRefills && toRefills.length > 0) {
      if (toRefills.some(r => near(creep, r))) return;
      const reachable = creep.pos.findClosestByPath(toRefills);
      if (reachable) {
        creep.moveTo(reachable, haulMoveOpts(4, expectedEnergy));
        return;
      }
    }
    const link = getDepositLink();
    if (link) {
      if (!near(creep, link)) creep.moveTo(link, haulMoveOpts(8, expectedEnergy));
      return;
    }
    let deliveryRingFull = false;
    const deliveryStores = getStores();
    const deliveryCtrlCont = getCtrlCont();
    if (deliveryStores && deliveryStores.length > 0) {
      const minFree = deliveryCtrlCont
        ? ctrlMinFree(expectedEnergy)
        : toNode.kind === "controller"
        ? Math.min(expectedEnergy, 600)
        : 1;
      const st = deliveryStores.find(s => s.store.getFreeCapacity(RESOURCE_ENERGY) >= minFree);
      const ringCandidate =
        toNode.kind === "controller"
          ? deliveryStores.find(
              s =>
                !near(creep, s) &&
                near(creep, s, 2) &&
                ((s === deliveryCtrlCont && !st) || s.store.getFreeCapacity(RESOURCE_ENERGY) > 0)
            )
          : undefined;
      deliveryRingFull = ringCandidate !== undefined && storeRingFull(creep.room, ringCandidate);
      if (st && !deliveryRingFull) {
        if (!near(creep, st)) creep.moveTo(st, haulMoveOpts(8, expectedEnergy));
        return;
      }
      if (deliveryCtrlCont && !deliveryRingFull) {
        if (!near(creep, deliveryCtrlCont)) creep.moveTo(deliveryCtrlCont, haulMoveOpts(8, expectedEnergy));
        return;
      }
    }
    if (bank && bank.room === creepRoomName) {
      const dist = range(creep.pos.x, creep.pos.y, bank.x, bank.y);
      const blocker = !toNode.filler && dist === 1 ? creep.room.lookForAt(LOOK_CREEPS, bank.x, bank.y)[0] : undefined;
      const blocked =
        blocker !== undefined &&
        (!blocker.my ||
          blocker.fatigue > 0 ||
          blocker.getActiveBodyparts(MOVE) === 0 ||
          (Boolean(blocker.memory.arrived) && isMineJob(blocker.memory.job)));
      if (dist > 0 && !blocked) {
        moveToward(creep, bank, 0, haulMoveOpts(10, expectedEnergy));
      }
      return;
    }
    if (toNode.kind === "controller") {
      const anchorStore = toNode.stores?.find(s => s.structureType === STRUCTURE_CONTAINER);
      if (
        !deliveryRingFull &&
        anchorStore &&
        anchorStore.store.getFreeCapacity(RESOURCE_ENERGY) === 0 &&
        chokedByStationary(creep, anchorStore.pos)
      ) {
        stepOffExit(creep, toNode, { reusePath: 4 });
        return;
      }
      const hasAnchor = Boolean(anchorStore || toNode.link);
      const existingPile = toNode.piles?.find(p => {
        if (p.amount <= 0 || range(p.pos.x, p.pos.y, toNode.x, toNode.y) > 2) return false;
        if (deliveryRingFull && anchorStore && range(p.pos.x, p.pos.y, anchorStore.pos.x, anchorStore.pos.y) < 2) {
          return false;
        }
        const occ = creep.room.lookForAt(LOOK_CREEPS, p.pos.x, p.pos.y)[0];
        return !occ || occ.id === creep.id || !isStationaryCreep(occ);
      });
      const target = deliveryRingFull
        ? existingPile
          ? { x: existingPile.pos.x, y: existingPile.pos.y, room: creepRoomName }
          : null
        : hasAnchor
        ? controllerDropSpot(creep.room, toNode, creep)
        : existingPile
        ? { x: existingPile.pos.x, y: existingPile.pos.y, room: creepRoomName }
        : null;
      if (target) {
        if (nodeRange(creep, target) > 0) moveToward(creep, target, 0, haulMoveOpts(10, expectedEnergy));
        return;
      }
    }
    if (nodeRange(creep, toNode) > 2) {
      moveToward(creep, toNode, 2, haulMoveOpts(10, expectedEnergy));
    }
  };

  if (!creep.memory.d && !localTender && lastTrip) {
    if (carried > 0) {
      creep.memory.d = true;
    } else if (isAtFrom()) {
      moveToward(creep, toNode, 3, haulMoveOpts(10));
      return done();
    }
  }
  if (!creep.memory.d) {
    const relayPile = carried === 0 ? getRelayScavengePile() : null;
    if (relayPile) {
      if (!near(creep, relayPile)) creep.moveTo(relayPile, haulMoveOpts(5));
      else if (creep.pickup(relayPile) === OK) creep.memory.d = true;
      return done();
    }
    if (creepRoomName !== fromNode.room) {
      moveToward(creep, fromNode, 2, haulMoveOpts(10));
      return done();
    }
    // Heartbeat rule: protect waiting spawn/extension refill capacity FIRST,
    // without freezing surplus energy sitting on the ground at spawnNode!
    if (fromRefillNeed > 0 && !fromHasSurplus) {
      if (fromNode.filler) {
        // The bank is the filler's until the extensions are full.
        if (carried >= 50 && (fromNode.room === toNode.room || needsUrgentRefill)) creep.memory.d = true;
        else waitAtHub();
      } else if (carried > 0 && fromNode.refills && fromNode.refills.length > 0) {
        const target = nearest(creep, fromNode.refills)!.item;
        refilled = moveOrTransfer(creep, target, carried, haulMoveOpts(8));
        if (refilled > 0) {
          const left = carried - refilled;
          if (left === 0) {
            if (!lastTrip) moveToReturn();
          } else {
            const rest = fromNode.refills.filter(r => r !== target);
            if (rest.length > 0 && !rest.some(r => near(creep, r))) {
              creep.moveTo(nearest(creep, rest)!.item, haulMoveOpts(8, left));
            }
          }
        }
      } else {
        // Actively grab energy sitting at spawnNode to tender the spawn faster!
        const res = takeEnergyAt(creep, fromNode, 1, haulMoveOpts(5));
        if (!res.found) {
          moveToward(creep, fromNode, 2, haulMoveOpts(10));
        } else if (res.took > 0) {
          const expected = Math.min(getCap(), carried + res.took);
          if (
            !(localTender && lastTrip) &&
            (expected >= getCap() || ((toNode.short ?? 0) > 0 && expected >= toNode.short!))
          ) {
            moveToDelivery(expected);
          } else if (fromNode.refills && fromNode.refills.length > 0) {
            const best = nearest(creep, fromNode.refills)!.item;
            if (!near(creep, best)) creep.moveTo(best, haulMoveOpts(8, expected));
          }
        }
      }
      return done();
    }
    const loadCtrlCont =
      fromNode.kind === "spawn" && toNode.kind === "controller" && toNode.linkFed ? getCtrlCont() : undefined;
    if (loadCtrlCont && loadCtrlCont.store.getFreeCapacity(RESOURCE_ENERGY) < Math.min(getCap(), 600)) {
      if (nodeRange(creep, fromNode) > 2) moveToward(creep, fromNode, 2, haulMoveOpts(10));
      else stepOffExit(creep, fromNode, { reusePath: 4 });
      return done();
    }
    const free = getFree();
    if ((fromNode.owed ?? 0) > 0) {
      if (fromNode.bufferedEnergy < fromNode.owed! + free) {
        moveToward(creep, fromNode, 2, haulMoveOpts(10));
        return done();
      }
      if (nodeRange(creep, fromNode) <= 2) fromNode.bufferedEnergy -= free;
    }
    const maxDraw =
      fromNode.kind === "spawn" && fromRefillNeed > 0
        ? Math.max(0, fromNode.bufferedEnergy - fromRefillNeed)
        : fromNode.kind === "terminal" && leave > 0
        ? Math.max(0, fromNode.bufferedEnergy - leave)
        : Infinity;
    loadHub();
    const { found, took } = takeEnergyAt(creep, supplyNodeVal, 50, haulMoveOpts(5), maxDraw);
    if (found && took > 0 && Number.isFinite(maxDraw)) {
      fromNode.bufferedEnergy = Math.max(0, fromNode.bufferedEnergy - took);
    }
    if (!found) {
      if ((needsUrgentRefill || (fromNode.kind === "spawn" && fromNode.room === toNode.room)) && carried >= 50) {
        creep.memory.d = true;
      } else {
        const carryMiner =
          fromNode.kind === "source" &&
          fromNode.source &&
          creepRoomName === fromNode.room &&
          nodeRange(creep, fromNode) <= 4
            ? creep.room
                .lookForAtArea(
                  LOOK_CREEPS,
                  Math.max(0, fromNode.y - 1),
                  Math.max(0, fromNode.x - 1),
                  Math.min(49, fromNode.y + 1),
                  Math.min(49, fromNode.x + 1),
                  true
                )
                .map(e => e.creep)
                .find(c => c.my && c.memory.job === `mine:${fromNode.id}` && c.getActiveBodyparts(CARRY) > 1)
            : undefined;
        if (carryMiner) {
          if (!near(creep, carryMiner)) creep.moveTo(carryMiner, haulMoveOpts(10));
        } else {
          waitAtHub();
        }
      }
    } else {
      if (!creep.memory.arrived && nodeRange(creep, fromNode) <= 2) {
        deliveredTtl = markArrived(creep);
      }
      if (took > 0) {
        const cap = getCap();
        const expected = Math.min(cap, carried + took);
        const willDepart = expected >= cap || ((toNode.short ?? 0) > 0 && expected >= toNode.short!) || lastTrip;
        if (willDepart) moveToDelivery(expected);
      }
    }
    return done();
  }

  if (creepRoomName !== toNode.room) {
    moveToward(creep, toNode, 2, haulMoveOpts(10));
    return done();
  }

  // Heartbeat rule: at the spawn/hub node, ALWAYS refill spawn/extensions first.
  const refills = toRefills;
  if (refills && refills.length > 0) {
    const adj = refills.find(r => near(creep, r));
    if (adj) {
      const free = adj.store.getFreeCapacity(RESOURCE_ENERGY);
      const rc = creep.transfer(adj, RESOURCE_ENERGY);
      if (rc === OK) {
        output = Math.min(carried, free);
        const left = carried - output;
        if (left === 0) {
          finishDeliveryReturn();
        } else {
          const rest = refills.filter(r => r !== adj);
          if (rest.length > 0) {
            if (!rest.some(r => near(creep, r))) {
              const next = creep.pos.findClosestByPath(rest);
              if (next) creep.moveTo(next, haulMoveOpts(4, left));
              else moveToDelivery(left, true);
            }
          } else {
            moveToDelivery(left, true);
          }
        }
      }
      return done();
    }
    const reachable = creep.pos.findClosestByPath(refills);
    if (reachable) {
      creep.moveTo(reachable, haulMoveOpts(4));
      return done();
    }
    // All refills unreachable right now: fall through to stores/storage instead of deadlocking!
  }

  const depositLink = getDepositLink();
  if (depositLink) {
    if (toNode.kind === "controller" && near(creep, depositLink) && linkExpectingShot(depositLink)) {
      stepOffExit(creep, toNode, { reusePath: 4 });
      return done();
    }
    output = moveOrTransfer(creep, depositLink, carried, haulMoveOpts(8), "check");
    if (output > 0 && carried - output === 0) finishDeliveryReturn();
    return done();
  }

  let ringFull = false;
  const stores = getStores();
  const ctrlCont = getCtrlCont();
  if (stores && stores.length > 0) {
    const minFree = ctrlCont ? ctrlMinFree(carried) : toNode.kind === "controller" ? Math.min(carried, 600) : 1;
    const st = stores.find(s => s.store.getFreeCapacity(RESOURCE_ENERGY) >= minFree);
    const ringCandidate =
      toNode.kind === "controller"
        ? stores.find(
            s =>
              !near(creep, s) &&
              near(creep, s, 2) &&
              ((s === ctrlCont && !st) || s.store.getFreeCapacity(RESOURCE_ENERGY) > 0)
          )
        : undefined;
    ringFull = ringCandidate !== undefined && storeRingFull(creep.room, ringCandidate);
    if (st && !ringFull) {
      output = moveOrTransfer(creep, st, carried, haulMoveOpts(8));
      if (output > 0 && carried - output === 0) finishDeliveryReturn();
      return done();
    }
    if (ctrlCont && !ringFull) {
      if (!near(creep, ctrlCont)) creep.moveTo(ctrlCont, haulMoveOpts(8));
      return done();
    }
  }

  if (bank && bank.room === creepRoomName) {
    const dist = range(creep.pos.x, creep.pos.y, bank.x, bank.y);
    const blocker = !toNode.filler && dist === 1 ? creep.room.lookForAt(LOOK_CREEPS, bank.x, bank.y)[0] : undefined;
    const blocked =
      blocker !== undefined &&
      (!blocker.my ||
        blocker.fatigue > 0 ||
        blocker.getActiveBodyparts(MOVE) === 0 ||
        (Boolean(blocker.memory.arrived) && isMineJob(blocker.memory.job)));
    if (dist > 0 && !blocked) {
      moveToward(creep, bank, 0, haulMoveOpts(10));
    } else if (creep.drop(RESOURCE_ENERGY) === OK) {
      output = carried;
      finishDeliveryReturn();
    }
    return done();
  }

  if (toNode.kind === "controller") {
    const anchorStore = toNode.stores?.find(s => s.structureType === STRUCTURE_CONTAINER);
    if (
      !ringFull &&
      anchorStore &&
      anchorStore.store.getFreeCapacity(RESOURCE_ENERGY) === 0 &&
      chokedByStationary(creep, anchorStore.pos)
    ) {
      stepOffExit(creep, toNode, { reusePath: 4 });
      return done();
    }
    const hasAnchor = Boolean(anchorStore || toNode.link);
    const existingPile = toNode.piles?.find(p => {
      if (p.amount <= 0 || range(p.pos.x, p.pos.y, toNode.x, toNode.y) > 2) return false;
      if (ringFull && anchorStore && range(p.pos.x, p.pos.y, anchorStore.pos.x, anchorStore.pos.y) < 2) return false;
      const occ = creep.room.lookForAt(LOOK_CREEPS, p.pos.x, p.pos.y)[0];
      return !occ || occ.id === creep.id || !isStationaryCreep(occ);
    });
    const target = ringFull
      ? existingPile
        ? { x: existingPile.pos.x, y: existingPile.pos.y, room: creepRoomName }
        : null
      : hasAnchor
      ? controllerDropSpot(creep.room, toNode, creep)
      : existingPile
      ? { x: existingPile.pos.x, y: existingPile.pos.y, room: creepRoomName }
      : null;
    if (target) {
      if (nodeRange(creep, target) > 0) {
        moveToward(creep, target, 0, haulMoveOpts(10));
      } else if (creep.drop(RESOURCE_ENERGY) === OK) {
        output = carried;
        finishDeliveryReturn();
      }
      return done();
    }
  }

  // No empty refill, store or bank: drop right beside toNode.
  if (nodeRange(creep, toNode) > 2) {
    moveToward(creep, toNode, 2, haulMoveOpts(10));
  } else {
    const rc = creep.drop(RESOURCE_ENERGY);
    if (rc === OK) {
      output = carried;
      finishDeliveryReturn();
    }
  }
  return done();
}

export function runUnload(
  target: Refill | StructureContainer | StructureStorage | StructureTerminal,
  creep: Creep
): number {
  const carried = creep.store[RESOURCE_ENERGY];
  if (carried <= 0) return 0;
  return moveOrTransfer(creep, target, carried, roadMoveOpts(creep, 8, carried), "check");
}

/** On the far side, before there is a spawn: digs at `source` and builds `site` with it. */
export function runPioneer(source: WorldNode, site: ConstructionSite | undefined, creep: Creep): void {
  syncDelivery(creep);
  if (creep.memory.d) {
    if (site) runBuilding(source, site, source.id, creep);
  } else if (!source.source || !near(creep, source.source)) moveToward(creep, source, 1);
  else creep.harvest(source.source);
}

// =========================================================================
// 12. defence — guards and towers
// =========================================================================
/** Out of the reach of the keepers of this room, healing nothing and doing no work. */
export function runFromKeepers(creep: Creep): void {
  const peril = perilIn(creep.room.name);
  if (peril) stepAway(creep, peril.from, KEEPER_REACH + 1);
}

/** From here on a raider's nearness makes a tile dearer, up to this much beside it. */
const RAIDER_BERTH = 6;
const RAIDER_COST = 60;

/** Off to the nearest room without a raid, round the raiders, to wait there clear of the border. */
export function runEvacuation(creep: Creep): void {
  const { room, pos } = creep;
  creep.memory.arrived = false;
  if (!roomRaided(room.name)) {
    if (Math.min(pos.x, pos.y, 49 - pos.x, 49 - pos.y) < 4) stepOffBorder(creep, { reusePath: 0 });
    return;
  }
  const shut = (name: string): boolean => isClosed(name) || isGuarded(name) || roomRaided(name);
  const ways = Object.entries(Game.map.describeExits(room.name) ?? {});
  const open = ways.filter(([, name]) => name && !shut(name));
  const exits = open.reduce<RoomPosition[]>((all, [dir]) => all.concat(room.find(Number(dir) as ExitConstant)), []);
  const foes = raidersIn(room.name).map(c => c.pos);
  const { path } = PathFinder.search(
    pos,
    (exits.length > 0 ? exits : room.find(FIND_EXIT)).map(exit => ({ pos: exit, range: 0 })),
    {
      maxRooms: 1,
      plainCost: 2,
      swampCost: 10,
      roomCallback: () => {
        const costs = new PathFinder.CostMatrix();
        const terrain = room.getTerrain();
        for (const foe of foes)
          for (let x = Math.max(0, foe.x - RAIDER_BERTH); x <= Math.min(49, foe.x + RAIDER_BERTH); x++)
            for (let y = Math.max(0, foe.y - RAIDER_BERTH); y <= Math.min(49, foe.y + RAIDER_BERTH); y++) {
              if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
              const cost = Math.ceil((RAIDER_COST * (RAIDER_BERTH + 1 - range(x, y, foe.x, foe.y))) / RAIDER_BERTH);
              costs.set(x, y, Math.max(costs.get(x, y), cost));
            }
        blockStructures(room, costs);
        return costs;
      }
    }
  );
  if (path.length > 0) creep.move(pos.getDirectionTo(path[0]));
}

/** Out of a raided room, and off its border. */
export function runRetreat(home: WorldNode, raided: string, creep: Creep): void {
  const { x, y } = creep.pos;
  creep.memory.arrived = false;
  if (creep.room.name === raided || Math.min(x, y, 49 - x, 49 - y) < 4) moveToward(creep, home, 3);
}

// =========================================================================
// Hub/storage link keeper — parked at spawn/storage with a paired hub link:
//   1. Refills spawn/extensions FIRST (heartbeat safety).
//   2. Feeds spawn.link from storage/container when controllerLink needs energy
//      (so link:spawn->ctrl replaces the bridge hauler!).
//   3. Drains spawn.link into storage/container by default so incoming links never block.
// =========================================================================
export function runHubKeeper(hubNode: WorldNode, ctrlNode: WorldNode | undefined, creep: Creep): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", hubNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  if (creep.room.name !== hubNode.room) {
    moveToward(creep, hubNode, 2);
    return done();
  }
  if (!creep.memory.arrived && nodeRange(creep, hubNode) <= 2) {
    deliveredTtl = markArrived(creep);
  }

  const carried = creep.store[RESOURCE_ENERGY];
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const link = hubNode.link;
  const store =
    hubNode.stores?.find(s => s.structureType === STRUCTURE_STORAGE) ??
    hubNode.stores?.find(s => s.structureType === STRUCTURE_CONTAINER);
  // A live filler owns the extensions.
  const refills = hubNode.filler ? hubNode.refills?.filter(r => r.structureType === STRUCTURE_SPAWN) : hubNode.refills;

  // 1. Always keep spawn & extensions topped off.
  if (refills && refills.length > 0) {
    if (carried > 0) {
      output = moveOrTransfer(creep, nearest(creep, refills)!.item, carried, { reusePath: 4 }, "after");
    } else if (!takeEnergyAt(creep, hubNode, 1).found) {
      moveToward(creep, hubNode, 1);
    }
    return done();
  }

  const ctrlLinkNeeds = Boolean(link && ctrlNode?.link && ctrlNode.link.store.getFreeCapacity(RESOURCE_ENERGY) >= 400);

  const holdAtHub = (): void => {
    if (nodeRange(creep, hubNode) > 2) moveToward(creep, hubNode, 2, { reusePath: 4 });
    else stepOffExit(creep, hubNode, { reusePath: 4 });
  };

  // 2. Demand mode: feed hub link from storage/container to shoot to controllerLink.
  //    Do NOT fall through to drain mode when link is full — wait for runLink to fire!
  // With a filler alive the bank keeps what the extensions still need.
  const reserved = hubNode.filler ? heldForBodies(hubNode) : 0;
  if (ctrlLinkNeeds && link && store && store.store[RESOURCE_ENERGY] > reserved) {
    if (link.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
      holdAtHub();
      return done();
    }
    if (carried > 0) {
      output = moveOrTransfer(creep, link, carried, { reusePath: 4 }, "after");
    } else if (store.store[RESOURCE_ENERGY] > 0) {
      moveOrWithdraw(creep, store, 4);
    } else {
      holdAtHub();
    }
    return done();
  }

  // 3. Default drain mode: keep hub link empty into storage/container so incoming links never block.
  if (link && store) {
    if (carried > 0) {
      output = moveOrTransfer(creep, store, carried, { reusePath: 4 }, "after");
    } else if (link.store[RESOURCE_ENERGY] > 0 && free > 0) {
      moveOrWithdraw(creep, link, 4);
    } else {
      holdAtHub();
    }
    return done();
  }

  return runHauling(hubNode, hubNode, creep);
}

// =========================================================================
// 9. fill — the extension filler. Fixed circuit: bank -> out along a sac -> back.
// ==================================================================}

// =========================================================================
// 10. teller
function tileBlocked(room: Room, x: number, y: number, blocked: Set<number>): boolean {
  if (blocked.has(x * 50 + y)) return true;
  return room
    .lookForAt(LOOK_CREEPS, x, y)
    .some(c => c.my && (c.getActiveBodyparts(MOVE) === 0 || (Boolean(c.memory.arrived) && isMineJob(c.memory.job))));
}

/** The sac whose path leads home from here, if every tile of the way is open. */
function openLaneHome(creep: Creep, sacs: Sac[], blocked: Set<number>): Sac | undefined {
  return sacs.find(s => {
    const here = s.path.findIndex(t => t.x === creep.pos.x && t.y === creep.pos.y);
    return here > 0 && s.path.slice(0, here).every(t => !tileBlocked(creep.room, t.x, t.y, blocked));
  });
}

/** One step along the sac path toward `path[goal]`; pathfinds only when off it. */
function followPath(
  creep: Creep,
  sac: Sac,
  goal: number,
  blocked: Set<number>,
  room: string,
  fallback?: { x: number; y: number; room: string }
): void {
  const here = sac.path.findIndex(t => t.x === creep.pos.x && t.y === creep.pos.y);
  if (here === goal) return;
  if (here >= 0) {
    const next = sac.path[here + Math.sign(goal - here)];
    if (!tileBlocked(creep.room, next.x, next.y, blocked)) {
      creep.move(STEPS[`${next.x - creep.pos.x},${next.y - creep.pos.y}`]);
      return;
    }
  }
  if (fallback) {
    moveToward(creep, fallback, 1, { reusePath: 5 });
    return;
  }
  // Off the circuit: rejoin it at the bank end.
  const isObstacleAt = (t: { x: number; y: number }): boolean =>
    blocked.has(t.x * 50 + t.y) ||
    creep.room.lookForAt(LOOK_STRUCTURES, t.x, t.y).some(s => isObstacle(s.structureType));
  let join = here < 0 ? 0 : goal;
  if (here < 0) {
    const step = goal >= join ? 1 : -1;
    while (join !== goal && isObstacleAt(sac.path[join])) join += step;
  }
  if (isObstacleAt(sac.path[join])) return;
  creep.moveTo(new RoomPosition(sac.path[join].x, sac.path[join].y, room), { reusePath: 5 });
}

interface FillerPeer {
  x: number;
  y: number;
  energy: number;
  slot?: number;
  toSpawn?: boolean;
  /** Still taking energy on, not yet bringing it out. */
  loading?: boolean;
  hasRoom?: boolean;
}

/** Head for the next refill: the spawn, then sac by sac from the mouth out, then strays. */
function walkToRefill(
  creep: Creep,
  hub: WorldNode,
  sacs: Sac[],
  blocked: Set<number>,
  needy: Refill[],
  slot: number,
  peers: FillerPeer[]
): void {
  const hasExt = needy.some(r => r.structureType === STRUCTURE_EXTENSION);
  const spawn = needy.find(
    r => r.structureType === STRUCTURE_SPAWN && (!hasExt || r.store.getFreeCapacity(RESOURCE_ENERGY) >= 50)
  );
  if (spawn) {
    const spawnDist = (x: number, y: number, toSpawn: boolean): number => {
      if (!toSpawn) {
        for (const s of sacs) {
          const idx = s.path.findIndex(t => t.x === x && t.y === y);
          if (idx > 0) return idx + range(s.path[0].x, s.path[0].y, spawn.pos.x, spawn.pos.y);
        }
      }
      return range(x, y, spawn.pos.x, spawn.pos.y);
    };
    const myCommitted = Boolean(creep.memory.toSpawn);
    const myD = spawnDist(creep.pos.x, creep.pos.y, myCommitted);
    const peerCloser = peers.some(p => {
      if (p.energy <= 0) return false;
      const peerCommitted = Boolean(p.toSpawn);
      const pd = spawnDist(p.x, p.y, peerCommitted);
      if (pd !== myD) return pd < myD;
      if (peerCommitted !== myCommitted) return peerCommitted;
      return (p.slot ?? Infinity) < slot;
    });
    if (!peerCloser) {
      // Out on a spine, come back down it first. Once the leg to the spawn has
      // started it is kept, or a route over another sac's path would flip it back.
      const out = creep.memory.toSpawn ? undefined : openLaneHome(creep, sacs, blocked);
      if (out) followPath(creep, out, 0, blocked, hub.room, { x: spawn.pos.x, y: spawn.pos.y, room: hub.room });
      else {
        creep.memory.toSpawn = true;
        creep.moveTo(spawn, { reusePath: 5 });
      }
      return;
    }
  }
  creep.memory.toSpawn = false;
  const byTile = new Map(needy.map(r => [r.pos.x * 50 + r.pos.y, r]));
  const peerBusyAt = (t: { x: number; y: number }): boolean =>
    peers.some(p => p.energy > 0 && range(p.x, p.y, t.x, t.y) <= 1);
  let unreachable: Set<Refill> | undefined;
  const tryMoveRefill = (target: Refill): boolean => {
    if (typeof creep.pos.findPathTo !== "function") {
      return creep.moveTo(target, { range: 1, maxRooms: 1, reusePath: 1 }) !== ERR_NO_PATH;
    }
    const path = creep.pos.findPathTo(target, { range: 1, maxRooms: 1 });
    if (path.length === 0) return false;
    const end = path[path.length - 1];
    if (range(end.x, end.y, target.pos.x, target.pos.y) > 1) return false;
    return creep.moveTo(target, { range: 1, maxRooms: 1, reusePath: 1 }) !== ERR_NO_PATH;
  };
  for (const allowBusy of [false, true]) {
    for (let k = 0; k < sacs.length; k++) {
      const sac = sacs[(k + slot) % sacs.length];
      for (const t of sac.extensions) {
        const ext = byTile.get(t.x * 50 + t.y);
        if (!ext || unreachable?.has(ext) || (!allowBusy && peerBusyAt(t))) continue;
        const goal = sac.path.findIndex(p => range(p.x, p.y, t.x, t.y) <= 1);
        const open = goal >= 0 && sac.path.slice(0, goal + 1).every(p => !tileBlocked(creep.room, p.x, p.y, blocked));
        if (open) {
          followPath(creep, sac, goal, blocked, hub.room);
          return;
        }
        if (tryMoveRefill(ext)) return;
        if (!unreachable) unreachable = new Set();
        unreachable.add(ext);
      }
    }
  }
  const candidates = unreachable ? needy.filter(r => !unreachable!.has(r)) : needy;
  if (candidates.length === 0) return;
  const activePeers = peers.filter(p => p.energy > 0);
  const unclaimed =
    activePeers.length > 0
      ? candidates.filter(r => {
          const myD = range(creep.pos.x, creep.pos.y, r.pos.x, r.pos.y);
          return !activePeers.some(p => range(p.x, p.y, r.pos.x, r.pos.y) < myD);
        })
      : candidates;
  const best = nearest(creep, unclaimed)?.item ?? nearest(creep, candidates)?.item ?? candidates[0];
  if (!tryMoveRefill(best)) {
    const restUnclaimed = unclaimed.filter(r => r !== best);
    const restAll = candidates.filter(r => r !== best);
    const reachable =
      (restUnclaimed.length > 0 ? creep.pos.findClosestByPath(restUnclaimed) : null) ??
      (restAll.length > 0 ? creep.pos.findClosestByPath(restAll) : null);
    if (reachable) creep.moveTo(reachable, { reusePath: 5 });
  }
}

/** What the filler draws on: the storage, else the bank tile. While a storage
 * site blocks that tile there is no bank, and it takes what lies by the spawn. */
function fillerSupply(hub: WorldNode, creep: Creep) {
  const bank = hub.bank;
  const storage = storageOf(hub);
  const onBank = (p: { pos: RoomPosition }): boolean => !bank || (p.pos.x === bank.x && p.pos.y === bank.y);
  const closest = <T extends { pos: RoomPosition }>(items: T[]): T | undefined =>
    items.sort((a, b) => creep.pos.getRangeTo(a.pos) - creep.pos.getRangeTo(b.pos))[0];
  const bankPile = storage ? undefined : closest((hub.piles ?? []).filter(p => onBank(p) && p.amount > 0));
  const bankStore =
    storage && storage.store[RESOURCE_ENERGY] > 0
      ? storage
      : closest((hub.stores ?? []).filter(s => onBank(s) && s.store[RESOURCE_ENERGY] > 0));
  const fallbackPile =
    !storage && !bankPile && !bankStore ? closest((hub.piles ?? []).filter(p => p.amount > 0)) : undefined;
  const fallbackStore =
    !storage && !bankPile && !bankStore && !fallbackPile
      ? closest((hub.stores ?? []).filter(s => s.store[RESOURCE_ENERGY] > 0))
      : undefined;
  const pile = bankPile ?? fallbackPile;
  const store = bankStore ?? fallbackStore;
  const at: { x: number; y: number } =
    storage?.pos ?? fallbackPile?.pos ?? fallbackStore?.pos ?? bank ?? pile?.pos ?? store?.pos ?? hub;
  return { pile, store, at };
}

export function runFilling(
  hub: WorldNode,
  sacs: Sac[],
  blocked: Set<number>,
  creep: Creep,
  slot = 0,
  peers: FillerPeer[] = []
): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", hub.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  if (creep.room.name !== hub.room) {
    moveToward(creep, hub, 2);
    return done();
  }
  const { pile, store, at } = fillerSupply(hub, creep);

  const carried = creep.store[RESOURCE_ENERGY];
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const needy = hub.refills ?? [];
  const need = refillNeed(hub);
  const minLoad = Math.min(cap, Math.max(50, Math.ceil(cap / 2)));
  const urgentSpawn = needy.some(
    r => r.structureType === STRUCTURE_SPAWN && r.store.getFreeCapacity(RESOURCE_ENERGY) >= 50
  );

  if (carried === 0) creep.memory.d = false;
  if (
    free === 0 ||
    (need > 0 && (carried >= need || (!pile && !store && (carried >= minLoad || (urgentSpawn && carried >= 50)))))
  ) {
    creep.memory.d = true;
  }

  const atBank = range(creep.pos.x, creep.pos.y, at.x, at.y) <= 1;
  if (atBank) deliveredTtl = markArrived(creep);

  /** Another filler still loads from a bank with too little for both: take a free tile there or stay, or the two trade places for good. */
  const waitForBank = (): boolean => {
    const scarce = (pile?.amount ?? 0) + (store?.store[RESOURCE_ENERGY] ?? 0) < cap;
    const taken = peers.some(
      p =>
        p.hasRoom &&
        (needy.length === 0 || p.loading) &&
        range(p.x, p.y, at.x, at.y) <= 1 &&
        range(p.x, p.y, creep.pos.x, creep.pos.y) <= 1
    );
    if (!scarce || !taken) return false;
    const terrain = creep.room.getTerrain();
    for (let x = at.x - 1; x <= at.x + 1; x++) {
      for (let y = at.y - 1; y <= at.y + 1; y++) {
        if (range(x, y, creep.pos.x, creep.pos.y) > 1 || terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
        if (blocked.has(x * 50 + y) || creep.room.lookForAt(LOOK_CREEPS, x, y).length > 0) continue;
        creep.move(creep.pos.getDirectionTo(x, y));
        return true;
      }
    }
    return true;
  };

  const goHome = (): void => {
    if (atBank || waitForBank()) return;
    const homeTarget = { x: at.x, y: at.y, room: hub.room };
    const sac = openLaneHome(creep, sacs, blocked);
    if (sac) followPath(creep, sac, 0, blocked, hub.room, homeTarget);
    else moveToward(creep, homeTarget, 1);
  };

  const ttl = creep.ticksToLive ?? CREEP_LIFE_TIME;
  let retireEmpty = ttl <= 2;
  let flushDepositAfterTransfer: { pos: RoomPosition } | undefined;
  if (ttl <= 54) {
    const storage = storageOf(hub);
    const bankPos = hub.bank;
    const deposit =
      storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0
        ? storage
        : hub.stores?.find(
            s =>
              (!bankPos || (s.pos.x === bankPos.x && s.pos.y === bankPos.y)) &&
              s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
          );
    const depositPos = deposit?.pos ?? at;
    const distToDeposit = range(creep.pos.x, creep.pos.y, depositPos.x, depositPos.y);
    const idleThreshold = Math.max(10, distToDeposit + 4);
    const hasAdjNeedy = needy.some(r => near(creep, r));
    const minNeedyDist = needy.reduce(
      (min, r) => Math.min(min, range(creep.pos.x, creep.pos.y, r.pos.x, r.pos.y)),
      Infinity
    );
    const noNeedyReachable = needy.length > 0 && minNeedyDist > Math.max(1, ttl - 1);
    const lowTtlForLoad = needy.length > 0 && ttl <= distToDeposit + Math.max(0, minNeedyDist - 1) * 2 + 2;
    const mustReturn = Boolean(deposit) && carried > 0 && ttl <= distToDeposit + 4;
    retireEmpty =
      ttl <= 2 ||
      (needy.length === 0 && ttl <= idleThreshold) ||
      (carried === 0 && (noNeedyReachable || lowTtlForLoad));
    const flushToDeposit =
      Boolean(deposit) &&
      carried > 0 &&
      ((needy.length === 0 && ttl <= idleThreshold) || noNeedyReachable || (mustReturn && !hasAdjNeedy));
    if (mustReturn && hasAdjNeedy) flushDepositAfterTransfer = deposit;
    if (flushToDeposit) {
      creep.memory.toSpawn = false;
      creep.memory.d = false;
      if (near(creep, deposit!)) creep.transfer(deposit!, RESOURCE_ENERGY);
      else if (!atBank && range(deposit!.pos.x, deposit!.pos.y, at.x, at.y) <= 1) goHome();
      else moveToward(creep, { x: deposit!.pos.x, y: deposit!.pos.y, room: hub.room }, 1);
      return done();
    }
    if (ttl <= 2 && carried > 0 && deposit && near(creep, deposit)) {
      const adj = needy.find(r => near(creep, r));
      const adjFree = adj?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
      if (
        (ttl <= 1 && adjFree < carried) ||
        (ttl === 2 && needy.every(r => range(creep.pos.x, creep.pos.y, r.pos.x, r.pos.y) > ttl))
      ) {
        creep.memory.toSpawn = false;
        creep.transfer(deposit, RESOURCE_ENERGY);
        return done();
      }
    }
  }
  if (retireEmpty && carried === 0) {
    creep.memory.retired = true;
    creep.memory.toSpawn = false;
    stepOffExit(creep, hub, { reusePath: 4 });
    return done();
  }

  // Loading; an idle filler also tops up here unless retiring.
  if (!retireEmpty && (!creep.memory.d || (needy.length === 0 && free > 0 && (pile || store)))) {
    creep.memory.toSpawn = false;
    let took = 0;
    let depleted = false;
    if (!atBank) goHome();
    else if (pile && near(creep, pile)) {
      if (creep.pickup(pile) === OK) {
        took = Math.min(free, pile.amount);
        depleted = pile.amount <= free && !store;
      }
    } else if (store && near(creep, store)) {
      if (creep.withdraw(store, RESOURCE_ENERGY) === OK) {
        took = Math.min(free, store.store[RESOURCE_ENERGY]);
        depleted = store.store[RESOURCE_ENERGY] <= free && !pile;
      }
    } else {
      stepOffExit(creep, hub, { reusePath: 4 });
    }
    if (took > 0 && needy.length > 0 && !needy.some(r => near(creep, r))) {
      const expected = Math.min(cap, carried + took);
      const willDepart =
        expected >= cap || expected >= need || (depleted && (expected >= minLoad || (urgentSpawn && expected >= 50)));
      if (willDepart) walkToRefill(creep, hub, sacs, blocked, needy, slot, peers);
    }
    return done();
  }

  const adjacent = needy.find(r => near(creep, r));
  let left = carried;
  let rest = needy;
  if (adjacent && creep.transfer(adjacent, RESOURCE_ENERGY) === OK) {
    output = Math.min(carried, adjacent.store.getFreeCapacity(RESOURCE_ENERGY));
    left -= output;
    rest = needy.filter(r => r !== adjacent);
  }

  // Transfer and move share a tick: step on as soon as nothing else is in reach.
  if (left === 0) goHome();
  else if (rest.length === 0) {
    creep.memory.toSpawn = false;
    const home = sacs[0];
    if (home && !adjacent) {
      const mTile = home.path[home.mouth];
      const terrain = creep.room.getTerrain();
      const isRoad = (x: number, y: number): boolean =>
        creep.room.lookForAt(LOOK_STRUCTURES, x, y).some(s => s.structureType === STRUCTURE_ROAD) ||
        creep.room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).some(s => s.structureType === STRUCTURE_ROAD);
      const canPark = (x: number, y: number): boolean =>
        x >= 1 &&
        x <= 48 &&
        y >= 1 &&
        y <= 48 &&
        terrain.get(x, y) !== TERRAIN_MASK_WALL &&
        !blocked.has(x * 50 + y) &&
        !isRoad(x, y);
      const occ = (x: number, y: number): boolean =>
        creep.room.lookForAt(LOOK_CREEPS, x, y).some(c => c.id !== creep.id);
      const nearMouth = (x: number, y: number): boolean => Boolean(mTile && range(x, y, mTile.x, mTile.y) <= 1);
      const nearBank = (x: number, y: number): boolean => range(x, y, at.x, at.y) <= 1;
      const pickPark = (
        anchors: { x: number; y: number }[],
        preferFirst: boolean
      ): { x: number; y: number } | undefined => {
        let best: { x: number; y: number; score: number } | undefined;
        for (let ai = 0; ai < anchors.length; ai++) {
          const anchor = anchors[ai];
          const prio = preferFirst && ai === 0 ? 0 : preferFirst ? 100 : 0;
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              const x = anchor.x + dx;
              const y = anchor.y + dy;
              if (!canPark(x, y) || occ(x, y)) continue;
              const d = range(creep.pos.x, creep.pos.y, x, y);
              const sw = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 10 : 0;
              const score = prio + d * 2 + sw;
              if (!best || score < best.score) best = { x, y, score };
            }
          }
        }
        return best;
      };

      let moved = false;
      if (mTile && canPark(mTile.x, mTile.y)) {
        if (creep.pos.x !== mTile.x || creep.pos.y !== mTile.y) {
          if (!occ(mTile.x, mTile.y)) {
            followPath(creep, home, home.mouth, blocked, hub.room);
            moved = true;
          } else if (!(canPark(creep.pos.x, creep.pos.y) && nearMouth(creep.pos.x, creep.pos.y))) {
            const park = pickPark([mTile, at], true);
            if (park) {
              moveToward(creep, { x: park.x, y: park.y, room: hub.room }, 0, { reusePath: 3 });
              moved = true;
            }
          }
        }
      } else if (
        !(
          canPark(creep.pos.x, creep.pos.y) &&
          (nearMouth(creep.pos.x, creep.pos.y) || nearBank(creep.pos.x, creep.pos.y))
        )
      ) {
        const park = pickPark(mTile ? [mTile, at] : [at], false);
        if (park) {
          moveToward(creep, { x: park.x, y: park.y, room: hub.room }, 0, { reusePath: 3 });
          moved = true;
        } else if (
          mTile &&
          (creep.pos.x !== mTile.x || creep.pos.y !== mTile.y) &&
          !(occ(mTile.x, mTile.y) && nearMouth(creep.pos.x, creep.pos.y))
        ) {
          followPath(creep, home, home.mouth, blocked, hub.room);
          moved = true;
        }
      }
      if (!moved) stepOffExit(creep, hub, { reusePath: 4 });
    } else {
      stepOffExit(creep, hub, { reusePath: 4 });
    }
  } else if (flushDepositAfterTransfer && !near(creep, flushDepositAfterTransfer)) {
    creep.memory.toSpawn = false;
    if (!atBank && range(flushDepositAfterTransfer.pos.x, flushDepositAfterTransfer.pos.y, at.x, at.y) <= 1) goHome();
    else
      moveToward(creep, { x: flushDepositAfterTransfer.pos.x, y: flushDepositAfterTransfer.pos.y, room: hub.room }, 1);
  } else if (!rest.some(r => near(creep, r))) {
    walkToRefill(creep, hub, sacs, blocked, rest, slot, peers);
  }
  return done();
}

// =========================================================================
// 10. teller
// Teller: stands on the core post for life (no MOVE). Fills the spawn, loads
// the core link from the bank while the controller link is low, and otherwise
// empties the core link into the bank.
// =========================================================================
export function runTeller(hubNode: WorldNode, ctrlNode: WorldNode | undefined, creep: Creep): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  const deliveredTtl = markArrived(creep);
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", hubNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  const link = hubNode.link && near(creep, hubNode.link) ? hubNode.link : undefined;
  const bank =
    hubNode.stores?.find(s => s.structureType === STRUCTURE_STORAGE && near(creep, s)) ??
    hubNode.stores?.find(s => near(creep, s));
  const spawn = hubNode.refills?.find(r => r.structureType === STRUCTURE_SPAWN && near(creep, r));
  const ctrlFree = ctrlNode?.link?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
  const hasInboundLinks = (hubNode.linkInflowEt ?? 0) > 0;
  const linkReady = !hasInboundLinks || (link?.cooldown ?? 0) <= 1;
  const ctrlTakes = Boolean(link && ctrlNode?.link && ctrlNode.linkFed && ctrlFree >= 400 && linkReady);
  const carried = creep.store[RESOURCE_ENERGY];
  const reserve = hubNode.filler ? heldForBodies(hubNode) : 0;
  const spare = (bank?.store[RESOURCE_ENERGY] ?? 0) - reserve;
  const aboveReserve = !hubNode.filler || reserve === 0 || (carried > 0 ? spare >= 0 : spare > 0);
  const feed = ctrlTakes && !hubNode.saving && aboveReserve;
  const linkHas = (link?.store[RESOURCE_ENERGY] ?? 0) > 0;
  const bankHas = (bank?.store[RESOURCE_ENERGY] ?? 0) > 0;
  const ttl = creep.ticksToLive ?? CREEP_LIFE_TIME;
  if (ttl <= 2 && carried === 0) creep.memory.retired = true;

  if (carried > 0) {
    const preferred = spawn ?? (feed ? link : bank);
    const prefFree = preferred?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
    const bankFree = bank?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
    const flushToBank =
      preferred !== bank &&
      Boolean(bank) &&
      bankFree > 0 &&
      ((ttl <= 1 && prefFree < carried) || (ttl === 2 && prefFree === 0));
    const to = flushToBank ? bank : preferred;
    const free = to?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
    if (to && free > 0 && creep.transfer(to, RESOURCE_ENERGY) === OK) {
      output = Math.min(carried, free);
      if (to === link) noteLinkInflow(link, output);
    }
  } else if (ttl > 2) {
    let from: StructureLink | StructureContainer | StructureStorage | StructureTerminal | undefined;
    let want: number | undefined;
    if (spawn) from = linkHas && (!feed || !bankHas) ? link : bankHas ? bank : undefined;
    else if (feed) {
      const linkFree = link!.store.getFreeCapacity(RESOURCE_ENERGY);
      if (bankHas && linkFree > 0) {
        const avail = reserve > 0 ? spare : Infinity;
        if (hasInboundLinks && creep.store.getCapacity(RESOURCE_ENERGY) >= 800) {
          const need = Math.min(
            creep.store.getFreeCapacity(RESOURCE_ENERGY),
            linkFree,
            avail,
            Math.max(400, ctrlFree + 30) - (link!.store[RESOURCE_ENERGY] ?? 0)
          );
          if (need > 0) {
            from = bank;
            want = need;
          }
        } else {
          from = bank;
          if (Number.isFinite(avail)) want = Math.min(creep.store.getFreeCapacity(RESOURCE_ENERGY), avail);
        }
      }
    } else if (linkHas && (!ctrlTakes || hubNode.saving || spare < 0)) from = link;
    if (from) creep.withdraw(from, RESOURCE_ENERGY, want);
  }
  return done();
}
