/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** test/sim/keeperCrew.ts — runs the bot beside a captured keeper room and books what its crew there does. */
import { SimObject, objects, plan, rangeTo, runUntil } from "./opsWorld";
import { keepers } from "./keeperWorld";
const { HOME, KEEPER_ROOM, keeperGymWorld } = require("./keeperGym");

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

export function keeperWorld(file: string, rcl: number, layout: string, due: number[], hunted = true): any {
  const sim = keeperGymWorld({ botFile: file }, { rcl, layout });
  objects(sim)
    .filter(o => o.type === "keeperLair")
    .forEach((lair, i) => (lair.nextSpawnTime = due[i]));
  if (hunted) sim.memoryData.keeperRooms = [KEEPER_ROOM];
  return sim;
}

export const jobOf = (sim: any, c: SimObject): string => sim.memoryData.creeps?.[c.name]?.job ?? "";
export const ours = (sim: any): SimObject[] => objects(sim).filter(o => o.type === "creep" && o.user === "bot");
export const hunters = (sim: any): SimObject[] => ours(sim).filter(c => jobOf(sim, c) === `hunt:${KEEPER_ROOM}`);
export const denSources = (sim: any): SimObject[] =>
  objects(sim).filter(o => o.type === "source" && o.room === KEEPER_ROOM);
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

export interface Books {
  /** Energy a tick dug from the keeper sources, left by dead keepers, brought into the home room, and promised to be. */
  dug: number;
  loot: number;
  landed: number;
  /** Energy a tick put into roads in the keeper room, from what is dug there. */
  paved: number;
  promised: number;
  /** Share of the ticks a keeper stood by each source. */
  besetShare: number[];
  /** Who died before their time. */
  killed: string[];
}

export function watchCrew(sim: any, ticks: number, onTick?: () => void): Books {
  const sources = denSources(sim);
  const nodes = new Set(sources.map(s => `src:${s._id}`));
  const fromDen = (id: string): boolean =>
    /^(haul|roadHaul):/.test(id) && nodes.has(/:(src:[^-]+)->/.exec(id)?.[1] ?? "");
  const seen = new Map<string, SimObject>();
  const last = new Map<string, { load: number; room: string }>();
  const graves = new Set(objects(sim).flatMap(o => (o.type === "tombstone" ? [o._id] : [])));
  const books: Books = {
    dug: 0,
    loot: 0,
    landed: 0,
    paved: 0,
    promised: 0,
    besetShare: sources.map(() => 0),
    killed: []
  };
  const spentThere = (): number => sim.getEnergyAudit(KEEPER_ROOM).built + sim.getEnergyAudit(KEEPER_ROOM).repaired;
  const spentBefore = spentThere();
  for (let t = 0; t < ticks; t++) {
    const before = sources.map(s => s.energy);
    sim.tick();
    onTick?.();
    sources.forEach((s, i) => {
      books.dug += Math.max(0, before[i] - s.energy) / ticks;
      books.besetShare[i] += Number(beset(sim, s)) / ticks;
    });
    for (const op of plan(sim, HOME)?.ops ?? []) {
      if (fromDen(op.id)) books.promised += op.score.gives.reduce((n: number, f: any) => n + f.rate, 0) / ticks;
    }
    for (const o of objects(sim)) {
      if (o.type !== "tombstone" || o.user !== "3" || graves.has(o._id)) continue;
      graves.add(o._id);
      books.loot += (o.store.energy ?? 0) / ticks;
    }
    for (const c of ours(sim)) {
      const load = c.store?.energy ?? 0;
      const was = last.get(c._id);
      // It may hand its load over at the border and step across in one tick.
      const put = was?.room === HOME ? was.load - load : 0;
      if (put > 0 && fromDen(jobOf(sim, c))) books.landed += put / ticks;
      last.set(c._id, { load, room: c.room });
      if (c.room === KEEPER_ROOM) seen.set(c._id, c);
    }
    for (const [id, c] of seen) {
      if (sim.roomObjects[id]) continue;
      seen.delete(id);
      const left = c.ageTime - sim.gameTime;
      if (left > 1) books.killed.push(`${c.name} with ${left} ticks to live`);
    }
  }
  books.paved = (spentThere() - spentBefore) / ticks;
  return books;
}
