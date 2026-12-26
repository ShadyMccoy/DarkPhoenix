import type { OpKind } from "./contract";
import type { Variance } from "./ledger";

type Measured = Pick<Variance, "kind" | "bodies" | "wantedBodies" | "cpu" | "plannedCpu">;

/** CPU a body really used over what its score says, per kind, as the ledger measured it. */
export type CpuRatios = Partial<Record<OpKind, number>>;

export function cpuRatios(seen: Measured[]): CpuRatios {
  const sums: Partial<Record<OpKind, { used: number; scored: number }>> = {};
  for (const { kind, bodies, wantedBodies, cpu, plannedCpu } of seen) {
    const scored = wantedBodies > 0 ? (plannedCpu / wantedBodies) * bodies : 0;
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
