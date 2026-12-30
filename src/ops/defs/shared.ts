export const PLAN_INTERVAL = 25;
export const DEAL_CPU = 0.2;
export const INTENT_CPU = 0.2;
export const RELAY_SHOT_MIN = 600;

export function nowCpu(): number {
  return Game.cpu.getUsed();
}

export function range(ax: number, ay: number, bx: number, by: number): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

export const haulPath = (i: { supply: { at: string }; toNodeId: string }): string => `${i.supply.at}->${i.toNodeId}`;

export const boostOf = (p: BodyPartDefinition): Record<string, number> =>
  p.boost && typeof BOOSTS !== "undefined"
    ? (BOOSTS as Record<string, Record<string, Record<string, number>>>)[p.type]?.[p.boost] ?? {}
    : {};
