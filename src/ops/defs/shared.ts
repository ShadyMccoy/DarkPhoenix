export const PLAN_INTERVAL = 25;
export const DEAL_CPU = 0.2;

export function nowCpu(): number {
  return Game.cpu.getUsed();
}
