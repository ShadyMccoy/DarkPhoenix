import { BOOST_MULTS, BodyShape, boostMult } from "../../sizing";
import type { BoostInput, CreepOpType } from "../contract";
import { BoostSpec, boostMinerals, stepBoost } from "./react";
import { CARRY_CAP, haulRate, loadedTripTicks } from "../../primitives";
import {
  INTENT_CPU,
  biggestPile,
  bodyAmort,
  boostOf,
  crewed,
  haulPath,
  heldForBodies,
  invalidScore,
  isMineJob,
  isObstacle,
  isStationaryCreep,
  markArrived,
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
  stepOffExit,
  storageOf,
  storeRingFull,
  takeEnergyAt
} from "./shared";
import type { NodeGraph, OpScore, WorldNode } from "../types";
import { Report, amount } from "../flow";
import { linkExpectingShot, noteLinkInflow } from "./link";
import { moveToward } from "./move";
import { stepOffBusyTile } from "../traffic";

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

const BARE_CTRL_RELAX_AT = 7;

function betterBareSpot(
  a: { x: number; y: number; slots: number; amount: number; dCtrl: number; dCenter: number },
  b: { x: number; y: number; slots: number; amount: number; dCtrl: number; dCenter: number },
  byAmount: boolean
): boolean {
  if (byAmount && a.amount !== b.amount) return a.amount > b.amount;
  if (a.slots !== b.slots) return a.slots > b.slots;
  if (a.dCtrl !== b.dCtrl) return a.dCtrl < b.dCtrl;
  if (a.dCenter !== b.dCenter) return a.dCenter < b.dCenter;
  return a.x < b.x || (a.x === b.x && a.y < b.y);
}

function bareControllerDropSpot(
  room: Room,
  toNode: WorldNode,
  creep: Creep
): { x: number; y: number; room: string } | null {
  const terrain = Game.map.getRoomTerrain(room.name);
  const cx = toNode.x;
  const cy = toNode.y;
  const open = new Uint8Array(49);
  for (let gx = 0; gx < 7; gx++) {
    const x = cx - 3 + gx;
    if (x <= 0 || x >= 49) continue;
    for (let gy = 0; gy < 7; gy++) {
      const y = cy - 3 + gy;
      if (y <= 0 || y >= 49) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (room.lookForAt(LOOK_STRUCTURES, x, y).some(s => isObstacle(s.structureType))) continue;
      open[gx * 7 + gy] = 1;
    }
  }
  const pileAt = new Map<number, number>();
  for (const p of toNode.piles ?? []) {
    if (p.amount <= 0 || range(p.pos.x, p.pos.y, cx, cy) > 2) continue;
    const key = p.pos.x * 50 + p.pos.y;
    pileAt.set(key, (pileAt.get(key) ?? 0) + p.amount);
  }
  const cands: { x: number; y: number; slots: number; amount: number; dCtrl: number; dCenter: number }[] = [];
  let maxSlots = -1;
  for (let gx = 1; gx <= 5; gx++) {
    const x = cx - 3 + gx;
    for (let gy = 1; gy <= 5; gy++) {
      const y = cy - 3 + gy;
      if (!open[gx * 7 + gy]) continue;
      const occ = room.lookForAt(LOOK_CREEPS, x, y)[0];
      if (occ && occ.id !== creep.id && isStationaryCreep(occ)) continue;
      let slots = 0;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (dx === 0 && dy === 0) continue;
          if (open[(gx + dx) * 7 + (gy + dy)]) slots++;
        }
      }
      if (slots > maxSlots) maxSlots = slots;
      cands.push({
        x,
        y,
        slots,
        amount: pileAt.get(x * 50 + y) ?? 0,
        dCtrl: range(x, y, cx, cy),
        dCenter: Math.abs(x - 25) + Math.abs(y - 25)
      });
    }
  }
  if (cands.length === 0) return null;
  const minPileSlots = maxSlots >= BARE_CTRL_RELAX_AT ? maxSlots - 1 : maxSlots;
  let bestPile: (typeof cands)[number] | null = null;
  let bestOpen: (typeof cands)[number] | null = null;
  for (const c of cands) {
    if (c.amount > 0 && c.slots >= minPileSlots && (!bestPile || betterBareSpot(c, bestPile, true))) bestPile = c;
    if (!bestOpen || betterBareSpot(c, bestOpen, false)) bestOpen = c;
  }
  const chosen = bestPile ?? bestOpen;
  return chosen ? { x: chosen.x, y: chosen.y, room: room.name } : null;
}

