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

const hasMinerNear = (source: Source): boolean =>
  source.room.find(FIND_MY_CREEPS).some(c => isMineJob(c.memory.job) && near(c, source, 3));

function clearSiteTile(room: Room, site: { x: number; y: number }): void {
  const blockers = room
    .lookForAt(LOOK_CREEPS, site.x, site.y)
    .filter(c => c.my && !c.spawning && c.fatigue === 0 && c.getActiveBodyparts(MOVE) > 0);
  if (blockers.length === 0) return;
  const terrain = room.getTerrain();
  const ctrl = room.controller;
  const supplies = blockers.some(c => c.memory.job?.startsWith("upgrade:"))
    ? room.find(FIND_STRUCTURES, {
        filter: s =>
          s.structureType === STRUCTURE_CONTAINER ||
          s.structureType === STRUCTURE_STORAGE ||
          s.structureType === STRUCTURE_LINK
      })
    : [];
  for (const creep of blockers) {
    const upgrading = creep.memory.job?.startsWith("upgrade:") ?? false;
    let bestDir: DirectionConstant | undefined;
    let bestScore = -Infinity;
    for (const [dir, dx, dy] of STEP_DIRS) {
      const nx = site.x + dx;
      const ny = site.y + dy;
      if (nx <= 0 || nx >= 49 || ny <= 0 || ny >= 49) continue;
      const t = terrain.get(nx, ny);
      if (t === TERRAIN_MASK_WALL) continue;
      const structs = room.lookForAt(LOOK_STRUCTURES, nx, ny);
      if (structs.some(s => isObstacle(s.structureType))) continue;
      if (room.lookForAt(LOOK_CONSTRUCTION_SITES, nx, ny).some(cs => isObstacle(cs.structureType))) continue;
      const occupants = room.lookForAt(LOOK_CREEPS, nx, ny);
      if (
        occupants.some(
          o =>
            !o.my ||
            o.spawning ||
            o.getActiveBodyparts(MOVE) === 0 ||
            (o.memory.job?.startsWith("mine:") ?? false) ||
            (o.memory.job?.startsWith("mineMineral:") ?? false)
        )
      ) {
        continue;
      }
      const hasRoad = structs.some(s => s.structureType === STRUCTURE_ROAD);
      const hasContainer = structs.some(s => s.structureType === STRUCTURE_CONTAINER);
      let score = occupants.length === 0 ? 1000 : 0;
      if (hasRoad) score += 20;
      else if (t !== TERRAIN_MASK_SWAMP) score += 10;
      if (!hasContainer) score += 5;
      if (upgrading && ctrl) {
        if (Math.max(Math.abs(nx - ctrl.pos.x), Math.abs(ny - ctrl.pos.y)) <= 3) score += 100;
        if (supplies.some(s => Math.max(Math.abs(s.pos.x - nx), Math.abs(s.pos.y - ny)) <= 1)) score += 50;
      }
      if (score > bestScore) {
        bestScore = score;
        bestDir = dir;
      }
    }
    if (bestDir !== undefined) creep.move(bestDir);
  }
}

