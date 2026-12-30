import type { Hoard } from "./ambient";

/** Less than this on a tile is not worth a step aside. */
const LEAST = 50;
/** How long a store that ran over is counted on to fill again. */
const REFILL_LASTS = 1500;
/** In use by someone, so an old look says little. A building left behind only waits. */
const STALE_AFTER = 1500;
const PILE_ROT = 1000;

export interface RoomLook {
  room: Room;
  structures: Structure[];
  dropped: Resource<RESOURCE_ENERGY>[];
  sources: Source[];
}

export type HoardStore = StructureContainer | StructureStorage | StructureTerminal | Ruin;

const tileOf = (o: { pos: RoomPosition }): number => o.pos.x * 50 + o.pos.y;

/** The stores a creep of ours may take from: another player's rampart shuts what is under it. */
export function openStores({ room, structures }: Pick<RoomLook, "room" | "structures">): HoardStore[] {
  const shut = new Set(
    structures
      .filter(
        s => s.structureType === STRUCTURE_RAMPART && !(s as StructureRampart).my && !(s as StructureRampart).isPublic
      )
      .map(tileOf)
  );
  const stores = structures.filter(
    s =>
      s.structureType === STRUCTURE_CONTAINER ||
      s.structureType === STRUCTURE_STORAGE ||
      s.structureType === STRUCTURE_TERMINAL
  ) as HoardStore[];
  const ruins = typeof FIND_RUINS === "undefined" ? [] : room.find(FIND_RUINS);
  return [...stores, ...ruins].filter(s => !shut.has(tileOf(s)) && s.store[RESOURCE_ENERGY] > 0);
}

const isContainer = (s: HoardStore): boolean =>
  "structureType" in s && (s as Structure).structureType === STRUCTURE_CONTAINER;

export function readHoards(look: RoomLook, before: Hoard[] | undefined, now: number): Hoard[] | undefined {
  const byTile = new Map<number, Hoard>();
  const at = (o: { pos: RoomPosition }): Hoard => {
    const key = tileOf(o);
    const known = byTile.get(key);
    if (known) return known;
    const fresh: Hoard = { x: o.pos.x, y: o.pos.y, stored: 0, loose: 0 };
    byTile.set(key, fresh);
    return fresh;
  };
  for (const p of look.dropped) at(p).loose += p.amount;
  for (const s of openStores(look)) {
    const hoard = at(s);
    hoard.stored += s.store[RESOURCE_ENERGY];
    if (!isContainer(s)) hoard.left = true;
    else if (hoard.loose > 0 && s.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
      const source = look.sources.find(o => o.pos.getRangeTo(s.pos) <= 2);
      if (source)
        Object.assign(hoard, { refill: source.energyCapacity / ENERGY_REGEN_TIME, until: now + REFILL_LASTS });
    }
  }
  for (const { x, y, refill, until = 0 } of before ?? []) {
    if (!refill || until <= now) continue;
    const key = x * 50 + y;
    const hoard = byTile.get(key) ?? { x, y, stored: 0, loose: 0 };
    byTile.set(key, hoard);
    if (!hoard.refill) Object.assign(hoard, { refill, until });
  }
  const worth = [...byTile.values()].filter(h => h.refill || h.stored + h.loose >= LEAST);
  return worth.length > 0 ? worth : undefined;
}

/** What is still to be expected of a hoard `age` ticks after the last look. */
export function hoardNow(h: Hoard, age: number, now: number): { energy: number; refillEt: number } {
  if (!h.left && age > STALE_AFTER) return { energy: 0, refillEt: 0 };
  const refillEt = h.refill && (h.until ?? 0) > now ? h.refill : 0;
  const filled = h.left ? h.stored : Math.min(Math.max(CONTAINER_CAPACITY, h.stored), h.stored + refillEt * age);
  return { energy: filled + h.loose * Math.exp(-age / PILE_ROT), refillEt };
}
