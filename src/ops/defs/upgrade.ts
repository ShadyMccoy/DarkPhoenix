import { BoostSpec, stepBoost } from "./react";
import {
  RELAY_SHOT_MIN,
  boostOf,
  crewed,
  heldForBodies,
  isObstacle,
  linkUnderstaffed,
  markArrived,
  moveOrWithdraw,
  near,
  nowCpu,
  pickupTargetAt,
  range,
  roadMoveOpts,
  signIfOther,
  storageOf,
  takeEnergyAt
} from "./shared";
import { Report, amount } from "../flow";
import type { CreepOpType } from "../contract";
import { UPGRADE_POWER } from "../../primitives";
import type { WorldNode } from "../types";
import { moveToward } from "./move";
import { scoreUpgrade } from "../upgradeScore";

function hasAdjacentUpgradeEnergy(creep: Creep, node: WorldNode): boolean {
  if (creep.room.name !== node.room) return false;
  if (
    node.kind !== "source" &&
    !node.post &&
    node.link &&
    node.link.store[RESOURCE_ENERGY] > 0 &&
    near(creep, node.link)
  ) {
    return true;
  }
  const piles = node.piles;
  if (piles) {
    for (const p of piles) {
      if (p.amount > 0 && near(creep, p)) return true;
    }
  }
  const stores = node.stores;
  if (stores) {
    for (const s of stores) {
      if (s.store[RESOURCE_ENERGY] > 0 && near(creep, s)) return true;
    }
  }
  return false;
}

function hasAdjacentPile(creep: Creep, node: WorldNode): boolean {
  const piles = node.piles;
  if (!piles) return false;
  for (const p of piles) {
    if (p.amount > 0 && near(creep, p)) return true;
  }
  return false;
}

function needsRelayLinkDrain(creep: Creep, node: WorldNode): boolean {
  const link = node.link;
  if (!link || creep.room.name !== node.room || near(creep, link)) return false;
  return (
    node.kind === "controller" &&
    !node.post &&
    Boolean(node.linkWired) &&
    link.store[RESOURCE_ENERGY] > 0 &&
    link.store.getFreeCapacity(RESOURCE_ENERGY) < RELAY_SHOT_MIN &&
    linkUnderstaffed(link, creep, node.linkInflowEt)
  );
}

function hasLocalCtrlEnergy(node: WorldNode): boolean {
  const stores = node.stores;
  if (stores) {
    for (const st of stores) {
      if (st.store[RESOURCE_ENERGY] > 0) return true;
    }
  }
  const piles = node.piles;
  if (piles) {
    for (const p of piles) {
      if (p.amount > 0) return true;
    }
  }
  return Boolean(!node.post && node.link && node.link.store[RESOURCE_ENERGY] > 0);
}

function pushAnchor(
  anchors: { x: number; y: number }[],
  ctrlX: number,
  ctrlY: number,
  pos: { x: number; y: number } | undefined
): void {
  if (!pos || range(pos.x, pos.y, ctrlX, ctrlY) > 4) return;
  for (const a of anchors) {
    if (a.x === pos.x && a.y === pos.y) return;
  }
  anchors.push(pos);
}

function nearAny(x: number, y: number, targets: { x: number; y: number }[]): boolean {
  for (const t of targets) {
    if (range(x, y, t.x, t.y) <= 1) return true;
  }
  return false;
}

function hasObstacleSiteAt(room: Room, x: number, y: number): boolean {
  const sites = room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y);
  for (const cs of sites) {
    if (isObstacle(cs.structureType)) return true;
  }
  return false;
}

