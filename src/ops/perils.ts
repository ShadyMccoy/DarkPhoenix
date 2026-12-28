/** What a source keeper reaches, or is about to: only the hunter goes there. Read from the world once a tick. */

/** A keeper shoots 3 tiles far and may take a step first. */
export const KEEPER_REACH = 4;

interface Peril {
  /** Where the danger comes from. */
  from: RoomPosition[];
  /** Every open tile within reach of that, as x * 50 + y. */
  tiles: Set<number>;
}

let perils = new Map<string, Peril>();

export function setPerils(byRoom: Map<string, Peril>): void {
  perils = byRoom;
}

export const perilIn = (room: string): Peril | undefined => perils.get(room);

export const inPeril = (room: string, x: number, y: number): boolean =>
  perils.get(room)?.tiles.has(x * 50 + y) ?? false;
