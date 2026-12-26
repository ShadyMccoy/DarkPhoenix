/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/**
 * test/sim/keeperWorld.ts — worlds with source keepers in them, run by the engine's own keeper AI.
 *
 * `lairRoom` is one lair and one source on open ground, for a claim about a single keeper.
 * `addFrontier` is the live map around W7S25 (shard0): the owner's claim and the two keeper rooms it reaches.
 */
import { readFileSync } from "fs";
import * as path from "path";
import { BORDERED_TERRAIN, SimObject, extensions, objects } from "./opsWorld";
const { FastSim } = require("./fastSim");
const C = require("@screeps/common/lib/constants");

const KEEPER = "3";

export const FRONTIER_HOME = "W7S25";
export const KEEPER_ROOMS = ["W6S25", "W6S26"];
const FRONTIER = [FRONTIER_HOME, "W7S26", "W8S25", "W8S26", ...KEEPER_ROOMS];
/** Where the live spawn site stands. */
const FRONTIER_SPAWN = { x: 13, y: 34 };

export const keepers = (sim: any, room?: string): SimObject[] =>
  objects(sim).filter(o => o.type === "creep" && o.user === KEEPER && (!room || o.room === room));

/** A lair due on the first tick, so that the world opens with its keeper out. */
const lair = (x: number, y: number): object => ({ type: "keeperLair", x, y, nextSpawnTime: 1 });
const keeperSource = (x: number, y: number): object => ({
  type: "source",
  x,
  y,
  energy: C.SOURCE_ENERGY_KEEPER_CAPACITY,
  energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY
});

export const LAIR_ROOM = "W5N5";
export const LAIR_SOURCE = { x: 25, y: 25 };

/** One lair three tiles from one source, driven by `loop` as the whole bot. */
export function lairRoom(loop: string, extra: object[] = []): any {
  const sim = new FastSim({ botCode: `module.exports.loop = () => { ${loop} };` });
  sim.addRoom(LAIR_ROOM, BORDERED_TERRAIN, [lair(25, 22), keeperSource(LAIR_SOURCE.x, LAIR_SOURCE.y), ...extra]);
  return sim;
}

function captured(room: string): { terrain: string[]; objects: any[] } {
  const file = path.resolve(__dirname, "../fixtures/real-rooms", `shard0-${room}.json`);
  return JSON.parse(readFileSync(file, "utf8"));
}

/** The captured frontier with W7S25 owned at `level`, its spawn on the live site and `exts` full extensions. */
export function addFrontier(sim: any, { level = 1, exts = 0 }: { level?: number; exts?: number } = {}): string[] {
  for (const room of FRONTIER) {
    const { terrain, objects: scenery } = captured(room);
    const home = room === FRONTIER_HOME;
    const guarded = KEEPER_ROOMS.includes(room);
    const placed = scenery.map(({ attributes, ...o }) => {
      if (o.type === "keeperLair") return lair(o.x, o.y);
      if (o.type === "source" && guarded) return keeperSource(o.x, o.y);
      if (o.type === "controller" && home) return { ...o, owned: true, level, progress: 0 };
      return { ...o, ...attributes };
    });
    const estate = [
      { type: "spawn", name: "Spawn1", ...FRONTIER_SPAWN, energy: 300 },
      ...onOpenGround(terrain, extensions(exts, { energy: C.EXTENSION_ENERGY_CAPACITY[level], level }), placed)
    ];
    sim.addRoom(room, terrain, home ? [...placed, ...estate] : placed);
  }
  return FRONTIER;
}

/** Moves `structures` to the plain tiles nearest the spawn, a checkerboard that leaves lanes to walk. */
function onOpenGround(terrain: string[], structures: any[], taken: any[]): any[] {
  const reach = (a: any, b: any): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const tiles: { x: number; y: number }[] = [];
  for (let y = 3; y < 47; y++) {
    for (let x = 3; x < 47; x++) {
      const tile = { x, y };
      if ((x + y) % 2 !== (FRONTIER_SPAWN.x + FRONTIER_SPAWN.y) % 2 || terrain[y][x] !== ".") continue;
      if (reach(tile, FRONTIER_SPAWN) < 2 || taken.some(o => reach(o, tile) < 4)) continue;
      tiles.push(tile);
    }
  }
  tiles.sort((a, b) => reach(a, FRONTIER_SPAWN) - reach(b, FRONTIER_SPAWN));
  return structures.map((s, i) => ({ ...s, ...tiles[i] }));
}
