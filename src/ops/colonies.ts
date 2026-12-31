/** Which owned room settles which new one. */
import { roomsApart } from "./paths";

/** Energy a claimer costs: one CLAIM and one MOVE. */
export const CLAIMER_COST = 650;

export interface Homestead {
  room: string;
  budget: number;
}

export interface Land {
  room: string;
  controllerNodeId: string;
  sources: number;
  /** Ours already, but without a spawn. */
  owned: boolean;
  /** How much of the memory of other players' attacks there is left: 1 is under attack now, 0 or none is never. */
  danger?: number;
  rank?: number;
}

export const RANK_WORTH_SCALE = 500;
export const RANK_WALK_SCALE = 1000;

export const hasRank = (l: Pick<Land, "rank">): boolean => l.rank !== undefined && l.rank > 0;

/** Source energy for the length of the walk there. */
export const landWorth = (sources: number, walk: number): number => sources / (10 + walk);

export const rankedWorth = (rank: number, walk: number): number =>
  rank / (RANK_WORTH_SCALE * (1 + walk / RANK_WALK_SCALE));

/** Ticks in which the memory of an attack halves: about five days. */
const DANGER_HALVES = 100000;
/** What losing a room costs, in units of worth: four times the best of rooms. That one is tried again after about
 * eleven quiet days, a poor one after a month. */
const WIPE_COST = 0.13;

export const dangerAfter = (quiet: number): number => 2 ** (-Math.max(0, quiet) / DANGER_HALVES);

/** What claiming a free room is worth, when `danger` is the chance to lose it again. Not above 0: leave it. */
export const claimWorth = (
  { sources, danger = 0, rank }: Pick<Land, "sources" | "danger" | "rank">,
  walk: number
): number => {
  const bw = rank !== undefined && rank > 0 ? rankedWorth(rank, walk) : landWorth(sources, walk);
  return (1 - danger) * bw - danger * WIPE_COST;
};

/** The claimer's steps from a home to a land: null when it cannot get there, undefined when that is not known yet. */
export type ClaimWalk = (home: string, land: Land) => number | null | undefined;
/** No walk is shorter. Walks are dear, so none is asked for that could not change the choice. */
export type LeastWalk = (home: string, land: Land) => number;
const NO_BOUND: LeastWalk = () => 0;

interface Pair {
  home: string;
  land: Land;
  worth: number;
}

const byWorth = (a: Pair, b: Pair): number => {
  if (b.worth !== a.worth) return b.worth - a.worth;
  if (a.land.room !== b.land.room) return a.land.room < b.land.room ? -1 : 1;
  return a.home < b.home ? -1 : a.home > b.home ? 1 : 0;
};

/** Offers pairs, the best first, until `take` wants no more. A pair is walked only once no other could be better.
 * False when it has to wait for a walk. */
function offer(
  homes: Homestead[],
  lands: Land[],
  worthOf: (land: Land, walk: number) => number,
  walk: ClaimWalk,
  least: LeastWalk,
  isMoot: (home: string, land: Land) => boolean,
  take: (pair: Pair) => boolean,
  better = byWorth
): boolean {
  const hoped: Pair[] = [];
  for (const h of homes) {
    const home = h.room;
    for (const land of lands) {
      const worth = worthOf(land, least(home, land));
      if (worth > 0 || land.owned) hoped.push({ home, land, worth });
    }
  }
  if (hoped.length > 1) hoped.sort(better);
  const walked: Pair[] = [];
  let walkedHead = 0;
  for (let next = 0; next < hoped.length || walkedHead < walked.length; ) {
    if (walkedHead < walked.length && (next >= hoped.length || better(walked[walkedHead], hoped[next]) <= 0)) {
      const best = walked[walkedHead++];
      if (walkedHead === walked.length) {
        walkedHead = 0;
        walked.length = 0;
      }
      if (!take(best)) return true;
      continue;
    }
    const candidate = hoped[next++];
    const home = candidate.home;
    const land = candidate.land;
    if (isMoot(home, land)) continue;
    const steps = walk(home, land);
    if (steps === undefined) return false;
    if (steps === null) continue;
    const worth = worthOf(land, steps);
    if (worth <= 0 && !land.owned) continue;
    candidate.worth = worth;
    let after = walkedHead;
    while (after < walked.length && better(candidate, walked[after]) >= 0) after++;
    if (after === walked.length) walked.push(candidate);
    else walked.splice(after, 0, candidate);
  }
  return true;
}

