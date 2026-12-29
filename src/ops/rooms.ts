/** The rooms as a graph: what can be read of each, and which exit leads on towards another. */
import { Door, Place, TerrainOf, Trip, doorsOf, hasDoors, isClosed, limitKey, tripBetween } from "./paths";

const masks = new Map<string, Uint8Array>();

export function safeGetTerrain(name: string): RoomTerrain | undefined {
  try {
    return Game.map.getRoomTerrain(name);
  } catch {
    return undefined;
  }
}

/** Reads a room's terrain once: a walk asks for the same tiles thousands of times. */
export const openTerrainOf: TerrainOf = name => {
  let mask = masks.get(name);
  if (!mask) {
    const terrain = safeGetTerrain(name);
    if (!terrain) return undefined;
    mask = new Uint8Array(2500);
    for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) mask[x * 50 + y] = terrain.get(x, y);
    masks.set(name, mask);
  }
  const known = mask;
  return (x, y) => known[x * 50 + y];
};

/** The same, but a closed room has none. Scouts and settlers go by it. */
export const trailOf: TerrainOf = name => (isClosed(name) ? undefined : openTerrainOf(name));

/** The rooms one exit away, over a border or through a portal. */
export const exitsOf = (room: string): string[] => [
  ...(Object.values(Game.map.describeExits(room) ?? {}) as string[]),
  ...doorsOf(room).map(d => d.to.room)
];

const trips = new Map<string, Trip | undefined>();
let trippedPast = "";

function tripTo(from: string, to: string): Trip | undefined {
  if (trippedPast !== limitKey()) {
    trippedPast = limitKey();
    trips.clear();
  }
  const key = `${from}>${to}`;
  if (!trips.has(key)) trips.set(key, tripBetween(trailOf, from, to));
  return trips.get(key);
}

/** Exits between two rooms, or Infinity when no short way leads there. */
export const hopsBetween = (from: string, to: string): number => tripTo(from, to)?.hops ?? Infinity;

/** The portal to take next on the way to a room, the nearest of its kind. Undefined when the way is over land. */
export function doorToward(from: Place, toRoom: string): Door | undefined {
  if (from.room === toRoom || !hasDoors()) return undefined;
  const by = tripTo(from.room, toRoom)?.by;
  if (!by || by.room !== from.room) return by;
  const far = (d: Door): number => Math.max(Math.abs(d.x - from.x), Math.abs(d.y - from.y));
  return doorsOf(by.room)
    .filter(d => d.to.room === by.to.room)
    .reduce((best, d) => (far(d) < far(best) ? d : best));
}
