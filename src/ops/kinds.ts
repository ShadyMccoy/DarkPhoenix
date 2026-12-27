import { Crew, Hire, Inputs, Op, OpKind, OpOf, OpType, OpTypes, RunContext, Score, Yields } from "./contract";
import { Good, Report, amount, flow } from "./flow";
import {
  noteIncomingLinkShot,
  opsBodyCost,
  opsPartCount,
  runBuilding,
  runFilling,
  runHauling,
  runHubKeeper,
  runLink,
  runMineralHauling,
  runMineralMining,
  runRepair,
  runReserve,
  runSourceMining,
  runTeller,
  runUpgrading,
  runWork,
  scoreBuild,
  scoreHaul,
  scoreHaulMineral,
  scoreLink,
  scoreMine,
  scoreMineMineral,
  scoreRepair,
  scoreReserve,
  scoreRoadHaul,
  scoreSpawn,
  scoreUpgrade,
  scoreWork
} from "./ops";
import { layRoad, spawnName } from "./sites";
import type { NodeGraph, OpScore, OpsBodyShape } from "./types";
import { loadedTripTicks } from "../primitives";

const NO_BODY: OpsBodyShape = { work: 0, carry: 0, move: 0 };

/** Lift a one-body projection to the crew delivered, capped by the supply. */
function crewed<G extends Exclude<Good, "crew">>(
  good: G,
  at: string,
  hands: Crew,
  each: (ttl: number) => OpScore,
  cap = Infinity
): Score<G> {
  const one = each(hands.arrivalTtl);
  return {
    gives: [flow(good, at, Math.min(cap, hands.rate * one.outputEt))] as unknown as Score<G>["gives"],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: one.consumes.cpuPerTick
  };
}

const haulPath = (i: { supply: { at: string }; toNodeId: string }): string => `${i.supply.at}->${i.toNodeId}`;

const STEP_DIRS: [DirectionConstant, number, number][] = [
  [1, 0, -1],
  [2, 1, -1],
  [3, 1, 0],
  [4, 1, 1],
  [5, 0, 1],
  [6, -1, 1],
  [7, -1, 0],
  [8, -1, -1]
];

const isObstacleType = (type: string): boolean => (OBSTACLE_OBJECT_TYPES as string[]).includes(type);

function clearSiteTile(room: Room, site: { x: number; y: number }): void {
  const blockers = room
    .lookForAt(LOOK_CREEPS, site.x, site.y)
    .filter(c => c.my && !c.spawning && c.fatigue === 0 && c.getActiveBodyparts(MOVE) > 0);
  if (blockers.length === 0) return;
  const terrain = room.getTerrain();
  const ctrl = room.controller;
  const supplies = blockers.some(c => c.memory.job?.startsWith("upgrade:"))
    ? room.find(FIND_STRUCTURES, {
        filter: s =>
          s.structureType === STRUCTURE_CONTAINER ||
          s.structureType === STRUCTURE_STORAGE ||
          s.structureType === STRUCTURE_LINK
      })
    : [];
  for (const creep of blockers) {
    const upgrading = creep.memory.job?.startsWith("upgrade:") ?? false;
    let bestDir: DirectionConstant | undefined;
    let bestScore = -Infinity;
    for (const [dir, dx, dy] of STEP_DIRS) {
      const nx = site.x + dx;
      const ny = site.y + dy;
      if (nx <= 0 || nx >= 49 || ny <= 0 || ny >= 49) continue;
      const t = terrain.get(nx, ny);
      if (t === TERRAIN_MASK_WALL) continue;
      const structs = room.lookForAt(LOOK_STRUCTURES, nx, ny);
      if (structs.some(s => isObstacleType(s.structureType))) continue;
      if (room.lookForAt(LOOK_CONSTRUCTION_SITES, nx, ny).some(cs => isObstacleType(cs.structureType))) continue;
      const occupants = room.lookForAt(LOOK_CREEPS, nx, ny);
      if (
        occupants.some(
          o =>
            !o.my ||
            o.spawning ||
            o.getActiveBodyparts(MOVE) === 0 ||
            (o.memory.job?.startsWith("mine:") ?? false) ||
            (o.memory.job?.startsWith("mineMineral:") ?? false)
        )
      ) {
        continue;
      }
      const hasRoad = structs.some(s => s.structureType === STRUCTURE_ROAD);
      const hasContainer = structs.some(s => s.structureType === STRUCTURE_CONTAINER);
      let score = occupants.length === 0 ? 1000 : 0;
      if (hasRoad) score += 20;
      else if (t !== TERRAIN_MASK_SWAMP) score += 10;
      if (!hasContainer) score += 5;
      if (upgrading && ctrl) {
        if (Math.max(Math.abs(nx - ctrl.pos.x), Math.abs(ny - ctrl.pos.y)) <= 3) score += 100;
        if (supplies.some(s => Math.max(Math.abs(s.pos.x - nx), Math.abs(s.pos.y - ny)) <= 1)) score += 50;
      }
      if (score > bestScore) {
        bestScore = score;
        bestDir = dir;
      }
    }
    if (bestDir !== undefined) creep.move(bestDir);
  }
}

