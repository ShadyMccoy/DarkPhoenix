import { CREEP_LIFE } from "../primitives";
import { UpgradeBoost } from "../sizing";
import { compoundFallbackCost, labTicks } from "./trade";
import type { EnergyDemand } from "./types";
import type { Market } from "./worth";

export interface EnergyDemandInput {
  rcl: number;
  labs: number;
  hasTerminal: boolean;
  ownEnergyEt: number;
  spawns?: number;
  openMilestoneBuildProgress?: number;
  milestoneTargetRcl?: 6 | 7;
  milestoneValuePerEnergy?: number;
  milestoneCapEt?: number;
  compound?: UpgradeBoost;
  demandWorkParts?: number;
  market?: Market;
  baseValue?: number;
}

const DEFAULT_BASE_VALUE = 0.91;
const DEFAULT_MILESTONE_CAP_ET = 15;
const DEFAULT_MILESTONE_VALUE = 1.25;

export function milestoneComplete(
  targetRcl: 6 | 7,
  state: Pick<EnergyDemandInput, "rcl" | "hasTerminal" | "labs" | "spawns">
): boolean {
  if (state.rcl < targetRcl) return false;
  if (targetRcl === 6) return state.hasTerminal && state.labs >= 3;
  return (state.spawns ?? 1) >= 2 && state.labs >= 6;
}

export function roomEnergyDemand(input: EnergyDemandInput): EnergyDemand {
  const baseValue = input.baseValue ?? DEFAULT_BASE_VALUE;
  if (input.rcl >= 8) return { valuePerEnergy: 0, capEt: 0 };

  if (input.milestoneTargetRcl && !milestoneComplete(input.milestoneTargetRcl, input)) {
    const value = Math.max(baseValue, input.milestoneValuePerEnergy ?? DEFAULT_MILESTONE_VALUE);
    const capEt = Math.max(0, input.milestoneCapEt ?? DEFAULT_MILESTONE_CAP_ET);
    if (capEt > 0 && value > baseValue) {
      return { valuePerEnergy: value, capEt };
    }
  }

  if (input.rcl < 6 || input.labs < 3 || !input.hasTerminal) {
    return { valuePerEnergy: baseValue, capEt: 0 };
  }
  const compound = input.compound ?? "GH";
  const ticksPer1k = labTicks(compound, 1000, {}, input.labs);
  if (!Number.isFinite(ticksPer1k) || ticksPer1k <= 0) {
    return { valuePerEnergy: baseValue, capEt: 0 };
  }
  const maxBoostedParts = (1000 / ticksPer1k) * (CREEP_LIFE / LAB_BOOST_MINERAL);
  const activeParts = Math.min(maxBoostedParts, input.demandWorkParts ?? maxBoostedParts);
  if (activeParts <= 0) return { valuePerEnergy: baseValue, capEt: 0 };

  const boostMult = BOOSTS.work[compound]?.upgradeController ?? 1;
  const labEnergyPerPart = LAB_BOOST_ENERGY / CREEP_LIFE;
  const mineralEnergyPerPart = input.market
    ? (LAB_BOOST_MINERAL * compoundFallbackCost(compound, input.market)) / CREEP_LIFE
    : 0;
  const totalEnergyPerPart = 1 + labEnergyPerPart + mineralEnergyPerPart;
  const neededEt = activeParts * totalEnergyPerPart;
  const shortfallEt = Math.max(0, neededEt - Math.max(0, input.ownEnergyEt));
  if (shortfallEt <= 0) return { valuePerEnergy: baseValue, capEt: 0 };

  const valuePerEnergy = (boostMult * baseValue) / totalEnergyPerPart;
  if (valuePerEnergy <= baseValue) return { valuePerEnergy: baseValue, capEt: 0 };
  return { valuePerEnergy, capEt: shortfallEt };
}
