import { RoomLedger, Variance, reconcile } from "./ledger";
import type { OpKind } from "./contract";

type Measured = Pick<Variance, "kind" | "bodies" | "cpu" | "plannedCpu">;

/** CPU a body really used over what its score says, per kind, as the ledger measured it. */
export type CpuRatios = Partial<Record<OpKind, number>>;

export function cpuRatios(seen: Measured[]): CpuRatios {
  const sums: Partial<Record<OpKind, { used: number; scored: number }>> = {};
  for (const { kind, bodies, cpu, plannedCpu } of seen) {
    const scored = bodies > 0 ? plannedCpu : 0;
    if (scored <= 0) continue;
    const sum = (sums[kind] = sums[kind] ?? { used: 0, scored: 0 });
    sum.used += cpu;
    sum.scored += scored;
  }
  const out: CpuRatios = {};
  for (const kind of Object.keys(sums) as OpKind[]) out[kind] = sums[kind]!.used / sums[kind]!.scored;
  return out;
}

/** What the account's limit leaves for ops, given the CPU of a whole tick and the ops' measured share of it. */
export function cpuForOps(limit: number, usedPerTick: number, seen: Pick<Variance, "cpu">[]): number {
  const rest = Math.max(0, usedPerTick - seen.reduce((n, v) => n + v.cpu, 0));
  return Math.max(0, limit - rest);
}

export const CPU_LOG_SEGMENT = 89;
export const CPU_SEGMENT_MAX_BYTES = 95_000;
const MAX_RING_ENTRIES = 5;
const DEFAULT_CPU_WINDOW = 100;

export interface CpuTickSample {
  tick: number;
  limit: number;
  bucket: number;
  total: number;
  memory: number;
  nodes: number;
  placement: number;
  plan: number;
  ops: number;
  empire: number;
  traffic: number;
  owned: number;
  awake: number;
  creeps: number;
  replans: number;
}

export interface CpuLoopError {
  tick: number;
  where: string;
  message: string;
}

export interface CpuSkipEvent {
  from: number;
  count: number;
  bucket: number;
}

export interface CpuPhaseStat {
  mean: number;
  p95: number;
  sharePct: number;
}

export interface OpKindCpuRow {
  kind: OpKind;
  ops: number;
  plannedCpu: number;
  actualCpu: number;
  ratio: number;
  shareOfOpsPct: number;
  shareOfTotalPct: number;
  wantedBodies: number;
  bodies: number;
  cpuPerBody: number;
  topOp: string;
  topOpCpu: number;
}

export interface RoomCpuRow {
  room: string;
  plannedCpu: number;
  actualCpu: number;
  bodies: number;
  ops: number;
}

export interface OpCpuBudgetSummary {
  ticks: number;
  fromTick: number;
  toTick: number;
  owned: number;
  awake: number;
  creeps: number;
  replans: number;
  limit: number;
  bucketMin: number;
  bucketEnd: number;
  totalMean: number;
  totalP50: number;
  totalP95: number;
  totalMax: number;
  phases: Record<"memory" | "nodes" | "placement" | "plan" | "ops" | "empire" | "traffic" | "other", CpuPhaseStat>;
  opsPlannedCpu: number;
  opsActualCpu: number;
  opsRatio: number;
  cpuLeftForOps: number;
  byKind: OpKindCpuRow[];
  topRooms: RoomCpuRow[];
  resets: number;
  skippedTicks: number;
  errors: number;
}

export interface OpsCpuWindowRecord {
  t: number;
  n: number;
  own: number;
  awk: number;
  cr: number;
  rpl: number;
  lim: number;
  bMin: number;
  bEnd: number;
  mean: number;
  p95: number;
  max: number;
  opPlan: number;
  opAct: number;
  ph: Record<string, number>;
  kinds: Record<string, [number, number, number]>;
  rooms: [string, number, number][];
}

export interface OpsCpuMemory {
  resets: number;
  lastBoot: number;
  bootCpu: number;
  skippedTicks: number;
  recentSkips: CpuSkipEvent[];
  errors: CpuLoopError[];
  window?: OpsCpuWindowRecord;
}

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r3 = (n: number): number => Math.round(n * 1000) / 1000;

function meanOf(vals: readonly number[]): number {
  if (vals.length === 0) return 0;
  let sum = 0;
  for (const v of vals) sum += v;
  return sum / vals.length;
}

