/** After a restart every home is worked out from scratch, about 20 ms each, so only this many start in one tick. */
export const WAKE_A_TICK = 4;

let awake = new Set<string>();
let woken = { tick: -1, count: 0 };

/** Those still asleep stand still. `atOnce` wakes one whatever the others do. */
export function wakes(room: string, atOnce: boolean): boolean {
  if (awake.has(room)) return true;
  if (woken.tick !== Game.time) woken = { tick: Game.time, count: 0 };
  if (!atOnce && woken.count >= WAKE_A_TICK) return false;
  awake.add(room);
  woken.count++;
  return true;
}

export const allAsleep = (): void => {
  awake = new Set();
};