function scoreParkTile(
  room: Room,
  terrain: RoomTerrain,
  creep: Creep,
  ctrlX: number,
  ctrlY: number,
  controllerNode: WorldNode,
  linkNeedsWork: boolean,
  x: number,
  y: number
): number {
  if (x <= 0 || x >= 49 || y <= 0 || y >= 49) return -Infinity;
  if (range(x, y, ctrlX, ctrlY) > 3) return -Infinity;
  const t = terrain.get(x, y);
  if (t === TERRAIN_MASK_WALL) return -Infinity;
  const structs = room.lookForAt(LOOK_STRUCTURES, x, y);
  let hasRoad = false;
  let hasContainer = false;
  for (const s of structs) {
    const st = s.structureType;
    if (isObstacle(st)) return -Infinity;
    if (st === STRUCTURE_ROAD) hasRoad = true;
    else if (st === STRUCTURE_CONTAINER) hasContainer = true;
  }
  if (hasObstacleSiteAt(room, x, y)) return -Infinity;
  const occ = room.lookForAt(LOOK_CREEPS, x, y)[0];
  if (
    occ &&
    occ.id !== creep.id &&
    (!occ.my || occ.spawning || occ.getActiveBodyparts(MOVE) === 0 || occ.getActiveBodyparts(WORK) > 0)
  ) {
    return -Infinity;
  }
  let score = -range(creep.pos.x, creep.pos.y, x, y);
  if (t === TERRAIN_MASK_SWAMP && !hasRoad) score -= 30;
  else if (hasRoad) score -= 4;
  if (hasContainer) score -= 6;
  const link = controllerNode.link;
  if (
    !linkNeedsWork &&
    !controllerNode.post &&
    link &&
    controllerNode.stores?.length &&
    range(x, y, link.pos.x, link.pos.y) <= 1
  ) {
    score -= 5;
  }
  return score;
}

function upgraderParkSpot(
  creep: Creep,
  controllerNode: WorldNode,
  free: number
): { x: number; y: number; room: string } | null {
  const ctrl = controllerNode.controller;
  if (!ctrl || creep.room.name !== controllerNode.room) return null;
  const ctrlX = ctrl.pos.x;
  const ctrlY = ctrl.pos.y;
  const anchors: { x: number; y: number }[] = [];
  const link = controllerNode.link;
  const stores = controllerNode.stores;
  const piles = controllerNode.piles;

  const linkNeedsWork = Boolean(
    !controllerNode.post && link && linkUnderstaffed(link, creep, controllerNode.linkInflowEt)
  );
  pushAnchor(anchors, ctrlX, ctrlY, pickupTargetAt(creep, controllerNode, 1, Math.max(1, free))?.pos);
  if (linkNeedsWork && link!.store[RESOURCE_ENERGY] > 0) {
    pushAnchor(anchors, ctrlX, ctrlY, link!.pos);
  }
  if (stores) {
    for (const st of stores) {
      if (st.store[RESOURCE_ENERGY] > 0) pushAnchor(anchors, ctrlX, ctrlY, st.pos);
    }
  }
  if (piles) {
    for (const p of piles) {
      if (p.amount > 0) pushAnchor(anchors, ctrlX, ctrlY, p.pos);
    }
  }

  const linkFirst = linkNeedsWork || (!controllerNode.post && Boolean(link) && !stores?.length);
  if (linkFirst) pushAnchor(anchors, ctrlX, ctrlY, link?.pos);
  if (stores) {
    for (const st of stores) pushAnchor(anchors, ctrlX, ctrlY, st.pos);
  }
  if (!linkFirst && !controllerNode.post) pushAnchor(anchors, ctrlX, ctrlY, link?.pos);

  if (anchors.length === 0) return null;

  const room = creep.room;
  const roomName = room.name;
  const creepX = creep.pos.x;
  const creepY = creep.pos.y;
  const terrain = Game.map.getRoomTerrain(roomName);
  const hasLinkAndStores = Boolean(link && stores?.length);

  for (const anchor of anchors) {
    const anchorDist = range(anchor.x, anchor.y, ctrlX, ctrlY);
    if (
      anchorDist <= 2 &&
      (linkNeedsWork ||
        !hasLinkAndStores ||
        (range(creepX, creepY, ctrlX, ctrlY) <= 3 && nearAny(creepX, creepY, anchors)))
    ) {
      return null;
    }
    if (
      range(creepX, creepY, anchor.x, anchor.y) <= 1 &&
      scoreParkTile(room, terrain, creep, ctrlX, ctrlY, controllerNode, linkNeedsWork, creepX, creepY) > -Infinity
    ) {
      return { x: creepX, y: creepY, room: roomName };
    }
    let bestX = -1;
    let bestY = -1;
    let bestScore = -Infinity;
    for (let dx = -1; dx <= 1; dx++) {
      const x = anchor.x + dx;
      for (let dy = -1; dy <= 1; dy++) {
        const y = anchor.y + dy;
        const score = scoreParkTile(room, terrain, creep, ctrlX, ctrlY, controllerNode, linkNeedsWork, x, y);
        if (score > bestScore) {
          bestScore = score;
          bestX = x;
          bestY = y;
        }
      }
    }
    if (bestX !== -1) return { x: bestX, y: bestY, room: roomName };
  }
  return null;
}

