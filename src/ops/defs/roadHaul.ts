import type { BoostInput, CreepOpType } from "../contract";
import { INTENT_CPU, crewed, haulPath, invalidScore } from "./shared";
import { ROAD_UPKEEP_ET_PER_TILE, ROAD_WEAR_ET_PER_PART, bodyCost, haulRate, partCount } from "../../primitives";
import { boostMultFor, haulRun } from "./haul";
import type { BodyShape } from "../../sizing";
import type { OpScore } from "../types";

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
  upkeepCount = 1,
  boost?: BoostInput
): OpScore {
  if (!roaded) return invalidScore("requires paved road corridor");
  const moveMult = boostMultFor("move", boost);
  if (arrivalTtl <= 0 || body.carry <= 0 || body.move <= 0 || body.work + body.carry > body.move * 2 * moveMult) {
    return invalidScore(`needs arrival ttl and <=${2 * moveMult}:1 CARRY:MOVE roaded ratio`);
  }
  const carryMult = boostMultFor("carry", boost);
  const gross = Math.min(haulRate(body.carry * carryMult, Math.max(dist, 1)), maxFlow);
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

export const roadHaulOp: CreepOpType<"roadHaul"> = {
  actor: "creep",
  traits: { domain: "logistics" },
  station: i => i.supply.at,
  id: i => `roadHaul:${haulPath(i)}`,
  score: i =>
    crewed(
      "energy",
      i.toNodeId,
      i.crew,
      ttl =>
        scoreRoadHaul(i.crew.body, i.dist, ttl, i.supply.rate, true, i.tiles, i.swampTiles ?? 0, i.crew.rate, i.boost),
      i.supply.rate,
      i.supply
    ),
  run: ({ graph }, i, creep) => haulRun(graph, i, creep, true, i.tiles)
};
