import type { Sac } from "./sacs";
import type { NodeGraph, OpRunResult, OpsBodyShape } from "./types";

export interface Score {
  /** Planned rate for the whole op at full staffing: e/t, cp/t or claim parts. */
  output: number;
  perBody: number;
  cp: number;
  /** Energy spent on bodies, amortized e/t. */
  energyEt: number;
  spawnPartsEt: number;
  cpuPerBody: number;
  arrivalTtl?: number;
  deliveryTicks?: number;
}

interface Crew {
  spawnNodeId: string;
  body: OpsBodyShape;
  count: number;
  /** Spawn-to-post walk, paid out of the body's lifetime. */
  walk: number;
}

interface Carry extends Crew {
  fromNodeId: string;
  toNodeId: string;
  dist: number;
  flow: number;
}

export interface Inputs {
  mine: Crew & { sourceNodeId: string; sourceRate: number };
  haul: Carry;
  roadHaul: Carry & { tiles: number };
  link: { fromNodeId: string; toNodeId: string; range: number; flow: number };
  upgrade: Crew & { fromNodeId: string; controllerNodeId: string; dist: number; flow: number; eachCap: number };
  work: Crew & { sourceNodeId: string; controllerNodeId: string; dist: number; feedSpawn: boolean };
  build: Crew & { fromNodeId: string; siteId: string; dist: number; flow: number };
  repair: Crew & { fromNodeId: string; dist: number; flow: number };
  reserve: Crew & { controllerNodeId: string; sources: number };
  fill: Crew & { nodeId: string; dist: number; flow: number };
}

export type OpKind = keyof Inputs;

declare const scored: unique symbol;

export interface OpOf<K extends OpKind> {
  /** Only makeOp can produce this, so no op exists without its score. */
  readonly [scored]: true;
  readonly id: string;
  readonly kind: K;
  readonly room: string;
  readonly inputs: Readonly<Inputs[K]>;
  readonly score: Readonly<Score>;
  readonly body: OpsBodyShape;
  readonly target: number;
  priority: number;
  replaceLead: number;
  heartbeat?: boolean;
}

export type Op = { [K in OpKind]: OpOf<K> }[OpKind];

export interface RunContext {
  graph: NodeGraph;
  sacs: Sac[];
}

interface Common<K extends OpKind> {
  id(inputs: Inputs[K], room: string): string;
  score(inputs: Inputs[K]): Score;
  /** Which observed column is judged against score.output. */
  measure: (seen: { output: number; cp: number }) => number;
}

export interface CreepOpType<K extends OpKind> extends Common<K> {
  actor: "creep";
  /** null when the world no longer holds what the inputs name. */
  run(ctx: RunContext, inputs: Inputs[K], creep: Creep): OpRunResult | null;
}

export interface StructureOpType<K extends OpKind> extends Common<K> {
  actor: "structure";
  run(ctx: RunContext, inputs: Inputs[K]): OpRunResult | null;
}

export type OpType<K extends OpKind> = CreepOpType<K> | StructureOpType<K>;

export type OpTypes = { [K in OpKind]: OpType<K> };
