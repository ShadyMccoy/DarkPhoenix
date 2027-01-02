import { compoundFallbackCost, labTicks } from "./trade";
import { CREEP_LIFE } from "../primitives";
import type { EnergyDemand } from "./types";
import type { Market } from "./worth";
import { UpgradeBoost } from "../sizing";

export interface EnergyDemandInput {
  rcl: number;
  labs: number;
  hasTerminal: boolean;
  ownEnergyEt: number;
  hasStorage?: boolean;
  links?: number;
  spawns?: number;
  rclProgress?: number;
  rclProgressTotal?: number;
  storedEnergy?: number;
  openMilestoneBuildProgress?: number;
  climbingNeighbors?: number;
  milestoneTargetRcl?: number;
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
const MILESTONE_HORIZON = 25000;
const MILESTONE_RESERVE_ENERGY = 30000;
const MIN_MILESTONE_ENERGY_DENOM = 60000;
const MAX_MILESTONE_BONUS = 0.45;

export function unlockBuildBill(targetRcl: number): number {
  switch (targetRcl) {
    case 2:
      return 15000;
    case 3:
      return 25000;
    case 4:
      return 50000;
    case 5:
      return 40000;
    case 6:
      return 250000;
    case 7:
      return 165000;
    case 8:
      return 215000;
    default:
      return 0;
  }
}

export function milestoneUnlockGainEt(targetRcl: number, climbingNeighbors = 0): number {
  const n = Math.max(0, climbingNeighbors);
  switch (targetRcl) {
    case 2:
      return 1.5;
    case 3:
      return 2.0;
    case 4:
      return 3.5;
    case 5:
      return 3.0;
    case 6:
      return 4.0 + 1.5 * n;
    case 7:
      return 5.0 + 1.0 * n;
    case 8:
      return 2.5;
    default:
      return 0;
  }
}

export function milestoneComplete(
  targetRcl: number,
  state: Pick<
    EnergyDemandInput,
    "rcl" | "hasTerminal" | "labs" | "spawns" | "hasStorage" | "links" | "openMilestoneBuildProgress"
  >
): boolean {
  if (state.rcl < targetRcl) return false;
  if ((state.openMilestoneBuildProgress ?? 0) > 0) return false;
  if (targetRcl === 4) return state.hasStorage ?? true;
  if (targetRcl === 5) return (state.links ?? 2) >= 2;
  if (targetRcl === 6) return state.hasTerminal && state.labs >= 3;
  if (targetRcl === 7) return (state.spawns ?? 1) >= 2 && state.labs >= 6;
  if (targetRcl >= 8) return (state.spawns ?? 1) >= 3 && state.labs >= 10;
  return true;
}

function computeLabBoostDemand(
  input: EnergyDemandInput,
  baseValue: number
): { valuePerEnergy: number; neededEt: number; capEt: number } | null {
  if (input.rcl < 6 || input.rcl >= 8 || input.labs < 3 || !input.hasTerminal) return null;
  const compound = input.compound ?? "GH";
  const ticksPer1k = labTicks(compound, 1000, {}, input.labs);
  if (!Number.isFinite(ticksPer1k) || ticksPer1k <= 0) return null;
  const maxBoostedParts = (1000 / ticksPer1k) * (CREEP_LIFE / LAB_BOOST_MINERAL);
  const activeParts = Math.min(maxBoostedParts, input.demandWorkParts ?? maxBoostedParts);
  if (activeParts <= 0) return null;

  const boostMult = BOOSTS.work[compound]?.upgradeController ?? 1;
  const labEnergyPerPart = LAB_BOOST_ENERGY / CREEP_LIFE;
  const mineralEnergyPerPart = input.market
    ? (LAB_BOOST_MINERAL * compoundFallbackCost(compound, input.market)) / CREEP_LIFE
    : 0;
  const totalEnergyPerPart = 1 + labEnergyPerPart + mineralEnergyPerPart;
  const valuePerEnergy = (boostMult * baseValue) / totalEnergyPerPart;
  if (valuePerEnergy <= baseValue) return null;
  const neededEt = activeParts * totalEnergyPerPart;
  const capEt = Math.max(0, neededEt - Math.max(0, input.ownEnergyEt));
  return { valuePerEnergy, neededEt, capEt };
}

function computeMilestoneDemand(input: EnergyDemandInput, baseValue: number): EnergyDemand | null {
  if (input.rcl < 1 || input.rcl >= 8) return null;
  const openBuild = Math.max(0, input.openMilestoneBuildProgress ?? 0);
  const hasProgress = input.rclProgressTotal !== undefined && input.rclProgressTotal > 0;

  if (input.milestoneTargetRcl !== undefined && !hasProgress && openBuild <= 0) {
    if (milestoneComplete(input.milestoneTargetRcl, input)) return null;
    const value = Math.max(baseValue, input.milestoneValuePerEnergy ?? DEFAULT_MILESTONE_VALUE);
    const overrideCapEt = Math.max(0, input.milestoneCapEt ?? DEFAULT_MILESTONE_CAP_ET);
    return overrideCapEt > 0 && value > baseValue ? { valuePerEnergy: value, capEt: overrideCapEt } : null;
  }

  let targetRcl: number;
  let remEnergy: number;
  if (openBuild > 0) {
    targetRcl = input.milestoneTargetRcl ?? input.rcl;
    remEnergy = openBuild;
  } else if (hasProgress) {
    targetRcl = input.rcl + 1;
    const cpRem = Math.max(0, input.rclProgressTotal! - Math.max(0, input.rclProgress ?? 0));
    remEnergy = cpRem / Math.max(0.1, baseValue) + unlockBuildBill(targetRcl);
  } else {
    return null;
  }

  const excessStored = Math.max(0, (input.storedEnergy ?? 0) - MILESTONE_RESERVE_ENERGY);
  const unfunded = remEnergy - excessStored;
  if (unfunded <= 0 || remEnergy <= 0) return null;

  const gainEt = milestoneUnlockGainEt(targetRcl, input.climbingNeighbors ?? 0);
  if (gainEt <= 0) return null;
  const rawBonus = (gainEt * MILESTONE_HORIZON) / Math.max(MIN_MILESTONE_ENERGY_DENOM, remEnergy);
  const scarcity = Math.min(1, unfunded / Math.max(1, remEnergy));
  const smoothBonus = (MAX_MILESTONE_BONUS * rawBonus) / (MAX_MILESTONE_BONUS + rawBonus);
  const bonus = smoothBonus * scarcity;
  if (bonus <= 1e-6) return null;

  const burnLimitEt = targetRcl <= 3 ? 20 : targetRcl <= 4 ? 25 : 35;
  const absorbCapEt =
    openBuild > 0
      ? Math.min(DEFAULT_MILESTONE_CAP_ET, unfunded / 500)
      : Math.min(
          DEFAULT_MILESTONE_CAP_ET,
          Math.max(0, burnLimitEt - Math.max(0, input.ownEnergyEt)),
          unfunded / CREEP_LIFE
        );
  const capEt = input.milestoneCapEt ?? Math.max(0, absorbCapEt);
  if (capEt <= 0) return null;
  return {
    valuePerEnergy: input.milestoneValuePerEnergy ?? baseValue + bonus,
    capEt
  };
}

export function roomOwnEnergyValue(input: EnergyDemandInput): number {
  const baseValue = input.baseValue ?? DEFAULT_BASE_VALUE;
  if (input.rcl >= 8) return 0;
  const lab = computeLabBoostDemand(input, baseValue);
  const labOwnVal = lab && input.ownEnergyEt <= lab.neededEt ? lab.valuePerEnergy : baseValue;
  const ms = computeMilestoneDemand({ ...input, ownEnergyEt: 0 }, baseValue);
  return Math.max(baseValue, labOwnVal, ms?.valuePerEnergy ?? baseValue);
}

export function roomEnergyDemand(input: EnergyDemandInput): EnergyDemand {
  const baseValue = input.baseValue ?? DEFAULT_BASE_VALUE;
  if (input.rcl >= 8) return { valuePerEnergy: 0, capEt: 0 };

  const lab = computeLabBoostDemand(input, baseValue);
  const ms = computeMilestoneDemand(input, baseValue);

  const labDemand = lab && lab.capEt > 0 ? { valuePerEnergy: lab.valuePerEnergy, capEt: lab.capEt } : null;
  if (labDemand && ms) {
    return labDemand.valuePerEnergy >= ms.valuePerEnergy ? labDemand : ms;
  }
  if (labDemand) return labDemand;
  if (ms) return ms;
  return { valuePerEnergy: baseValue, capEt: 0 };
}