const stickyRepairTarget = new Map<string, string>();

export const OP_TYPES: OpTypes = {
  spawn: {
    actor: "structure",
    id: i => `spawn:${i.forId}`,
    score: i => {
      const born = scoreSpawn(i.body, i.walk);
      const ttl = born.arrivalTtl ?? 0;
      const perTick = ttl > 0 ? i.count / ttl : 0;
      const hands = {
        ...flow("crew", i.at, i.count),
        body: i.body,
        walk: i.walk,
        arrivalTtl: ttl,
        deliveryTicks: born.deliveryTicks ?? 0,
        spawnNodeId: i.spawnNodeId
      } as unknown as Crew;
      return {
        gives: [hands],
        energyEt: opsBodyCost(i.body) * perTick,
        spawnPartsEt: opsPartCount(i.body) * perTick,
        cpuPerBody: 0
      };
    },
    run: ({ onStation }, i) => ({ gave: [amount("crew", i.at, onStation.get(i.forId)?.length ?? 0)], cpu: 0 })
  },
  mine: {
    actor: "creep",
    station: i => i.sourceNodeId,
    id: i => `mine:${i.sourceNodeId}`,
    score: i =>
      crewed(
        "energy",
        i.handTo ?? i.sourceNodeId,
        i.crew,
        ttl => scoreMine(i.crew.body, ttl, i.sourceRate),
        i.sourceRate
      ),
    run: ({ graph }, i, creep) => {
      const source = graph.nodes[i.sourceNodeId];
      const crew = graph.rooms[graph.roomName].creeps.filter(c => !c.spawning);
      return source ? runSourceMining(source, creep, crew, graph.spawnNode?.refills, i.handTo) : null;
    }
  },
  haul: {
    actor: "creep",
    station: i => i.supply.at,
    id: i => `haul:${haulPath(i)}`,
    score: i =>
      crewed("energy", i.toNodeId, i.crew, ttl => scoreHaul(i.crew.body, i.dist, ttl, i.supply.rate), i.supply.rate),
    run: ({ graph }, i, creep) => haulRun(graph, i, creep, false, 0)
  },
  roadHaul: {
    actor: "creep",
    station: i => i.supply.at,
    id: i => `roadHaul:${haulPath(i)}`,
    score: i =>
      crewed(
        "energy",
        i.toNodeId,
        i.crew,
        ttl => scoreRoadHaul(i.crew.body, i.dist, ttl, i.supply.rate, true, i.tiles, i.swampTiles ?? 0, i.crew.rate),
        i.supply.rate
      ),
    run: ({ graph }, i, creep) => haulRun(graph, i, creep, true, i.tiles)
  },
  link: {
    actor: "structure",
    id: i => `link:${haulPath(i)}`,
    score: i => {
      const wire = scoreLink(i.supply.rate, i.range);
      return {
        gives: [flow("energy", i.toNodeId, wire.outputEt)],
        energyEt: 0,
        spawnPartsEt: 0,
        cpuPerBody: wire.consumes.cpuPerTick
      };
    },
    prepare: ({ graph }, i) => {
      const from = graph.nodes[i.supply.at];
      const to = graph.nodes[i.toNodeId];
      if (!from || !to) return;
      if (from.kind === "spawn") to.linkFed = true;
      else if (from.kind === "relay") to.linkWired = true;
      if (from.kind === "spawn" || from.kind === "relay") {
        to.linkInflowEt = (to.linkInflowEt ?? 0) + scoreLink(i.supply.rate, i.range).outputEt;
      }
      noteIncomingLinkShot(from, to);
    },
    run: ({ graph }, i) => {
      const from = graph.nodes[i.supply.at];
      const to = graph.nodes[i.toNodeId];
      return from && to ? runLink(from, to) : null;
    }
  },
  upgrade: {
    actor: "creep",
    station: i => i.controllerNodeId,
    id: i => `upgrade:${i.controllerNodeId}`,
    score: i =>
      crewed(
        "control",
        i.controllerNodeId,
        i.crew,
        ttl => scoreUpgrade(i.crew.body, i.dist, ttl, i.eachCap),
        i.supply.rate
      ),
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.supply.at];
      const ctrl = graph.nodes[i.controllerNodeId];
      return from && ctrl ? runUpgrading(from, ctrl, creep) : null;
    }
  },
  work: {
    actor: "creep",
    station: i => i.sourceNodeId,
    id: i => `work:${i.sourceNodeId}`,
    score: i => {
      const mined = crewed("energy", i.sourceNodeId, i.crew, ttl => scoreWork(i.crew.body, i.dist, ttl));
      const bodies = i.crew.arrivalTtl > 0 ? (i.crew.rate * opsBodyCost(i.crew.body)) / i.crew.arrivalTtl : 0;
      const surplus = Math.max(0, mined.gives[0].rate - bodies);
      return { ...mined, gives: [mined.gives[0], flow("control", i.controllerNodeId, surplus)] };
    },
    run: ({ graph }, i, creep) => {
      const source = graph.nodes[i.sourceNodeId];
      const spawn = graph.nodes[i.spawnNodeId];
      const ctrl = graph.nodes[i.controllerNodeId];
      if (!source || !spawn || !ctrl) return null;
      return runWork(source, i.feedSpawn ? spawn : { ...spawn, refills: undefined }, ctrl, creep);
    }
  },
  build: {
    actor: "creep",
    station: i => i.site.id,
    id: i => `build:${i.site.id}`,
    score: i =>
      crewed("progress", i.site.id, i.crew, ttl => scoreBuild(i.crew.body, i.dist, ttl, i.supply.rate), i.supply.rate),
    prepare: ({ graph }, { site, supply }) => {
      const from = graph.nodes[supply.at];
      if (from?.kind === "source") {
        const crew = graph.rooms[graph.roomName].creeps.filter(
          c => c.memory.job === `build:${site.id}` && !c.spawning && c.room.name === from.room
        );
        from.owed = crew.reduce((sum, c) => sum + c.store.getCapacity(RESOURCE_ENERGY), 0);
      }
      const room = Game.rooms[site.room];
      if (!room) return;
      if (site.tiles) return layRoad(graph, site, site.tiles);
      const obstacle = isObstacleType(site.structureType);
      const standing = graph.openSites.some(
        s =>
          s.pos.roomName === site.room &&
          s.pos.x === site.x &&
          s.pos.y === site.y &&
          s.structureType === site.structureType
      );
      if (standing) {
        if (obstacle) clearSiteTile(room, site);
        return;
      }
      if (graph.openSites.some(s => s.structureType !== STRUCTURE_ROAD)) return;
      if (site.structureType === STRUCTURE_STORAGE) {
        const inTheWay = room
          .lookForAt(LOOK_STRUCTURES, site.x, site.y)
          .find(s => s.structureType === STRUCTURE_CONTAINER);
        // The site goes down the tick after its container is gone.
        if (inTheWay) {
          inTheWay.destroy();
          return;
        }
      }
      if (obstacle) clearSiteTile(room, site);
      if (site.structureType === STRUCTURE_SPAWN) {
        const taken = (n: string): boolean =>
          Boolean(Game.spawns[n]) ||
          Object.values(Game.constructionSites).some(s => (s as { name?: string }).name === n);
        let k = 2;
        while (taken(spawnName(room.name, k))) k++;
        room.createConstructionSite(site.x, site.y, STRUCTURE_SPAWN, spawnName(room.name, k));
      } else room.createConstructionSite(site.x, site.y, site.structureType);
    },
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.supply.at];
      const spots = i.site.tiles ?? [i.site];
      const open = graph.openSites.filter(
        s => s.pos.roomName === i.site.room && s.structureType === i.site.structureType
      );
      const next = spots.find(t => open.some(s => s.pos.x === t.x && s.pos.y === t.y));
      const standing = next && open.find(s => s.pos.x === next.x && s.pos.y === next.y);
      return from && standing ? runBuilding(from, standing, i.site.id, creep) : null;
    }
  },
  repair: {
    actor: "creep",
    station: i => i.supply.at,
    id: (_, room) => `repair:${room}`,
    score: i => crewed("upkeep", i.supply.at, i.crew, ttl => scoreRepair(i.crew.body, i.dist, ttl, i.supply.rate)),
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.supply.at];
      const damaged = graph.damagedRoads;
      if (!from || damaged.length === 0) return null;
      if (stickyRepairTarget.size > 16) {
        for (const name of stickyRepairTarget.keys()) {
          if (!Game.creeps[name]) stickyRepairTarget.delete(name);
        }
      }
      const tierOf = (s: StructureRoad | StructureContainer): number => {
        const ratio = s.hits / s.hitsMax;
        const highValue = s.structureType === STRUCTURE_CONTAINER || s.hitsMax > 5000;
        if (highValue) return ratio < 0.5 ? 0 : 1;
        return ratio < 0.5 ? 2 : 3;
      };
      let minTier = Infinity;
      for (const r of damaged) {
        const t = tierOf(r);
        if (t < minTier) minTier = t;
      }
      const stickyId = stickyRepairTarget.get(creep.name);
      const sticky = stickyId ? damaged.find(r => r.id === stickyId) : undefined;
      if (
        sticky &&
        (creep.pos.roomName === sticky.pos.roomName && creep.pos.getRangeTo(sticky.pos) <= 3
          ? true
          : tierOf(sticky) <= minTier &&
            (sticky.pos.roomName === creep.room.name ||
              !damaged.some(r => tierOf(r) <= minTier && r.pos.roomName === creep.room.name)))
      ) {
        return runRepair(from, sticky, creep);
      }
      const tierPool = damaged.filter(r => tierOf(r) <= minTier);
      const inRoom = tierPool.filter(r => r.pos.roomName === creep.room.name);
      const pool = inRoom.length > 0 ? inRoom : tierPool;
      let best = pool[0];
      let bestDist = Infinity;
      for (const r of pool) {
        const d =
          r.pos.roomName === creep.room.name
            ? creep.pos.getRangeTo(r.pos)
            : typeof Game !== "undefined" && Game.map?.getRoomLinearDistance
            ? Game.map.getRoomLinearDistance(creep.room.name, r.pos.roomName) * 50
            : 50;
        if (d < bestDist || (d === bestDist && r.hits / r.hitsMax < best.hits / best.hitsMax)) {
          best = r;
          bestDist = d;
        }
      }
      if (creep.memory.d || creep.store[RESOURCE_ENERGY] > 0) stickyRepairTarget.set(creep.name, best.id);
      return runRepair(from, best, creep);
    }
  },
  reserve: {
    actor: "creep",
    station: i => i.controllerNodeId,
    id: i => `reserve:${i.controllerNodeId}`,
    score: i => ({
      gives: [flow("claim", i.controllerNodeId, (i.crew.body.claim ?? 0) * i.crew.rate)],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: scoreReserve(i.crew.body, i.crew.walk, i.sources).consumes.cpuPerTick
    }),
    run: ({ graph }, i, creep) => {
      const ctrl = graph.nodes[i.controllerNodeId];
      return ctrl ? runReserve(ctrl, creep) : null;
    }
  },
  fill: {
    actor: "creep",
    station: i => i.supply.at,
    id: i => `fill:${i.supply.at}`,
    score: i =>
      crewed("energy", i.supply.at, i.crew, ttl => scoreHaul(i.crew.body, i.dist, ttl, i.supply.rate), i.supply.rate),
    run: ({ graph, sacs }, i, creep) => {
      const hub = graph.nodes[i.supply.at];
      if (!hub) return null;
      const crew = graph.rooms[graph.roomName].creeps
        .filter(c => !c.spawning && c.memory.job === creep.memory.job)
        .sort((a, b) => a.name.localeCompare(b.name));
      const slot = Math.max(
        0,
        crew.findIndex(c => c.id === creep.id)
      );
      const peers = crew
        .map((c, idx) => ({ c, idx }))
        .filter(p => p.c.id !== creep.id)
        .map(({ c, idx }) => ({
          x: c.pos.x,
          y: c.pos.y,
          energy: c.store[RESOURCE_ENERGY],
          slot: idx,
          toSpawn: Boolean(c.memory.toSpawn)
        }));
      return runFilling(hub, sacs, graph.obstaclePositions, creep, slot, peers);
    }
  },
  mineMineral: {
    actor: "creep",
    station: i => i.mineralNodeId,
    id: i => `mineMineral:${i.mineralNodeId}`,
    score: i => crewed("mineral", i.mineralNodeId, i.crew, ttl => scoreMineMineral(i.crew.body, ttl), i.mineralRate),
    run: ({ graph }, i, creep) => {
      const mineral = graph.nodes[i.mineralNodeId];
      return mineral ? runMineralMining(mineral, creep) : null;
    }
  },
  haulMineral: {
    actor: "creep",
    station: i => i.supply.at,
    id: i => `haulMineral:${haulPath(i)}`,
    score: i =>
      crewed(
        "mineral",
        i.toNodeId,
        i.crew,
        ttl => scoreHaulMineral(i.crew.body, i.dist, ttl, i.supply.rate),
        i.supply.rate
      ),
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.supply.at];
      const to = graph.nodes[i.toNodeId];
      if (!from || !to) return null;
      const steps = Math.max(1, i.dist - 1);
      const move = creep.getActiveBodyparts(MOVE);
      const wait = move > 0 && creep.fatigue > 0 ? Math.ceil(creep.fatigue / (2 * move)) : 0;
      const tripTicks =
        wait + loadedTripTicks(creep.getActiveBodyparts(WORK), creep.getActiveBodyparts(CARRY), move, steps, false);
      return runMineralHauling(from, to, creep, tripTicks);
    }
  }
};

