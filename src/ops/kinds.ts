import { Inputs, Op, OpKind, OpOf, OpType, OpTypes, RunContext, Score, Yields } from "./contract";
import { Good, Report, flow } from "./flow";
import {
  opsBodyCost,
  runBuilding,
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

const bodyEt = (body: OpsBodyShape, count: number, ttl = 0): number =>
  ttl > 0 ? (count * opsBodyCost(body)) / ttl : 0;

/** Lift a one-body projection to a crew of `count`, capped by the supply. */
function crew<G extends Good>(
  good: G,
  at: string,
  body: OpsBodyShape,
  count: number,
  walk: number,
  each: (ttl: number) => OpScore,
  cap = Infinity
): Score<G> {
  const spawn = scoreSpawn(body, walk);
  const one = each(spawn.arrivalTtl ?? 0);
  return {
    gives: [flow(good, at, Math.min(cap, count * one.outputEt))],
    energyEt: bodyEt(body, count, spawn.arrivalTtl),
    spawnPartsEt: count * one.consumes.spawnPartsEt,
    cpuPerBody: one.consumes.cpuPerTick,
    arrivalTtl: spawn.arrivalTtl,
    deliveryTicks: spawn.deliveryTicks
  };
}

const haulPath = (i: { supply: { at: string }; toNodeId: string }): string => `${i.supply.at}->${i.toNodeId}`;

export const OP_TYPES: OpTypes = {
  mine: {
    actor: "creep",
    id: i => `mine:${i.sourceNodeId}`,
    score: i =>
      crew(
        "energy",
        i.sourceNodeId,
        i.body,
        i.count,
        i.walk,
        ttl => scoreMine(i.body, ttl, i.sourceRate),
        i.sourceRate
      ),
    run: ({ graph }, i, creep) => {
      const source = graph.nodes[i.sourceNodeId];
      return source ? runSourceMining(source, creep) : null;
    }
  },
  haul: {
    actor: "creep",
    id: i => `haul:${haulPath(i)}`,
    score: i =>
      crew(
        "energy",
        i.toNodeId,
        i.body,
        i.count,
        i.walk,
        ttl => scoreHaul(i.body, i.dist, ttl, i.supply.rate),
        i.supply.rate
      ),
    run: ({ graph }, i, creep) => haulRun(graph, i, creep)
  },
  roadHaul: {
    actor: "creep",
    id: i => `roadHaul:${haulPath(i)}`,
    score: i =>
      crew(
        "energy",
        i.toNodeId,
        i.body,
        i.count,
        i.walk,
        ttl => scoreRoadHaul(i.body, i.dist, ttl, i.supply.rate, true, i.tiles),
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
    id: i => `upgrade:${i.controllerNodeId}`,
    score: i =>
      crew(
        "control",
        i.controllerNodeId,
        i.body,
        i.count,
        i.walk,
        ttl => scoreUpgrade(i.body, i.dist, ttl, i.eachCap),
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
    id: i => `work:${i.sourceNodeId}`,
    score: i => {
      const mined = crew("energy", i.sourceNodeId, i.body, i.count, i.walk, ttl => scoreWork(i.body, i.dist, ttl));
      const surplus = Math.max(0, mined.gives[0].rate - mined.energyEt);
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
    id: i => `build:${i.siteId}`,
    score: i =>
      crew("progress", i.siteId, i.body, i.count, i.walk, ttl => scoreBuild(i.body, i.dist, ttl, i.supply.rate)),
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.supply.at];
      const site = graph.sitesById[i.siteId];
      return from && site ? runBuilding(from, site, creep) : null;
    }
  },
  repair: {
    actor: "creep",
    id: (_, room) => `repair:${room}`,
    score: i =>
      crew("upkeep", i.supply.at, i.body, i.count, i.walk, ttl => scoreRepair(i.body, i.dist, ttl, i.supply.rate)),
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.supply.at];
      const road = graph.damagedRoads[0];
      return from && road ? runRepair(from, road, creep) : null;
    }
  },
  reserve: {
    actor: "creep",
    id: i => `reserve:${i.controllerNodeId}`,
    score: i => {
      const one = scoreReserve(i.body, i.walk, i.sources);
      return {
        gives: [flow("claim", i.controllerNodeId, (i.body.claim ?? 0) * i.count)],
        energyEt: bodyEt(i.body, i.count, one.arrivalTtl),
        spawnPartsEt: one.consumes.spawnPartsEt,
        cpuPerBody: one.consumes.cpuPerTick,
        arrivalTtl: one.arrivalTtl,
        deliveryTicks: i.walk
      };
    },
    run: ({ graph }, i, creep) => {
      const ctrl = graph.nodes[i.controllerNodeId];
      return ctrl ? runReserve(ctrl, creep) : null;
    }
  },
  fill: {
    actor: "creep",
    id: i => `fill:${i.supply.at}`,
    score: i =>
      crew(
        "energy",
        i.supply.at,
        i.body,
        i.count,
        i.walk,
        ttl => scoreHaul(i.body, i.dist, ttl, i.supply.rate),
        i.supply.rate
      ),
    run: ({ graph, sacs }, i, creep) => {
      const hub = graph.nodes[i.supply.at];
      return hub ? runFilling(hub, sacs, graph.obstaclePositions, creep) : null;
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

export function makeOp<K extends OpKind>(
  kind: K,
  room: string,
  inputs: Inputs[K],
  order: { priority: number; replaceLead: number | ((score: Score) => number); heartbeat?: boolean }
): OpOf<K> {
  const type = typeOf(kind);
  const score: Score = type.score(inputs);
  const sized = inputs as { body?: OpsBodyShape; count?: number };
  return {
    id: type.id(inputs, room),
    kind,
    room,
    inputs,
    score,
    body: sized.body ?? NO_BODY,
    target: sized.count ?? 1,
    priority: order.priority,
    replaceLead: typeof order.replaceLead === "number" ? order.replaceLead : order.replaceLead(score),
    ...(order.heartbeat === undefined ? {} : { heartbeat: order.heartbeat })
  } as unknown as OpOf<K>;
}
