import type { RoomPlacement } from "./placement";
import type { Tile } from "./sacs";
import type { NodeGraph } from "./types";

export interface LabSite {
  terminal: Tile;
  /** Where the lab tender stands; the first touches the terminal. */
  posts: [Tile, Tile];
  /** Build order: any prefix of three or more can react together. */
  labs: Tile[];
  /** Walkway from the posts to the bank, kept clear of buildings. */
  access: Tile[];
}

interface LabGround {
  terrain: { get(x: number, y: number): number };
  bank: Tile;
  /** Tiles no lab, terminal or post may use. */
  taken: Set<number>;
  /** Tiles no creep can walk through. */
  solid: Set<number>;
  /** Places creeps must still be able to walk to from the bank. */
  mustReach: Tile[];
  standingLabs: Tile[];
}

const WALL = 1;
const SWAMP = 2;
const REACH = 2;
const SEARCH_WALK = 30;
const MAX_LABS = 10;
const MIN_LABS = 3;
const STANDING_WORTH = 1000;
const LAB_WORTH = 10;
const DETOUR_LIMIT = 4;
const NEAR_BANK = 12;
const WALK_WORTH = 1;
/** Two swamp posts cost about a hundredth of the output: less than any lab. */
const SWAMP_POST = 4;

const key = (t: Tile): number => t.x * 50 + t.y;
const range = (a: Tile, b: Tile): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function around(t: Tile): Tile[] {
  const tiles: Tile[] = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) if (dx || dy) tiles.push({ x: t.x + dx, y: t.y + dy });
  }
  return tiles;
}

interface Walk {
  dist: Float64Array;
  parent: Int16Array;
}

function walkFrom(ground: LabGround, origin: Tile, extra: Set<number>): Walk {
  const dist = new Float64Array(2500).fill(Infinity);
  const parent = new Int16Array(2500).fill(-1);
  const queue = [origin];
  dist[key(origin)] = 0;
  for (const at of queue) {
    for (const next of around(at)) {
      const k = key(next);
      if (next.x < 1 || next.x > 48 || next.y < 1 || next.y > 48 || dist[k] < Infinity) continue;
      if (ground.terrain.get(next.x, next.y) === WALL || ground.solid.has(k) || extra.has(k)) continue;
      dist[k] = dist[key(at)] + 1;
      parent[k] = key(at);
      queue.push(next);
    }
  }
  return { dist, parent };
}

function pathTo(walk: Walk, end: Tile): Tile[] {
  const path: Tile[] = [];
  for (let k = key(end); walk.parent[k] >= 0; k = walk.parent[k]) path.push({ x: Math.floor(k / 50), y: k % 50 });
  return path;
}

const nearest = (walk: Walk, target: Tile): number =>
  Math.min(walk.dist[key(target)], ...around(target).map(t => walk.dist[key(t)] + 1));

/** Walks from the bank to each place that matters and to each side of the room. */
function routes(walk: Walk, places: Tile[]): number[] {
  const side = (at: (i: number) => Tile): number => {
    let best = Infinity;
    for (let i = 1; i <= 48; i++) best = Math.min(best, walk.dist[key(at(i))]);
    return best;
  };
  return [
    ...places.map(t => nearest(walk, t)),
    side(i => ({ x: i, y: 1 })),
    side(i => ({ x: i, y: 48 })),
    side(i => ({ x: 1, y: i })),
    side(i => ({ x: 48, y: i }))
  ];
}

function usable(ground: LabGround, t: Tile): boolean {
  return (
    t.x >= 2 && t.x <= 47 && t.y >= 2 && t.y <= 47 && ground.terrain.get(t.x, t.y) !== WALL && !ground.taken.has(key(t))
  );
}

/** Two shared feeders reach every lab kept; the third lab completes the ring. */
function arrange(spots: Tile[], posts: [Tile, Tile], standing: Set<number>): Tile[] {
  let best: Tile[] = [];
  let bestWorth = 0;
  spots.forEach((a, i) => {
    for (const b of spots.slice(i + 1)) {
      if (range(a, b) > REACH) continue;
      const rest = spots.filter(t => t !== a && t !== b && range(t, a) <= REACH && range(t, b) <= REACH);
      const rank = (t: Tile): number => (standing.has(key(t)) ? -10 : 0) + range(t, posts[0]);
      const labs = [a, b, ...rest.sort((p, q) => rank(p) - rank(q))].slice(0, MAX_LABS);
      const both = [a, b].filter(t => posts.every(p => range(p, t) <= 1)).length;
      if (labs.length + both / 10 > bestWorth) {
        bestWorth = labs.length + both / 10;
        best = labs;
      }
    }
  });
  return best;
}

interface Scored {
  site: LabSite;
  score: number;
}

