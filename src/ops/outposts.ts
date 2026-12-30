/**
 * A shard on which we have no spawn: creeps come in by a gate, scouts look round, a claimer takes the best room, and
 * workmen dig there and build the first spawn. From then on the room plans for itself like any other.
 */
import { bestLand, lostRooms, newsOf, readBase, readOutposts } from "./nodes";
import { runClaim, runPioneer, runScout, runUnclaim } from "./ops";
import { planSpawnSpot } from "./placement";
import { NEWS_EVERY, splitCpu, tellNews } from "./shards";
import { markFirstSpawn } from "./sites";
import { WorldNode } from "./types";

type Settling = NonNullable<ReturnType<typeof readBase>>;

function markSpawn({ controller, sources, site }: Settling): void {
  const spot = site ? null : planSpawnSpot(controller.room, [controller, ...sources]);
  if (spot) markFirstSpawn(Game.rooms[controller.room], spot);
}

/** The source with the fewest workmen on it that has a tile left to dig from. */
function sourceFor(c: Creep, { sources }: Settling): WorldNode | undefined {
  const jobOf = (s: WorldNode): string => `work:${s.id}`;
  const own = sources.find(s => jobOf(s) === c.memory.job);
  if (own) return own;
  const crewOf = (s: WorldNode): number =>
    Object.values(Game.creeps).filter(o => o.memory.job === jobOf(s)).length + (s.spots > 0 ? 0 : Infinity);
  const rate = (s: WorldNode): number => (s.spots > 0 ? crewOf(s) / s.spots : Infinity);
  const pick = sources.slice().sort((a, b) => {
    const ra = rate(a);
    const rb = rate(b);
    return ra === rb ? 0 : ra < rb ? -1 : 1;
  })[0];
  if (pick) c.memory.job = jobOf(pick);
  return pick;
}

type EnergyStore = StructureStorage | StructureTerminal | StructureContainer | Ruin;
type EnergyPickup = { kind: "drop"; target: Resource } | { kind: "store"; target: EnergyStore };

function energyOf(target: EnergyStore): number {
  return target.store.getUsedCapacity(RESOURCE_ENERGY);
}

function findEnergyPickup(
  c: Creep,
  site: ConstructionSite | undefined,
  avoidSitePile: boolean
): EnergyPickup | undefined {
  const drops = c.room.find(FIND_DROPPED_RESOURCES, {
    filter: r =>
      r.resourceType === RESOURCE_ENERGY && r.amount > 0 && (!avoidSitePile || !site || r.pos.getRangeTo(site) > 1)
  });
  if (drops.length > 0) {
    drops.sort((a, b) => b.amount - a.amount || c.pos.getRangeTo(a) - c.pos.getRangeTo(b));
    return { kind: "drop", target: drops[0] };
  }
  const structures = c.room.find(FIND_STRUCTURES, {
    filter: (s): s is StructureStorage | StructureTerminal | StructureContainer =>
      (s.structureType === STRUCTURE_STORAGE ||
        s.structureType === STRUCTURE_TERMINAL ||
        s.structureType === STRUCTURE_CONTAINER) &&
      s.store.getUsedCapacity(RESOURCE_ENERGY) > 0
  });
  const ruins = c.room.find(FIND_RUINS, {
    filter: r => r.store.getUsedCapacity(RESOURCE_ENERGY) > 0
  });
  const stores: EnergyStore[] = [...structures, ...ruins];
  if (stores.length > 0) {
    stores.sort((a, b) => energyOf(b) - energyOf(a) || c.pos.getRangeTo(a) - c.pos.getRangeTo(b));
    return { kind: "store", target: stores[0] };
  }
  return undefined;
}

