/* eslint-disable @typescript-eslint/no-explicit-any */
import { computeBestRelaySpot, computeRoomPlacement, PlacedSpot, RelayCandidateLeg } from "../../src/ops/placement";
import { computeLabSite, LabSite } from "../../src/ops/labSite";
import { NodeGraph } from "../../src/ops/types";
import { assert } from "chai";
/* eslint-disable @typescript-eslint/no-var-requires */
const constants = require("@screeps/common/lib/constants");
const { realRooms, spawnSpot } = require("../../scripts/lab-layouts");

const cheb = (ax: number, ay: number, bx: number, by: number): number =>
  Math.max(Math.abs(ax - bx), Math.abs(ay - by));

const RELAY_CAP_FACTOR = 0.8;
const RELAY_MIN_SAVE = 6;
const RELAY_MIN_SEP = 6;
const RELAY_MIN_SCORE = 0.25;
const RELAY_HUB_RANGE = 20;

function refBestRelaySpotFor(
  graph: NodeGraph,
  legs: RelayCandidateLeg[],
  relays: { x: number; y: number }[],
  hubAnchor?: { x: number; y: number } | null
): PlacedSpot | null {
  if (legs.length === 0) return null;
  const terrain = Game.map.getRoomTerrain(graph.roomName);
  const blocked = graph.occupiedPositions;
  const spawn = graph.spawnNode;
  const ctrl = graph.controllerNode;
  const homeSources = graph.sourceNodes.filter(s => s.room === graph.roomName);
  const destIds = Array.from(new Set(legs.map(l => l.destId)));
  let best: PlacedSpot | null = null;

  for (let x = 2; x <= 47; x++) {
    for (let y = 2; y <= 47; y++) {
      if (hubAnchor && cheb(x, y, hubAnchor.x, hubAnchor.y) > RELAY_HUB_RANGE) continue;
      if (blocked.has(x * 50 + y)) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (spawn && cheb(x, y, spawn.x, spawn.y) <= 3) continue;
      if (ctrl && cheb(x, y, ctrl.x, ctrl.y) <= 3) continue;
      if (homeSources.some(s => cheb(x, y, s.x, s.y) <= 2)) continue;
      if (relays.some(r => cheb(x, y, r.x, r.y) <= RELAY_MIN_SEP)) continue;
      const swampPenalty = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 0.05 : 0;

      for (const destId of destIds) {
        let linkX = x;
        let linkY = y;
        const cand: { savedDist: number; flowEt: number; weight: number }[] = [];
        for (const l of legs) {
          if (l.destId !== destId) continue;
          linkX = l.destLinkX;
          linkY = l.destLinkY;
          const dDirect = cheb(l.entryX, l.entryY, l.destX, l.destY);
          const dRelay = cheb(l.entryX, l.entryY, x, y);
          if (dRelay + RELAY_MIN_SAVE > dDirect) continue;
          const savedDist = dDirect - dRelay;
          const euclidTie = Math.hypot(l.entryX - x, l.entryY - y) * 0.0001;
          cand.push({ savedDist, flowEt: l.flowEt, weight: l.flowEt * savedDist * 0.002667 - euclidTie });
        }
        if (cand.length === 0) continue;
        const linkRange = Math.max(1, cheb(x, y, linkX, linkY));
        const linkCapEt = RELAY_CAP_FACTOR * (800 / linkRange);
        if (cand.length > 1) cand.sort((a, b) => b.savedDist - a.savedDist || b.flowEt - a.flowEt);
        let totalFlow = 0;
        let grossSavedEt = 0;
        for (const c of cand) {
          if (totalFlow + c.flowEt > linkCapEt + 1e-9) continue;
          totalFlow += c.flowEt;
          grossSavedEt += c.weight;
        }
        if (totalFlow <= 0) continue;
        const netScore = grossSavedEt - totalFlow * 0.03 - swampPenalty - linkRange * 0.0005;
        if (!best || netScore > best.score) {
          best = { structureType: STRUCTURE_LINK, x, y, score: netScore, forNodeId: destId };
        }
      }
    }
  }
  return best && best.score > 0 ? best : null;
}

