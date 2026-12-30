import { BOOST_MIN_TTL, moveToBoostLab, unboostedWorkParts } from "./react";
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
  if (node.piles?.some(p => p.amount > 0 && near(creep, p))) return true;
  if (node.stores?.some(s => s.store[RESOURCE_ENERGY] > 0 && near(creep, s))) return true;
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

function hasFueledAlt(node: WorldNode): boolean {
  return Boolean(node.stores?.some(st => st.store[RESOURCE_ENERGY] > 0) || node.piles?.some(p => p.amount > 0));
}

function hasLocalCtrlEnergy(node: WorldNode): boolean {
  return hasFueledAlt(node) || Boolean(!node.post && node.link && node.link.store[RESOURCE_ENERGY] > 0);
}

function upgraderParkSpot(creep: Creep, controllerNode: WorldNode): { x: number; y: number; room: string } | null {
  const ctrl = controllerNode.controller;
  if (!ctrl || creep.room.name !== controllerNode.room) return null;
  const free = Math.max(1, creep.store.getFreeCapacity(RESOURCE_ENERGY));
  const anchors: { x: number; y: number }[] = [];
  const seen = new Set<number>();
  const pushAnchor = (pos: { x: number; y: number } | undefined): void => {
    if (!pos || range(pos.x, pos.y, ctrl.pos.x, ctrl.pos.y) > 4) return;
    const k = pos.x * 50 + pos.y;
    if (seen.has(k)) return;
    seen.add(k);
    anchors.push(pos);
  };

  const altFueled = hasFueledAlt(controllerNode);
  const linkNeedsWork = Boolean(
    !controllerNode.post &&
      controllerNode.link &&
      linkUnderstaffed(controllerNode.link, creep, controllerNode.linkInflowEt)
  );
  pushAnchor(pickupTargetAt(creep, controllerNode, 1, free)?.pos);
  if (linkNeedsWork && controllerNode.link!.store[RESOURCE_ENERGY] > 0) {
    pushAnchor(controllerNode.link!.pos);
  }
  for (const st of controllerNode.stores ?? []) {
    if (st.store[RESOURCE_ENERGY] > 0) pushAnchor(st.pos);
  }
  for (const p of controllerNode.piles ?? []) {
    if (p.amount > 0) pushAnchor(p.pos);
  }

  const linkFirst =
    linkNeedsWork ||
    (!controllerNode.post && Boolean(controllerNode.link) && !controllerNode.stores?.length && !altFueled);
  if (linkFirst) pushAnchor(controllerNode.link?.pos);
  for (const st of controllerNode.stores ?? []) pushAnchor(st.pos);
  if (!linkFirst && !controllerNode.post) pushAnchor(controllerNode.link?.pos);

  if (anchors.length === 0) return null;

  const room = creep.room;
  const terrain = Game.map.getRoomTerrain(room.name);
  const validTile = (x: number, y: number): { ok: boolean; score: number } => {
    if (x <= 0 || x >= 49 || y <= 0 || y >= 49) return { ok: false, score: -Infinity };
    if (range(x, y, ctrl.pos.x, ctrl.pos.y) > 3) return { ok: false, score: -Infinity };
    const t = terrain.get(x, y);
    if (t === TERRAIN_MASK_WALL) return { ok: false, score: -Infinity };
    const structs = room.lookForAt(LOOK_STRUCTURES, x, y);
    if (structs.some(s => isObstacle(s.structureType))) return { ok: false, score: -Infinity };
    if (room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).some(cs => isObstacle(cs.structureType))) {
      return { ok: false, score: -Infinity };
    }
    const occ = room.lookForAt(LOOK_CREEPS, x, y)[0];
    if (
      occ &&
      occ.id !== creep.id &&
      (!occ.my || occ.spawning || occ.getActiveBodyparts(MOVE) === 0 || occ.getActiveBodyparts(WORK) > 0)
    ) {
      return { ok: false, score: -Infinity };
    }
    const hasRoad = structs.some(s => s.structureType === STRUCTURE_ROAD);
    const hasContainer = structs.some(s => s.structureType === STRUCTURE_CONTAINER);
    let score = -range(creep.pos.x, creep.pos.y, x, y);
    if (t === TERRAIN_MASK_SWAMP && !hasRoad) score -= 30;
    else if (hasRoad) score -= 4;
    if (hasContainer) score -= 6;
    if (
      !linkNeedsWork &&
      !controllerNode.post &&
      controllerNode.link &&
      (controllerNode.stores?.length || altFueled) &&
      range(x, y, controllerNode.link.pos.x, controllerNode.link.pos.y) <= 1
    ) {
      score -= 5;
    }
    return { ok: true, score };
  };

  for (const anchor of anchors) {
    const anchorDist = range(anchor.x, anchor.y, ctrl.pos.x, ctrl.pos.y);
    const holdAnchor =
      near(creep, ctrl, 3) &&
      anchors.some(a => {
        if (range(creep.pos.x, creep.pos.y, a.x, a.y) > 1) return false;
        if (
          !linkNeedsWork &&
          altFueled &&
          !controllerNode.post &&
          controllerNode.link &&
          a.x === controllerNode.link.pos.x &&
          a.y === controllerNode.link.pos.y &&
          controllerNode.link.store[RESOURCE_ENERGY] === 0
        ) {
          return false;
        }
        return true;
      });
    if (
      anchorDist <= 2 &&
      (linkNeedsWork || !(controllerNode.link && (controllerNode.stores?.length || altFueled)) || holdAnchor)
    ) {
      return null;
    }
    if (range(creep.pos.x, creep.pos.y, anchor.x, anchor.y) <= 1 && validTile(creep.pos.x, creep.pos.y).ok) {
      return { x: creep.pos.x, y: creep.pos.y, room: room.name };
    }
    let best: { x: number; y: number } | null = null;
    let bestScore = -Infinity;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const x = anchor.x + dx;
        const y = anchor.y + dy;
        const { ok, score } = validTile(x, y);
        if (ok && score > bestScore) {
          bestScore = score;
          best = { x, y };
        }
      }
    }
    if (best) return { x: best.x, y: best.y, room: room.name };
  }
  return null;
}