function scoreComboTile(
  room: Room,
  terrain: RoomTerrain,
  ctrlX: number,
  ctrlY: number,
  linkX: number,
  linkY: number,
  targets: { x: number; y: number }[],
  x: number,
  y: number
): number | null {
  if (x <= 0 || x >= 49 || y <= 0 || y >= 49) return null;
  if (range(x, y, ctrlX, ctrlY) > 3) return null;
  if (range(x, y, linkX, linkY) > 1) return null;
  if (!nearAny(x, y, targets)) return null;
  const tile = terrain.get(x, y);
  if (tile === TERRAIN_MASK_WALL) return null;
  const structs = room.lookForAt(LOOK_STRUCTURES, x, y);
  let hasRoad = false;
  let hasContainer = false;
  for (const s of structs) {
    const st = s.structureType;
    if (isObstacle(st)) return null;
    if (st === STRUCTURE_ROAD) hasRoad = true;
    else if (st === STRUCTURE_CONTAINER) hasContainer = true;
  }
  if (hasObstacleSiteAt(room, x, y)) return null;
  if (room.lookForAt(LOOK_CREEPS, x, y).length > 0) return null;
  let score = 0;
  if (tile === TERRAIN_MASK_SWAMP && !hasRoad) score -= 30;
  else if (hasRoad) score -= 4;
  if (hasContainer) score -= 6;
  return score;
}

function hasCloserUpgrader(
  room: Room,
  creep: Creep,
  creepX: number,
  creepY: number,
  ctrlX: number,
  ctrlY: number,
  linkX: number,
  linkY: number,
  targets: { x: number; y: number }[],
  tx: number,
  ty: number
): boolean {
  for (let nx = tx - 1; nx <= tx + 1; nx++) {
    if (nx <= 0 || nx >= 49) continue;
    for (let ny = ty - 1; ny <= ty + 1; ny++) {
      if (ny <= 0 || ny >= 49) continue;
      if (nx === tx && ny === ty) continue;
      if (nx === creepX && ny === creepY) continue;
      if (range(nx, ny, ctrlX, ctrlY) > 3) continue;
      if (range(nx, ny, linkX, linkY) > 1) continue;
      if (nearAny(nx, ny, targets)) continue;
      const occ = room.lookForAt(LOOK_CREEPS, nx, ny)[0];
      if (
        occ &&
        occ.id !== creep.id &&
        occ.my &&
        !occ.spawning &&
        occ.getActiveBodyparts(WORK) > 0 &&
        occ.getActiveBodyparts(MOVE) > 0
      ) {
        return true;
      }
    }
  }
  return false;
}

