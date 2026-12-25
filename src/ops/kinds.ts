import { Crew, Hire, Inputs, Op, OpKind, OpOf, OpType, OpTypes, RunContext, Score, Yields } from "./contract";
import { Good, Report, amount, flow } from "./flow";
import {
  opsBodyCost,
  opsPartCount,
  runBuilding,
  runClaim,
  runFilling,
  runHauling,
  runHubKeeper,
  runLink,
  runRepair,
  runReserve,
  runSourceMining,
  runTeller,
  runUpgrading,
  runWork,
  scoreBuild,
  scoreClaim,
  scoreHaul,
  scoreLink,
  scoreMine,
  scoreRepair,
  scoreReserve,
  scoreRoadHaul,
  scoreSpawn,
  scoreUpgrade,
  scoreWork
} from "./ops";
import type { NodeGraph, OpScore, OpsBodyShape } from "./types";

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
      crewed("energy", i.sourceNodeId, i.crew, ttl => scoreMine(i.crew.body, ttl, i.sourceRate), i.sourceRate),
    run: ({ graph }, i, creep) => {
      const source = graph.nodes[i.sourceNodeId];
      return source ? runSourceMining(source, creep) : null;
    }
  },
  haul: {
    actor: "creep",
    station: i => i.supply.at,
    id: i => `haul:${haulPath(i)}`,
    score: i =>
      crewed("energy", i.toNodeId, i.crew, ttl => scoreHaul(i.crew.body, i.dist, ttl, i.supply.rate), i.supply.rate),
    run: ({ graph }, i, creep) => haulRun(graph, i, creep)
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
        ttl => scoreRoadHaul(i.crew.body, i.dist, ttl, i.supply.rate, true, i.tiles),
        i.supply.rate
      ),
    run: ({ graph }, i, creep) => haulRun(graph, i, creep)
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
    id: i => `build:${i.site.id}${i.site.structureType === "spawn" ? `<${i.supply.at}` : ""}`,
    score: i => crewed("progress", i.site.id, i.crew, ttl => scoreBuild(i.crew.body, i.dist, ttl, i.supply.rate), i.supply.rate),
    prepare: ({ graph }, { site }) => {
      const room = Game.rooms[site.room];
      if (!room || (site.room === graph.colony?.room ? graph.colony.site : graph.openSites.length > 0)) return;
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
      room.createConstructionSite(site.x, site.y, site.structureType);
    },
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.supply.at];
      const standing = [...graph.openSites, ...(graph.colony?.site ? [graph.colony.site] : [])].find(
        s =>
          s.pos.roomName === i.site.room &&
          s.pos.x === i.site.x &&
          s.pos.y === i.site.y &&
          s.structureType === i.site.structureType
      );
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
      const road = graph.damagedRoads[0];
      return from && road ? runRepair(from, road, creep) : null;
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
      const slot = Math.max(0, crew.findIndex(c => c.id === creep.id));
      const peers = crew
        .filter(c => c.id !== creep.id)
        .map(c => ({ x: c.pos.x, y: c.pos.y, energy: c.store[RESOURCE_ENERGY] }));
      return runFilling(hub, sacs, graph.obstaclePositions, creep, slot, peers);
    }
  },
  claim: {
    actor: "creep",
    station: i => i.controllerNodeId,
    id: i => `claim:${i.controllerNodeId}`,
    score: i => crewed("room", i.controllerNodeId, i.crew, () => scoreClaim(i.crew.body, i.crew.walk)),
    run: ({ graph }, i, creep) => {
      const ctrl = graph.nodes[i.controllerNodeId];
      return ctrl ? runClaim(ctrl, creep) : null;
    }
  }
};

function haulRun(
  graph: NodeGraph,
  i: { supply: { at: string }; toNodeId: string },
  creep: Creep
): Report<"energy"> | null {
  const from = graph.nodes[i.supply.at];
  const to = graph.nodes[i.toNodeId];
  if (!from || !to) return null;
  if (from.id === to.id && from.kind === "spawn" && from.link) {
    const ctrl = graph.controllerNode ?? undefined;
    return creep.getActiveBodyparts(MOVE) === 0 ? runTeller(from, ctrl, creep) : runHubKeeper(from, ctrl, creep);
  }
  return runHauling(from, to, creep);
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
  const type = typeOf(op.kind);
  if (type.actor === "creep") type.prepare?.(ctx, op.inputs);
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
    (n, body) => n + (sameBody(body, hands.body) || design <= 0 ? 1 : at({ ...hands, body, rate: 1 }).gives[0].rate / design),
    0
  );
  return at({ ...hands, rate: worth });
}

export type CrewedKind =Exclude<OpKind, "spawn" | "link">;

/** A creep op and the spawn op that crews it. There is no way to order one alone. */
export function makeCrewedOp<K extends CrewedKind>(
  kind: K,
  room: string,
  ordered: Omit<Inputs[K], "crew"> & Hire,
  order: Parameters<typeof makeOp>[3]
): [OpOf<"spawn">, OpOf<K>] {
  const { spawnNodeId, body, count, walk, ...rest } = ordered;
  const type = typeOf(kind);
  if (type.actor !== "creep") throw new Error(`${kind} takes no crew`);
  const partial = rest as unknown as Inputs[K];
  const hire = makeOp(
    "spawn",
    room,
    { spawnNodeId, body, count, walk, at: type.station(partial), forId: type.id(partial, room) },
    { priority: order.priority, replaceLead: 0 }
  );
  const inputs = { ...partial, crew: hire.score.gives[0], ...(kind === "work" ? { spawnNodeId } : {}) };
  return [hire, makeOp(kind, room, inputs, order)];
}
