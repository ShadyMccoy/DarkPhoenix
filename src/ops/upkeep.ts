export type Worn = StructureRoad | StructureContainer;

/** Below BREAKING a structure takes the crew off any other that is not itself under SHAKY. */
const BREAKING = 0.15;
const SHAKY = 0.25;

export const healthOf = (s: Worn): number => s.hits / s.hitsMax;

const away = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** The structure in hand until it is whole, then the nearest. `worn` comes worst first. */
export function nextRepair(creep: Creep, worn: Worn[]): Worn | undefined {
  const worst = worn[0];
  if (!worst) return undefined;
  const held = worn.find(s => s.id === creep.memory.fix);
  if (held && (healthOf(worst) >= BREAKING || healthOf(held) < SHAKY)) return held;
  const here = worn.filter(s => s.pos.roomName === creep.room.name);
  const next =
    healthOf(worst) < SHAKY || here.length === 0
      ? worst
      : here.reduce((best, s) => (away(creep.pos, s.pos) < away(creep.pos, best.pos) ? s : best));
  creep.memory.fix = next.id;
  return next;
}

/** Share of a tower's power left at a distance. */
export const towerReach = (dist: number): number =>
  1 -
  TOWER_FALLOFF * Math.min(1, Math.max(0, (dist - TOWER_OPTIMAL_RANGE) / (TOWER_FALLOFF_RANGE - TOWER_OPTIMAL_RANGE)));

/** Hits of one tower repair at a distance. */
export const towerMend = (dist: number): number => Math.floor(TOWER_POWER_REPAIR * towerReach(dist));

/** Hits a repairer gives per energy, with its body, its walk and its CPU paid. */
const CREW_HITS = 50;
const SHOT_CPU = 0.2;
const CPU_PRICE = 3;

/** Whether a tower at this distance mends for less than a repairer does. */
export const towerMends = (dist: number): boolean =>
  towerMend(dist) >= CREW_HITS * (TOWER_ENERGY_COST + SHOT_CPU * CPU_PRICE);

/** Ticks between two tower repairs in a room. */
export const MEND_EVERY = 5;

/** Wear is the same at any health, so towers pay for it as late as is safe. */
const MEND_BELOW = 0.5;

/** What the towers of a room hold up: the worn, worst first, and the hits a tick that all they hold loses. */
export interface TowerCare {
  worn: Worn[];
  decay: number;
}

const decayOf = (s: Worn): number =>
  s.structureType === STRUCTURE_ROAD
    ? (ROAD_DECAY_AMOUNT * s.hitsMax) / ROAD_HITS / ROAD_DECAY_TIME
    : CONTAINER_DECAY / CONTAINER_DECAY_TIME_OWNED;

export interface TowerCoords {
  roomName: string;
  coords: number[];
}

export function towerCoordsOf(towers: StructureTower[]): TowerCoords | null {
  const len = towers.length;
  if (len === 0) return null;
  const coords = new Array<number>(len * 2);
  for (let i = 0; i < len; i++) {
    coords[i * 2] = towers[i].pos.x;
    coords[i * 2 + 1] = towers[i].pos.y;
  }
  return { roomName: towers[0].pos.roomName, coords };
}

export function nearestTowerDist(x: number, y: number, coords: number[]): number {
  let best = Infinity;
  for (let i = 0; i < coords.length; i += 2) {
    const dx = coords[i] - x;
    const dy = coords[i + 1] - y;
    const ax = dx < 0 ? -dx : dx;
    const ay = dy < 0 ? -dy : dy;
    const d = ax > ay ? ax : ay;
    if (d < best) best = d;
  }
  return best;
}

const nearestTower = (s: Worn, towers: StructureTower[]): number => {
  let best = Infinity;
  const sx = s.pos.x;
  const sy = s.pos.y;
  for (const t of towers) {
    const dx = t.pos.x - sx;
    const dy = t.pos.y - sy;
    const ax = dx < 0 ? -dx : dx;
    const ay = dy < 0 ? -dy : dy;
    const d = ax > ay ? ax : ay;
    if (d < best) best = d;
  }
  return best;
};

export const inCare = (s: Worn, towers: StructureTower[]): boolean =>
  towers.length > 0 && s.pos.roomName === towers[0].pos.roomName && towerMends(nearestTower(s, towers));

export interface LinkSkipInput {
  sources: { pos: { x: number; y: number } }[];
  controller?: { pos: { x: number; y: number } } | null;
  links: { pos: { x: number; y: number } }[];
  ctrlHaul?: boolean;
}