function runRebuildHauler(c: Creep, base: Settling): void {
  const targetRoom = base.controller.room;
  c.memory.opRoom = targetRoom;
  const anchor = base.site ? base.site.pos : new RoomPosition(base.controller.x, base.controller.y, targetRoom);
  if (c.room.name !== targetRoom) {
    c.moveTo(anchor, { reusePath: 5 });
    return;
  }
  const used = c.store.getUsedCapacity(RESOURCE_ENERGY);
  const free = c.store.getFreeCapacity(RESOURCE_ENERGY);
  if (c.memory.d && used === 0) c.memory.d = false;
  else if (!c.memory.d && free === 0) c.memory.d = true;

  const pioneers = c.room
    .find(FIND_MY_CREEPS, {
      filter: o => o.id !== c.id && o.getActiveBodyparts(WORK) > 0 && o.store.getFreeCapacity(RESOURCE_ENERGY) > 0
    })
    .sort((a, b) => anchor.getRangeTo(a) - anchor.getRangeTo(b) || c.pos.getRangeTo(a) - c.pos.getRangeTo(b));

  const pickup = !c.memory.d ? findEnergyPickup(c, base.site, pioneers.length === 0) : undefined;
  if (!c.memory.d && used > 0 && !pickup) c.memory.d = true;

  if (c.memory.d) {
    if (pioneers.length > 0) {
      if (c.transfer(pioneers[0], RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        c.moveTo(pioneers[0], { reusePath: 5 });
      }
      return;
    }
    if (base.site) {
      if (c.pos.getRangeTo(base.site) > 1) c.moveTo(base.site, { reusePath: 5 });
      else c.drop(RESOURCE_ENERGY);
      return;
    }
    const anyPioneer = c.room
      .find(FIND_MY_CREEPS, { filter: o => o.id !== c.id && o.getActiveBodyparts(WORK) > 0 })
      .sort((a, b) => anchor.getRangeTo(a) - anchor.getRangeTo(b) || c.pos.getRangeTo(a) - c.pos.getRangeTo(b))[0];
    const waitAt = anyPioneer ? anyPioneer.pos : anchor;
    if (c.pos.getRangeTo(waitAt) > 2) c.moveTo(waitAt, { reusePath: 5 });
    return;
  }

  if (!pickup) return;
  const res = pickup.kind === "drop" ? c.pickup(pickup.target) : c.withdraw(pickup.target, RESOURCE_ENERGY);
  if (res === ERR_NOT_IN_RANGE) c.moveTo(pickup.target, { reusePath: 5 });
}

function isGuard(c: Creep): boolean {
  return c.getActiveBodyparts(ATTACK) > 0 || c.getActiveBodyparts(RANGED_ATTACK) > 0 || c.getActiveBodyparts(HEAL) > 0;
}

function runRebuildGuard(c: Creep, base: Settling): void {
  const targetRoom = base.controller.room;
  c.memory.opRoom = targetRoom;
  const anchor = base.site ? base.site.pos : new RoomPosition(base.controller.x, base.controller.y, targetRoom);
  if (c.room.name !== targetRoom) {
    c.moveTo(anchor, { reusePath: 5 });
    return;
  }

  const hasHeal = c.getActiveBodyparts(HEAL) > 0;
  const hasRanged = c.getActiveBodyparts(RANGED_ATTACK) > 0;
  const hasAttack = c.getActiveBodyparts(ATTACK) > 0;
  let moved = false;
  let usedMelee = false;
  let usedRanged = false;
  let healingAlly = false;

  if (hasHeal) {
    const hurt = c.room.find(FIND_MY_CREEPS, { filter: o => o.hits < o.hitsMax }).sort((a, b) => {
      const aSelfLow = a.id === c.id && a.hits * 2 < a.hitsMax ? 0 : 1;
      const bSelfLow = b.id === c.id && b.hits * 2 < b.hitsMax ? 0 : 1;
      return (
        aSelfLow - bSelfLow || a.hits / a.hitsMax - b.hits / b.hitsMax || c.pos.getRangeTo(a) - c.pos.getRangeTo(b)
      );
    })[0];
    if (hurt) {
      const range = c.pos.getRangeTo(hurt);
      if (range <= 1) {
        c.heal(hurt);
        usedMelee = true;
        if (hurt.id !== c.id) healingAlly = true;
      } else {
        if (range <= 3) {
          c.rangedHeal(hurt);
          usedRanged = true;
        }
        c.moveTo(hurt, { reusePath: 5 });
        moved = true;
      }
    }
  }

  const hostile =
    hasRanged || hasAttack
      ? c.room.find(FIND_HOSTILE_CREEPS).sort((a, b) => c.pos.getRangeTo(a) - c.pos.getRangeTo(b) || a.hits - b.hits)[0]
      : undefined;
  if (hostile) {
    const range = c.pos.getRangeTo(hostile);
    if (hasRanged && !usedRanged) {
      if (range <= 3) c.rangedAttack(hostile);
      else if (!moved) {
        c.moveTo(hostile, { reusePath: 5 });
        moved = true;
      }
    }
    if (hasAttack && !usedMelee) {
      if (range <= 1) c.attack(hostile);
      else if (!moved) {
        c.moveTo(hostile, { reusePath: 5 });
        moved = true;
      }
    }
    return;
  }

  if (!moved && !healingAlly && c.pos.getRangeTo(anchor) > 3) {
    c.moveTo(anchor, { reusePath: 5 });
  }
}

export function runOutposts(): void {
  for (const ctrl of lostRooms()) runUnclaim(ctrl);
  const tells = Game.time % NEWS_EVERY === 0;
  const crew = Object.keys(Game.spawns).length === 0 ? Object.values(Game.creeps) : [];
  if (crew.length === 0 && !tells) return;
  const outposts = readOutposts();
  const base = readBase();
  if (base && !base.standing) markSpawn(base);
  for (const c of crew) {
    if (base && c.getActiveBodyparts(WORK) > 0) {
      c.memory.opRoom = base.controller.room;
      const source = sourceFor(c, base);
      if (source) runPioneer(source, base.site, c);
      continue;
    }
    if (base && c.getActiveBodyparts(CARRY) > 0 && c.getActiveBodyparts(CLAIM) === 0) {
      runRebuildHauler(c, base);
      continue;
    }
    if (base && c.getActiveBodyparts(CLAIM) === 0 && isGuard(c)) {
      runRebuildGuard(c, base);
      continue;
    }
    const post = outposts.find(({ gate }) => gate.room === (c.memory.opRoom ?? c.room.name));
    if (!post) continue;
    c.memory.opRoom = post.gate.room;
    if (c.body.every(p => p.type === MOVE)) runScout(post.gate.room, post.unseen, c);
    else if (!base && c.getActiveBodyparts(CLAIM) > 0) {
      const goal = bestLand(post.gate);
      if (goal) runClaim(goal, c);
    }
  }
  if (!tells) return;
  tellNews(outposts.map(newsOf));
  if (base) splitCpu(base.rooms);
}