function pctOf(vals: readonly number[], p: number): number {
  if (vals.length === 0) return 0;
  const sorted = vals.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function varianceSnapshot(
  variances: Record<string, Variance[]> | undefined,
  ledgers?: Record<string, RoomLedger>
): Record<string, Variance[]> {
  const out: Record<string, Variance[]> = {};
  if (ledgers) {
    for (const room of Object.keys(ledgers)) {
      const ledger = ledgers[room];
      if (ledger && ledger.ticks > 0) out[room] = reconcile(ledger);
    }
  }
  if (variances) {
    for (const room of Object.keys(variances)) {
      if (!out[room] && variances[room]?.length) out[room] = variances[room];
    }
  }
  return out;
}

export function summarizeOpCpuBudget(
  byRoom: Record<string, Variance[]> | undefined,
  samples: readonly CpuTickSample[] = [],
  meta?: { limit?: number; resets?: number; skippedTicks?: number; errors?: number }
): OpCpuBudgetSummary {
  const totals = samples.map(s => s.total);
  const totalMean = meanOf(totals);
  const totalP50 = pctOf(totals, 50);
  const totalP95 = pctOf(totals, 95);
  const totalMax = totals.length > 0 ? Math.max(...totals) : 0;
  const lastSample = samples.length > 0 ? samples[samples.length - 1] : undefined;
  const limit = meta?.limit ?? lastSample?.limit ?? 0;
  const bucketMin = samples.length > 0 ? Math.min(...samples.map(s => s.bucket)) : 0;
  const bucketEnd = lastSample?.bucket ?? 0;

  const phaseNames = ["memory", "nodes", "placement", "plan", "ops", "empire", "traffic"] as const;
  const otherVals = samples.map(s => {
    const known = s.memory + s.nodes + s.placement + s.plan + s.ops + s.empire + s.traffic;
    return Math.max(0, s.total - known);
  });
  const phases = {} as OpCpuBudgetSummary["phases"];
  for (const name of phaseNames) {
    const vals = samples.map(s => s[name]);
    const m = meanOf(vals);
    phases[name] = {
      mean: m,
      p95: pctOf(vals, 95),
      sharePct: totalMean > 0 ? (m / totalMean) * 100 : 0
    };
  }
  const otherMean = meanOf(otherVals);
  phases.other = {
    mean: otherMean,
    p95: pctOf(otherVals, 95),
    sharePct: totalMean > 0 ? (otherMean / totalMean) * 100 : 0
  };

  const kindMap = new Map<
    OpKind,
    {
      ops: number;
      plannedCpu: number;
      actualCpu: number;
      wantedBodies: number;
      bodies: number;
      topOp: string;
      topOpCpu: number;
    }
  >();
  const roomRows: RoomCpuRow[] = [];
  const allRows: Variance[] = [];
  let opsPlannedCpu = 0;
  let opsActualCpu = 0;

  for (const room of Object.keys(byRoom ?? {})) {
    const list = byRoom![room];
    if (!list || list.length === 0) continue;
    let rPlan = 0;
    let rAct = 0;
    let rBodies = 0;
    for (const v of list) {
      allRows.push(v);
      opsPlannedCpu += v.plannedCpu;
      opsActualCpu += v.cpu;
      rPlan += v.plannedCpu;
      rAct += v.cpu;
      rBodies += v.bodies;
      let acc = kindMap.get(v.kind);
      if (!acc) {
        acc = { ops: 0, plannedCpu: 0, actualCpu: 0, wantedBodies: 0, bodies: 0, topOp: "", topOpCpu: -1 };
        kindMap.set(v.kind, acc);
      }
      acc.ops += 1;
      acc.plannedCpu += v.plannedCpu;
      acc.actualCpu += v.cpu;
      acc.wantedBodies += v.wantedBodies;
      acc.bodies += v.bodies;
      if (v.cpu > acc.topOpCpu) {
        acc.topOpCpu = v.cpu;
        acc.topOp = `${room}:${v.id}`;
      }
    }
    roomRows.push({ room, plannedCpu: rPlan, actualCpu: rAct, bodies: rBodies, ops: list.length });
  }

  roomRows.sort((a, b) => b.actualCpu - a.actualCpu || b.plannedCpu - a.plannedCpu || a.room.localeCompare(b.room));

  const denomTotal = totalMean > 0 ? totalMean : opsActualCpu;
  const byKind: OpKindCpuRow[] = [];
  for (const [kind, acc] of kindMap.entries()) {
    if (acc.actualCpu <= 0 && acc.plannedCpu <= 0 && acc.bodies <= 0 && acc.wantedBodies <= 0) continue;
    byKind.push({
      kind,
      ops: acc.ops,
      plannedCpu: acc.plannedCpu,
      actualCpu: acc.actualCpu,
      ratio: acc.plannedCpu > 0 ? acc.actualCpu / acc.plannedCpu : 0,
      shareOfOpsPct: opsActualCpu > 0 ? (acc.actualCpu / opsActualCpu) * 100 : 0,
      shareOfTotalPct: denomTotal > 0 ? (acc.actualCpu / denomTotal) * 100 : 0,
      wantedBodies: acc.wantedBodies,
      bodies: acc.bodies,
      cpuPerBody: acc.bodies > 0 ? acc.actualCpu / acc.bodies : 0,
      topOp: acc.topOp,
      topOpCpu: Math.max(0, acc.topOpCpu)
    });
  }
  byKind.sort((a, b) => b.actualCpu - a.actualCpu || b.plannedCpu - a.plannedCpu || a.kind.localeCompare(b.kind));

  const effectiveTotal = totalMean > 0 ? totalMean : opsActualCpu;
  const cpuLeftForOps = limit > 0 ? cpuForOps(limit, effectiveTotal, allRows) : 0;

  return {
    ticks: samples.length,
    fromTick: samples.length > 0 ? samples[0].tick : 0,
    toTick: lastSample?.tick ?? 0,
    owned: lastSample?.owned ?? roomRows.length,
    awake: lastSample?.awake ?? roomRows.length,
    creeps: lastSample?.creeps ?? Math.round(roomRows.reduce((s, r) => s + r.bodies, 0)),
    replans: samples.reduce((s, x) => s + x.replans, 0),
    limit,
    bucketMin,
    bucketEnd,
    totalMean,
    totalP50,
    totalP95,
    totalMax,
    phases,
    opsPlannedCpu,
    opsActualCpu,
    opsRatio: opsPlannedCpu > 0 ? opsActualCpu / opsPlannedCpu : 0,
    cpuLeftForOps,
    byKind,
    topRooms: roomRows.slice(0, 8),
    resets: meta?.resets ?? 0,
    skippedTicks: meta?.skippedTicks ?? 0,
    errors: meta?.errors ?? 0
  };
}

export function formatCompactCpuLine(s: OpCpuBudgetSummary): string {
  const topKinds = s.byKind
    .slice(0, 4)
    .map(k => `${k.kind} ${k.actualCpu.toFixed(1)}/${k.plannedCpu.toFixed(1)}`)
    .join(", ");
  return (
    `[CPU] t${s.toTick} (${s.ticks}t) rooms=${s.awake}/${s.owned} creeps=${s.creeps} ` +
    `used=${s.totalMean.toFixed(1)}/${s.limit || "?"} (p95=${s.totalP95.toFixed(1)}, max=${s.totalMax.toFixed(1)}) ` +
    `bucket=${s.bucketMin}->${s.bucketEnd} ops=${s.opsActualCpu.toFixed(1)}/${s.opsPlannedCpu.toFixed(1)} ` +
    `resets=${s.resets} skips=${s.skippedTicks} err=${s.errors}` +
    (topKinds ? ` | ${topKinds}` : "")
  );
}

export function formatOpCpuBudgetReport(s: OpCpuBudgetSummary): string {
  const num = (v: number, w = 8, d = 2): string => v.toFixed(d).padStart(w);
  const pct = (v: number, w = 6): string => `${v.toFixed(1)}%`.padStart(w);
  const lines: string[] = [
    `=== Op CPU Budget Report (ticks=${s.ticks}, rooms=${s.awake}/${s.owned}, creeps=${s.creeps}, replans=${s.replans}) ===`,
    `Envelope: used mean=${s.totalMean.toFixed(2)}  p50=${s.totalP50.toFixed(2)}  p95=${s.totalP95.toFixed(
      2
    )}  max=${s.totalMax.toFixed(2)}  limit=${s.limit || "-"}  ` +
      `bucket=${s.bucketMin}->${s.bucketEnd}  cpuForOps=${s.cpuLeftForOps.toFixed(2)}  resets=${s.resets}  skips=${
        s.skippedTicks
      }  errors=${s.errors}`,
    "",
    `${"Tick Phase".padEnd(14)}  ${"mean".padStart(8)}  ${"p95".padStart(8)}  ${"share".padStart(6)}`,
    `${"-".repeat(14)}  ${"-".repeat(8)}  ${"-".repeat(8)}  ${"-".repeat(6)}`
  ];
  const phaseOrder = ["nodes", "placement", "plan", "ops", "empire", "traffic", "memory", "other"] as const;
  for (const name of phaseOrder) {
    const p = s.phases[name];
    lines.push(`${name.padEnd(14)}  ${num(p.mean, 8, 3)}  ${num(p.p95, 8, 3)}  ${pct(p.sharePct)}`);
  }
  lines.push(`${"total".padEnd(14)}  ${num(s.totalMean, 8, 3)}  ${num(s.totalP95, 8, 3)}  ${pct(100)}`);
  lines.push("");
  lines.push(
    `Op Ledger CPU: actual=${s.opsActualCpu.toFixed(2)} / planned=${s.opsPlannedCpu.toFixed(2)} ` +
      `(${s.opsRatio > 0 ? `${s.opsRatio.toFixed(2)}x` : "-"})`
  );
  lines.push(
    `${"Op Kind".padEnd(13)}  ${"plan CPU".padStart(8)}  ${"act CPU".padStart(8)}  ${"act/plan".padStart(8)}  ` +
      `${"op%".padStart(6)}  ${"tot%".padStart(6)}  ${"bodies (had/want)".padStart(17)}  ${"cpu/body".padStart(
        8
      )}  Top Op`
  );
  lines.push(
    `${"-".repeat(13)}  ${"-".repeat(8)}  ${"-".repeat(8)}  ${"-".repeat(8)}  ` +
      `${"-".repeat(6)}  ${"-".repeat(6)}  ${"-".repeat(17)}  ${"-".repeat(8)}  ${"-".repeat(24)}`
  );
  for (const row of s.byKind) {
    const ratioStr = row.plannedCpu > 0 ? `${row.ratio.toFixed(2)}x`.padStart(8) : "-".padStart(8);
    const staffStr = `${row.bodies.toFixed(1)}/${row.wantedBodies.toFixed(1)}`.padStart(17);
    const perBody = row.bodies > 0 ? num(row.cpuPerBody, 8, 3) : "-".padStart(8);
    lines.push(
      `${row.kind.padEnd(13)}  ${num(row.plannedCpu)}  ${num(row.actualCpu)}  ${ratioStr}  ` +
        `${pct(row.shareOfOpsPct)}  ${pct(row.shareOfTotalPct)}  ${staffStr}  ${perBody}  ${
          row.topOp
        } (${row.topOpCpu.toFixed(2)})`
    );
  }
  if (s.topRooms.length > 0) {
    lines.push("");
    lines.push(
      "Top Rooms by Op CPU/t: " +
        s.topRooms
          .slice(0, 6)
          .map(r => `${r.room} ${r.actualCpu.toFixed(2)}/${r.plannedCpu.toFixed(2)} (${r.bodies.toFixed(0)}b)`)
          .join(" | ")
    );
  }
  return lines.join("\n");
}

let booted = false;
let windowSamples: CpuTickSample[] = [];
let pendingSegmentLines: string[] = [];

export function resetCpuTelemetryState(): void {
  booted = false;
  windowSamples = [];
  pendingSegmentLines = [];
}

export function getRecentCpuSamples(): readonly CpuTickSample[] {
  return windowSamples;
}

function toWindowRecord(summary: OpCpuBudgetSummary): OpsCpuWindowRecord {
  const kinds: Record<string, [number, number, number]> = {};
  for (const row of summary.byKind.slice(0, 12)) {
    kinds[row.kind] = [r2(row.plannedCpu), r2(row.actualCpu), r2(row.bodies)];
  }
  return {
    t: summary.toTick,
    n: summary.ticks,
    own: summary.owned,
    awk: summary.awake,
    cr: summary.creeps,
    rpl: summary.replans,
    lim: summary.limit,
    bMin: Math.round(summary.bucketMin),
    bEnd: Math.round(summary.bucketEnd),
    mean: r2(summary.totalMean),
    p95: r2(summary.totalP95),
    max: r2(summary.totalMax),
    opPlan: r2(summary.opsPlannedCpu),
    opAct: r2(summary.opsActualCpu),
    ph: {
      mem: r3(summary.phases.memory.mean),
      nod: r3(summary.phases.nodes.mean),
      plc: r3(summary.phases.placement.mean),
      pln: r3(summary.phases.plan.mean),
      ops: r3(summary.phases.ops.mean),
      emp: r3(summary.phases.empire.mean),
      trf: r3(summary.phases.traffic.mean),
      oth: r3(summary.phases.other.mean)
    },
    kinds,
    rooms: summary.topRooms.slice(0, 6).map(r => [r.room, r2(r.plannedCpu), r2(r.actualCpu)])
  };
}

function flushCpuSegment(rawMemory?: { segments?: Record<number, string | undefined> }): boolean {
  if (!rawMemory?.segments) return false;
  const hasLoaded =
    Object.prototype.hasOwnProperty.call(rawMemory.segments, CPU_LOG_SEGMENT) &&
    rawMemory.segments[CPU_LOG_SEGMENT] !== undefined;
  if (!hasLoaded) return true;
  if (pendingSegmentLines.length === 0) return false;
  const existing = rawMemory.segments[CPU_LOG_SEGMENT] ?? "";
  const combined = existing ? [...existing.split("\n"), ...pendingSegmentLines] : [...pendingSegmentLines];
  pendingSegmentLines = [];
  let out = combined.join("\n");
  while (out.length > CPU_SEGMENT_MAX_BYTES && combined.length > 1) {
    combined.shift();
    out = combined.join("\n");
  }
  rawMemory.segments[CPU_LOG_SEGMENT] = out.slice(0, CPU_SEGMENT_MAX_BYTES);
  return false;
}

export function recordCpuTelemetryTick(opts: {
  tick: number;
  previousLastTick?: number;
  sample: CpuTickSample;
  byRoom: Record<string, Variance[]> | undefined;
  ledgers?: Record<string, RoomLedger>;
  memory: { opsCpu?: OpsCpuMemory };
  rawMemory?: { segments?: Record<number, string | undefined> };
  windowSize?: number;
  loopErrors?: readonly CpuLoopError[];
  emitConsole?: boolean;
}): { needsSegmentActive: boolean; closedSummary?: OpCpuBudgetSummary } {
  const {
    tick,
    previousLastTick,
    sample,
    byRoom,
    ledgers,
    memory,
    rawMemory,
    windowSize = DEFAULT_CPU_WINDOW,
    loopErrors,
    emitConsole = false
  } = opts;

  const state: OpsCpuMemory =
    memory.opsCpu ??
    (memory.opsCpu = {
      resets: 0,
      lastBoot: tick,
      bootCpu: r2(sample.total),
      skippedTicks: 0,
      recentSkips: [],
      errors: []
    });

  if (!booted) {
    booted = true;
    state.resets = (state.resets ?? 0) + 1;
    state.lastBoot = tick;
    state.bootCpu = r2(sample.total);
  }

  if (typeof previousLastTick === "number" && tick > previousLastTick + 1) {
    const skipped = tick - previousLastTick - 1;
    state.skippedTicks = (state.skippedTicks ?? 0) + skipped;
    state.recentSkips = [
      ...(state.recentSkips ?? []),
      { from: previousLastTick + 1, count: skipped, bucket: Math.round(sample.bucket) }
    ].slice(-MAX_RING_ENTRIES);
  }

  if (loopErrors && loopErrors.length > 0) {
    state.errors = [...(state.errors ?? []), ...loopErrors].slice(-MAX_RING_ENTRIES);
  }

  windowSamples.push(sample);
  let closedSummary: OpCpuBudgetSummary | undefined;
  if (windowSamples.length >= Math.max(1, windowSize)) {
    const snap = varianceSnapshot(byRoom, ledgers);
    closedSummary = summarizeOpCpuBudget(snap, windowSamples, {
      limit: sample.limit,
      resets: state.resets,
      skippedTicks: state.skippedTicks,
      errors: state.errors.length
    });
    const rec = toWindowRecord(closedSummary);
    state.window = rec;
    pendingSegmentLines.push(JSON.stringify(rec));
    if (pendingSegmentLines.length > 50) pendingSegmentLines = pendingSegmentLines.slice(-50);
    if (emitConsole) console.log(formatCompactCpuLine(closedSummary));
    windowSamples = [];
  }

  const needsSegmentActive = flushCpuSegment(rawMemory);
  return { needsSegmentActive, closedSummary };
}
