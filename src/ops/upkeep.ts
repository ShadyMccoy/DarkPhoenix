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

const nearestTower = (s: Worn, towers: StructureTower[]): number => Math.min(...towers.map(t => away(t.pos, s.pos)));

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

export function towerCare(structures: Structure[], towers: StructureTower[], skip?: ReadonlySet<string>): TowerCare {
  const care: TowerCare = { worn: [], decay: 0 };
  for (const s of structures as Worn[]) {
    if (s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_CONTAINER) continue;
    if (skip?.has(s.id)) continue;
    if (!inCare(s, towers)) continue;
    if (s.hits >= s.hitsMax * MEND_BELOW + towerMend(nearestTower(s, towers))) continue;
    care.decay += decayOf(s);
    if (healthOf(s) < MEND_BELOW) care.worn.push(s);
  }
  care.worn.sort((a, b) => healthOf(a) - healthOf(b));
  return care;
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
