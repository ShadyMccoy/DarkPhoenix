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
import "./ambient";
import { KEEPER_REACH, perilIn } from "./perils";
import type { Refill, WorldNode } from "./types";
import { blockStructures, moveToward, raidersIn, roomRaided, stepAway, stepOffBorder } from "./defs/move";
import { isClosed, isGuarded } from "./paths";
import { moveOrTransfer, near, range, roadMoveOpts, syncDelivery } from "./defs/shared";
import { runBuilding } from "./defs/build";

export { planUpgraders, scoreUpgrade } from "./upgradeScore";
export { runBidding } from "./defs/bid";
export { runBreach, salvageOf, scoreBreach } from "./defs/breach";
export { runBuilding, scoreBuild } from "./defs/build";
export { runOffering } from "./defs/offer";
export { runClaim, scoreClaim } from "./defs/claim";
export { runCoreBuster } from "./defs/clearCore";
export { runCrossing } from "./defs/cross";
export { runFilling } from "./defs/fill";
export { runGuard } from "./defs/guard";
export { runHauling, runHubKeeper, runTeller, scoreHaul } from "./defs/haul";
export { runMineralHauling, scoreHaulMineral } from "./defs/haulMineral";
export type { FuelErrand } from "./defs/haulMineral";
export { runHunting, scoreHunt } from "./defs/hunt";
export { noteIncomingLinkShot, runLink, scoreLink } from "./defs/link";
export { runMinHaul, scoreMinHaul } from "./defs/minHaul";
export type { MinHaulPlaces } from "./defs/minHaul";
export { runSourceMining, scoreMine, scoreMineRound } from "./defs/mine";
export { runMineralMining, scoreMineMineral } from "./defs/mineMineral";
export {
  BOOST_MIN_TTL,
  waitsAtLab,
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
export { scoreRoadHaul } from "./defs/roadHaul";
export { runScout } from "./defs/scout";
export { runSelling } from "./defs/sell";
export { runSending } from "./defs/send";
export { INTENT_CPU, boostOf, opsBodyCost, opsPartCount, scoreSpawn } from "./defs/shared";
export { birthDirections, opsBodyList, runCreepSpawning } from "./defs/spawn";
export { STALL, runTowers, towerPower } from "./defs/tower";
export { runUnclaim } from "./defs/unclaim";
export { runUpgrading, upgradeCp } from "./defs/upgrade";
export { runWork, scoreWork } from "./defs/work";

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
