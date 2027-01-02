/** Walks measured once and kept. Measuring has a share of tiles each tick; what is not reached in it goes on in the next. */

/** Tiles measuring may walk over in one tick: about 30 ms. After a restart every walk is unknown, 10 million tiles. */
export const TILES_A_TICK = 100000;
export const TILES_LOW_BUCKET = 25000;
export const TILES_COLD_SPARE = 200000;
/** With CPU saved up. */
export const TILES_TO_SPARE = 1000000;
const SAVED_UP = 5000;
const LOW_BUCKET = 1000;

export const tilesFor = (bucket = Infinity, limit = Infinity, coldRestart = false): number => {
  if (bucket < LOW_BUCKET || (limit <= 10 && bucket < SAVED_UP)) return TILES_LOW_BUCKET;
  if (coldRestart) return bucket < SAVED_UP ? TILES_A_TICK : TILES_COLD_SPARE;
  return bucket < SAVED_UP ? TILES_A_TICK : TILES_TO_SPARE;
};

let share = TILES_A_TICK;
let left = share;
let cpuCeiling = Infinity;

/** Call once a tick, before anything is measured. */
export const freshTick = (tiles = TILES_A_TICK, maxCpu = Infinity): void => {
  left = share = tiles;
  cpuCeiling = maxCpu;
};
export const spend = (tiles: number): void => {
  left -= tiles;
};
export const isSpent = (): boolean =>
  left <= 0 ||
  (cpuCeiling < Infinity &&
    typeof Game !== "undefined" &&
    typeof Game.cpu?.getUsed === "function" &&
    Game.cpu.getUsed() >= cpuCeiling);

export interface Measured<T> {
  /** What was shut and held then. */
  past: string;
  value: T;
}
export type Kept<T> = Map<string, Measured<T>>;

/** The last answer, brought up to `now` while the tick's share lasts: old when it did not, undefined when there never was
 * one. `measure` gives undefined when it has to stop halfway; `atOnce` lets it finish whatever it takes. */
export function measured<T>(
  kept: Kept<T>,
  key: string,
  now: string,
  measure: (patient: boolean) => T | undefined,
  atOnce = false
): Measured<T> | undefined {
  const last = kept.get(key);
  if (last?.past === now || (!atOnce && isSpent())) return last;
  const value = measure(!atOnce);
  if (value === undefined) return last;
  const answer = { past: now, value };
  kept.set(key, answer);
  return answer;
}

/** Lets `work` have no more than that `part` of the tick's share. */
export function within<T>(part: number, work: () => T): T {
  const rest = Math.max(0, left - part * share);
  left -= rest;
  try {
    return work();
  } finally {
    left += rest;
  }
}
