import { Inputs, Op, OpKind, OpOf, OpType, OpTypes, RunContext, Score } from "./contract";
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
import type { NodeGraph, OpRunResult, OpScore, OpsBodyShape } from "./types";

const delivered = (seen: { output: number }): number => seen.output;
const controlled = (seen: { cp: number }): number => seen.cp;

const NO_BODY: OpsBodyShape = { work: 0, carry: 0, move: 0 };

const bodyEt = (body: OpsBodyShape, count: number, ttl = 0): number =>
  ttl > 0 ? (count * opsBodyCost(body)) / ttl : 0;

/** Lift a one-body projection to a crew of `count`, capped by the flow available. */
function crew(body: OpsBodyShape, count: number, walk: number, each: (ttl: number) => OpScore, flow = Infinity): Score {
  const spawn = scoreSpawn(body, walk);
  const one = each(spawn.arrivalTtl ?? 0);
  const output = Math.min(flow, count * one.outputEt);
  return {
    output,
    perBody: count > 0 ? output / count : one.outputEt,
    cp: 0,
    energyEt: bodyEt(body, count, spawn.arrivalTtl),
    spawnPartsEt: count * one.consumes.spawnPartsEt,
    cpuPerBody: one.consumes.cpuPerTick,
    arrivalTtl: spawn.arrivalTtl,
    deliveryTicks: spawn.deliveryTicks
  };
}

const haulPath = (i: { fromNodeId: string; toNodeId: string }): string => `${i.fromNodeId}->${i.toNodeId}`;

export const OP_TYPES: OpTypes = {
  mine: {
    actor: "creep",
    id: i => `mine:${i.sourceNodeId}`,
    score: i => crew(i.body, i.count, i.walk, ttl => scoreMine(i.body, ttl, i.sourceRate), i.sourceRate),
    run: ({ graph }, i, creep) => {
      const source = graph.nodes[i.sourceNodeId];
      return source ? runSourceMining(source, creep) : null;
    },
    measure: delivered
  },
  haul: {
    actor: "creep",
    id: i => `haul:${haulPath(i)}`,
    score: i => crew(i.body, i.count, i.walk, ttl => scoreHaul(i.body, i.dist, ttl, i.flow), i.flow),
    run: ({ graph }, i, creep) => haulRun(graph, i, creep),
    measure: delivered
  },
  roadHaul: {
    actor: "creep",
    id: i => `roadHaul:${haulPath(i)}`,
    score: i => crew(i.body, i.count, i.walk, ttl => scoreRoadHaul(i.body, i.dist, ttl, i.flow, true, i.tiles), i.flow),
    run: ({ graph }, i, creep) => haulRun(graph, i, creep),
    measure: delivered
  },
  link: {
    actor: "structure",
    id: i => `link:${haulPath(i)}`,
    score: i => {
      const wire = scoreLink(i.flow, i.range);
      return {
        output: wire.outputEt,
        perBody: wire.outputEt,
        cp: 0,
        energyEt: 0,
        spawnPartsEt: 0,
        cpuPerBody: wire.consumes.cpuPerTick
      };
    },
    run: ({ graph }, i) => {
      const from = graph.nodes[i.fromNodeId];
      const to = graph.nodes[i.toNodeId];
      return from && to ? runLink(from, to) : null;
    },
    measure: delivered
  },
  upgrade: {
    actor: "creep",
    id: i => `upgrade:${i.controllerNodeId}`,
    score: i => {
      const s = crew(i.body, i.count, i.walk, ttl => scoreUpgrade(i.body, i.dist, ttl, i.eachCap), i.flow);
      return { ...s, cp: s.output };
    },
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.fromNodeId];
      const ctrl = graph.nodes[i.controllerNodeId];
      return from && ctrl ? runUpgrading(from, ctrl, creep) : null;
    },
    measure: controlled
  },
  work: {
    actor: "creep",
    id: i => `work:${i.sourceNodeId}`,
    score: i => {
      const s = crew(i.body, i.count, i.walk, ttl => scoreWork(i.body, i.dist, ttl));
      return { ...s, cp: Math.max(0, s.output - s.energyEt) };
    },
    run: ({ graph }, i, creep) => {
      const source = graph.nodes[i.sourceNodeId];
      const spawn = graph.nodes[i.spawnNodeId];
      const ctrl = graph.nodes[i.controllerNodeId];
      if (!source || !spawn || !ctrl) return null;
      return runWork(source, i.feedSpawn ? spawn : { ...spawn, refills: undefined }, ctrl, creep);
    },
    measure: delivered
  },
  build: {
    actor: "creep",
    id: i => `build:${i.siteId}`,
    score: i => crew(i.body, i.count, i.walk, ttl => scoreBuild(i.body, i.dist, ttl, i.flow)),
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.fromNodeId];
      const site = graph.sitesById[i.siteId];
      return from && site ? runBuilding(from, site, creep) : null;
    },
    measure: delivered
  },
  repair: {
    actor: "creep",
    id: (_, room) => `repair:${room}`,
    score: i => crew(i.body, i.count, i.walk, ttl => scoreRepair(i.body, i.dist, ttl, i.flow)),
    run: ({ graph }, i, creep) => {
      const from = graph.nodes[i.fromNodeId];
      const road = graph.damagedRoads[0];
      return from && road ? runRepair(from, road, creep) : null;
    },
    measure: delivered
  },
  reserve: {
    actor: "creep",
    id: i => `reserve:${i.controllerNodeId}`,
    score: i => {
      const one = scoreReserve(i.body, i.walk, i.sources);
      const claims = i.body.claim ?? 0;
      return {
        output: claims * i.count,
        perBody: claims,
        cp: 0,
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
    },
    measure: delivered
  },
  fill: {
    actor: "creep",
    id: i => `fill:${i.nodeId}`,
    score: i => crew(i.body, i.count, i.walk, ttl => scoreHaul(i.body, i.dist, ttl, i.flow), i.flow),
    run: ({ graph, sacs }, i, creep) => {
      const hub = graph.nodes[i.nodeId];
      return hub ? runFilling(hub, sacs, graph.obstaclePositions, creep) : null;
    },
    measure: delivered
  }
};

function haulRun(graph: NodeGraph, i: { fromNodeId: string; toNodeId: string }, creep: Creep) {
  const from = graph.nodes[i.fromNodeId];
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
export function runOp(op: Op, ctx: RunContext, creep?: Creep): OpRunResult | null {
  const type = typeOf(op.kind);
  if (type.actor === "structure") return type.run(ctx, op.inputs);
  return creep ? type.run(ctx, op.inputs, creep) : null;
}

export function makeOp<K extends OpKind>(
  kind: K,
  room: string,
  inputs: Inputs[K],
  order: { priority: number; replaceLead: number | ((score: Score) => number); heartbeat?: boolean }
): Op {
  const type = typeOf(kind);
  const score = type.score(inputs);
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
  } as unknown as OpOf<K> as unknown as Op;
}