function buildBoostProfile(boost?: BoostInput): BoostProfile | undefined {
  const minerals = boostMinerals(boost);
  if (minerals.length === 0) return undefined;
  const pick = <K extends keyof typeof BOOST_MULTS>(kind: K): keyof (typeof BOOST_MULTS)[K] | undefined => {
    let best: string | undefined;
    let bestMult = 1;
    for (const m of minerals) {
      const mult = boostMult(kind, m);
      if (mult > bestMult) {
        best = m;
        bestMult = mult;
      }
    }
    return best as keyof (typeof BOOST_MULTS)[K] | undefined;
  };
  const build = pick("build");
  const carry = pick("carry");
  const move = pick("move");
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
  for (const p of creep.body) {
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
  mults.sort((a, b) => b - a);
  let energyLeft = Math.min(avail, workParts * BUILD_POWER);
  let spent = 0;
  let total = 0;
  for (const mult of mults) {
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
  const done = (): Report<"progress"> => ({
    gave: [amount("progress", at, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  if (stepBoost(creep, boost, boost?.labNode?.labs, boost?.labNode?.posts)) return done();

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
  const supplyLowForSpawn = (draw: number): boolean => {
    const need = supplyNode.kind === "spawn" ? refillNeed(supplyNode) : 0;
    return need > 0 && (supplyNode.bufferedEnergy <= need || (draw > 0 && supplyNode.bufferedEnergy - draw < need));
  };
  const tryBuild = (avail: number): number => {
    if (!atSite || avail <= 0) return avail;
    deliveredTtl = markArrived(creep);
    if (siteBlocked) return avail;
    if (creep.build(site) === OK) {
      const { progress, spent } = buildOutcome(creep, workParts, avail, buildRemaining);
      output = progress;
      return Math.max(0, avail - spent);
    }
    return avail;
  };
  const stepToSite = (expectedEnergy: number): void => {
    if (!atSite) moveToPos(creep, site, 3, roadMoveOpts(creep, 8, expectedEnergy));
  };
  const stepToSupply = (): void => {
    moveToSupply(creep, supplyNode, 25, cap);
  };

  syncDelivery(creep);

  if (!creep.memory.d) {
    if (creep.room.name !== supplyNode.room) {
      moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
      return done();
    }
    const freeCap = creep.store.getFreeCapacity(RESOURCE_ENERGY);
    const adj = adjacentEnergySource(creep, supplyNode, 25, freeCap);
    const draw = adj?.draw ?? 0;
    if (supplyLowForSpawn(draw)) {
      if (carried >= cap * 0.75) {
        creep.memory.d = true;
      } else {
        moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
        return done();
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
          if (expected >= cap) stepToSite(cap);
        }
      } else if (!found) {
        moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
      } else if (took > 0) {
        const expected = Math.min(cap, carried + took);
        if (expected >= cap) stepToSite(expected);
      }
      return done();
    }
  }

  if (!atSite) {
    stepToSite(carried);
    return done();
  }
  if (tryBuild(carried) === 0 && !siteBlocked && output > 0) stepToSupply();
  return done();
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
    return {
      ...sc,
      takes: sc.takes.map(t => (t.good === "energy" ? { ...t, rate: t.rate / buildMult } : t))
    };
  },
  prepare: ({ graph }, inputs) => {
    const { site, supply } = inputs;
    const from = graph.nodes[supply.at];
    if (from?.kind === "source") {
      const job = buildOp.id(inputs, graph.roomName);
      const crew = graph.rooms[graph.roomName].creeps.filter(
        c => c.memory.job === job && !c.spawning && c.room.name === from.room
      );
      from.owed = crew.reduce((sum, c) => sum + c.store.getCapacity(RESOURCE_ENERGY), 0);
    }
    const room = Game.rooms[site.room];
    if (!room) return;
    if (site.tiles) return layRoad(graph, site, site.tiles);
    const settling = site.room === graph.colony?.room;
    const colonySite = graph.colony?.site;
    const obstacle = isObstacle(site.structureType);
    const standing = [...graph.openSites, ...(colonySite ? [colonySite] : [])].some(
      s =>
        s.pos.roomName === site.room &&
        s.pos.x === site.x &&
        s.pos.y === site.y &&
        s.structureType === site.structureType
    );
    if (standing) {
      if (obstacle) clearSiteTile(room, site);
      return;
    }
    if (settling ? colonySite : graph.openSites.some(s => s.structureType !== STRUCTURE_ROAD)) return;
    if (site.structureType === STRUCTURE_STORAGE) {
      const inTheWay = room
        .lookForAt(LOOK_STRUCTURES, site.x, site.y)
        .find(s => s.structureType === STRUCTURE_CONTAINER);
      if (inTheWay) {
        inTheWay.destroy();
        return;
      }
    }
    if (obstacle) clearSiteTile(room, site);
    if (settling) markFirstSpawn(room, site);
    else if (site.structureType === STRUCTURE_SPAWN) {
      const taken = (n: string): boolean =>
        Boolean(Game.spawns[n]) || Object.values(Game.constructionSites).some(s => (s as { name?: string }).name === n);
      let k = 2;
      while (taken(spawnName(room.name, k))) k++;
      room.createConstructionSite(site.x, site.y, STRUCTURE_SPAWN, spawnName(room.name, k));
    } else room.createConstructionSite(site.x, site.y, site.structureType);
  },
  run: ({ graph }, i, creep) => {
    const from = graph.nodes[i.supply.at];
    const spots = i.site.tiles ?? [i.site];
    const open = [...graph.openSites, ...(graph.colony?.site ? [graph.colony.site] : [])].filter(
      s => s.pos.roomName === i.site.room && s.structureType === i.site.structureType
    );
    const next = spots.find(t => open.some(s => s.pos.x === t.x && s.pos.y === t.y));
    const standing = next && open.find(s => s.pos.x === next.x && s.pos.y === next.y);
    const labNode = i.boost?.labNodeId ? graph.nodes[i.boost.labNodeId] : graph.labNode ?? undefined;
    const boost = i.boost && labNode ? { mineral: i.boost.mineral, minerals: i.boost.minerals, labNode } : undefined;
    return from && standing ? runBuilding(from, standing, i.site.id, creep, boost) : null;
  }
};
