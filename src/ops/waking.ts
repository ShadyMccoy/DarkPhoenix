/** After a restart every home is worked out from scratch, about 20 ms each, so only this many start in one tick. */
export const WAKE_A_TICK = 4;

let awake = new Set<string>();
let woken = { tick: -1, count: 0 };

function lowBucketCpuTight(): boolean {
  if (typeof Game === "undefined" || typeof Game.cpu?.getUsed !== "function") return false;
  const bucket = typeof Game.cpu.bucket === "number" ? Game.cpu.bucket : Infinity;
  if (bucket >= 1000) return false;
  const limit = Game.cpu.limit || 20;
  return Game.cpu.getUsed() >= limit * 0.55;
}

/** A raided room, a small world, or a single newly built spawn in an already-awake empire starts at once; a cold restart waits its turn. */
export function shouldWakeAtOnce(room: string, plans: Record<string, unknown>, totalHomes: number): boolean {
  if ((typeof Memory !== "undefined" ? Memory.opsRooms?.[room]?.raid?.until ?? 0 : 0) > Game.time) return true;
  if (totalHomes <= WAKE_A_TICK) return true;
  if (plans[room]) return false;
  let plannedHomes = 0;
  for (const k in plans) {
    if (Object.prototype.hasOwnProperty.call(plans, k)) plannedHomes++;
  }
  return plannedHomes >= totalHomes - 1;
}

/** Those still asleep stand still. `atOnce` wakes one whatever the others do. */
export function wakes(room: string, atOnce: boolean): boolean {
  if (awake.has(room)) return true;
  if (woken.tick !== Game.time) woken = { tick: Game.time, count: 0 };
  if (!atOnce && (woken.count >= WAKE_A_TICK || (woken.count >= 1 && lowBucketCpuTight()))) return false;
  awake.add(room);
  woken.count++;
  return true;
}

export function deferWake(room: string): void {
  awake.delete(room);
}

export const awakeCount = (): number => awake.size;

export const allAsleep = (): void => {
  awake = new Set();
  woken = { tick: -1, count: 0 };
};