function refComputeBestRelaySpot(
  graph: NodeGraph,
  legs: RelayCandidateLeg[],
  hubAnchor?: { x: number; y: number } | null
): PlacedSpot | null {
  if (legs.length === 0) return null;
  const relays = graph.relayNodes ?? [];
  if (relays.length > 0) {
    const uncovered = legs.filter(
      l =>
        !relays.some(
          r => cheb(l.entryX, l.entryY, r.x, r.y) + RELAY_MIN_SAVE <= cheb(l.entryX, l.entryY, l.destX, l.destY)
        )
    );
    if (uncovered.length > 0) {
      if (hubAnchor) {
        const hubSpot = refBestRelaySpotFor(graph, uncovered, relays, hubAnchor);
        if (hubSpot && hubSpot.score > RELAY_MIN_SCORE) return hubSpot;
      }
      const spot = refBestRelaySpotFor(graph, uncovered, relays);
      if (spot && spot.score > RELAY_MIN_SCORE) return spot;
    }
  }
  if (hubAnchor) {
    const hubSpot = refBestRelaySpotFor(graph, legs, relays, hubAnchor);
    if (hubSpot && hubSpot.score > RELAY_MIN_SCORE) return hubSpot;
  }
  return refBestRelaySpotFor(graph, legs, relays);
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
const SWAMP_POST = 4;
const INF = 0x3fffffff;

function refComputeLabSite(graph: NodeGraph, placement: any): LabSite | null {
  const { spawnNode: spawn, controllerNode: ctrl, roomName } = graph;
  const { storage: bank, sacs } = placement;
  if (!spawn || !ctrl || !bank) return null;
  const standingLabs: { x: number; y: number }[] = graph.labPositions ?? [];
  const sources = graph.sourceNodes.filter(s => s.room === roomName);
  const spawns = [spawn, ...placement.spawns];
  const { spawnLink, controllerLink, sourceLinks, tellerPost, controllerContainer, sourceContainers } = placement;
  const towers = placement.towers.slice(0, CONTROLLER_STRUCTURES.tower[8]);
  const structures = [
    spawnLink,
    controllerLink,
    ...Object.values(sourceLinks),
    ...placement.extensions,
    ...spawns,
    ...towers
  ];
  const kOf = (x: number, y: number): number => x * 50 + y;
  const solid = new Set<number>(graph.obstaclePositions ?? []);
  for (const t of standingLabs) solid.delete(kOf(t.x, t.y));
  for (const t of [tellerPost, ...structures, ...sources, ctrl]) if (t) solid.add(kOf((t as any).x, (t as any).y));
  solid.delete(kOf(bank.x, bank.y));

  const taken = new Set(solid);
  for (const t of [controllerContainer, ...Object.values(sourceContainers)])
    if (t) taken.add(kOf((t as any).x, (t as any).y));
  for (const sac of sacs) for (const t of sac.path) taken.add(kOf(t.x, t.y));
  const keepOff = (t: { x: number; y: number }, r: number): void => {
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) taken.add(kOf(t.x + dx, t.y + dy));
  };
  for (const t of [bank, ...spawns]) keepOff(t, 1);
  for (const t of sources) keepOff(t, 2);
  keepOff(ctrl, 3);

  const terrain = Game.map.getRoomTerrain(roomName);
  const tg = new Uint8Array(2500);
  for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) tg[kOf(x, y)] = terrain.get(x, y);
  const sg = new Uint8Array(2500);
  for (const k of solid) sg[k] = 1;
  const stg = new Uint8Array(2500);
  for (const t of standingLabs) stg[kOf(t.x, t.y)] = 1;
  const mustReach = [...sources, ctrl].map(t => kOf(t.x, t.y));
  const bankKey = kOf(bank.x, bank.y);
  const xOf = (k: number): number => Math.floor(k / 50);
  const yOf = (k: number): number => k % 50;
  const rKey = (a: number, b: number): number => cheb(xOf(a), yOf(a), xOf(b), yOf(b));

  const walk = (extra: Set<number> | null): { dist: Int32Array; parent: Int16Array } => {
    const dist = new Int32Array(2500).fill(INF);
    const parent = new Int16Array(2500).fill(-1);
    dist[bankKey] = 0;
    const q = [bankKey];
    for (let h = 0; h < q.length; h++) {
      const at = q[h];
      const ax = xOf(at);
      const ay = yOf(at);
      for (let x = Math.max(1, ax - 1); x <= Math.min(48, ax + 1); x++) {
        for (let y = Math.max(1, ay - 1); y <= Math.min(48, ay + 1); y++) {
          const k = kOf(x, y);
          if (dist[k] < INF || tg[k] === WALL || sg[k] || (extra && extra.has(k))) continue;
          dist[k] = dist[at] + 1;
          parent[k] = at;
          q.push(k);
        }
      }
    }
    return { dist, parent };
  };

  const nearest = (dist: Int32Array, target: number): number => {
    let best = dist[target];
    const tx = xOf(target);
    const ty = yOf(target);
    for (let x = Math.max(0, tx - 1); x <= Math.min(49, tx + 1); x++) {
      for (let y = Math.max(0, ty - 1); y <= Math.min(49, ty + 1); y++) {
        best = Math.min(best, dist[kOf(x, y)] + 1);
      }
    }
    return best;
  };

  const beside = (dist: Int32Array, target: number): number => {
    let best = target;
    let bestD = dist[target];
    const tx = xOf(target);
    const ty = yOf(target);
    for (let x = Math.max(0, tx - 1); x <= Math.min(49, tx + 1); x++) {
      for (let y = Math.max(0, ty - 1); y <= Math.min(49, ty + 1); y++) {
        const k = kOf(x, y);
        if (dist[k] < bestD) {
          bestD = dist[k];
          best = k;
        }
      }
    }
    return best;
  };

  const side = (dist: Int32Array, fixed: number, isRow: boolean): number => {
    let best = INF;
    for (let i = 1; i <= 48; i++) best = Math.min(best, dist[isRow ? kOf(i, fixed) : kOf(fixed, i)]);
    return best;
  };

  const before = walk(null);
  for (const target of mustReach) {
    for (let k = beside(before.dist, target); before.parent[k] >= 0; k = before.parent[k]) taken.add(k);
  }
  const usable = new Uint8Array(2500);
  for (let x = 2; x <= 47; x++) for (let y = 2; y <= 47; y++) if (tg[kOf(x, y)] !== WALL && !taken.has(kOf(x, y))) usable[kOf(x, y)] = 1;

  const beforeRoutes = [
    ...mustReach.map(t => nearest(before.dist, t)),
    side(before.dist, 1, true),
    side(before.dist, 48, true),
    side(before.dist, 1, false),
    side(before.dist, 48, false)
  ];

  const maxAwayForRange = (r: number): number =>
    (5 * Math.min(r + 3, NEAR_BANK) + 4 * Math.min(r + 2, NEAR_BANK) + Math.min(r + 1, NEAR_BANK)) / MAX_LABS;

  const keptBoundAt = (termKey: number): number =>
    Math.min(
      MAX_LABS,
      standingLabs.filter(t => usable[kOf(t.x, t.y)] && rKey(kOf(t.x, t.y), termKey) <= 3).length
    );

  const terminals: { k: number; walk: number; ub: number }[] = [];
  if (graph.terminalPosition) {
    const k = kOf(graph.terminalPosition.x, graph.terminalPosition.y);
    terminals.push({
      k,
      walk: 0,
      ub: MAX_LABS * LAB_WORTH + maxAwayForRange(rKey(k, bankKey)) + keptBoundAt(k) * STANDING_WORTH
    });
  } else {
    for (let x = 2; x <= 47; x++) {
      for (let y = 2; y <= 47; y++) {
        const k = kOf(x, y);
        if (!usable[k]) continue;
        const w = nearest(before.dist, k);
        if (w > SEARCH_WALK) continue;
        const r = cheb(x, y, bank.x, bank.y);
        terminals.push({ k, walk: w, ub: MAX_LABS * LAB_WORTH + maxAwayForRange(r) + keptBoundAt(k) * STANDING_WORTH - WALK_WORTH * w });
      }
    }
  }
  terminals.sort((a, b) => b.ub - a.ub || a.walk - b.walk || a.k - b.k);

  const dk = [-51, -50, -49, -1, 1, 49, 50, 51];
  const arrange = (spots: number[], firstKey: number, secondKey: number): number[] | null => {
    if (spots.length < MIN_LABS) return null;
    const both = spots.map(k => (rKey(k, firstKey) <= 1 && rKey(k, secondKey) <= 1 ? 1 : 0));
    const rank = spots.map(k => (stg[k] ? -10 : 0) + rKey(k, firstKey));
    let bestWorth = 0;
    let bestI = -1;
    let bestJ = -1;
    let bestCount = 0;
    for (let i = 0; i < spots.length; i++) {
      for (let j = i + 1; j < spots.length; j++) {
        if (rKey(spots[i], spots[j]) > REACH) continue;
        let count = 2;
        for (let m = 0; m < spots.length; m++) {
          if (m !== i && m !== j && rKey(spots[i], spots[m]) <= REACH && rKey(spots[j], spots[m]) <= REACH) count++;
        }
        count = Math.min(count, MAX_LABS);
        const worth = count * 10 + both[i] + both[j];
        if (worth > bestWorth) {
          bestWorth = worth;
          bestI = i;
          bestJ = j;
          bestCount = count;
        }
      }
    }
    if (bestI < 0 || bestCount < MIN_LABS) return null;
    const rest: number[] = [];
    for (let m = 0; m < spots.length; m++) {
      if (m !== bestI && m !== bestJ && rKey(spots[bestI], spots[m]) <= REACH && rKey(spots[bestJ], spots[m]) <= REACH) rest.push(m);
    }
    rest.sort((a, b) => rank[a] - rank[b]);
    return [spots[bestI], spots[bestJ], ...rest.slice(0, bestCount - 2).map(m => spots[m])];
  };

  let best: LabSite | null = null;
  let bestScore = -Infinity;
  for (const { k: termKey, walk: w, ub } of terminals) {
    if (ub + 1e-9 <= bestScore) break;
    const beat = bestScore + WALK_WORTH * w;
    const cands: { termKey: number; firstKey: number; secondKey: number; labKeys: number[]; score: number }[] = [];
    for (let fi = 0; fi < 8; fi++) {
      const firstKey = termKey + dk[fi];
      if (!usable[firstKey]) continue;
      for (let si = 0; si < 8; si++) {
        const secondKey = firstKey + dk[si];
        if (secondKey === termKey || !usable[secondKey]) continue;
        const seen = new Set([termKey, firstKey, secondKey]);
        const spots: number[] = [];
        const spotDoors: number[] = [];
        let nonSpotDoors = 0;
        let keptAvail = 0;
        for (const anchor of [firstKey, secondKey]) {
          for (const d of dk) {
            const nk = anchor + d;
            if (seen.has(nk)) continue;
            seen.add(nk);
            if (usable[nk]) {
              spots.push(nk);
              if (stg[nk]) keptAvail++;
              else if (before.dist[nk] < INF) spotDoors.push(nk);
            } else if (!stg[nk] && before.dist[nk] < INF) {
              nonSpotDoors++;
            }
          }
        }
        if (spots.length < MIN_LABS) continue;
        const swamps = (tg[firstKey] === SWAMP ? 1 : 0) + (tg[secondKey] === SWAMP ? 1 : 0);
        const maxLabs = Math.min(spots.length, MAX_LABS);
        if (maxLabs * LAB_WORTH + NEAR_BANK + keptAvail * STANDING_WORTH <= beat) continue;
        const tryDoor = (skip: number): void => {
          const active = skip < 0 ? spots : spots.filter(s => s !== skip);
          const labKeys = arrange(active, firstKey, secondKey);
          if (!labKeys) return;
          let kept = 0;
          let awaySum = 0;
          for (const lk of labKeys) {
            if (stg[lk]) kept++;
            awaySum += Math.min(rKey(lk, bankKey), NEAR_BANK);
          }
          const score = kept * STANDING_WORTH + labKeys.length * LAB_WORTH + awaySum / labKeys.length - swamps * SWAMP_POST;
          if (score > beat) cands.push({ termKey, firstKey, secondKey, labKeys, score });
        };
        if (nonSpotDoors > 0) tryDoor(-1);
        const remaining = 3 - nonSpotDoors;
        if (remaining > 0 && spotDoors.length > 0) {
          spotDoors.sort((a, b) => before.dist[a] - before.dist[b]);
          for (const sd of spotDoors.slice(0, remaining)) tryDoor(sd);
        }
      }
    }
    cands.sort((a, b) => b.score - a.score);
    for (const cand of cands) {
      if (cand.score - WALK_WORTH * w <= bestScore) break;
      const after = walk(new Set([cand.termKey, ...cand.labKeys]));
      const door = after.dist[cand.firstKey] <= after.dist[cand.secondKey] ? cand.firstKey : cand.secondKey;
      if (after.dist[door] >= INF) continue;
      const routesOk =
        mustReach.every((t, i) => beforeRoutes[i] >= INF || nearest(after.dist, t) <= beforeRoutes[i] + DETOUR_LIMIT) &&
        (beforeRoutes[mustReach.length] >= INF || side(after.dist, 1, true) <= beforeRoutes[mustReach.length] + DETOUR_LIMIT) &&
        (beforeRoutes[mustReach.length + 1] >= INF || side(after.dist, 48, true) <= beforeRoutes[mustReach.length + 1] + DETOUR_LIMIT) &&
        (beforeRoutes[mustReach.length + 2] >= INF || side(after.dist, 1, false) <= beforeRoutes[mustReach.length + 2] + DETOUR_LIMIT) &&
        (beforeRoutes[mustReach.length + 3] >= INF || side(after.dist, 48, false) <= beforeRoutes[mustReach.length + 3] + DETOUR_LIMIT);
      if (!routesOk) continue;
      const access: { x: number; y: number }[] = [];
      for (let pk = door; after.parent[pk] >= 0; pk = after.parent[pk]) {
        if (pk !== cand.firstKey && pk !== cand.secondKey) access.push({ x: xOf(pk), y: yOf(pk) });
      }
      best = {
        terminal: { x: xOf(cand.termKey), y: yOf(cand.termKey) },
        posts: [
          { x: xOf(cand.firstKey), y: yOf(cand.firstKey) },
          { x: xOf(cand.secondKey), y: yOf(cand.secondKey) }
        ],
        labs: cand.labKeys.map(lk => ({ x: xOf(lk), y: yOf(lk) })),
        access
      };
      bestScore = cand.score - WALK_WORTH * w;
      break;
    }
  }
  return best;
}