export function deadLinkContainers(structures: Structure[], input: LinkSkipInput): Set<string> {
  const dead = new Set<string>();
  const { sources, controller, links, ctrlHaul = false } = input;
  if (links.length === 0) return dead;
  const linkedSources = sources.filter(src => links.some(l => away(src.pos, l.pos) <= 2));
  const linkedCtrl = Boolean(controller && !ctrlHaul && links.some(l => away(controller.pos, l.pos) <= 2));
  if (linkedSources.length === 0 && !linkedCtrl) return dead;
  for (const s of structures) {
    if (s.structureType !== STRUCTURE_CONTAINER) continue;
    const cont = s as StructureContainer;
    if (linkedSources.some(src => away(cont.pos, src.pos) <= 2)) {
      if (cont.store.getUsedCapacity() === cont.store.getUsedCapacity(RESOURCE_ENERGY)) dead.add(cont.id);
      continue;
    }
    if (
      linkedCtrl &&
      controller &&
      !sources.some(src => away(cont.pos, src.pos) <= 2) &&
      away(cont.pos, controller.pos) <= 3 &&
      cont.store.getUsedCapacity() === 0
    ) {
      dead.add(cont.id);
    }
  }
  return dead;
}

export interface RankedWorn {
  s: Worn;
  health: number;
}

export function collectUpkeep(
  structures: Structure[],
  tc: TowerCoords | null,
  repairCeiling: number,
  skip?: ReadonlySet<string>,
  damaged?: RankedWorn[]
): TowerCare {
  const care: TowerCare = { worn: [], decay: 0 };
  const wornRanked: RankedWorn[] = [];
  const towerRoom = tc !== null ? tc.roomName : "";
  const coords = tc !== null ? tc.coords : null;
  for (const raw of structures) {
    if (raw.structureType !== STRUCTURE_ROAD && raw.structureType !== STRUCTURE_CONTAINER) continue;
    const s = raw as Worn;
    if (skip?.has(s.id)) continue;
    const hits = s.hits;
    const hitsMax = s.hitsMax;
    const health = hits / hitsMax;
    const dist =
      coords !== null && s.pos.roomName === towerRoom ? nearestTowerDist(s.pos.x, s.pos.y, coords) : Infinity;
    if (dist !== Infinity && towerMends(dist)) {
      if (hits < hitsMax * MEND_BELOW + towerMend(dist)) {
        care.decay += decayOf(s);
        if (health < MEND_BELOW) wornRanked.push({ s, health });
      }
      if (damaged !== undefined && health < BREAKING && hits < hitsMax * repairCeiling) {
        damaged.push({ s, health });
      }
    } else if (damaged !== undefined && hits < hitsMax * repairCeiling) {
      damaged.push({ s, health });
    }
  }
  if (wornRanked.length > 1) wornRanked.sort((a, b) => a.health - b.health);
  for (const entry of wornRanked) care.worn.push(entry.s);
  return care;
}

export function towerCare(structures: Structure[], towers: StructureTower[], skip?: ReadonlySet<string>): TowerCare {
  return collectUpkeep(structures, towerCoordsOf(towers), 0, skip);
}

export function collectRemoteDamaged(
  structures: Structure[],
  tc: TowerCoords | null,
  repairCeiling: number,
  skip: ReadonlySet<string> | undefined,
  damaged: RankedWorn[]
): void {
  const towerRoom = tc !== null ? tc.roomName : "";
  const coords = tc !== null ? tc.coords : null;
  for (const raw of structures) {
    if (raw.structureType !== STRUCTURE_ROAD) continue;
    const s = raw as Worn;
    if (s.hits >= s.hitsMax * repairCeiling) continue;
    if (skip?.has(s.id)) continue;
    const health = s.hits / s.hitsMax;
    if (
      coords !== null &&
      s.pos.roomName === towerRoom &&
      health >= BREAKING &&
      towerMends(nearestTowerDist(s.pos.x, s.pos.y, coords))
    ) {
      continue;
    }
    damaged.push({ s, health });
  }
}

/** The repairer's share: what no tower looks after, and what the towers have let come near breaking. */
export const leftToCrew = (s: Worn, towers: StructureTower[], skip?: ReadonlySet<string>): boolean =>
  !skip?.has(s.id) && (healthOf(s) < BREAKING || !inCare(s, towers));

/** One shot at the worst, from the nearest tower with more than half its charge. Returns the hits given. */
export function mendWithTower(worn: Worn[], towers: StructureTower[]): number {
  const target = worn[0];
  if (!target || Game.time % MEND_EVERY !== 0) return 0;
  const tower = towers
    .filter(t => t.store[RESOURCE_ENERGY] >= TOWER_CAPACITY / 2 && towerMends(away(t.pos, target.pos)))
    .sort((a, b) => away(a.pos, target.pos) - away(b.pos, target.pos))[0];
  if (!tower || tower.repair(target) !== OK) return 0;
  return Math.min(target.hitsMax - target.hits, towerMend(away(tower.pos, target.pos)));
}

const boostTable = (): Record<string, Record<string, { heal?: number; damage?: number }>> =>
  BOOSTS as Record<string, Record<string, { heal?: number; damage?: number }>>;

const isHostileAttacker = (c: Creep): boolean =>
  c.getActiveBodyparts(ATTACK) > 0 || c.getActiveBodyparts(RANGED_ATTACK) > 0 || c.getActiveBodyparts(WORK) > 0;

const isPlayerCreep = (c: Creep): boolean => c.owner.username !== "Invader" && c.owner.username !== "Source Keeper";