function comboSupplyStep(
  creep: Creep,
  controllerNode: WorldNode,
  ctrl: StructureController
): { x: number; y: number; room: string } | null {
  const link = controllerNode.link;
  if (!link || creep.room.name !== controllerNode.room) return null;
  const targets: { x: number; y: number }[] = [];
  for (const p of controllerNode.piles ?? []) {
    if (p.amount > 0) targets.push(p.pos);
  }
  for (const st of controllerNode.stores ?? []) {
    if (st.store[RESOURCE_ENERGY] > 0) targets.push(st.pos);
  }
  if (targets.length === 0) return null;
  if (targets.some(pt => range(creep.pos.x, creep.pos.y, pt.x, pt.y) <= 1)) return null;
  const room = creep.room;
  const terrain = Game.map.getRoomTerrain(room.name);
  const scoreComboTile = (x: number, y: number): number | null => {
    if (x <= 0 || x >= 49 || y <= 0 || y >= 49) return null;
    if (range(x, y, ctrl.pos.x, ctrl.pos.y) > 3) return null;
    if (range(x, y, link.pos.x, link.pos.y) > 1) return null;
    if (!targets.some(pt => range(x, y, pt.x, pt.y) <= 1)) return null;
    const tile = terrain.get(x, y);
    if (tile === TERRAIN_MASK_WALL) return null;
    const structs = room.lookForAt(LOOK_STRUCTURES, x, y);
    if (structs.some(s => isObstacle(s.structureType))) return null;
    if (room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).some(cs => isObstacle(cs.structureType))) return null;
    if (room.lookForAt(LOOK_CREEPS, x, y).length > 0) return null;
    let score = 0;
    if (tile === TERRAIN_MASK_SWAMP && !structs.some(s => s.structureType === STRUCTURE_ROAD)) score -= 30;
    else if (structs.some(s => s.structureType === STRUCTURE_ROAD)) score -= 4;
    if (structs.some(s => s.structureType === STRUCTURE_CONTAINER)) score -= 6;
    return score;
  };
  const hasCloserUpgrader = (tx: number, ty: number): boolean => {
    for (let nx = tx - 1; nx <= tx + 1; nx++) {
      for (let ny = ty - 1; ny <= ty + 1; ny++) {
        if (nx === tx && ny === ty) continue;
        if (nx === creep.pos.x && ny === creep.pos.y) continue;
        if (nx <= 0 || nx >= 49 || ny <= 0 || ny >= 49) continue;
        if (range(nx, ny, ctrl.pos.x, ctrl.pos.y) > 3) continue;
        if (range(nx, ny, link.pos.x, link.pos.y) > 1) continue;
        if (targets.some(pt => range(nx, ny, pt.x, pt.y) <= 1)) continue;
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
  };
  for (let r = 1; r <= 2; r++) {
    let best: { x: number; y: number } | null = null;
    let bestScore = -Infinity;
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = creep.pos.x + dx;
        const y = creep.pos.y + dy;
        const baseScore = scoreComboTile(x, y);
        if (baseScore === null) continue;
        if (r === 2 && hasCloserUpgrader(x, y)) continue;
        const score = r === 2 ? baseScore - Math.abs(dx) - Math.abs(dy) : baseScore;
        if (score > bestScore) {
          bestScore = score;
          best = { x, y };
        }
      }
    }
    if (best) return { x: best.x, y: best.y, room: room.name };
  }
  return null;
}

