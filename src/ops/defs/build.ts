import { BOOST_MULTS, BodyShape, BoostProfile, boostMult, boostedBuildRate } from "../../sizing";
import { BUILD_POWER, CREEP_LIFE, HARVEST_POWER, buildRate } from "../../primitives";
import type { BoostInput, CreepOpType } from "../contract";
import { BoostSpec, boostMinerals, stepBoost } from "./react";
import {
  INTENT_CPU,
  adjacentEnergySource,
  bodyAmort,
  boostOf,
  claimHarvest,
  crewed,
  invalidScore,
  isMineJob,
  isObstacle,
  markArrived,
  moveToPos,
  moveToSupply,
  near,
  nowCpu,
  refillNeed,
  roadMoveOpts,
  syncDelivery,
  takeEnergyAt
} from "./shared";
import type { OpScore, WorldNode } from "../types";
import { Report, amount } from "../flow";
import { layRoad, markFirstSpawn, spawnName } from "../sites";
import { moveToward } from "./move";

const STEP_DIRS: [DirectionConstant, number, number][] = [
  [1, 0, -1],
  [2, 1, -1],
  [3, 1, 0],
  [4, 1, 1],
  [5, 0, 1],
  [6, -1, 1],
  [7, -1, 0],
  [8, -1, -1]
];

function hasMinerNear(source: Source): boolean {
  const creeps = source.room.find(FIND_MY_CREEPS);
  for (let i = 0, len = creeps.length; i < len; i++) {
    const c = creeps[i];
    if (isMineJob(c.memory.job) && near(c, source, 3)) return true;
  }
  return false;
}