const creepHealPower = (c: Creep): number => {
  if (Array.isArray(c.body) && c.body.length > 0) {
    const boosts = boostTable()[HEAL];
    return c.body.reduce((sum, p) => {
      if (p.type !== HEAL || p.hits <= 0) return sum;
      const mult = p.boost ? boosts?.[p.boost]?.heal ?? 1 : 1;
      return sum + HEAL_POWER * mult;
    }, 0);
  }
  return HEAL_POWER * c.getActiveBodyparts(HEAL);
};

const effectiveTowerDamage = (loaded: StructureTower[], target: Creep): number => {
  const dealt = loaded.reduce(
    (sum, t) => sum + Math.floor(TOWER_POWER_ATTACK * towerReach(away(t.pos, target.pos))),
    0
  );
  if (!Array.isArray(target.body) || target.body.length === 0) return dealt;
  const boosts = boostTable()[TOUGH];
  let left = dealt;
  let lost = 0;
  for (const p of target.body) {
    if (p.hits <= 0) continue;
    const share = p.type === TOUGH && p.boost ? boosts?.[p.boost]?.damage ?? 1 : 1;
    const bite = Math.min(p.hits, left * share);
    lost += bite;
    left -= bite / share;
    if (left <= 0) break;
  }
  return lost + Math.max(0, left);
};

const towersOuthealed = (loaded: StructureTower[], hostiles: Creep[], attackers: Creep[]): boolean => {
  if (loaded.length === 0) return true;
  const totalHeal = hostiles.reduce((sum, h) => sum + creepHealPower(h), 0);
  if (totalHeal === 0) return false;
  return Math.max(...attackers.map(a => effectiveTowerDamage(loaded, a))) <= totalHeal;
};

export function shouldActivateSafeMode(room: Room): boolean {
  const ctrl = room.controller;
  if (
    !ctrl?.my ||
    (ctrl.safeMode ?? 0) > 0 ||
    (ctrl.safeModeCooldown ?? 0) > 0 ||
    (ctrl.safeModeAvailable ?? 0) <= 0 ||
    (ctrl.upgradeBlocked ?? 0) > 0
  ) {
    return false;
  }
  const spawns = room.find(FIND_MY_SPAWNS).filter(s => typeof s.isActive !== "function" || s.isActive());
  if (spawns.length === 0) return false;
  const hostiles = room.find(FIND_HOSTILE_CREEPS);
  const attackers = hostiles.filter(isHostileAttacker);
  if (attackers.length === 0) return false;
  if (spawns.some(s => s.hits < s.hitsMax * 0.5 && attackers.some(c => away(c.pos, s.pos) <= 3))) return true;
  const playerAttackers = attackers.filter(isPlayerCreep);
  if (playerAttackers.length === 0) return false;
  const critical: Structure[] = [...spawns];
  if (room.storage && room.storage.my !== false) critical.push(room.storage);
  if (room.terminal && room.terminal.my !== false) critical.push(room.terminal);
  if (playerAttackers.some(c => critical.some(s => away(c.pos, s.pos) <= 3))) return true;
  if (!critical.some(s => s.hits < s.hitsMax)) return false;
  const towers = room.find(FIND_MY_STRUCTURES, {
    filter: (s: Structure) => s.structureType === STRUCTURE_TOWER
  }) as StructureTower[];
  const loaded = towers.filter(
    t => (typeof t.isActive !== "function" || t.isActive()) && t.store[RESOURCE_ENERGY] >= TOWER_ENERGY_COST
  );
  return towersOuthealed(loaded, hostiles.filter(isPlayerCreep), playerAttackers);
}

export function maybeActivateSafeMode(rooms: Room[]): string | undefined {
  if (rooms.some(r => r.controller?.my && (r.controller.safeMode ?? 0) > 0)) return undefined;
  for (const room of rooms) {
    if (!shouldActivateSafeMode(room)) continue;
    if (room.controller?.activateSafeMode() === OK) return room.name;
  }
  return undefined;
}

const holdsGoods = (s: Structure): boolean => {
  const store = ((s as StructureStorage).store ?? {}) as unknown as Record<string, unknown>;
  return Object.keys(store).some(r => typeof store[r] === "number" && (store[r] as number) > 0);
};

/** Another player's old building counts against our own limit for its type. Its goods wait until we need the slot. */
export function clearForeign(room: Room): void {
  const ctrl = room.controller;
  if (!ctrl?.my) return;
  for (const s of room.find(FIND_HOSTILE_STRUCTURES) as Structure[]) {
    if (!(s.structureType in CONSTRUCTION_COST)) continue;
    const bank = s.structureType === STRUCTURE_STORAGE || s.structureType === STRUCTURE_TERMINAL;
    const slotNeeded =
      (CONTROLLER_STRUCTURES[s.structureType as BuildableStructureConstant]?.[ctrl.level] ?? 0) > 0 &&
      room.find(FIND_MY_SPAWNS).length > 0;
    if (bank && !slotNeeded && holdsGoods(s)) continue;
    s.destroy();
  }
}