function haulRun(
  graph: NodeGraph,
  i: { supply: { at: string }; toNodeId: string; dist: number },
  creep: Creep,
  roaded: boolean,
  tiles: number
): Report<"energy"> | null {
  const from = graph.nodes[i.supply.at];
  const to = graph.nodes[i.toNodeId];
  if (!from || !to) return null;
  if (from.id === to.id && from.kind === "spawn" && from.link) {
    const ctrl = graph.controllerNode ?? undefined;
    return creep.getActiveBodyparts(MOVE) === 0 ? runTeller(from, ctrl, creep) : runHubKeeper(from, ctrl, creep);
  }
  const steps = roaded && tiles > 0 ? tiles : Math.max(1, i.dist - 1);
  const move = creep.getActiveBodyparts(MOVE);
  const wait = move > 0 && creep.fatigue > 0 ? Math.ceil(creep.fatigue / (2 * move)) : 0;
  const tripTicks =
    wait + loadedTripTicks(creep.getActiveBodyparts(WORK), creep.getActiveBodyparts(CARRY), move, steps, roaded);
  return runHauling(from, to, creep, tripTicks);
}

export function typeOf<K extends OpKind>(kind: K): OpType<K> {
  return OP_TYPES[kind] as unknown as OpType<K>;
}

/** The one way an op executes. `creep` is absent for structure ops. */
export function runOp(op: Op, ctx: RunContext, creep?: Creep): Report<Yields[OpKind]> | null {
  const type = typeOf(op.kind);
  if (type.actor === "structure") return type.run(ctx, op.inputs);
  return creep ? type.run(ctx, op.inputs, creep) : null;
}

