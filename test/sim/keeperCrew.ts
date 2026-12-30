/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** test/sim/keeperCrew.ts — runs the bot beside a captured keeper room and books what its crew there does. */
import { SimObject, objects, plan, rangeTo, runUntil } from "./opsWorld";
import { keepers } from "./keeperWorld";
const { CENTRE_ROOM, HOME, KEEPER_ROOM, keeperGymWorld } = require("./keeperGym");

/** When each lair puts its first keeper out: all long before the hunter comes, or in turn as it arrives. */
export const TIMINGS = [
  [1, 1, 1, 1],
  [1, 40, 80, 120],
  [200, 275, 350, 425],
  [220, 240, 260, 280],
  [240, 350, 460, 270],
  [260, 410, 260, 410],
  [280, 317, 354, 391],
  [300, 399, 498, 297]
];

export function keeperWorld(
  file: string,
  c: { rcl: number; layout: string; centre?: boolean },
  due: number[]
): any {
  const sim = keeperGymWorld({ botFile: file }, c);
  objects(sim)
    .filter(o => o.type === "keeperLair")
    .forEach((lair, i) => (lair.nextSpawnTime = due[i]));
  return sim;
}

export const jobOf = (sim: any, c: SimObject): string => sim.memoryData.creeps?.[c.name]?.job ?? "";
export const ours = (sim: any): SimObject[] => objects(sim).filter(o => o.type === "creep" && o.user === "bot");
export const hunters = (sim: any): SimObject[] => ours(sim).filter(c => jobOf(sim, c) === `hunt:${KEEPER_ROOM}`);
export const sourcesIn = (sim: any, room: string): SimObject[] =>
  objects(sim).filter(o => o.type === "source" && o.room === room);
export const denSources = (sim: any): SimObject[] => sourcesIn(sim, KEEPER_ROOM);
export const loopErrors = (sim: any): string[] => [
  ...sim.errors,
  ...sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"))
];
export const beset = (sim: any, s: SimObject): boolean => keepers(sim, KEEPER_ROOM).some(k => rangeTo(k, s) <= 5);

/** Runs until the hunter has cleared every source once and each has its miner at work. */
export function settle(sim: any): boolean {
  const sources = denSources(sim);
  const held = new Set<SimObject>();
  const freed = new Set<SimObject>();
  const here = (): boolean => hunters(sim).some(h => !h.spawning && h.room === KEEPER_ROOM);
  const cleared = (): boolean => {
    for (const s of sources) {
      if (beset(sim, s)) held.add(s);
      else if (held.has(s)) freed.add(s);
    }
    return freed.size === sources.length;
  };
  return (
    runUntil(sim, 600, here) &&
    runUntil(sim, 500, cleared) &&
    runUntil(sim, 300, () => sources.every(s => s.energy < 4000))
  );
}

/** And until every source of the centre room is dug and hauled as well. */
export function settleBoth(sim: any): boolean {
  const centre = sourcesIn(sim, CENTRE_ROOM);
  const hauled = new Set<string>();
  return (
    settle(sim) &&
    runUntil(sim, 1500, () => {
      const creeps = ours(sim);
      for (const s of centre) {
        if (creeps.some(c => c.room === HOME && c.store?.energy > 0 && jobOf(sim, c).includes(`src:${s._id}->`))) {
          hauled.add(s._id);
        }
      }
      return centre.every(s => s.energy < 4000 && hauled.has(s._id));
    })
  );
}

export interface Books {
  /** Energy a tick dug from the sources watched, left by dead keepers, brought into the home room, and promised to be. */
  dug: number;
  loot: number;
  landed: number;
  /** Energy a tick put into roads outside the home, from what is dug there. */
  paved: number;
  promised: number;
  /** Share of the ticks a keeper stood by each source. */
  besetShare: number[];
  /** Who died before their time. */
  killed: string[];
}

/** Books what is dug in `room` for `ticks`. */
export function watchCrew(sim: any, ticks: number, onTick?: () => void, room: string = KEEPER_ROOM): Books {
  return watchRooms(sim, ticks, [room], onTick)[room];
}

/** Books each of `rooms` over the same ticks. */
export function watchRooms(sim: any, ticks: number, rooms: string[], onTick?: () => void): Record<string, Books> {
  const books: Record<string, Books> = {};
  const roomOf = new Map<string, string>();
  const spentIn = (room: string): number => sim.getEnergyAudit(room).built + sim.getEnergyAudit(room).repaired;
  const dig = rooms.map(room => ({ room, sources: sourcesIn(sim, room), spent: spentIn(room) }));
  for (const { room, sources } of dig) {
    for (const s of sources) roomOf.set(`src:${s._id}`, room);
    const besetShare = sources.map(() => 0);
    books[room] = { dug: 0, loot: 0, landed: 0, paved: 0, promised: 0, besetShare, killed: [] };
  }
  /** The books of the room this haul empties. */
  const booksOf = (id: string): Books | undefined =>
    /^(haul|roadHaul):/.test(id) ? books[roomOf.get(/:(src:[^-]+)->/.exec(id)?.[1] ?? "") ?? ""] : undefined;
  const seen = new Map<string, SimObject>();
  const last = new Map<string, { load: number; room: string }>();
  const graves = new Set(objects(sim).flatMap(o => (o.type === "tombstone" ? [o._id] : [])));
  for (let t = 0; t < ticks; t++) {
    const before = dig.map(d => d.sources.map(s => s.energy));
    sim.tick();
    onTick?.();
    dig.forEach(({ room, sources }, r) =>
      sources.forEach((s, i) => {
        books[room].dug += Math.max(0, before[r][i] - s.energy) / ticks;
        books[room].besetShare[i] += Number(room === KEEPER_ROOM && beset(sim, s)) / ticks;
      })
    );
    for (const op of plan(sim, HOME)?.ops ?? []) {
      const book = booksOf(op.id);
      if (book) book.promised += op.score.gives.reduce((n: number, f: any) => n + f.rate, 0) / ticks;
    }
    for (const o of objects(sim)) {
      if (o.type !== "tombstone" || o.user !== "3" || graves.has(o._id)) continue;
      graves.add(o._id);
      if (books[o.room]) books[o.room].loot += (o.store.energy ?? 0) / ticks;
    }
    for (const c of ours(sim)) {
      const load = c.store?.energy ?? 0;
      const was = last.get(c._id);
      // It may hand its load over at the border and step across in one tick.
      const put = was?.room === HOME ? was.load - load : 0;
      const book = booksOf(jobOf(sim, c));
      if (put > 0 && book) book.landed += put / ticks;
      last.set(c._id, { load, room: c.room });
      if (c.room === HOME) seen.delete(c._id);
      else seen.set(c._id, c);
    }
    for (const [id, c] of seen) {
      if (sim.roomObjects[id]) continue;
      seen.delete(id);
      const left = c.ageTime - sim.gameTime;
      const recycled = jobOf(sim, c).startsWith("recycle:");
      if (left > 1 && !recycled) books[c.room]?.killed.push(`${c.name} with ${left} ticks to live`);
    }
  }
  for (const { room, spent } of dig) books[room].paved = (spentIn(room) - spent) / ticks;
  return books;
}

/** What it says of one room, for a failed test. */
export const spell = (b: Books): string =>
  (["dug", "loot", "landed", "paved", "promised"] as const).map(k => `${k} ${b[k].toFixed(1)}`).join(", ");
