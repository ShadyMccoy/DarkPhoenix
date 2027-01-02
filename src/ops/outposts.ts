/**
 * A shard on which we have no spawn: creeps come in by a gate, scouts look round, a claimer takes the best room, and
 * workmen dig there and build the first spawn. From then on the room plans for itself like any other.
 */
import { NEWS_EVERY, addressOf, gateTo, splitCpu, tellNews } from "./shards";
import { Outpost, bestLand, hasReachableHub, lostRooms, newsOf, readBase, readOutposts, worldNodes } from "./nodes";
import { runClaim, runPioneer, runScout, runUnclaim } from "./ops";
import { WorldNode } from "./types";
import { markFirstSpawn } from "./sites";
import { planSpawnSpot } from "./placement";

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

function isRaided(roomName: string): boolean {
  const raid = typeof Memory !== "undefined" ? Memory.opsRooms?.[roomName]?.raid : undefined;
  return Boolean(raid && raid.until > Game.time);
}

function rebuildTargets(base: Settling, unclaimed: Set<string>): Map<string, Settling> {
  const targets = new Map<string, Settling>([[base.controller.room, base]]);
  if (base.standing || base.rooms <= 1 || Object.keys(Game.spawns).length > 0) return targets;
  const nodes = Object.values(worldNodes());
  for (const name of Object.keys(Game.rooms).sort()) {
    const room = Game.rooms[name];
    if (
      !room?.controller?.my ||
      room.name === base.controller.room ||
      isRaided(room.name) ||
      unclaimed.has(room.name)
    ) {
      continue;
    }
    const controller = nodes.find(n => n.kind === "controller" && n.room === room.name);
    const sources = nodes.filter(n => n.kind === "source" && n.room === room.name);
    if (!controller || sources.length === 0) continue;
    const spawnSites = room.find(FIND_MY_CONSTRUCTION_SITES).filter(s => s.structureType === STRUCTURE_SPAWN);
    const site = spawnSites.find(s => s.progress > 0) ?? spawnSites[0];
    targets.set(room.name, { controller, sources, site, standing: false, rooms: base.rooms });
  }
  return targets;
}

function targetFor(c: Creep, base: Settling, targets: Map<string, Settling>): Settling {
  if (targets.size <= 1) return base;
  const here = targets.get(c.room.name);
  if (here) return here;
  const assigned = c.memory.opRoom ? targets.get(c.memory.opRoom) : undefined;
  return assigned ?? base;
}

/** What a scout looks at. Of those that land here every other one goes on to a shard further out, and so does one that
 * finds nothing left to see. */
function sightsFor(scout: Creep, { gate, unseen, beyond }: Outpost): string[] {
  const { memory } = scout;
  if (memory.onward) return gateTo(memory.onward) ? [memory.onward] : unseen;
  if (beyond.length === 0) return unseen;
  const facts = Memory.opsRooms ?? (Memory.opsRooms = {});
  const here = addressOf({ ...gate, to: { shard: Game.shard.name, room: gate.room } });
  const landed = memory.onward === undefined;
  const goesOn = unseen.length === 0 || (landed && facts[here]?.wentOn === false);
  if (!goesOn && !landed) return unseen;
  memory.onward = goesOn ? beyond[0] : null;
  facts[here] = { ...facts[here], wentOn: goesOn };
  return goesOn ? [beyond[0]] : unseen;
}

const isScout = (c: Creep): boolean => c.body.every(p => p.type === MOVE);

/** With a spawn on the shard its rooms run the creeps, all but a scout that came out where none of them can be reached. */
function crewHere(): Creep[] {
  const creeps = Object.values(Game.creeps);
  if (Object.keys(Game.spawns).length === 0) return creeps;
  return creeps.filter(c => !c.memory.job && isScout(c) && !hasReachableHub(c.room.name));
}

export function runOutposts(owned?: readonly Room[]): void {
  const unclaimed = new Set<string>();
  if (owned === undefined || owned.length > 0) {
    for (const ctrl of lostRooms()) {
      if (runUnclaim(ctrl) && ctrl.room?.name) unclaimed.add(ctrl.room.name);
    }
  }
  const tells = Game.time % NEWS_EVERY === 0;
  const crew = crewHere();
  if (crew.length === 0 && !tells) return;
  let onlyGates: Set<string> | undefined;
  if (!tells) {
    onlyGates = new Set<string>();
    for (const c of crew) onlyGates.add(c.memory.opRoom ?? c.room.name);
  }
  const outposts = readOutposts(onlyGates);
  const base = owned !== undefined && owned.length === 0 ? null : readBase();
  const targets = base ? rebuildTargets(base, unclaimed) : new Map<string, Settling>();
  if (base && !base.standing) {
    for (const target of targets.values()) {
      if (!unclaimed.has(target.controller.room)) markSpawn(target);
    }
  }
  for (const c of crew) {
    if (base) {
      const target = targetFor(c, base, targets);
      if (c.getActiveBodyparts(WORK) > 0) {
        c.memory.opRoom = target.controller.room;
        const source = sourceFor(c, target);
        if (source) runPioneer(source, target.site, c);
        continue;
      }
      if (c.getActiveBodyparts(CARRY) > 0 && c.getActiveBodyparts(CLAIM) === 0) {
        runRebuildHauler(c, target);
        continue;
      }
      if (c.getActiveBodyparts(CLAIM) === 0 && isGuard(c)) {
        runRebuildGuard(c, target);
        continue;
      }
    }
    const post = outposts.find(({ gate }) => gate.room === (c.memory.opRoom ?? c.room.name));
    if (!post) continue;
    c.memory.opRoom = post.gate.room;
    if (isScout(c)) runScout(post.gate.room, sightsFor(c, post), c);
    else if (!base && c.getActiveBodyparts(CLAIM) > 0) {
      const goal = bestLand(post.gate);
      if (goal) runClaim(goal, c);
    }
  }
  if (!tells) return;
  tellNews(outposts.map(newsOf));
  if (base) splitCpu(base.rooms);
}