/** Whether rooms are compared by rank: only when all that can be reached have one. Undefined when it has to wait for a walk. */
function areRanked(homes: Homestead[], lands: Land[], walk: ClaimWalk, least: LeastWalk): boolean | undefined {
  let unrankedCount = 0;
  for (const land of lands) {
    const r = land.rank;
    if (r === undefined || r <= 0) unrankedCount++;
  }
  if (unrankedCount === 0) return true;
  if (unrankedCount === lands.length) return false;
  const bounds: { room: string; bound: number }[] = [];
  for (const land of lands) {
    if (land.rank !== undefined && land.rank > 0) continue;
    if (homes.length === 1) {
      const steps = walk(homes[0].room, land);
      if (steps === undefined) return undefined;
      if (steps !== null) return false;
      continue;
    }
    bounds.length = 0;
    for (const h of homes) {
      bounds.push({ room: h.room, bound: least(h.room, land) });
    }
    bounds.sort((a, b) => a.bound - b.bound);
    for (const b of bounds) {
      const steps = walk(b.room, land);
      if (steps === undefined) return undefined;
      if (steps !== null) return false;
    }
  }
  return true;
}

function worthRanked(land: Land, walk: number): number {
  if (land.owned) return rankedWorth(land.rank as number, walk);
  const danger = land.danger ?? 0;
  const bw = land.rank !== undefined && land.rank > 0 ? rankedWorth(land.rank, walk) : landWorth(land.sources, walk);
  return (1 - danger) * bw - danger * WIPE_COST;
}

function worthUnranked(land: Land, walk: number): number {
  if (land.owned) return landWorth(land.sources, walk);
  const danger = land.danger ?? 0;
  return (1 - danger) * landWorth(land.sources, walk) - danger * WIPE_COST;
}

const worthBy = (useRank: boolean): ((land: Land, walk: number) => number) => (useRank ? worthRanked : worthUnranked);

/**
 * One new room per home at a time, and only for homes that could hire a claimer. Rooms already claimed come first, then rooms a claimer is
 * walking to, then as many open rooms as GCL has slots left, best source energy per walk first.
 * Undefined when it has to wait for a walk.
 */
export function sponsorColonies(
  homes: Homestead[],
  lands: Land[],
  slots: number,
  walk: ClaimWalk,
  underway: Record<string, string> = {},
  least = NO_BOUND
): Record<string, Land> | undefined {
  const sponsored: Record<string, Land> = {};
  const settle = (from: Homestead[], over: Land[], most: number): number | undefined => {
    if (most <= 0 || from.length === 0 || over.length === 0) return 0;
    const useRank = areRanked(from, over, walk, least);
    if (useRank === undefined) return undefined;
    const taken = new Set<string>();
    const isMoot = (home: string, land: Land): boolean => Boolean(sponsored[home]) || taken.has(land.room);
    const done = offer(from, over, worthBy(useRank), walk, least, isMoot, ({ home, land }) => {
      if (isMoot(home, land)) return true;
      sponsored[home] = land;
      taken.add(land.room);
      return taken.size < most;
    });
    return done ? taken.size : undefined;
  };

  const able: Homestead[] = [];
  for (const h of homes) {
    if (h.budget >= CLAIMER_COST) able.push(h);
  }
  const claimed: Land[] = [];
  const open: Land[] = [];
  for (const land of lands) {
    if (land.owned) claimed.push(land);
    else if (land.sources > 0) open.push(land);
  }
  if (settle(able, claimed, Infinity) === undefined) return undefined;
  let left = Math.max(0, slots);
  if (left > 0) {
    for (const land of open) {
      if (left <= 0) break;
      const targetHome = underway[land.controllerNodeId];
      if (!targetHome) continue;
      let home: Homestead | undefined;
      for (const h of able) {
        if (h.room === targetHome) {
          home = h;
          break;
        }
      }
      if (!home) continue;
      const settled = settle([home], [land], 1);
      if (settled === undefined) return undefined;
      left -= settled;
    }
  }
  const chosen = new Set<string>();
  for (const k in sponsored) chosen.add(sponsored[k].room);
  const rest: Land[] = [];
  for (const land of open) {
    if (!chosen.has(land.room)) rest.push(land);
  }
  return settle(able, rest, left) === undefined ? undefined : sponsored;
}

