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
}

/** Source energy for the length of the walk there. */
export const landWorth = (sources: number, walk: number): number => sources / (10 + walk);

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
    const pairs: { home: string; land: Land; worth: number }[] = [];
    for (const { room: home } of from) {
      for (const land of over) {
        const steps = walk(home, land);
        if (steps !== null) pairs.push({ home, land, worth: landWorth(land.sources, steps) });
      }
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
  const bestWorth = (land: Land): { home: string; worth: number } | null => {
    let best: { home: string; worth: number } | null = null;
    for (const { room: home } of able) {
      const steps = walk(home, land);
      if (steps === null) continue;
      const worth = landWorth(land.sources, steps);
      if (!best || worth > best.worth || (worth === best.worth && home < best.home)) best = { home, worth };
    }
    return best;
  };
  let bestOpen: { home: string; room: string; worth: number } | null = null;
  for (const land of lands.filter(l => !l.owned && l.sources > 0)) {
    const pick = bestWorth(land);
    if (pick && (!bestOpen || pick.worth > bestOpen.worth)) bestOpen = { ...pick, room: land.room };
  }
  if (!bestOpen) return null;
  let worstOwned: { room: string; controllerNodeId: string; worth: number } | null = null;
  for (const land of lands.filter(l => l.owned && !blocked.has(l.room))) {
    const pick = bestWorth(land);
    const worth = pick?.worth ?? 0;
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
  const pairs: { home: string; land: Land; worth: number; mined: boolean }[] = [];
  for (const { room: home } of able) {
    for (const land of open) {
      const steps = walk(home, land);
      if (steps !== null) {
        pairs.push({ home, land, worth: landWorth(land.sources, steps), mined: miningRooms.has(land.room) });
      }
    }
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
