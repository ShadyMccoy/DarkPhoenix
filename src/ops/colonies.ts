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

const baseWorth = ({ sources, rank }: Pick<Land, "sources" | "rank">, walk: number): number =>
  hasRank({ rank }) ? rankedWorth(rank as number, walk) : landWorth(sources, walk);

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
): number => (1 - danger) * baseWorth({ sources, rank }, walk) - danger * WIPE_COST;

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
  for (const { room: home } of homes) {
    for (const land of lands) {
      const worth = worthOf(land, least(home, land));
      if (worth > 0 || land.owned) hoped.push({ home, land, worth });
    }
  }
  hoped.sort(better);
  const walked: Pair[] = [];
  for (let next = 0; next < hoped.length || walked.length > 0; ) {
    if (walked.length > 0 && (next >= hoped.length || better(walked[0], hoped[next]) <= 0)) {
      if (!take(walked.shift()!)) return true;
      continue;
    }
    const { home, land } = hoped[next++];
    if (isMoot(home, land)) continue;
    const steps = walk(home, land);
    if (steps === undefined) return false;
    if (steps === null) continue;
    const pair = { home, land, worth: worthOf(land, steps) };
    if (pair.worth <= 0 && !land.owned) continue;
    const after = walked.findIndex(other => better(pair, other) < 0);
    walked.splice(after < 0 ? walked.length : after, 0, pair);
  }
  return true;
}

/** Whether rooms are compared by rank: only when all that can be reached have one. Undefined when it has to wait for a walk. */
function areRanked(homes: Homestead[], lands: Land[], walk: ClaimWalk, least: LeastWalk): boolean | undefined {
  const unranked = lands.filter(l => !hasRank(l));
  if (unranked.length === 0 || unranked.length === lands.length) return unranked.length === 0;
  for (const land of unranked) {
    for (const { room } of homes.slice().sort((a, b) => least(a.room, land) - least(b.room, land))) {
      const steps = walk(room, land);
      if (steps === undefined) return undefined;
      if (steps !== null) return false;
    }
  }
  return true;
}

const worthBy =
  (useRank: boolean) =>
  (land: Land, walk: number): number =>
    land.owned
      ? useRank
        ? rankedWorth(land.rank as number, walk)
        : landWorth(land.sources, walk)
      : claimWorth(useRank ? land : { ...land, rank: undefined }, walk);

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

  const able = homes.filter(h => h.budget >= CLAIMER_COST);
  const claimed = lands.filter(l => l.owned);
  if (settle(able, claimed, Infinity) === undefined) return undefined;
  const open = lands.filter(l => !l.owned && l.sources > 0);
  let left = Math.max(0, slots);
  for (const land of open) {
    const home = able.find(h => h.room === underway[land.controllerNodeId]);
    if (!home || left <= 0) continue;
    const settled = settle([home], [land], 1);
    if (settled === undefined) return undefined;
    left -= settled;
  }
  const chosen = new Set(Object.values(sponsored).map(l => l.room));
  const rest = open.filter(l => !chosen.has(l.room));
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
  const able = homes.filter(h => h.budget >= CLAIMER_COST);
  const owned = lands.filter(l => l.owned && !blocked.has(l.room));
  const open = lands.filter(l => !l.owned && l.sources > 0);
  if (able.length === 0 || owned.length === 0 || open.length === 0) return null;
  const useRank = areRanked(able, [...open, ...owned], walk, least);
  if (useRank === undefined) return undefined;
  const worthOf = worthBy(useRank);
  const order = new Map(lands.map((l, n) => [l, n]));
  const byList = (a: Pair, b: Pair): number =>
    b.worth - a.worth || order.get(a.land)! - order.get(b.land)! || (a.home < b.home ? -1 : a.home > b.home ? 1 : 0);
  const bestOf = (among: Land[]): Pair | null | undefined => {
    let best: Pair | null = null;
    const done = offer(
      able,
      among,
      worthOf,
      walk,
      least,
      () => false,
      pair => ((best = pair), false),
      byList
    );
    return done ? best : undefined;
  };
  const bestOpen = bestOf(open);
  if (!bestOpen) return bestOpen;
  let worstOwned: { land: Land; worth: number } | null = null;
  for (const land of owned) {
    const best = bestOf([land]);
    if (best === undefined) return undefined;
    const worth = best?.worth ?? 0;
    if (!worstOwned || worth < worstOwned.worth || (worth === worstOwned.worth && land.room < worstOwned.land.room)) {
      worstOwned = { land, worth };
    }
  }
  if (!worstOwned) return null;
  const clearsHysteresis =
    bestOpen.worth > worstOwned.worth * SHED_HYSTERESIS ||
    (useRank && bestOpen.land.sources > worstOwned.land.sources && bestOpen.worth > worstOwned.worth);
  if (!clearsHysteresis) return null;
  const { room, controllerNodeId } = worstOwned.land;
  return { home: bestOpen.home, room, controllerNodeId, target: bestOpen.land };
}

export const RANK_NEIGHBOUR_RANGE = 3;

export function rankOwnerSig(room: string, owners: Record<string, "us" | "them" | undefined>): string {
  const tags: string[] = [];
  for (const n of Object.keys(owners).sort()) {
    if (n === room || roomsApart(room, n) > RANK_NEIGHBOUR_RANGE) continue;
    const owner = owners[n];
    if (owner === "us") tags.push(n);
    else if (owner === "them") tags.push(`${n}!`);
  }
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
  const able = homes.filter(h => h.budget >= CLAIMER_COST);
  if (able.length === 0) return null;
  if (!ownedStanding.every(hasRank)) return null;
  let weakest = ownedStanding[0];
  for (const land of ownedStanding) {
    const wr = weakest.rank as number;
    const lr = land.rank as number;
    if (lr < wr || (lr === wr && land.room < weakest.room)) weakest = land;
  }
  if (!weakest.controllerNodeId || options.raided?.has(weakest.room)) return null;
  const remainingAble = able.filter(h => h.room !== weakest.room);
  if (remainingAble.length === 0) return null;
  const useRank = areRanked(able, open, walk, least);
  if (useRank === undefined) return undefined;
  if (!useRank) return null;
  const order = new Map(open.map((l, n) => [l, n]));
  const byList = (a: Pair, b: Pair): number =>
    b.worth - a.worth || order.get(a.land)! - order.get(b.land)! || (a.home < b.home ? -1 : a.home > b.home ? 1 : 0);
  let bestOpen: Pair | null = null;
  const done = offer(
    remainingAble,
    open,
    worthBy(true),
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
  const able = homes.filter(h => h.budget >= CLAIMER_COST);
  if (able.length === 0) return {};
  const sponsoredList = Object.values(sponsored);
  const reserved = sponsoredList.filter(l => !l.owned).length;
  const left = slots - reserved;
  if (left <= 0) return {};
  const chosen = new Set(sponsoredList.map(l => l.room));
  const blocked = options.blocked ?? new Set<string>();
  const miningRooms = options.miningRooms ?? new Set<string>();
  const open = lands.filter(l => !l.owned && l.sources > 0 && !blocked.has(l.room) && !chosen.has(l.room));
  const useRank = areRanked(able, open, walk, least);
  if (useRank === undefined) return undefined;
  const taken = new Set<string>();
  const targets: Record<string, Land[]> = {};
  const isMined = (pair: Pair): number => Number(miningRooms.has(pair.land.room));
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
    (a, b) => isMined(b) - isMined(a) || byWorth(a, b)
  );
  return done ? targets : undefined;
}