function drawFromBank(creep: Creep, hub: WorldNode | null, spend: number): boolean {
  const bank = hub && !hub.saving && creep.room.name === hub.room ? storageOf(hub) : undefined;
  if (!hub || !bank || !near(creep, bank)) return false;
  const want = Math.min(creep.store.getFreeCapacity(RESOURCE_ENERGY), bank.store[RESOURCE_ENERGY]);
  if (want <= 0 || hub.bufferedEnergy - heldForBodies(hub) < want) return false;
  if (creep.store[RESOURCE_ENERGY] <= spend && creep.withdraw(bank, RESOURCE_ENERGY) === OK) hub.bufferedEnergy -= want;
  return true;
}

export function upgradeCp(creep: Creep, spend: number, carryEnergy: number): number {
  const energy = Math.min(spend, carryEnergy);
  if (energy <= 0 || !creep.body?.length) return energy;
  const bonuses: number[] = [];
  for (const p of creep.body) {
    if (p.type === WORK && p.hits > 0) {
      const mult = boostOf(p).upgradeController;
      bonuses.push(mult && mult > 0 ? mult - 1 : 0);
    }
  }
  if (bonuses.every(b => b === 0)) return energy;
  bonuses.sort((a, b) => b - a);
  let bonus = 0;
  for (let i = 0; i < Math.min(energy, bonuses.length); i++) bonus += bonuses[i];
  return Math.floor(energy + bonus);
}

function boostLabFor(creep: Creep, boost?: { mineral: ResourceConstant; labNode: WorldNode }): StructureLab | null {
  if (!boost || creep.spawning || (creep.ticksToLive ?? 0) <= BOOST_MIN_TTL) return null;
  const labs = boost.labNode.labs;
  if (!labs?.length) return null;
  const unboosted = unboostedWorkParts(creep);
  if (unboosted <= 0) return null;
  const plan = boost.labNode.labPlan;
  const lab = plan?.boostLab ? labs.find(l => l.id === plan.boostLab) : undefined;
  if (!lab) return null;
  if (plan?.boostReady) return lab;
  const term = boost.labNode.terminal;
  const inLabs = labs.reduce((sum, l) => sum + (l.mineralType === boost.mineral ? l.store[boost.mineral] ?? 0 : 0), 0);
  const energyInLabs = labs.reduce((sum, l) => sum + (l.store[RESOURCE_ENERGY] ?? 0), 0);
  if (
    inLabs + (term?.store[boost.mineral] ?? 0) < LAB_BOOST_MINERAL * unboosted ||
    energyInLabs + (term?.store[RESOURCE_ENERGY] ?? 0) < LAB_BOOST_ENERGY * unboosted
  ) {
    return null;
  }
  return lab;
}