function comboSupplyStep(
  creep: Creep,
  controllerNode: WorldNode,
  ctrl: StructureController
): { x: number; y: number; room: string } | null {
  const link = controllerNode.link;
  if (!link || creep.room.name !== controllerNode.room) return null;
  const targets: { x: number; y: number }[] = [];
  const piles = controllerNode.piles;
  if (piles) {
    for (const p of piles) {
      if (p.amount > 0) targets.push(p.pos);
    }
  }
  const stores = controllerNode.stores;
  if (stores) {
    for (const st of stores) {
      if (st.store[RESOURCE_ENERGY] > 0) targets.push(st.pos);
    }
  }
  if (targets.length === 0) return null;
  const creepX = creep.pos.x;
  const creepY = creep.pos.y;
  if (nearAny(creepX, creepY, targets)) return null;
  const room = creep.room;
  const roomName = room.name;
  const ctrlX = ctrl.pos.x;
  const ctrlY = ctrl.pos.y;
  const linkX = link.pos.x;
  const linkY = link.pos.y;
  const terrain = Game.map.getRoomTerrain(roomName);
  for (let r = 1; r <= 2; r++) {
    let bestX = -1;
    let bestY = -1;
    let bestScore = -Infinity;
    for (let dx = -r; dx <= r; dx++) {
      const adx = dx < 0 ? -dx : dx;
      const x = creepX + dx;
      for (let dy = -r; dy <= r; dy++) {
        const ady = dy < 0 ? -dy : dy;
        if ((adx > ady ? adx : ady) !== r) continue;
        const y = creepY + dy;
        const baseScore = scoreComboTile(room, terrain, ctrlX, ctrlY, linkX, linkY, targets, x, y);
        if (baseScore === null) continue;
        if (r === 2 && hasCloserUpgrader(room, creep, creepX, creepY, ctrlX, ctrlY, linkX, linkY, targets, x, y)) {
          continue;
        }
        const score = r === 2 ? baseScore - adx - ady : baseScore;
        if (score > bestScore) {
          bestScore = score;
          bestX = x;
          bestY = y;
        }
      }
    }
    if (bestX !== -1) return { x: bestX, y: bestY, room: roomName };
  }
  return null;
}

function drawFromBank(
  creep: Creep,
  hub: WorldNode | null,
  ctrl: StructureController,
  spend: number,
  free: number,
  carryEnergy: number
): boolean {
  const bank = hub && !hub.saving && creep.room.name === hub.room ? storageOf(hub) : undefined;
  if (!hub || !bank || !near(creep, bank) || range(bank.pos.x, bank.pos.y, ctrl.pos.x, ctrl.pos.y) > 4) return false;
  const want = Math.min(free, bank.store[RESOURCE_ENERGY]);
  if (want <= 0 || hub.bufferedEnergy - heldForBodies(hub) < want) return false;
  if (carryEnergy <= spend && creep.withdraw(bank, RESOURCE_ENERGY) === OK) hub.bufferedEnergy -= want;
  return true;
}

export function upgradeCp(creep: Creep, spend: number, carryEnergy: number): number {
  const energy = Math.min(spend, carryEnergy);
  const body = creep.body;
  if (energy <= 0 || !body?.length) return energy;
  let anyBoosted = false;
  for (const p of body) {
    if (p.type === WORK && p.hits > 0 && p.boost) {
      anyBoosted = true;
      break;
    }
  }
  if (!anyBoosted) return energy;
  const bonuses: number[] = [];
  let hasBonus = false;
  for (const p of body) {
    if (p.type === WORK && p.hits > 0) {
      const mult = boostOf(p).upgradeController;
      const b = mult && mult > 0 ? mult - 1 : 0;
      if (b !== 0) hasBonus = true;
      bonuses.push(b);
    }
  }
  if (!hasBonus) return energy;
  bonuses.sort((a, b) => b - a);
  let bonus = 0;
  const lim = energy < bonuses.length ? energy : bonuses.length;
  for (let i = 0; i < lim; i++) bonus += bonuses[i];
  return Math.floor(energy + bonus);
}

function finishUpgrade(
  controllerNodeId: string,
  cp: number,
  c0: number,
  deliveredTtl: number | undefined
): Report<"control"> {
  return {
    gave: [amount("control", controllerNodeId, cp)],
    cpu: nowCpu() - c0,
    deliveredTtl
  };
}