export function prepareOp(op: Op, ctx: RunContext): void {
  typeOf(op.kind).prepare?.(ctx, op.inputs);
}

export function makeOp<K extends OpKind>(
  kind: K,
  room: string,
  inputs: Inputs[K],
  order: { priority: number; replaceLead: number | ((score: Score) => number); heartbeat?: boolean }
): OpOf<K> {
  const type = typeOf(kind);
  const score: Score = type.score(inputs);
  const hands = (inputs as { crew?: Crew }).crew;
  return {
    id: type.id(inputs, room),
    kind,
    room,
    inputs,
    score,
    body: hands?.body ?? NO_BODY,
    target: hands?.rate ?? 1,
    priority: order.priority,
    replaceLead: typeof order.replaceLead === "number" ? order.replaceLead : order.replaceLead(score),
    ...(order.heartbeat === undefined ? {} : { heartbeat: order.heartbeat })
  } as unknown as OpOf<K>;
}

const sameBody = (a: OpsBodyShape, b: OpsBodyShape): boolean =>
  a.work === b.work && a.carry === b.carry && a.move === b.move && (a.claim ?? 0) === (b.claim ?? 0);

/** The op's score at the bodies on station, each counted as the share of a design body its own body yields. */
export function scoreAt(op: Op, onStation: OpsBodyShape[]): Score {
  const hands = (op.inputs as { crew?: Crew }).crew;
  if (!hands) return op.score as Score;
  if (onStation.length === hands.rate && onStation.every(b => sameBody(b, hands.body))) return op.score as Score;
  const at = (crew: Crew): Score => typeOf(op.kind).score({ ...op.inputs, crew } as never) as Score;
  const design = at({ ...hands, rate: 1 }).gives[0].rate;
  const worth = onStation.reduce(
    (n, body) =>
      n + (sameBody(body, hands.body) || design <= 0 ? 1 : at({ ...hands, body, rate: 1 }).gives[0].rate / design),
    0
  );
  return at({ ...hands, rate: worth });
}

export type CrewedKind = Exclude<OpKind, "spawn" | "link">;

/** A creep op and the spawn op that crews it. There is no way to order one alone. */
export function makeCrewedOp<K extends CrewedKind>(
  kind: K,
  room: string,
  ordered: Omit<Inputs[K], "crew"> & Hire,
  order: Parameters<typeof makeOp>[3]
): [OpOf<"spawn">, OpOf<K>] {
  const { spawnNodeId, body, count, walk, posts, ...rest } = ordered;
  const type = typeOf(kind);
  if (type.actor !== "creep") throw new Error(`${kind} takes no crew`);
  const partial = rest as unknown as Inputs[K];
  const hire = makeOp(
    "spawn",
    room,
    {
      spawnNodeId,
      body,
      count,
      walk,
      ...(posts ? { posts } : {}),
      at: type.station(partial),
      forId: type.id(partial, room)
    },
    { priority: order.priority, replaceLead: 0 }
  );
  const inputs = { ...partial, crew: hire.score.gives[0], ...(kind === "work" ? { spawnNodeId } : {}) };
  return [hire, makeOp(kind, room, inputs, order)];
}