function sitesAt(ground: LabGround, terminal: Tile, open: Walk, beat: number): Scored[] {
  const standing = new Set(ground.standingLabs.map(key));
  const found: Scored[] = [];
  for (const first of around(terminal)) {
    if (!usable(ground, first)) continue;
    for (const second of around(first)) {
      if (!usable(ground, second) || key(second) === key(terminal)) continue;
      const posts: [Tile, Tile] = [first, second];
      const own = new Set([first, second, terminal].map(key));
      const ring = [...around(first), ...around(second)].filter(
        (t, i, all) => all.findIndex(o => key(o) === key(t)) === i
      );
      const spots = ring.filter(t => !own.has(key(t)) && usable(ground, t));
      const most = Math.min(MAX_LABS, spots.length) * LAB_WORTH + NEAR_BANK + standing.size * STANDING_WORTH;
      if (spots.length < MIN_LABS || most <= beat) continue;
      const doors = ring
        .filter(t => !own.has(key(t)) && !standing.has(key(t)) && open.dist[key(t)] < Infinity)
        .sort((a, b) => Number(spots.includes(a)) - Number(spots.includes(b)) || open.dist[key(a)] - open.dist[key(b)]);
      for (const door of doors.slice(0, 3)) {
        const labs = arrange(
          spots.filter(t => t !== door),
          posts,
          standing
        );
        if (labs.length < MIN_LABS) continue;
        const swamps = posts.filter(t => ground.terrain.get(t.x, t.y) === SWAMP).length;
        const kept = labs.filter(t => standing.has(key(t))).length;
        const away = labs.reduce((sum, t) => sum + Math.min(NEAR_BANK, range(t, ground.bank)), 0) / labs.length;
        const score = kept * STANDING_WORTH + labs.length * LAB_WORTH + away - swamps * SWAMP_POST;
        found.push({ site: { terminal, posts, labs, access: [door] }, score });
      }
    }
  }
  return found;
}

/** Keeps every route open and roughly as short, or gives the site up. */
function withAccess(ground: LabGround, site: LabSite, before: Walk): LabSite | null {
  const built = new Set([...site.labs, site.terminal].map(key));
  const after = walkFrom(ground, ground.bank, built);
  const door = [...site.posts].sort((a, b) => after.dist[key(a)] - after.dist[key(b)])[0];
  if (after.dist[key(door)] === Infinity) return null;
  const now = routes(after, ground.mustReach);
  if (routes(before, ground.mustReach).some((was, i) => was < Infinity && now[i] > was + DETOUR_LIMIT)) return null;
  const posts = new Set(site.posts.map(key));
  return { ...site, access: pathTo(after, door).filter(t => !posts.has(key(t))) };
}

/** Nearest end of the walk to a place that may itself be solid. */
const beside = (walk: Walk, target: Tile): Tile =>
  [target, ...around(target)].reduce((a, b) => (walk.dist[key(b)] < walk.dist[key(a)] ? b : a));

/** Terminal and labs together, as near the bank as leftover ground allows. */
function planLabSite(whole: LabGround, standingTerminal?: Tile): LabSite | null {
  const before = walkFrom(whole, whole.bank, new Set());
  const lanes = whole.mustReach.map(t => pathTo(before, beside(before, t)));
  const ground = {
    ...whole,
    taken: new Set([...whole.taken, ...lanes.reduce((all, l) => all.concat(l), []).map(key)])
  };
  const terminals: { t: Tile; walk: number }[] = [];
  if (standingTerminal) terminals.push({ t: standingTerminal, walk: 0 });
  for (let x = 2; x <= 47 && !standingTerminal; x++) {
    for (let y = 2; y <= 47; y++) {
      const t = { x, y };
      const walk = nearest(before, t);
      if (walk <= SEARCH_WALK && usable(ground, t)) terminals.push({ t, walk });
    }
  }
  terminals.sort((a, b) => a.walk - b.walk);
  let best: LabSite | null = null;
  let bestScore = -Infinity;
  for (const { t, walk } of terminals) {
    if (bestScore >= MAX_LABS * LAB_WORTH + NEAR_BANK + STANDING_WORTH * ground.standingLabs.length - WALK_WORTH * walk)
      break;
    for (const { site, score } of sitesAt(ground, t, before, bestScore + WALK_WORTH * walk).sort(
      (a, b) => b.score - a.score
    )) {
      if (score - WALK_WORTH * walk <= bestScore) break;
      const open = withAccess(ground, site, before);
      if (!open) continue;
      best = open;
      bestScore = score - WALK_WORTH * walk;
      break;
    }
  }
  return best;
}

const siteCache = new Map<string, LabSite | null>();

/** Labs and their terminal take ground the rest of the base leaves over, so nothing moves for them. */
export function computeLabSite(graph: NodeGraph, placement: RoomPlacement): LabSite | null {
  const { spawnNode: spawn, controllerNode: ctrl, roomName } = graph;
  const { storage: bank, sacs } = placement;
  const cached = siteCache.get(roomName);
  if (cached !== undefined) return cached;
  if (!spawn || !ctrl || !bank) return null;

  const standingLabs = graph.labPositions ?? [];
  const sources = graph.sourceNodes.filter(s => s.room === roomName);
  const spawns = [spawn, ...placement.spawns];
  const { spawnLink, controllerLink, sourceLinks, tellerPost, controllerContainer, sourceContainers } = placement;
  const structures = [spawnLink, controllerLink, ...Object.values(sourceLinks), ...placement.extensions, ...spawns];
  const solid = new Set<number>(graph.obstaclePositions ?? []);
  for (const t of standingLabs) solid.delete(key(t));
  for (const t of [tellerPost, ...structures, ...sources, ctrl]) if (t) solid.add(key(t));
  solid.delete(key(bank));

  const taken = new Set(solid);
  for (const t of [controllerContainer, ...Object.values(sourceContainers)]) if (t) taken.add(key(t));
  for (const sac of sacs) for (const t of sac.path) taken.add(key(t));
  const keepOff = (t: Tile, r: number): void => {
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) taken.add(key({ x: t.x + dx, y: t.y + dy }));
  };
  for (const t of [bank, ...spawns]) keepOff(t, 1);
  for (const t of sources) keepOff(t, 2);
  keepOff(ctrl, 3);

  const terrain = Game.map.getRoomTerrain(roomName);
  const site = planLabSite(
    { terrain, bank, taken, solid, mustReach: [...sources, ctrl], standingLabs },
    graph.terminalPosition
  );
  siteCache.set(roomName, site);
  return site;
}