describe("OPT-PLACEMENT-LAB-CPU parity", function () {
  this.timeout(60000);
  let prevGame: any;

  beforeEach(() => {
    Object.assign(global as any, constants, { TERRAIN_MASK_WALL: 1, TERRAIN_MASK_SWAMP: 2 });
    prevGame = (global as any).Game;
  });

  afterEach(() => {
    if (prevGame === undefined) delete (global as any).Game;
    else (global as any).Game = prevGame;
  });

  it("computeBestRelaySpot matches brute-force oracle across all real rooms, relays, and hubAnchors", () => {
    const rooms: any[] = realRooms();
    assert.isAtLeast(rooms.length, 30);
    for (let i = 0; i < rooms.length; i++) {
      const room = rooms[i];
      const at = (x: number, y: number): string => (x < 0 || y < 0 || x > 49 || y > 49 ? "#" : room.terrain[y][x]);
      (global as any).Game = {
        cpu: { getUsed: () => 0 },
        map: { getRoomTerrain: () => ({ get: (x: number, y: number) => ({ "#": 1, "~": 2 }[at(x, y)] || 0) }) }
      };
      const sources = room.objects.filter((o: any) => o.type === "source");
      const ctrl = room.objects.find((o: any) => o.type === "controller");
      const spawn = spawnSpot(room.terrain, [...sources, ctrl]);
      const graph = {
        roomName: `${room.shard}-${room.room}-r-${i}`,
        spawnNode: { id: "spawn", room: `${room.shard}-${room.room}-r-${i}`, ...spawn, stores: [] },
        controllerNode: { id: "ctrl", room: `${room.shard}-${room.room}-r-${i}`, x: ctrl.x, y: ctrl.y },
        sourceNodes: sources.map((s: any, si: number) => ({
          id: `s${si}`,
          room: `${room.shard}-${room.room}-r-${i}`,
          x: s.x,
          y: s.y
        })),
        relayNodes: i % 2 === 0 ? [] : [{ x: 10, y: 10 }, { x: 40, y: 40 }],
        occupiedPositions: new Set(sources.map((s: any) => s.x * 50 + s.y))
      } as unknown as NodeGraph;
      const legs: RelayCandidateLeg[] = [
        { entryX: 2, entryY: 25, destId: "spawn", destX: spawn.x, destY: spawn.y, destLinkX: spawn.x + 1, destLinkY: spawn.y, flowEt: 10 },
        { entryX: 47, entryY: 25, destId: "spawn", destX: spawn.x, destY: spawn.y, destLinkX: spawn.x + 1, destLinkY: spawn.y, flowEt: 10 },
        { entryX: 25, entryY: 47, destId: "ctrl", destX: ctrl.x, destY: ctrl.y, destLinkX: ctrl.x, destLinkY: ctrl.y, flowEt: 15 },
        { entryX: 25, entryY: 2, destId: "ctrl", destX: ctrl.x, destY: ctrl.y, destLinkX: ctrl.x, destLinkY: ctrl.y, flowEt: 12 },
        { entryX: 5, entryY: 5, destId: "spawn", destX: spawn.x, destY: spawn.y, destLinkX: spawn.x, destLinkY: spawn.y, flowEt: 6 }
      ];
      for (const hub of [null, undefined, spawn, { x: 2, y: 2 }]) {
        const expected = refComputeBestRelaySpot(graph, legs, hub);
        const actual = computeBestRelaySpot(graph, legs, hub);
        assert.deepEqual(actual, expected, `${room.room} hub=${JSON.stringify(hub)}`);
      }
    }
  });

  it("computeBestRelaySpot matches oracle on edge cases (ties, duplicate destIds, zero/negative flow, >64 legs, floats, swamps)", () => {
    const terrainFn = (x: number, y: number): number => {
      if (x === 0 || x === 49 || y === 0 || y === 49) return 1;
      if ((x + y) % 5 === 0) return 2;
      if (x === 20 && y >= 10 && y <= 30) return 1;
      return 0;
    };
    (global as any).Game = {
      cpu: { getUsed: () => 0 },
      map: { getRoomTerrain: () => ({ get: terrainFn }) }
    };
    const baseGraph = (relays: any[] = []): NodeGraph =>
      ({
        roomName: "W1N1",
        spawnNode: { id: "spawn", room: "W1N1", x: 25, y: 25 },
        controllerNode: { id: "ctrl", room: "W1N1", x: 35, y: 25 },
        sourceNodes: [{ id: "s0", room: "W1N1", x: 15, y: 15 }],
        relayNodes: relays,
        occupiedPositions: new Set([12 * 50 + 25, 13 * 50 + 25])
      }) as unknown as NodeGraph;

    const cases: { name: string; graph: NodeGraph; legs: RelayCandidateLeg[]; hub?: { x: number; y: number } | null }[] = [
      { name: "empty", graph: baseGraph(), legs: [] },
      {
        name: "borderline dDirect 5..13",
        graph: baseGraph(),
        legs: [5, 6, 11, 12, 13].map((d, i) => ({
          entryX: 25 - d,
          entryY: 25 + i,
          destId: `d${i}`,
          destX: 25,
          destY: 25 + i,
          destLinkX: 25,
          destLinkY: 25 + i,
          flowEt: 10
        }))
      },
      {
        name: "last leg overrides destLink even if too short",
        graph: baseGraph(),
        legs: [
          { entryX: 2, entryY: 25, destId: "spawn", destX: 25, destY: 25, destLinkX: 26, destLinkY: 25, flowEt: 12 },
          { entryX: 24, entryY: 25, destId: "spawn", destX: 25, destY: 25, destLinkX: 45, destLinkY: 45, flowEt: 5 }
        ]
      },
      {
        name: "zero and negative flow legs",
        graph: baseGraph(),
        legs: [
          { entryX: 2, entryY: 25, destId: "spawn", destX: 25, destY: 25, destLinkX: 25, destLinkY: 25, flowEt: 10 },
          { entryX: 3, entryY: 25, destId: "spawn", destX: 25, destY: 25, destLinkX: 25, destLinkY: 25, flowEt: 0 },
          { entryX: 4, entryY: 25, destId: "spawn", destX: 25, destY: 25, destLinkX: 25, destLinkY: 25, flowEt: -2 }
        ]
      },
      {
        name: "capacity saturation and exact tie-breaking",
        graph: baseGraph(),
        legs: [
          { entryX: 2, entryY: 20, destId: "a", destX: 25, destY: 20, destLinkX: 25, destLinkY: 20, flowEt: 12 },
          { entryX: 2, entryY: 20, destId: "b", destX: 25, destY: 20, destLinkX: 25, destLinkY: 20, flowEt: 12 },
          { entryX: 2, entryY: 22, destId: "a", destX: 25, destY: 22, destLinkX: 25, destLinkY: 20, flowEt: 12 },
          { entryX: 2, entryY: 24, destId: "a", destX: 25, destY: 24, destLinkX: 25, destLinkY: 20, flowEt: 12 },
          { entryX: 2, entryY: 26, destId: "a", destX: 25, destY: 26, destLinkX: 25, destLinkY: 20, flowEt: 8 }
        ]
      },
      {
        name: "non-integer coordinates",
        graph: baseGraph(),
        legs: [
          { entryX: 2.5, entryY: 24.5, destId: "spawn", destX: 25.5, destY: 24.5, destLinkX: 26, destLinkY: 25, flowEt: 14 },
          { entryX: 3.2, entryY: 25.8, destId: "spawn", destX: 25.5, destY: 25.5, destLinkX: 26, destLinkY: 25, flowEt: 9 }
        ],
        hub: { x: 25.2, y: 25.4 }
      },
      {
        name: "over 64 legs forces dynamic buffer growth",
        graph: baseGraph(),
        legs: Array.from({ length: 80 }, (_, idx) => ({
          entryX: 2 + (idx % 4),
          entryY: 5 + (idx % 40),
          destId: "spawn",
          destX: 25,
          destY: 25,
          destLinkX: 25,
          destLinkY: 25,
          flowEt: 1 + (idx % 5)
        }))
      },
      {
        name: "existing relay triggers uncovered fallback and hub fallback",
        graph: baseGraph([{ x: 9, y: 25 }]),
        legs: [
          { entryX: 2, entryY: 25, destId: "spawn", destX: 25, destY: 25, destLinkX: 25, destLinkY: 25, flowEt: 20 },
          { entryX: 47, entryY: 25, destId: "ctrl", destX: 35, destY: 25, destLinkX: 35, destLinkY: 25, flowEt: 18 }
        ],
        hub: { x: 20, y: 25 }
      }
    ];

    for (const c of cases) {
      assert.deepEqual(computeBestRelaySpot(c.graph, c.legs, c.hub), refComputeBestRelaySpot(c.graph, c.legs, c.hub), c.name);
    }
  });

  it("computeLabSite matches reference brute-force oracle on real rooms, cramped pockets, and standing labs", () => {
    const rooms: any[] = realRooms();
    const roomCalled = (name: string): any => rooms.find(r => r.room === name);
    const specs: { room: any; spawn?: { x: number; y: number }; label: string; standing?: boolean }[] = [
      ...rooms.slice(0, 12).map(room => ({ room, label: room.room })),
      { room: roomCalled("W17N2"), spawn: { x: 7, y: 43 }, label: "W17N2-cramped-7-43" },
      { room: roomCalled("W1N6"), spawn: { x: 24, y: 11 }, label: "W1N6-cramped-24-11" },
      { room: roomCalled("W29N7"), spawn: { x: 13, y: 23 }, label: "W29N7-cramped-13-23" },
      { room: roomCalled("W21N9"), spawn: { x: 11, y: 34 }, label: "W21N9-cramped-11-34" },
      { room: roomCalled("W17N2"), spawn: { x: 16, y: 26 }, label: "W17N2-cramped-16-26" },
      { room: roomCalled("W2N6"), label: "W2N6-standing", standing: true },
      { room: roomCalled("W3N5"), label: "W3N5-standing", standing: true }
    ];

    for (let i = 0; i < specs.length; i++) {
      const { room, spawn: fixedSpawn, label, standing } = specs[i];
      const at = (x: number, y: number): string => (x < 0 || y < 0 || x > 49 || y > 49 ? "#" : room.terrain[y][x]);
      (global as any).Game = {
        cpu: { getUsed: () => 0 },
        map: { getRoomTerrain: () => ({ get: (x: number, y: number) => ({ "#": 1, "~": 2 }[at(x, y)] || 0) }) }
      };
      const sources = room.objects.filter((o: any) => o.type === "source");
      const ctrl = room.objects.find((o: any) => o.type === "controller");
      const spawn = fixedSpawn ?? spawnSpot(room.terrain, [...sources, ctrl]);
      const rn = `parity-lab-${i}-${label}`;
      const baseGraph = {
        roomName: rn,
        spawnNode: { id: "spawn", room: rn, ...spawn, stores: [] },
        controllerNode: { id: "ctrl", room: rn, x: ctrl.x, y: ctrl.y },
        sourceNodes: sources.map((s: any, si: number) => ({ id: `s${si}`, room: rn, x: s.x, y: s.y })),
        occupiedPositions: new Set(sources.map((s: any) => s.x * 50 + s.y)),
        obstaclePositions: new Set<number>(),
        containerPositions: new Set<number>()
      } as unknown as NodeGraph;
      const pl = computeRoomPlacement(baseGraph);
      const expected = refComputeLabSite(baseGraph, pl);
      const actual = computeLabSite(baseGraph, pl);
      assert.deepEqual(actual, expected, label);

      if (standing && actual) {
        const obstacles = new Set([
          ...pl.extensions.slice(0, 40).map(t => t.x * 50 + t.y),
          ...actual.labs.slice(0, 5).map(t => t.x * 50 + t.y),
          actual.terminal.x * 50 + actual.terminal.y,
          pl.storage!.x * 50 + pl.storage!.y,
          ...(pl.spawnLink ? [pl.spawnLink.x * 50 + pl.spawnLink.y] : [])
        ]);
        const rn2 = `${rn}-standing`;
        const standingGraph = {
          roomName: rn2,
          spawnNode: { id: "spawn", room: rn2, ...spawn, stores: [], link: pl.spawnLink ? { pos: pl.spawnLink } : undefined },
          controllerNode: { id: "ctrl", room: rn2, x: ctrl.x, y: ctrl.y },
          sourceNodes: sources.map((s: any, si: number) => ({ id: `s${si}`, room: rn2, x: s.x, y: s.y })),
          occupiedPositions: new Set([...sources.map((s: any) => s.x * 50 + s.y), ...obstacles]),
          obstaclePositions: obstacles,
          containerPositions: new Set<number>(),
          labPositions: actual.labs.slice(0, 5),
          terminalPosition: actual.terminal
        } as unknown as NodeGraph;
        const pl2 = computeRoomPlacement(standingGraph);
        assert.deepEqual(computeLabSite(standingGraph, pl2), refComputeLabSite(standingGraph, pl2), `${label}-recompute`);
      }
    }
  });
});
