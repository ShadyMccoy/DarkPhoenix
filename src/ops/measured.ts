/** Walks measured once and kept, and measured anew a few places at a time when a room opens or shuts. */
import type { Place } from "./paths";

/** Places from which walks are measured anew in one tick. Each takes up to 100 ms, and a tick has 500. */
export const PLACES_A_TICK = 1;
let measuring = { tick: -1, places: new Set<string>() };

function mayMeasure({ room, x, y }: Place): boolean {
  if (measuring.tick !== Game.time) measuring = { tick: Game.time, places: new Set() };
  const { places } = measuring;
  const key = `${room}:${x},${y}`;
  if (places.size < PLACES_A_TICK) places.add(key);
  return places.has(key);
}

interface Measured<T> {
  /** Which rooms were shut then. */
  past: string;
  value: T;
}
export type Kept<T> = Map<string, Measured<T>>;

/** What was measured last from a place, until it is that place's turn again. What never was is measured at once, or is
 * `unknown` for now where that is given. */
export function lastMeasured<T>(
  kept: Kept<T>,
  key: string,
  now: string,
  from: Place,
  measure: () => T,
  unknown?: T
): T {
  const last = kept.get(key);
  if (last?.past === now) return last.value;
  if ((last || unknown !== undefined) && !mayMeasure(from)) return last ? last.value : (unknown as T);
  const value = measure();
  kept.set(key, { past: now, value });
  return value;
}