function controllerDropTarget(
  room: Room,
  toNode: WorldNode,
  creep: Creep,
  ringFull: boolean,
  anchorStore: NonNullable<WorldNode["stores"]>[number] | undefined
): { x: number; y: number; room: string } | null {
  if (ringFull) {
    const existingPile = toNode.piles?.find(p => {
      if (p.amount <= 0 || range(p.pos.x, p.pos.y, toNode.x, toNode.y) > 2) return false;
      if (anchorStore && range(p.pos.x, p.pos.y, anchorStore.pos.x, anchorStore.pos.y) < 2) return false;
      const occ = room.lookForAt(LOOK_CREEPS, p.pos.x, p.pos.y)[0];
      return !occ || occ.id === creep.id || !isStationaryCreep(occ);
    });
    return existingPile ? { x: existingPile.pos.x, y: existingPile.pos.y, room: room.name } : null;
  }
  if (anchorStore || toNode.link) return controllerDropSpot(room, toNode, creep);
  return bareControllerDropSpot(room, toNode, creep);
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

export function boostMultFor(kind: keyof typeof BOOST_MULTS, boost?: BoostInput): number {
  let mult = 1;
  for (const m of boostMinerals(boost)) mult = Math.max(mult, boostMult(kind, m));
  return mult;
}

// =========================================================================
// 3. hauling — moves energy fromNode -> toNode (spawn refills first!)
// =========================================================================
export function scoreHaul(
  body: BodyShape,
  dist: number,
  arrivalTtl: number,
  maxFlow: number,
  boost?: BoostInput
): OpScore {
  if (arrivalTtl <= 0 || body.carry <= 0) return invalidScore("no arrival ttl or CARRY");
  const d = Math.max(dist, 1);
  const carryMult = boostMultFor("carry", boost);
  const moveMult = boostMultFor("move", boost);
  let rate = haulRate(body.carry, d);
  if (carryMult !== 1 || moveMult !== 1) {
    const loaded = body.move > 0 ? Math.max(1, Math.ceil((body.work + body.carry) / (body.move * moveMult))) : 1;
    const empty = body.move > 0 ? Math.max(1, Math.ceil(body.work / (body.move * moveMult))) : 1;
    rate = (body.carry * CARRY_CAP * carryMult) / (d * (loaded + empty));
  }
  const gross = Math.min(rate, maxFlow);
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

const HAUL_OPTS_PLAIN: Record<number, MoveToOpts> = {
  4: { reusePath: 4 },
  5: { reusePath: 15 },
  8: { reusePath: 20 },
  10: { reusePath: 25 }
};
const HAUL_OPTS_HEAVY: Record<number, MoveToOpts> = {
  4: { reusePath: 4, plainCost: 5, swampCost: 25 },
  5: { reusePath: 15, plainCost: 5, swampCost: 25 },
  8: { reusePath: 20, plainCost: 5, swampCost: 25 },
  10: { reusePath: 25, plainCost: 5, swampCost: 25 }
};
const HAUL_OPTS_LIGHT: Record<number, MoveToOpts> = {
  4: { reusePath: 4, ignoreRoads: true, plainCost: 2, swampCost: 2 },
  5: { reusePath: 15, ignoreRoads: true, plainCost: 2, swampCost: 2 },
  8: { reusePath: 20, ignoreRoads: true, plainCost: 2, swampCost: 2 },
  10: { reusePath: 25, ignoreRoads: true, plainCost: 2, swampCost: 2 }
};

export function runHauling(
  fromNode: WorldNode,
  toNode: WorldNode,
  creep: Creep,
  tripTicks = 0,
  roundTripTicks = tripTicks,
  leave = 0,
  boost?: BoostSpec,
  initWork?: number,
  initMove?: number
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
  if (stepBoost(creep, boost, boost?.labNode?.labs, boost?.labNode?.posts)) return done();

  const carried = creep.store[RESOURCE_ENERGY];
  let capValue: number | undefined;
  const getCap = (): number => capValue ?? (capValue = creep.store.getCapacity(RESOURCE_ENERGY));
  let freeValue: number | undefined;
  const getFree = (): number => freeValue ?? (freeValue = creep.store.getFreeCapacity(RESOURCE_ENERGY));
  let workParts = initWork;
  let moveParts = initMove;
  const haulMoveOpts = (reusePath: number, expectedEnergy: number | undefined = carried): MoveToOpts => {
    const energy = expectedEnergy ?? 0;
    const used = Math.ceil(energy / 50);
    if (workParts === undefined) workParts = creep.getActiveBodyparts(WORK);
    if (moveParts === undefined) moveParts = creep.getActiveBodyparts(MOVE);
    if (workParts + used > moveParts) return HAUL_OPTS_HEAVY[reusePath] ?? { reusePath, plainCost: 5, swampCost: 25 };
    if (used === 0 && moveParts > 0 && workParts * 5 <= moveParts) {
      return HAUL_OPTS_LIGHT[reusePath] ?? { reusePath, ignoreRoads: true, plainCost: 2, swampCost: 2 };
    }
    return HAUL_OPTS_PLAIN[reusePath] ?? { reusePath };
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
    if (wasRetired && !localTender && toNode.kind !== "relay") creep.memory.recycle = true;
  } else if (creep.memory.retired && carried === 0 && !lastTrip && !noRoundTrip) {
    delete creep.memory.retired;
    delete creep.memory.recycle;
  }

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
    if (range(creep.pos.x, creep.pos.y, hubTermStorageVal.pos.x, hubTermStorageVal.pos.y) > 2) {
      moveToPos(creep, hubTermStorageVal, 2, haulMoveOpts(10));
    } else {
      stepOffBusyTile(creep);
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
      const target = controllerDropTarget(creep.room, toNode, creep, deliveryRingFull, anchorStore);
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
    if (ctrlCont && !ringFull && fromNode.room === toNode.room) {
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
    const target = controllerDropTarget(creep.room, toNode, creep, ringFull, anchorStore);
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

  const ctrlFree = ctrlNode?.link?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
  const hasInboundLinks = (hubNode.linkInflowEt ?? 0) > 0;
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const preloadLead = cap >= 800 ? 1 : Math.min(4, Math.ceil(800 / Math.max(50, cap)) * 2);
  const ctrlLinkNeeds = Boolean(
    link &&
      ctrlNode?.link &&
      (hasInboundLinks
        ? ctrlFree >= 400 && (link.cooldown ?? 0) <= preloadLead
        : ctrlFree >= 400 || (link.cooldown ?? 0) > 0)
  );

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
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const preloadLead = cap >= 800 ? 1 : Math.min(4, Math.ceil(800 / Math.max(50, cap)) * 2);
  const linkReady = !hasInboundLinks || (link?.cooldown ?? 0) <= preloadLead;
  const ctrlTakes = Boolean(
    link &&
      ctrlNode?.link &&
      ctrlNode.linkFed &&
      linkReady &&
      (ctrlFree >= 400 || (!hasInboundLinks && (link.cooldown ?? 0) > 0))
  );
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

interface BodyStats {
  work: number;
  carry: number;
  move: number;
  effMove: number;
}

interface BodyStatsEntry {
  stats: BodyStats;
  bodyLen: number;
  hitsMax: number;
}

const bodyStatsCache = new Map<string, BodyStatsEntry>();
let bodyStatsPruneAt = 0;

function pruneBodyStats(): void {
  if (typeof Game === "undefined" || !Game.creeps) return;
  const liveIds = new Set<string>();
  for (const name in Game.creeps) {
    const id = Game.creeps[name]?.id;
    if (id) liveIds.add(id);
  }
  for (const key of bodyStatsCache.keys()) {
    if (!liveIds.has(key) && !(key in Game.creeps)) bodyStatsCache.delete(key);
  }
}

function bodyStats(creep: Creep, allowCache = true): BodyStats {
  const body = creep.body;
  const bodyLen = body ? body.length : 0;
  if (bodyLen === 0) {
    const activeMove = creep.getActiveBodyparts(MOVE);
    return {
      work: creep.getActiveBodyparts(WORK),
      carry: creep.getActiveBodyparts(CARRY),
      move: activeMove,
      effMove: activeMove
    };
  }
  const key = creep.id || creep.name;
  const hits = creep.hits;
  const hitsMax = creep.hitsMax;
  const healthy = typeof hits === "number" && typeof hitsMax === "number" && hits === hitsMax;
  if (allowCache && healthy && key) {
    const cached = bodyStatsCache.get(key);
    if (cached && cached.bodyLen === bodyLen && cached.hitsMax === hitsMax) {
      return cached.stats;
    }
  } else if (!allowCache && key) {
    bodyStatsCache.delete(key);
  }
  let work = 0;
  let carry = 0;
  let moves = 0;
  let effMove = 0;
  let boosted = false;
  for (let idx = 0; idx < bodyLen; idx++) {
    const p = body[idx];
    if (p.hits <= 0) continue;
    const t = p.type;
    if (t === WORK) work++;
    else if (t === CARRY) carry++;
    else if (t === MOVE) {
      moves++;
      const mult = p.boost ? boostOf(p).fatigue : undefined;
      if (mult && mult > 1) {
        effMove += mult;
        boosted = true;
      } else {
        effMove += 1;
      }
    }
  }
  const stats: BodyStats = { work, carry, move: moves, effMove: boosted ? effMove : moves };
  if (allowCache && healthy && key) {
    if (typeof Game !== "undefined" && bodyStatsCache.size > 200 && Game.time >= bodyStatsPruneAt) {
      bodyStatsPruneAt = Game.time + 50;
      pruneBodyStats();
    }
    bodyStatsCache.set(key, { stats, bodyLen, hitsMax });
  }
  return stats;
}

export function haulRun(
  graph: NodeGraph,
  i: { supply: { at: string }; toNodeId: string; dist: number; leave?: number; boost?: BoostInput },
  creep: Creep,
  roaded: boolean,
  tiles: number
): Report<"energy"> | null {
  const from = graph.nodes[i.supply.at];
  const sink = graph.nodes[i.toNodeId];
  if (!from || !sink) return null;
  const hub = graph.spawnNode;
  const to = hub?.saving && hub.broke && from.kind === "source" && sink.kind === "controller" ? hub : sink;
  if (from.id === to.id && from.kind === "spawn" && from.link) {
    const ctrl = graph.controllerNode ?? undefined;
    return creep.getActiveBodyparts(MOVE) === 0 ? runTeller(from, ctrl, creep) : runHubKeeper(from, ctrl, creep);
  }
  const edge = from.edges?.[to.id];
  const hasEdge = edge !== undefined && edge.dist > 0 && i.dist >= edge.dist;
  const excess = hasEdge ? i.dist - edge.dist : 0;
  const loadedEdge = hasEdge ? (edge.dist > edge.steps ? 2 * edge.dist - edge.steps : edge.steps) : undefined;
  const steps =
    !roaded && loadedEdge !== undefined
      ? Math.max(1, loadedEdge + excess - 1)
      : roaded && tiles > 0
      ? tiles
      : Math.max(1, i.dist - 1);
  const { work, carry, move, effMove } = bodyStats(creep, !i.boost);
  const wait = effMove > 0 && creep.fatigue > 0 ? Math.ceil(creep.fatigue / (2 * effMove)) : 0;
  const unpavedExtra = roaded && hasEdge && edge.dist > edge.steps ? 2 * (edge.dist - edge.steps) : 0;
  const loadedTicks = loadedTripTicks(work, carry, effMove, steps, roaded) + unpavedExtra;
  const emptyPace = effMove <= 0 ? 1 : Math.max(1, Math.ceil(work / (effMove * (roaded ? 2 : 1))));
  const emptySteps =
    !roaded && hasEdge
      ? Math.max(1, edge.steps + excess - 1)
      : roaded && work * 5 <= move
      ? Math.max(1, Math.min(steps, i.dist - 1))
      : steps;
  const tripTicks = wait + loadedTicks;
  const roundTripTicks = wait + emptySteps * emptyPace + loadedTicks;
  const labNode = i.boost?.labNodeId ? graph.nodes[i.boost.labNodeId] : graph.labNode ?? undefined;
  const boost = i.boost && labNode ? { mineral: i.boost.mineral, minerals: i.boost.minerals, labNode } : undefined;
  return runHauling(from, to, creep, tripTicks, roundTripTicks, i.leave ?? 0, boost, work, move);
}

export const haulOp: CreepOpType<"haul"> = {
  actor: "creep",
  traits: { domain: "logistics" },
  station: i => i.supply.at,
  id: i => `haul:${haulPath(i)}`,
  score: i =>
    crewed(
      "energy",
      i.toNodeId,
      i.crew,
      ttl => scoreHaul(i.crew.body, i.dist, ttl, i.supply.rate, i.boost),
      i.supply.rate,
      i.supply
    ),
  run: ({ graph }, i, creep) => haulRun(graph, i, creep, false, 0)
};
