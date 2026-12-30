/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/**
 * test/sim/keeperWorld.ts — worlds with source keepers in them, run by the engine's own keeper AI.
 *
 * `lairRoom` is one lair and one source on open ground, for a claim about a single keeper.
 * `addFrontier` is the live map around W7S25 (shard0): the owner's claim and the two keeper rooms it reaches.
 * `addOutpost` is live W3S27 (shard0) and the source it mined in W2S28, behind a gap one tile wide.
 * `addFarColony` is live W4S27 settling W2S28 (shard0), 221 tiles away past the keepers.
 * `addPocket` is the live way out of W4S27 (shard0): walled in but for a keeper room, W3S27 free beyond it.
 */
import { readFileSync } from "fs";
import * as path from "path";
import { BORDERED_TERRAIN, SimObject, extensions, objects } from "./opsWorld";
const { FastSim } = require("./fastSim");
const { lair, keeperSource } = require("./keeperGym");
const C = require("@screeps/common/lib/constants");

const KEEPER = "3";
const INVADER = "2";
const STRANGER = "stranger";

export const FRONTIER_HOME = "W7S25";
export const KEEPER_ROOMS = ["W6S25", "W6S26"];
const FRONTIER = [FRONTIER_HOME, "W7S26", "W8S25", "W8S26", ...KEEPER_ROOMS];
/** Where the live spawn site stands. */
const FRONTIER_SPAWN = { x: 13, y: 34 };

export const POCKET = { home: "W4S27", keepers: "W4S26", reserved: "W3S26", free: "W3S27" };
const POCKET_SPAWN = { x: 8, y: 10 };

export const OUTPOST = { home: "W3S27", between: "W3S28", away: "W2S28" };
const OUTPOST_SPAWN = { x: 8, y: 28 };

export const keepers = (sim: any, room?: string): SimObject[] =>
  objects(sim).filter(o => o.type === "creep" && o.user === KEEPER && (!room || o.room === room));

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

interface Estate {
  home: string;
  spawn: { x: number; y: number };
  level?: number;
  exts?: number;
  /** Rooms whose controller an invader core holds. */
  reserved?: string[];
  /** Rooms already claimed, without a spawn. */
  claimed?: string[];
  /** Rooms another player owns, and rooms they only reserve: those may be crossed. */
  foreign?: string[];
  foreignReserved?: string[];
}

export function addCaptured(
  sim: any,
  rooms: string[],
  { home, spawn, level = 1, exts = 0, reserved = [], claimed = [], foreign = [], foreignReserved = [] }: Estate
): void {
  if (foreign.length > 0) sim.users[STRANGER] = { _id: STRANGER, username: STRANGER };
  for (const room of rooms) {
    const { terrain, objects: scenery } = captured(room);
    const guarded = scenery.some(o => o.type === "keeperLair");
    const placed = scenery.map(({ attributes, ...o }) => {
      if (o.type === "keeperLair") return lair(o.x, o.y);
      if (o.type === "source" && guarded) return keeperSource(o.x, o.y);
      if (o.type === "controller" && room === home) return { ...o, owned: true, level, progress: 0 };
      if (o.type === "controller" && claimed.includes(room)) return { ...o, owned: true, level: 1, progress: 0 };
      if (o.type === "controller" && reserved.includes(room))
        return { ...o, reservation: { user: INVADER, endTime: 1e6 } };
      if (o.type === "controller" && foreign.includes(room)) return { ...o, user: STRANGER, level: 3 };
      if (o.type === "controller" && foreignReserved.includes(room))
        return { ...o, reservation: { user: STRANGER, endTime: 1e6 } };
      return { ...o, ...attributes };
    });
    const estate = [
      { type: "spawn", name: "Spawn1", ...spawn, energy: 300 },
      ...onOpenGround(terrain, extensions(exts, { energy: C.EXTENSION_ENERGY_CAPACITY[level], level }), placed, spawn)
    ];
    sim.addRoom(room, terrain, room === home ? [...placed, ...estate] : placed);
  }
}

/** The captured frontier with W7S25 owned at `level`, its spawn on the live site and `exts` full extensions. */
export function addFrontier(sim: any, { level = 1, exts = 0 }: { level?: number; exts?: number } = {}): string[] {
  addCaptured(sim, FRONTIER, { home: FRONTIER_HOME, spawn: FRONTIER_SPAWN, level, exts });
  return FRONTIER;
}

/** W4S27 at RCL3 with its ten extensions, as on 2026-12-28. */
export function addPocket(sim: any): void {
  addCaptured(sim, Object.values(POCKET), {
    home: POCKET.home,
    spawn: POCKET_SPAWN,
    level: 3,
    exts: 10,
    reserved: [POCKET.reserved]
  });
}

/** W3S27 at RCL2 before its first extension, as on 2026-12-28. */
export function addOutpost(sim: any): void {
  addCaptured(sim, Object.values(OUTPOST), { home: OUTPOST.home, spawn: OUTPOST_SPAWN, level: 2 });
}

export const FAR_COLONY = OUTPOST.away;

/** W4S27 at RCL3 with W2S28 claimed and nothing built there yet, as on 2026-12-28. */
export function addFarColony(sim: any): void {
  addCaptured(sim, [...Object.values(POCKET), OUTPOST.between, FAR_COLONY], {
    home: POCKET.home,
    spawn: POCKET_SPAWN,
    level: 3,
    exts: 10,
    reserved: [POCKET.reserved],
    claimed: [FAR_COLONY]
  });
}

/** Moves `structures` to the plain tiles nearest the spawn, a checkerboard that leaves lanes to walk. */
function onOpenGround(terrain: string[], structures: any[], taken: any[], spawn: { x: number; y: number }): any[] {
  const reach = (a: any, b: any): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const tiles: { x: number; y: number }[] = [];
  for (let y = 3; y < 47; y++) {
    for (let x = 3; x < 47; x++) {
      const tile = { x, y };
      if ((x + y) % 2 !== (spawn.x + spawn.y) % 2 || terrain[y][x] !== ".") continue;
      if (reach(tile, spawn) < 2 || taken.some(o => reach(o, tile) < 4)) continue;
      tiles.push(tile);
    }
  }
  tiles.sort((a, b) => reach(a, spawn) - reach(b, spawn));
  return structures.map((s, i) => ({ ...s, ...tiles[i] }));
}