export function runUpgrading(
  supplyNode: WorldNode,
  controllerNode: WorldNode,
  creep: Creep,
  hub: WorldNode | null = null,
  boost?: BoostSpec & { labNode: WorldNode }
): Report<"control"> {
  const c0 = nowCpu();
  const ctrlId = controllerNode.id;
  let cp = 0;
  let deliveredTtl: number | undefined;

  if (stepBoost(creep, boost, boost?.labNode.labs, boost?.labNode.posts)) {
    return finishUpgrade(ctrlId, 0, c0, undefined);
  }

  const ctrl = controllerNode.controller;
  const sameCtrlRoom = ctrl !== undefined && creep.room.name === controllerNode.room;
  let nearCtrl3 = false;
  if (ctrl && sameCtrlRoom) {
    nearCtrl3 = near(creep, ctrl, 3);
    if (nearCtrl3 && near(creep, ctrl, 1)) signIfOther(creep, ctrl);
  }
  const workParts = creep.getActiveBodyparts(WORK);
  const carryEnergy = creep.store[RESOURCE_ENERGY];
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);

  let activeSupply = supplyNode;
  let adjCtrlEnergy: boolean | undefined;
  if (ctrl && supplyNode.id !== ctrlId && sameCtrlRoom && hasLocalCtrlEnergy(controllerNode)) {
    const heavyUpgrader = workParts > creep.getActiveBodyparts(MOVE) * 2;
    if (heavyUpgrader) {
      activeSupply = controllerNode;
    } else if (nearCtrl3) {
      adjCtrlEnergy = hasAdjacentUpgradeEnergy(creep, controllerNode);
      if (adjCtrlEnergy) activeSupply = controllerNode;
    }
  }

  const spend = ctrl ? Math.min(workParts * UPGRADE_POWER, ctrl.level === 8 ? 15 : Infinity) : 0;

  if (ctrl && activeSupply.id === ctrlId) {
    if (nearCtrl3) {
      if (drawFromBank(creep, hub, ctrl, spend, free, carryEnergy)) {
        deliveredTtl = markArrived(creep);
        creep.memory.d = true;
        if (carryEnergy > 0 && creep.upgradeController(ctrl) === OK) cp = upgradeCp(creep, spend, carryEnergy);
        return finishUpgrade(ctrlId, cp, c0, deliveredTtl);
      }
    } else if (carryEnergy === 0 && drawFromBank(creep, hub, ctrl, spend, free, carryEnergy)) {
      creep.memory.d = true;
    }
  }

  const besideSupply =
    !activeSupply.filler &&
    (activeSupply.id === ctrlId && adjCtrlEnergy !== undefined
      ? adjCtrlEnergy
      : hasAdjacentUpgradeEnergy(creep, activeSupply));
  if (besideSupply && ctrl && nearCtrl3 && !needsRelayLinkDrain(creep, activeSupply)) {
    deliveredTtl = markArrived(creep);
    creep.memory.d = true;
    const low = carryEnergy <= spend || (carryEnergy <= spend * 2 && hasAdjacentPile(creep, activeSupply));
    if (low) {
      takeEnergyAt(creep, activeSupply, 1);
    }
    if (carryEnergy > 0 && creep.upgradeController(ctrl) === OK) {
      cp = upgradeCp(creep, spend, carryEnergy);
    }
    return finishUpgrade(ctrlId, cp, c0, deliveredTtl);
  }

  const park = activeSupply.id === ctrlId && ctrl ? upgraderParkSpot(creep, controllerNode, free) : null;
  if (ctrl && park) {
    if (creep.pos.x !== park.x || creep.pos.y !== park.y) {
      moveToward(creep, park, 0, roadMoveOpts(creep, 5));
      nearCtrl3 = near(creep, ctrl, 3);
    } else {
      deliveredTtl = markArrived(creep);
    }
    if (nearCtrl3) {
      deliveredTtl = deliveredTtl ?? markArrived(creep);
      if (carryEnergy > 0 && creep.upgradeController(ctrl) === OK) {
        cp = upgradeCp(creep, spend, carryEnergy);
      }
    }
    return finishUpgrade(ctrlId, cp, c0, deliveredTtl);
  }

  if (activeSupply.id === ctrlId && ctrl && nearCtrl3) {
    deliveredTtl = markArrived(creep);
    if (carryEnergy > 0) {
      creep.memory.d = true;
    }
    if (carryEnergy <= workParts * UPGRADE_POWER * 2) {
      const besideFedLink =
        !activeSupply.filler &&
        !activeSupply.post &&
        activeSupply.link !== undefined &&
        Boolean(activeSupply.linkFed) &&
        near(creep, activeSupply.link);
      if (besideFedLink) {
        const combo = comboSupplyStep(creep, controllerNode, ctrl);
        if (combo) moveToward(creep, combo, 0, roadMoveOpts(creep, 5));
      } else if (!takeEnergyAt(creep, activeSupply, 1).found && carryEnergy === 0 && hub && !hub.saving) {
        const bank = creep.room.name === hub.room ? storageOf(hub) : undefined;
        const want = bank ? Math.min(free, bank.store[RESOURCE_ENERGY]) : 0;
        if (
          bank &&
          want > 0 &&
          range(bank.pos.x, bank.pos.y, ctrl.pos.x, ctrl.pos.y) <= 4 &&
          hub.bufferedEnergy - heldForBodies(hub) >= want
        ) {
          const took = moveOrWithdraw(creep, bank, roadMoveOpts(creep, 5));
          if (took > 0) hub.bufferedEnergy -= took;
        }
      }
    }
    if (carryEnergy > 0 && creep.upgradeController(ctrl) === OK) {
      cp = upgradeCp(creep, spend, carryEnergy);
    }
    return finishUpgrade(ctrlId, cp, c0, deliveredTtl);
  }

  if (creep.memory.d && carryEnergy === 0) creep.memory.d = false;
  if (!creep.memory.d && (free === 0 || (carryEnergy > 0 && nearCtrl3))) {
    creep.memory.d = true;
  }

  if (!creep.memory.d) {
    const maxDraw = supplyNode.filler ? supplyNode.bufferedEnergy - heldForBodies(supplyNode) : Infinity;
    const take = takeEnergyAt(creep, supplyNode, 25, undefined, maxDraw);
    if (supplyNode.filler && take.took > 0) supplyNode.bufferedEnergy -= take.took;
    if (!take.found) {
      if (carryEnergy > 0) creep.memory.d = true;
      else moveToward(creep, supplyNode, 2);
    }
    if (!creep.memory.d) return finishUpgrade(ctrlId, 0, c0, undefined);
  }

  if (ctrl) {
    if (!nearCtrl3) {
      moveToward(creep, controllerNode, 3);
    } else {
      deliveredTtl = markArrived(creep);
      if (creep.upgradeController(ctrl) === OK) {
        cp = upgradeCp(creep, spend, carryEnergy);
      }
    }
  }
  return finishUpgrade(ctrlId, cp, c0, deliveredTtl);
}

export const upgradeOp: CreepOpType<"upgrade"> = {
  actor: "creep",
  traits: { domain: "upgrade", boundary: true },
  station: i => i.controllerNodeId,
  id: i => `upgrade:${i.controllerNodeId}`,
  score: i =>
    crewed(
      "control",
      i.controllerNodeId,
      i.crew,
      ttl => scoreUpgrade(i.crew.body, i.dist, ttl, i.eachCap),
      i.supply.rate,
      i.supply
    ),
  run: ({ graph }, i, creep) => {
    const from = graph.nodes[i.supply.at];
    const ctrl = graph.nodes[i.controllerNodeId];
    const labNode = i.boost?.labNodeId ? graph.nodes[i.boost.labNodeId] : graph.labNode ?? undefined;
    const boost = i.boost && labNode ? { mineral: i.boost.mineral, minerals: i.boost.minerals, labNode } : undefined;
    return from && ctrl ? runUpgrading(from, ctrl, creep, graph.spawnNode, boost) : null;
  }
};
