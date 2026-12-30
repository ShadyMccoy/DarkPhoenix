/** Which owned room settles which new one. */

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

/**
 * One new room per home at a time, and only for homes that could hire a claimer. Rooms already claimed come first, then rooms a claimer is
 * walking to, then as many open rooms as GCL has slots left, best source energy per walk first.
 */
export function sponsorColonies(
  homes: Homestead[],
  lands: Land[],
  slots: number,
  walk: (home: string, land: Land) => number | null,
  underway: Record<string, string> = {}
): Record<string, Land> {
  const sponsored: Record<string, Land> = {};
  const settle = (from: Homestead[], over: Land[], most: number): number => {
    const reachable: { home: string; land: Land; steps: number }[] = [];
    for (const { room: home } of from) {
      for (const land of over) {
        const steps = walk(home, land);
        if (steps !== null) reachable.push({ home, land, steps });
      }
    }
    const useRank = reachable.every(r => hasRank(r.land));
    const pairs: { home: string; land: Land; worth: number }[] = [];
    for (const { home, land, steps } of reachable) {
      const worth = land.owned
        ? useRank
          ? rankedWorth(land.rank as number, steps)
          : landWorth(land.sources, steps)
        : claimWorth(useRank ? land : { ...land, rank: undefined }, steps);
      if (worth > 0 || land.owned) pairs.push({ home, land, worth });
    }
    pairs.sort((a, b) => {
      if (b.worth !== a.worth) return b.worth - a.worth;
      if (a.land.room !== b.land.room) return a.land.room < b.land.room ? -1 : 1;
      return a.home < b.home ? -1 : a.home > b.home ? 1 : 0;
    });
    const taken = new Set<string>();
    for (const { home, land } of pairs) {
      if (taken.size >= most) break;
      if (sponsored[home] || taken.has(land.room)) continue;
      sponsored[home] = land;
      taken.add(land.room);
    }
    return taken.size;
  };

  const able = homes.filter(h => h.budget >= CLAIMER_COST);
  settle(
    able,
    lands.filter(l => l.owned),
    Infinity
  );
  const open = lands.filter(l => !l.owned && l.sources > 0);
  let left = Math.max(0, slots);
  for (const land of open) {
    const home = able.find(h => h.room === underway[land.controllerNodeId]);
    if (home && left > 0) left -= settle([home], [land], 1);
  }
  const chosen = new Set(Object.values(sponsored).map(l => l.room));
  settle(
    able,
    open.filter(l => !chosen.has(l.room)),
    left
  );
  return sponsored;
}

export const SHED_HYSTERESIS = 1.2;

export function shedColony(
  homes: Homestead[],
  lands: Land[],
  slots: number,
  walk: (home: string, land: Land) => number | null,
  blocked: Set<string>
): { home: string; room: string; controllerNodeId: string } | null {
  if (slots > 0) return null;
  const able = homes.filter(h => h.budget >= CLAIMER_COST);
  if (able.length === 0) return null;
  const bestWalks = (list: Land[]): { land: Land; home: string; steps: number }[] => {
    const out: { land: Land; home: string; steps: number }[] = [];
    for (const land of list) {
      let best: { home: string; steps: number } | null = null;
      for (const { room: home } of able) {
        const steps = walk(home, land);
        if (steps === null) continue;
        if (!best || steps < best.steps || (steps === best.steps && home < best.home)) best = { home, steps };
      }
      if (best) out.push({ land, ...best });
    }
    return out;
  };
  const openBest = bestWalks(lands.filter(l => !l.owned && l.sources > 0));
  if (openBest.length === 0) return null;
  const owned = lands.filter(l => l.owned && !blocked.has(l.room));
  const ownedBest = bestWalks(owned);
  const useRank = openBest.every(p => hasRank(p.land)) && ownedBest.every(p => hasRank(p.land));
  const worthOf = (land: Land, steps: number): number =>
    land.owned
      ? useRank
        ? rankedWorth(land.rank as number, steps)
        : landWorth(land.sources, steps)
      : claimWorth(useRank ? land : { ...land, rank: undefined }, steps);
  let bestOpen: { home: string; room: string; worth: number } | null = null;
  for (const { land, home, steps } of openBest) {
    const worth = worthOf(land, steps);
    if (worth > 0 && (!bestOpen || worth > bestOpen.worth)) bestOpen = { home, room: land.room, worth };
  }
  if (!bestOpen) return null;
  const ownedWorth = new Map<string, number>();
  for (const { land, steps } of ownedBest) ownedWorth.set(land.room, worthOf(land, steps));
  let worstOwned: { room: string; controllerNodeId: string; worth: number } | null = null;
  for (const land of owned) {
    const worth = ownedWorth.get(land.room) ?? 0;
    if (!worstOwned || worth < worstOwned.worth || (worth === worstOwned.worth && land.room < worstOwned.room)) {
      worstOwned = { room: land.room, controllerNodeId: land.controllerNodeId, worth };
    }
  }
  if (!worstOwned || bestOpen.worth <= worstOwned.worth * SHED_HYSTERESIS) return null;
  return { home: bestOpen.home, room: worstOwned.room, controllerNodeId: worstOwned.controllerNodeId };
}

export const CLAIM_REFRESH_MARGIN = 50;

export const needsClaimRefresh = (ticksToDowngrade: number, walk: number): boolean =>
  ticksToDowngrade <= walk + CLAIM_REFRESH_MARGIN;

export interface ClaimMineOptions {
  blocked?: Set<string>;
  miningRooms?: Set<string>;
  claimEnabled?: boolean;
}

export function claimMineTargets(
  homes: Homestead[],
  lands: Land[],
  slots: number,
  walk: (home: string, land: Land) => number | null,
  sponsored: Record<string, Land> = {},
  options: ClaimMineOptions = {}
): Record<string, Land[]> {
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
  const reachable: { home: string; land: Land; steps: number }[] = [];
  for (const { room: home } of able) {
    for (const land of open) {
      const steps = walk(home, land);
      if (steps !== null) reachable.push({ home, land, steps });
    }
  }
  const useRank = reachable.every(r => hasRank(r.land));
  const pairs: { home: string; land: Land; worth: number; mined: boolean }[] = [];
  for (const { home, land, steps } of reachable) {
    const worth = claimWorth(useRank ? land : { ...land, rank: undefined }, steps);
    if (worth > 0) pairs.push({ home, land, worth, mined: miningRooms.has(land.room) });
  }
  pairs.sort((a, b) => {
    if (a.mined !== b.mined) return a.mined ? -1 : 1;
    if (b.worth !== a.worth) return b.worth - a.worth;
    if (a.land.room !== b.land.room) return a.land.room < b.land.room ? -1 : 1;
    return a.home < b.home ? -1 : a.home > b.home ? 1 : 0;
  });
  const taken = new Set<string>();
  const targets: Record<string, Land[]> = {};
  for (const { home, land } of pairs) {
    if (taken.size >= left) break;
    if (taken.has(land.room)) continue;
    if (!targets[home]) targets[home] = [];
    targets[home].push(land);
    taken.add(land.room);
  }
  return targets;
}
