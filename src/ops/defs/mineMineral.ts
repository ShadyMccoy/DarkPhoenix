import { EXTRACTOR_PERIOD, HARVEST_MINERAL_POWER } from "../../primitives";
import {
  INTENT_CPU,
  STEPS,
  bodyAmort,
  crewed,
  invalidScore,
  isObstacle,
  isStationaryCreep,
  markArrived,
  near,
  nowCpu,
  range
} from "./shared";
import type { OpScore, WorldNode } from "../types";
import { Report, amount } from "../flow";
import type { BodyShape } from "../../sizing";
import type { CreepOpType } from "../contract";
import { moveToward } from "./move";

export function scoreMineMineral(body: BodyShape, arrivalTtl: number, mineralAmount = Infinity, worth = 1.5): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0 || mineralAmount <= 0) return invalidScore("no ttl, WORK, or mineral");
  const gross = (body.work * HARVEST_MINERAL_POWER) / EXTRACTOR_PERIOD;
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  const cpuPerTick = INTENT_CPU / EXTRACTOR_PERIOD + 0.02;
  return {
    ok: gross > 0,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: gross * worth - energyEt,
    note: `${body.work}W mineral yields ${gross.toFixed(2)} u/t (body ${energyEt.toFixed(2)} e/t @ ttl ${arrivalTtl})`
  };
}

export const mineralStepTile = new Map<string, { pos: number; tick: number }>();

export function stepMineralTo(
  creep: Creep,
  target: { x: number; y: number; roomName: string },
  opts: MoveToOpts
): void {
  if (creep.fatigue > 0) return;
  const here = creep.pos.x * 50 + creep.pos.y;
  const prev = mineralStepTile.get(creep.name);
  if (prev && prev.pos === here && Game.time - prev.tick <= 2 && creep.room.name === target.roomName) {
    const terrain = Game.map.getRoomTerrain(creep.room.name);
    const curD = range(creep.pos.x, creep.pos.y, target.x, target.y);
    let bestDir: DirectionConstant | undefined;
    let bestD = Infinity;
    for (const [k, dir] of Object.entries(STEPS)) {
      const [dx, dy] = k.split(",").map(Number);
      const nx = creep.pos.x + dx;
      const ny = creep.pos.y + dy;
      if (nx <= 0 || nx >= 49 || ny <= 0 || ny >= 49) continue;
      if (terrain.get(nx, ny) === TERRAIN_MASK_WALL) continue;
      if (creep.room.lookForAt(LOOK_STRUCTURES, nx, ny).some(s => isObstacle(s.structureType))) continue;
      if (creep.room.lookForAt(LOOK_CREEPS, nx, ny).length > 0) continue;
      const d = range(nx, ny, target.x, target.y);
      if (d <= curD + 1 && d < bestD) {
        bestD = d;
        bestDir = dir;
      }
    }
    if (bestDir !== undefined) {
      mineralStepTile.set(creep.name, { pos: here, tick: Game.time });
      creep.move(bestDir);
      return;
    }
  }
  mineralStepTile.set(creep.name, { pos: here, tick: Game.time });
  creep.moveTo(new RoomPosition(target.x, target.y, target.roomName), opts);
}

export function runMineralMining(mineralNode: WorldNode, creep: Creep): Report<"mineral"> {
  const c0 = nowCpu();
  let output = 0;
  const done = (ttl?: number): Report<"mineral"> => ({
    gave: [amount("mineral", mineralNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl: ttl
  });
  const mineral = mineralNode.mineral;
  const extractor = mineralNode.extractor;
  if (!mineral || !extractor || creep.room.name !== mineralNode.room) {
    moveToward(creep, mineralNode, 1);
    return done();
  }
  const workParts = creep.getActiveBodyparts(WORK);
  const parks = (mineralNode.stores ?? []).filter(
    st => st.structureType === STRUCTURE_CONTAINER && range(st.pos.x, st.pos.y, mineral.pos.x, mineral.pos.y) <= 1
  );
  const standsOn = (c: Creep, st: { pos: RoomPosition }): boolean => c.pos.x === st.pos.x && c.pos.y === st.pos.y;
  const park =
    parks.find(st => standsOn(creep, st)) ??
    parks.find(st => !creep.room.lookForAt(LOOK_CREEPS, st.pos.x, st.pos.y).some(c => isStationaryCreep(c)));
  const canHarvest = (): boolean => {
    if (mineral.mineralAmount <= 0 || extractor.cooldown > 0) return false;
    if (park) return park.store.getFreeCapacity() > 0;
    return (mineralNode.bufferedMineral ?? 0) < 1000;
  };
  if (park && creep.getActiveBodyparts(CARRY) === 0 && !standsOn(creep, park)) {
    stepMineralTo(creep, park.pos, { reusePath: 10 });
    if (near(creep, mineral) && canHarvest() && creep.harvest(mineral) === OK) {
      output = Math.min(mineral.mineralAmount, workParts * HARVEST_MINERAL_POWER);
    }
    return done();
  }
  if (!near(creep, mineral)) {
    stepMineralTo(creep, mineral.pos, { reusePath: 10 });
    return done();
  }
  mineralStepTile.delete(creep.name);
  const arrivalTtl = markArrived(creep);
  if (canHarvest() && creep.harvest(mineral) === OK) {
    output = Math.min(mineral.mineralAmount, workParts * HARVEST_MINERAL_POWER);
  }
  return done(arrivalTtl);
}

export const mineMineralOp: CreepOpType<"mineMineral"> = {
  actor: "creep",
  traits: { domain: "mineral", boundary: true },
  station: i => i.mineralNodeId,
  id: i => `mineMineral:${i.mineralNodeId}`,
  score: i => crewed("mineral", i.mineralNodeId, i.crew, ttl => scoreMineMineral(i.crew.body, ttl), i.mineralRate),
  run: ({ graph }, i, creep) => {
    const mineral = graph.nodes[i.mineralNodeId];
    return mineral ? runMineralMining(mineral, creep) : null;
  }
};
