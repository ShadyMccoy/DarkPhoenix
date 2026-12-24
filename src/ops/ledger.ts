import type { Op, OpKind } from "./contract";
import { typeOf } from "./kinds";
import { opsBodyCost, opsPartCount } from "./ops";
import type { OpRunResult } from "./types";

/** Planned columns integrate the score in force on each tick, so a replan never
 * rewrites what was already promised, and a dropped or unstaffed op stays on the books. */
export interface LedgerRow {
  kind: OpKind;
  plannedOutput: number;
  plannedCp: number;
  plannedEnergy: number;
  plannedCpu: number;
  wantedBodyTicks: number;
  bodyTicks: number;
  output: number;
  cp: number;
  cpu: number;
  spentEnergy: number;
  spentParts: number;
  idleTicks: number;
  waitTicks: number;
  jamTicks: number;
  deliveries: number;
  deliveredTtlSum: number;
}

export interface RoomLedger {
  start: number;
  ticks: number;
  progress0: number;
  rcl0: number;
  plannedCp: number;
  rows: Record<string, LedgerRow>;
}

export interface Variance {
  id: string;
  kind: OpKind;
  planned: number;
  actual: number;
  ratio: number;
  wantedBodies: number;
  bodies: number;
  plannedEnergy: number;
  spentEnergy: number;
  plannedCpu: number;
  cpu: number;
  idlePct: number;
  waitTicks: number;
  jamTicks: number;
  deliveredTtl?: number;
}

export function openLedger(tick: number, rcl: number, progress: number): RoomLedger {
  return { start: tick, ticks: 0, progress0: progress, rcl0: rcl, plannedCp: 0, rows: {} };
}

function row(ledger: RoomLedger, id: string, kind: OpKind): LedgerRow {
  return (
    ledger.rows[id] ??
    (ledger.rows[id] = {
      kind,
      plannedOutput: 0,
      plannedCp: 0,
      plannedEnergy: 0,
      plannedCpu: 0,
      wantedBodyTicks: 0,
      bodyTicks: 0,
      output: 0,
      cp: 0,
      cpu: 0,
      spentEnergy: 0,
      spentParts: 0,
      idleTicks: 0,
      waitTicks: 0,
      jamTicks: 0,
      deliveries: 0,
      deliveredTtlSum: 0
    })
  );
}

export function bookPlan(ledger: RoomLedger, ops: Op[], plannedCp: number): void {
  ledger.ticks += 1;
  ledger.plannedCp += plannedCp;
  for (const op of ops) {
    const r = row(ledger, op.id, op.kind);
    r.plannedOutput += op.score.output;
    r.plannedCp += op.score.cp;
    r.plannedEnergy += op.score.energyEt;
    r.plannedCpu += op.score.cpuPerBody * op.target;
    r.wantedBodyTicks += op.target;
  }
}

export function bookRun(ledger: RoomLedger, op: Op, res: OpRunResult): void {
  const r = row(ledger, op.id, op.kind);
  r.output += res.output;
  r.cp += res.cp;
  r.cpu += res.cpu;
  r.bodyTicks += typeOf(op.kind).actor === "creep" ? 1 : 0;
  if (res.idle) r.idleTicks += 1;
  if (res.wait) r.waitTicks += 1;
  if (res.jam) r.jamTicks += 1;
  if (res.deliveredTtl !== undefined) {
    r.deliveries += 1;
    r.deliveredTtlSum += res.deliveredTtl;
  }
}

export function bookSpawn(ledger: RoomLedger, op: Op): void {
  const r = row(ledger, op.id, op.kind);
  r.spentEnergy += opsBodyCost(op.body);
  r.spentParts += opsPartCount(op.body);
}

export function reconcile(ledger: RoomLedger): Variance[] {
  const t = Math.max(1, ledger.ticks);
  return Object.entries(ledger.rows).map(([id, r]) => {
    const measure = typeOf(r.kind).measure;
    const planned = r.plannedOutput / t;
    const actual = measure(r) / t;
    return {
      id,
      kind: r.kind,
      planned,
      actual,
      ratio: planned > 0 ? actual / planned : 0,
      wantedBodies: r.wantedBodyTicks / t,
      bodies: r.bodyTicks / t,
      plannedEnergy: r.plannedEnergy / t,
      spentEnergy: r.spentEnergy / t,
      plannedCpu: r.plannedCpu / t,
      cpu: r.cpu / t,
      idlePct: r.bodyTicks > 0 ? ((r.idleTicks + r.waitTicks + r.jamTicks) / r.bodyTicks) * 100 : 0,
      waitTicks: r.waitTicks,
      jamTicks: r.jamTicks,
      deliveredTtl: r.deliveries > 0 ? r.deliveredTtlSum / r.deliveries : undefined
    };
  });
}

export function describeVariance(v: Variance): string {
  const tags = [
    v.jamTicks > 0 ? `jam=${v.jamTicks}` : "",
    v.waitTicks > 0 ? `wait=${v.waitTicks}` : "",
    v.jamTicks === 0 && v.waitTicks === 0 && v.idlePct >= 20 ? `idle=${v.idlePct.toFixed(0)}%` : ""
  ].filter(Boolean);
  return (
    `${v.id} ${v.actual.toFixed(2)}/${v.planned.toFixed(2)} (${v.ratio.toFixed(2)}x) ` +
    `staff ${v.bodies.toFixed(1)}/${v.wantedBodies.toFixed(1)} ` +
    `body ${v.spentEnergy.toFixed(2)}/${v.plannedEnergy.toFixed(2)} e/t ` +
    `cpu ${v.cpu.toFixed(2)}/${v.plannedCpu.toFixed(2)}${tags.length ? ` ${tags.join(" ")}` : ""}`
  );
}