export function runUpgrading(
  supplyNode: WorldNode,
  controllerNode: WorldNode,
  creep: Creep,
  hub: WorldNode | null = null,
  boost?: { mineral: ResourceConstant; labNode: WorldNode }
): Report<"control"> {
  const c0 = nowCpu();
  let cp = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"control"> => ({
    gave: [amount("control", controllerNode.id, cp)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });

  const boostLab = boostLabFor(creep, boost);
  if (boostLab) {
    moveToBoostLab(creep, boostLab);
    return done();
  }

  const ctrl = controllerNode.controller;
  const workParts = creep.getActiveBodyparts(WORK);
  const carryEnergy = creep.store[RESOURCE_ENERGY];
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);

  const heavyUpgrader = workParts > creep.getActiveBodyparts(MOVE) * 2;
  const activeSupply =
    ctrl &&
    supplyNode.id !== controllerNode.id &&
    creep.room.name === controllerNode.room &&
    hasLocalCtrlEnergy(controllerNode) &&
    (heavyUpgrader || (near(creep, ctrl, 3) && hasAdjacentUpgradeEnergy(creep, controllerNode)))
      ? controllerNode
      : supplyNode;

  if (ctrl && activeSupply.id === controllerNode.id && near(creep, ctrl, 3)) {
    const spend = Math.min(workParts * UPGRADE_POWER, ctrl.level === 8 ? 15 : Infinity);
    if (drawFromBank(creep, hub, spend)) {
      deliveredTtl = markArrived(creep);
      creep.memory.d = true;
      if (carryEnergy > 0 && creep.upgradeController(ctrl) === OK) cp = upgradeCp(creep, spend, carryEnergy);
      return done();
    }
  }

  const besideSupply = !activeSupply.filler && hasAdjacentUpgradeEnergy(creep, activeSupply);
  if (besideSupply && ctrl && near(creep, ctrl, 3) && !needsRelayLinkDrain(creep, activeSupply)) {
    deliveredTtl = markArrived(creep);
    creep.memory.d = true;
    const spend = Math.min(workParts * UPGRADE_POWER, ctrl.level === 8 ? 15 : Infinity);
    const besidePile = Boolean(activeSupply.piles?.some(p => p.amount > 0 && near(creep, p)));
    const low = carryEnergy <= (besidePile ? spend * 2 : spend);
    if (low) {
      takeEnergyAt(creep, activeSupply, 1);
    }
    if (carryEnergy > 0 && creep.upgradeController(ctrl) === OK) {
      cp = upgradeCp(creep, spend, carryEnergy);
    }
    return done();
  }

  const park = activeSupply.id === controllerNode.id && ctrl ? upgraderParkSpot(creep, controllerNode) : null;
  if (ctrl && park) {
    if (creep.pos.x !== park.x || creep.pos.y !== park.y) {
      moveToward(creep, park, 0, roadMoveOpts(creep, 5));
    } else {
      deliveredTtl = markArrived(creep);
    }
    if (near(creep, ctrl, 3)) {
      deliveredTtl = deliveredTtl ?? markArrived(creep);
      if (carryEnergy > 0 && creep.upgradeController(ctrl) === OK) {
        cp = upgradeCp(creep, Math.min(workParts * UPGRADE_POWER, ctrl.level === 8 ? 15 : Infinity), carryEnergy);
      }
    }
    return done();
  }

  if (activeSupply.id === controllerNode.id && ctrl && near(creep, ctrl, 3)) {
    deliveredTtl = markArrived(creep);
    creep.memory.d = true;
    if (carryEnergy <= workParts * UPGRADE_POWER * 2) {
      const besideFedLink =
        !activeSupply.filler &&
        !activeSupply.post &&
        activeSupply.link !== undefined &&
        Boolean(activeSupply.linkFed) &&
        near(creep, activeSupply.link);
      const holdLink =
        Boolean(activeSupply.link) &&
        (!hasFueledAlt(controllerNode) || linkUnderstaffed(activeSupply.link!, creep, controllerNode.linkInflowEt));
      if (besideFedLink && holdLink) {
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
      cp = upgradeCp(creep, Math.min(workParts * UPGRADE_POWER, ctrl.level === 8 ? 15 : Infinity), carryEnergy);
    }
    return done();
  }

  if (creep.memory.d && carryEnergy === 0) creep.memory.d = false;
  if (!creep.memory.d && (free === 0 || (carryEnergy > 0 && ctrl !== undefined && near(creep, ctrl, 3)))) {
    creep.memory.d = true;
  }

  if (!creep.memory.d) {
    const reserved = Boolean(supplyNode.filler && heldForBodies(supplyNode) >= supplyNode.bufferedEnergy);
    if (reserved || !takeEnergyAt(creep, supplyNode, 25).found) {
      if (carryEnergy > 0) creep.memory.d = true;
      else moveToward(creep, supplyNode, 2);
    }
    if (!creep.memory.d) return done();
  }

  if (ctrl) {
    if (!near(creep, ctrl, 3)) {
      moveToward(creep, controllerNode, 3);
    } else {
      deliveredTtl = markArrived(creep);
      const rc = creep.upgradeController(ctrl);
      if (rc === OK) {
        cp = upgradeCp(creep, Math.min(workParts * UPGRADE_POWER, ctrl.level === 8 ? 15 : Infinity), carryEnergy);
      }
    }
  }
  return done();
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
    const labNode = i.boost ? graph.nodes[i.boost.labNodeId] : undefined;
    const boost = i.boost && labNode ? { mineral: i.boost.mineral, labNode } : undefined;
    return from && ctrl ? runUpgrading(from, ctrl, creep, graph.spawnNode, boost) : null;
  }
};