export const SHED_HYSTERESIS = 1.2;
/** Ticks the room next to be unclaimed is still ours: a creep life for the swap before it, and one for its own. */
export const LEAVES_WITHIN = 3000;

export interface ShedPick {
  home: string;
  room: string;
  controllerNodeId: string;
  target: Land;
}

/** Undefined when it has to wait for a walk. */
export function shedColony(
  homes: Homestead[],
  lands: Land[],
  slots: number,
  walk: ClaimWalk,
  blocked: Set<string>,
  least = NO_BOUND
): ShedPick | null | undefined {
  if (slots > 0) return null;
  const able: Homestead[] = [];
  for (const h of homes) {
    if (h.budget >= CLAIMER_COST) able.push(h);
  }
  if (able.length === 0) return null;
  const owned: Land[] = [];
  const open: Land[] = [];
  for (const land of lands) {
    if (land.owned) {
      if (!blocked.has(land.room)) owned.push(land);
    } else if (land.sources > 0) {
      open.push(land);
    }
  }
  if (owned.length === 0 || open.length === 0) return null;
  const both: Land[] = open.slice();
  for (const land of owned) both.push(land);
  const useRank = areRanked(able, both, walk, least);
  if (useRank === undefined) return undefined;
  const worthOf = worthBy(useRank);
  const order = new Map<Land, number>();
  for (let i = 0; i < lands.length; i++) order.set(lands[i], i);
  const byList = (a: Pair, b: Pair): number =>
    b.worth - a.worth || order.get(a.land)! - order.get(b.land)! || (a.home < b.home ? -1 : a.home > b.home ? 1 : 0);
  const neverMoot = (): boolean => false;
  const bestOf = (among: Land[]): Pair | null | undefined => {
    let best: Pair | null = null;
    const done = offer(able, among, worthOf, walk, least, neverMoot, pair => ((best = pair), false), byList);
    return done ? best : undefined;
  };
  const bestOpen = bestOf(open);
  if (!bestOpen) return bestOpen;
  let worstOwned: Land | null = null;
  let worstWorth = 0;
  const single: Land[] = [owned[0]];
  for (const land of owned) {
    single[0] = land;
    const best = bestOf(single);
    if (best === undefined) return undefined;
    const worth = best ? best.worth : 0;
    if (!worstOwned || worth < worstWorth || (worth === worstWorth && land.room < worstOwned.room)) {
      worstOwned = land;
      worstWorth = worth;
    }
  }
  if (!worstOwned) return null;
  const clearsHysteresis =
    bestOpen.worth > worstWorth * SHED_HYSTERESIS ||
    (useRank && bestOpen.land.sources > worstOwned.sources && bestOpen.worth > worstWorth);
  if (!clearsHysteresis) return null;
  return {
    home: bestOpen.home,
    room: worstOwned.room,
    controllerNodeId: worstOwned.controllerNodeId,
    target: bestOpen.land
  };
}

export const RANK_NEIGHBOUR_RANGE = 3;

export function rankOwnerSig(room: string, owners: Record<string, "us" | "them" | undefined>): string {
  const tags: string[] = [];
  for (const n of Object.keys(owners)) {
    if (n === room || roomsApart(room, n) > RANK_NEIGHBOUR_RANGE) continue;
    const owner = owners[n];
    if (owner === "us") tags.push(n);
    else if (owner === "them") tags.push(`${n}!`);
  }
  if (tags.length === 0) return "";
  if (tags.length === 1) return tags[0];
  tags.sort();
  return tags.join(",");
}

export interface WeakRoomOptions {
  raided?: Set<string>;
  underway?: boolean;
  hasSpawnless?: boolean;
  claimEnabled?: boolean;
}