function clearSiteTile(room: Room, site: { x: number; y: number }): void {
  const tileCreeps = room.lookForAt(LOOK_CREEPS, site.x, site.y);
  let blockers: Creep[] | null = null;
  let hasUpgrader = false;
  for (let i = 0, len = tileCreeps.length; i < len; i++) {
    const c = tileCreeps[i];
    if (c.my && !c.spawning && c.fatigue === 0 && c.getActiveBodyparts(MOVE) > 0) {
      if (blockers === null) blockers = [c];
      else blockers.push(c);
      if (!hasUpgrader && c.memory.job?.startsWith("upgrade:")) hasUpgrader = true;
    }
  }
  if (blockers === null) return;
  const terrain = room.getTerrain();
  const ctrl = room.controller;
  const supplies = hasUpgrader
    ? room.find(FIND_STRUCTURES, {
        filter: s =>
          s.structureType === STRUCTURE_CONTAINER ||
          s.structureType === STRUCTURE_STORAGE ||
          s.structureType === STRUCTURE_LINK
      })
    : [];
  const sLen = supplies.length;
  for (let b = 0, bLen = blockers.length; b < bLen; b++) {
    const creep = blockers[b];
    const upgrading = creep.memory.job?.startsWith("upgrade:") ?? false;
    let bestDir: DirectionConstant | undefined;
    let bestScore = -Infinity;
    for (let i = 0, dLen = STEP_DIRS.length; i < dLen; i++) {
      const step = STEP_DIRS[i];
      const nx = site.x + step[1];
      const ny = site.y + step[2];
      if (nx <= 0 || nx >= 49 || ny <= 0 || ny >= 49) continue;
      const t = terrain.get(nx, ny);
      if (t === TERRAIN_MASK_WALL) continue;
      const structs = room.lookForAt(LOOK_STRUCTURES, nx, ny);
      let blocked = false;
      let hasRoad = false;
      let hasContainer = false;
      for (let j = 0, jLen = structs.length; j < jLen; j++) {
        const st = structs[j].structureType;
        if (isObstacle(st)) {
          blocked = true;
          break;
        }
        if (st === STRUCTURE_ROAD) hasRoad = true;
        else if (st === STRUCTURE_CONTAINER) hasContainer = true;
      }
      if (blocked) continue;
      const sites = room.lookForAt(LOOK_CONSTRUCTION_SITES, nx, ny);
      for (let j = 0, jLen = sites.length; j < jLen; j++) {
        if (isObstacle(sites[j].structureType)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const occupants = room.lookForAt(LOOK_CREEPS, nx, ny);
      for (let j = 0, jLen = occupants.length; j < jLen; j++) {
        const o = occupants[j];
        const job = o.memory.job;
        if (
          !o.my ||
          o.spawning ||
          o.getActiveBodyparts(MOVE) === 0 ||
          (job !== undefined && (job.startsWith("mine:") || job.startsWith("mineMineral:")))
        ) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      let score = occupants.length === 0 ? 1000 : 0;
      if (hasRoad) score += 20;
      else if (t !== TERRAIN_MASK_SWAMP) score += 10;
      if (!hasContainer) score += 5;
      if (upgrading && ctrl) {
        if (Math.max(Math.abs(nx - ctrl.pos.x), Math.abs(ny - ctrl.pos.y)) <= 3) score += 100;
        for (let j = 0; j < sLen; j++) {
          const sp = supplies[j].pos;
          if (Math.max(Math.abs(sp.x - nx), Math.abs(sp.y - ny)) <= 1) {
            score += 50;
            break;
          }
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestDir = step[0];
      }
    }
    if (bestDir !== undefined) creep.move(bestDir);
  }
}

function pickBestBoost<K extends keyof typeof BOOST_MULTS>(
  minerals: string[],
  kind: K
): keyof (typeof BOOST_MULTS)[K] | undefined {
  let best: string | undefined;
  let bestMult = 1;
  for (let i = 0, len = minerals.length; i < len; i++) {
    const m = minerals[i];
    const mult = boostMult(kind, m);
    if (mult > bestMult) {
      best = m;
      bestMult = mult;
    }
  }
  return best as keyof (typeof BOOST_MULTS)[K] | undefined;
}

function buildBoostProfile(boost?: BoostInput): BoostProfile | undefined {
  const minerals = boostMinerals(boost);
  if (minerals.length === 0) return undefined;
  const build = pickBestBoost(minerals, "build");
  const carry = pickBestBoost(minerals, "carry");
  const move = pickBestBoost(minerals, "move");
  return build || carry || move ? { build, carry, move } : undefined;
}

export function scoreBuild(
  body: BodyShape,
  supplyDist: number,
  arrivalTtl: number,
  maxEnergyEt: number,
  boost?: BoostInput
): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0 || body.carry <= 0) return invalidScore("no ttl or WORK/CARRY");
  const profile = buildBoostProfile(boost);
  const buildMult = boostMult("build", profile?.build);
  const sustained =
    (profile ? boostedBuildRate(body, supplyDist, profile) : buildRate(body, supplyDist)) * (arrivalTtl / CREEP_LIFE);
  const rate = Math.min(sustained, maxEnergyEt * buildMult);
  const { energyEt: bodyEnergyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  return {
    ok: rate > 0,
    outputEt: rate,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt: rate / buildMult + bodyEnergyEt, spawnPartsEt, cpuPerTick: INTENT_CPU + 0.05 },
    value: rate - bodyEnergyEt,
    note: `build ${body.work}W${body.carry}C @ d=${supplyDist} => ${rate.toFixed(1)} prog/t`
  };
}

const desc = (a: number, b: number): number => b - a;

function buildOutcome(
  creep: Creep,
  workParts: number,
  avail: number,
  buildRemaining: number
): { progress: number; spent: number } {
  const base = Math.min(workParts * BUILD_POWER, avail, buildRemaining);
  if (base <= 0 || !creep.body?.length) return { progress: base, spent: base };
  const mults: number[] = [];
  let hasBoost = false;
  for (let i = 0, len = creep.body.length; i < len; i++) {
    const p = creep.body[i];
    if (p.type !== WORK || p.hits <= 0) continue;
    const mult = boostOf(p).build;
    if (mult && mult > 1) {
      mults.push(mult);
      hasBoost = true;
    } else {
      mults.push(1);
    }
  }
  if (!hasBoost) return { progress: base, spent: base };
  mults.sort(desc);
  let energyLeft = Math.min(avail, workParts * BUILD_POWER);
  let spent = 0;
  let total = 0;
  for (let i = 0, len = mults.length; i < len; i++) {
    const mult = mults[i];
    if (energyLeft <= 0 || Math.floor(total + 1e-9) >= buildRemaining) break;
    const take = Math.min(BUILD_POWER, energyLeft);
    const add = take * mult;
    if (Math.floor(total + add + 1e-9) <= buildRemaining) {
      spent += take;
      total += add;
      energyLeft -= take;
    } else {
      const rem = buildRemaining - total;
      const need = Math.min(take, Math.max(0, Math.ceil(rem / mult - 1e-9)));
      spent += need;
      total = buildRemaining;
      break;
    }
  }
  return { progress: Math.min(buildRemaining, Math.floor(total + 1e-9)), spent };
}

function makeReport(at: string, output: number, c0: number, deliveredTtl?: number): Report<"progress"> {
  return {
    gave: [amount("progress", at, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  };
}

export function runBuilding(
  supplyNode: WorldNode,
  site: ConstructionSite,
  at: string,
  creep: Creep,
  boost?: BoostSpec
): Report<"progress"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  if (stepBoost(creep, boost, boost?.labNode?.labs, boost?.labNode?.posts)) {
    return makeReport(at, output, c0, deliveredTtl);
  }

  const carried = creep.store[RESOURCE_ENERGY];
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const workParts = creep.getActiveBodyparts(WORK);
  const inSiteRoom = creep.room.name === site.pos.roomName;
  const atSite = inSiteRoom && near(creep, site, 3);
  const siteBlocked =
    inSiteRoom &&
    isObstacle(site.structureType) &&
    creep.room.lookForAt(LOOK_CREEPS, site.pos.x, site.pos.y).length > 0;
  const buildRemaining = Math.max(0, site.progressTotal - site.progress);

  syncDelivery(creep);

  if (!creep.memory.d) {
    if (creep.room.name !== supplyNode.room) {
      moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
      return makeReport(at, output, c0, deliveredTtl);
    }
    const freeCap = creep.store.getFreeCapacity(RESOURCE_ENERGY);
    const adj = adjacentEnergySource(creep, supplyNode, 25, freeCap);
    const draw = adj?.draw ?? 0;
    const need = supplyNode.kind === "spawn" ? refillNeed(supplyNode) : 0;
    if (need > 0 && (supplyNode.bufferedEnergy <= need || (draw > 0 && supplyNode.bufferedEnergy - draw < need))) {
      if (carried >= cap * 0.75) {
        creep.memory.d = true;
      } else {
        moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
        return makeReport(at, output, c0, deliveredTtl);
      }
    }
    if (!creep.memory.d) {
      const { found, took } = takeEnergyAt(creep, supplyNode, 25, roadMoveOpts(creep, 5, carried));
      if (found && draw > 0) supplyNode.bufferedEnergy = Math.max(0, supplyNode.bufferedEnergy - draw);
      const { source } = supplyNode;
      if (!found && source && !hasMinerNear(source)) {
        if (!near(creep, source)) moveToward(creep, supplyNode, 1, roadMoveOpts(creep, 10, carried));
        else if (creep.harvest(source) === OK) {
          const expected = carried + claimHarvest(source, workParts * HARVEST_POWER);
          if (expected >= cap && !atSite) moveToPos(creep, site, 3, roadMoveOpts(creep, 8, cap));
        }
      } else if (!found) {
        moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
      } else if (took > 0) {
        const expected = Math.min(cap, carried + took);
        if (expected >= cap && !atSite) moveToPos(creep, site, 3, roadMoveOpts(creep, 8, expected));
      }
      return makeReport(at, output, c0, deliveredTtl);
    }
  }

  if (!atSite) {
    moveToPos(creep, site, 3, roadMoveOpts(creep, 8, carried));
    return makeReport(at, output, c0, deliveredTtl);
  }
  let rem = carried;
  if (carried > 0) {
    deliveredTtl = markArrived(creep);
    if (!siteBlocked && creep.build(site) === OK) {
      const { progress, spent } = buildOutcome(creep, workParts, carried, buildRemaining);
      output = progress;
      rem = Math.max(0, carried - spent);
    }
  }
  if (rem === 0 && !siteBlocked && output > 0) moveToSupply(creep, supplyNode, 25, cap);
  return makeReport(at, output, c0, deliveredTtl);
}

function findMatchingOpenSite(
  openSites: ConstructionSite[],
  colonySite: ConstructionSite | undefined,
  roomName: string,
  structureType: BuildableStructureConstant,
  x: number,
  y: number
): ConstructionSite | undefined {
  for (let i = 0, len = openSites.length; i < len; i++) {
    const s = openSites[i];
    if (s.pos.x === x && s.pos.y === y && s.pos.roomName === roomName && s.structureType === structureType) {
      return s;
    }
  }
  if (
    colonySite &&
    colonySite.pos.x === x &&
    colonySite.pos.y === y &&
    colonySite.pos.roomName === roomName &&
    colonySite.structureType === structureType
  ) {
    return colonySite;
  }
  return undefined;
}

function spawnNameTaken(name: string): boolean {
  if (Game.spawns[name]) return true;
  const sites = Game.constructionSites;
  for (const id in sites) {
    if ((sites[id] as { name?: string }).name === name) return true;
  }
  return false;
}

export const buildOp: CreepOpType<"build"> = {
  actor: "creep",
  traits: { domain: "build", boundary: true },
  station: i => i.site.id,
  id: (i, room) =>
    `build:${i.site.id}${i.site.room !== room && i.site.structureType === "spawn" ? `<${i.supply.at}` : ""}`,
  score: i => {
    const buildMult = boostMult("build", buildBoostProfile(i.boost)?.build);
    const sc = crewed(
      "progress",
      i.site.id,
      i.crew,
      ttl => scoreBuild(i.crew.body, i.dist, ttl, i.supply.rate, i.boost),
      i.supply.rate * buildMult,
      i.supply
    );
    if (buildMult === 1 || !sc.takes) return sc;
    const takes = sc.takes;
    const scaled = new Array<(typeof takes)[number]>(takes.length);
    for (let j = 0, len = takes.length; j < len; j++) {
      const t = takes[j];
      scaled[j] = t.good === "energy" ? { ...t, rate: t.rate / buildMult } : t;
    }
    return { ...sc, takes: scaled };
  },
  prepare: ({ graph }, inputs) => {
    const { site, supply } = inputs;
    const from = graph.nodes[supply.at];
    if (from?.kind === "source") {
      const job = buildOp.id(inputs, graph.roomName);
      const creeps = graph.rooms[graph.roomName].creeps;
      const fromRoom = from.room;
      let owed = 0;
      for (let i = 0, len = creeps.length; i < len; i++) {
        const c = creeps[i];
        if (c.memory.job === job && !c.spawning && c.room.name === fromRoom) {
          owed += c.store.getCapacity(RESOURCE_ENERGY);
        }
      }
      from.owed = owed;
    }
    const room = Game.rooms[site.room];
    if (!room) return;
    if (site.tiles) return layRoad(graph, site, site.tiles);
    const settling = site.room === graph.colony?.room;
    const colonySite = graph.colony?.site;
    const obstacle = isObstacle(site.structureType);
    const openSites = graph.openSites;
    if (findMatchingOpenSite(openSites, colonySite, site.room, site.structureType, site.x, site.y)) {
      if (obstacle) clearSiteTile(room, site);
      return;
    }
    if (settling) {
      if (colonySite) return;
    } else {
      for (let i = 0, len = openSites.length; i < len; i++) {
        if (openSites[i].structureType !== STRUCTURE_ROAD) return;
      }
    }
    if (site.structureType === STRUCTURE_STORAGE) {
      const structs = room.lookForAt(LOOK_STRUCTURES, site.x, site.y);
      for (let i = 0, len = structs.length; i < len; i++) {
        if (structs[i].structureType === STRUCTURE_CONTAINER) {
          structs[i].destroy();
          return;
        }
      }
    }
    if (obstacle) clearSiteTile(room, site);
    if (settling) markFirstSpawn(room, site);
    else if (site.structureType === STRUCTURE_SPAWN) {
      let k = 2;
      while (spawnNameTaken(spawnName(room.name, k))) k++;
      room.createConstructionSite(site.x, site.y, STRUCTURE_SPAWN, spawnName(room.name, k));
    } else room.createConstructionSite(site.x, site.y, site.structureType);
  },
  run: ({ graph }, i, creep) => {
    const from = graph.nodes[i.supply.at];
    if (!from) return null;
    const openSites = graph.openSites;
    const colonySite = graph.colony?.site;
    const roomName = i.site.room;
    const structureType = i.site.structureType;
    let standing: ConstructionSite | undefined;
    const tiles = i.site.tiles;
    if (tiles) {
      for (let t = 0, len = tiles.length; t < len; t++) {
        const pt = tiles[t];
        standing = findMatchingOpenSite(openSites, colonySite, roomName, structureType, pt.x, pt.y);
        if (standing) break;
      }
    } else {
      standing = findMatchingOpenSite(openSites, colonySite, roomName, structureType, i.site.x, i.site.y);
    }
    if (!standing) return null;
    const labNode = i.boost?.labNodeId ? graph.nodes[i.boost.labNodeId] : graph.labNode ?? undefined;
    const boost = i.boost && labNode ? { mineral: i.boost.mineral, minerals: i.boost.minerals, labNode } : undefined;
    return runBuilding(from, standing, i.site.id, creep, boost);
  }
};