export function shedWeakRoom(
  homes: Homestead[],
  ownedStanding: Land[],
  open: Land[],
  slots: number,
  walk: ClaimWalk,
  options: WeakRoomOptions = {},
  least = NO_BOUND
): ShedPick | null | undefined {
  if (options.claimEnabled === false || slots !== 0) return null;
  if (options.underway || options.hasSpawnless) return null;
  if (ownedStanding.length < 2 || open.length === 0) return null;
  const able: Homestead[] = [];
  for (const h of homes) {
    if (h.budget >= CLAIMER_COST) able.push(h);
  }
  if (able.length === 0) return null;
  let weakest = ownedStanding[0];
  for (const land of ownedStanding) {
    const lr = land.rank;
    if (lr === undefined || lr <= 0) return null;
    const wr = weakest.rank as number;
    if (lr < wr || (lr === wr && land.room < weakest.room)) weakest = land;
  }
  if (!weakest.controllerNodeId || options.raided?.has(weakest.room)) return null;
  const remainingAble: Homestead[] = [];
  for (const h of able) {
    if (h.room !== weakest.room) remainingAble.push(h);
  }
  if (remainingAble.length === 0) return null;
  const useRank = areRanked(able, open, walk, least);
  if (useRank === undefined) return undefined;
  if (!useRank) return null;
  const order = new Map<Land, number>();
  for (let i = 0; i < open.length; i++) order.set(open[i], i);
  const byList = (a: Pair, b: Pair): number =>
    b.worth - a.worth || order.get(a.land)! - order.get(b.land)! || (a.home < b.home ? -1 : a.home > b.home ? 1 : 0);
  let bestOpen: Pair | null = null;
  const done = offer(
    remainingAble,
    open,
    worthRanked,
    walk,
    least,
    () => false,
    pair => ((bestOpen = pair), false),
    byList
  );
  if (!done) return undefined;
  if (!bestOpen) return null;
  const picked = bestOpen as Pair;
  if (picked.worth <= rankedWorth(weakest.rank as number, 0) * SHED_HYSTERESIS) return null;
  return { home: picked.home, room: weakest.room, controllerNodeId: weakest.controllerNodeId, target: picked.land };
}

export const CLAIM_REFRESH_MARGIN = 50;

export const needsClaimRefresh = (ticksToDowngrade: number, walk: number): boolean =>
  ticksToDowngrade <= walk + CLAIM_REFRESH_MARGIN;

export interface ClaimMineOptions {
  blocked?: Set<string>;
  miningRooms?: Set<string>;
  claimEnabled?: boolean;
}

/** Undefined when it has to wait for a walk. */
export function claimMineTargets(
  homes: Homestead[],
  lands: Land[],
  slots: number,
  walk: ClaimWalk,
  sponsored: Record<string, Land> = {},
  options: ClaimMineOptions = {},
  least = NO_BOUND
): Record<string, Land[]> | undefined {
  if (options.claimEnabled === false) return {};
  const able: Homestead[] = [];
  for (const h of homes) {
    if (h.budget >= CLAIMER_COST) able.push(h);
  }
  if (able.length === 0) return {};
  let reserved = 0;
  const chosen = new Set<string>();
  for (const k in sponsored) {
    const l = sponsored[k];
    if (!l.owned) reserved++;
    chosen.add(l.room);
  }
  const left = slots - reserved;
  if (left <= 0) return {};
  const blocked = options.blocked;
  const miningRooms = options.miningRooms;
  const open: Land[] = [];
  for (const l of lands) {
    if (!l.owned && l.sources > 0 && !blocked?.has(l.room) && !chosen.has(l.room)) open.push(l);
  }
  const useRank = areRanked(able, open, walk, least);
  if (useRank === undefined) return undefined;
  const taken = new Set<string>();
  const targets: Record<string, Land[]> = {};
  const better =
    miningRooms && miningRooms.size > 0
      ? (a: Pair, b: Pair): number =>
          Number(miningRooms.has(b.land.room)) - Number(miningRooms.has(a.land.room)) || byWorth(a, b)
      : byWorth;
  const done = offer(
    able,
    open,
    worthBy(useRank),
    walk,
    least,
    (home, land) => taken.has(land.room),
    ({ home, land }) => {
      if (taken.has(land.room)) return true;
      (targets[home] ?? (targets[home] = [])).push(land);
      taken.add(land.room);
      return taken.size < left;
    },
    better
  );
  return done ? targets : undefined;
}
