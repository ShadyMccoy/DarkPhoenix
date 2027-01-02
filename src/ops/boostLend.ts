import {
  AttackBoost,
  BoostProfile,
  BuildBoost,
  HealBoost,
  MoveBoost,
  UpgradeBoost,
  boostMult,
  boostedBuildRate,
  builderBodyFor,
  upgraderBody
} from "../sizing";
import { BoostDose, boostNetGainEt } from "./trade";
import {
  CLAIM_PART_COST,
  CREEP_LIFE,
  FIGHT_PART_COST,
  PART_COST,
  WorkmanShape,
  bodyCost,
  buildRate,
  partCount,
  walkPace
} from "../primitives";
import { Market } from "./worth";
import { roomLinearDistance } from "./boostShare";

export type BoostLendKind = "upgrade" | "build";
export type LendCompound = UpgradeBoost | BuildBoost;
export type LendBodyShape = WorkmanShape & { attack?: number; heal?: number; claim?: number };

export const UPGRADE_BOOSTS: readonly UpgradeBoost[] = ["XGH2O", "GH2O", "GH"];
export const BUILD_BOOSTS: readonly BuildBoost[] = ["XLH2O", "LH2O", "LH"];
export const ATTACK_BOOSTS: readonly AttackBoost[] = ["XUH2O", "UH2O", "UH"];
export const HEAL_BOOSTS: readonly HealBoost[] = ["XLHO2", "LHO2", "LO"];
export const MOVE_BOOSTS: readonly MoveBoost[] = ["XZHO2", "ZHO2", "ZO"];
export const DEFAULT_MAX_LEND_DIST = 2;
export const DEFAULT_MIN_DONOR_RCL = 6;
export const DEFAULT_MIN_DONOR_ENERGY_CAP = 2300;
export const DEFAULT_MIN_RECIPIENT_FLOW_ET = 5;
export const DEFAULT_MIN_MAJOR_SITE_PROGRESS = 10000;
export const DEFAULT_BUILD_SUPPLY_DIST = 4;
export const DEFAULT_BUILD_ENERGY_ET = 15;
export const DEFAULT_TILES_PER_ROOM = 50;
export const DEFAULT_MAX_WORK_PER_CREEP = 15;
export const DEFAULT_MAX_CREEPS_PER_ORDER = 3;

const DEFAULT_MINERAL_PER_PART = 30;
const DEFAULT_ENERGY_PER_PART = 20;
const FLOAT_EPS = 1e-12;
const GAIN_EPS = 1e-9;

export interface LendRoomState {
  room: string;
  rcl: number;
  owned?: boolean;
  hasLabs?: boolean;
  labCount?: number;
  hasTerminal?: boolean;
  energyCapacity?: number;
  upgradeFlowEt?: number;
  existingLentWork?: number;
  existingLentBuildWork?: number;
  buildRemainingProgress?: number;
  buildStructureType?: StructureConstant;
  buildEnergyEt?: number;
  buildSupplyDist?: number;
  buildSiteWalk?: number;
  maxBuildWork?: number;
  spawnSparePartsEt?: number;
  stock?: Partial<Record<ResourceConstant, number>>;
  ownReserve?: Partial<Record<LendCompound, number>>;
  ownUpgradeWork?: number;
  ownBuildWork?: number;
  energyAvailable?: number;
  energyReserve?: number;
  allowDonate?: boolean;
  allowReceive?: boolean;
  ctrlWalk?: number;
}

export interface BoostLendOrder {
  kind?: BoostLendKind;
  donorRoom: string;
  recipientRoom: string;
  compound: LendCompound;
  body: WorkmanShape;
  count: number;
  range: number;
  walk: number;
  activeLife: number;
  mineralCost: number;
  energyCost: number;
  spawnPartsEt: number;
  extraOutputEt: number;
  billSavingsEt: number;
  mineralCostEt: number;
  labEnergyEt: number;
  netGainEt: number;
}

export interface PlanBoostLendsOptions {
  maxRoomDist?: number;
  minDonorRcl?: number;
  minDonorEnergyCap?: number;
  minRecipientFlowEt?: number;
  minMajorSiteProgress?: number;
  tilesPerRoom?: number;
  maxWorkPerCreep?: number;
  maxCreepsPerOrder?: number;
  mineralCosts?: Partial<Record<LendCompound, number>>;
  market?: Market;
  credit?: number;
  distance?: (fromRoom: string, toRoom: string) => number;
  walkTiles?: (fromRoom: string, toRoom: string, range: number) => number;
}

interface DonorTracker {
  room: LendRoomState;
  energyCapacity: number;
  stockLeft: Record<LendCompound, number>;
  spawnLeft: number;
  energyLeft: number | null;
  energyReserve: number;
}

interface RecipientTracker {
  room: LendRoomState;
  energyCapacity: number;
  remainingWork: number;
}

interface BuildRecipientTracker {
  room: LendRoomState;
  energyCapacity: number;
  remainingProgress: number;
  priority: number;
  energyEt: number;
  supplyDist: number;
  remainingBuildWork: number;
  singleCreepCap: boolean;
}

interface Candidate {
  donor: DonorTracker;
  recipient: RecipientTracker;
  order: BoostLendOrder;
  tier: number;
}

interface BuildCandidate {
  donor: DonorTracker;
  recipient: BuildRecipientTracker;
  order: BoostLendOrder;
  tier: number;
}

function readNonNeg(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function readNonNegFloor(value: number | undefined): number {
  return Math.floor(readNonNeg(value));
}

export function labBoostMineralPerPart(): number {
  return typeof LAB_BOOST_MINERAL === "number" ? LAB_BOOST_MINERAL : DEFAULT_MINERAL_PER_PART;
}

export function labBoostEnergyPerPart(): number {
  return typeof LAB_BOOST_ENERGY === "number" ? LAB_BOOST_ENERGY : DEFAULT_ENERGY_PER_PART;
}

export function defaultEnergyCapForRcl(rcl: number): number {
  if (rcl >= 8) return 12900;
  if (rcl >= 7) return 5600;
  if (rcl >= 6) return 2300;
  if (rcl >= 5) return 1800;
  if (rcl >= 4) return 1300;
  if (rcl >= 3) return 800;
  if (rcl >= 2) return 550;
  return 300;
}

export function lendCreepCost(body: LendBodyShape): number {
  return (
    bodyCost(body) +
    (body.attack ?? 0) * FIGHT_PART_COST.attack +
    (body.heal ?? 0) * FIGHT_PART_COST.heal +
    (body.claim ?? 0) * CLAIM_PART_COST
  );
}

export function lendPartCount(body: LendBodyShape): number {
  return partCount(body) + (body.attack ?? 0) + (body.heal ?? 0) + (body.claim ?? 0);
}

export function lendActiveLife(body: LendBodyShape, walk: number): number {
  return CREEP_LIFE - walk * walkPace(body);
}

export function lendBoostDoses(body: LendBodyShape, boost?: BoostProfile): BoostDose[] {
  if (!boost) return [];
  const doses: BoostDose[] = [];
  const add = (mineral: string | undefined, parts: number | undefined): void => {
    if (mineral && parts && parts > 0) doses.push({ mineral, parts });
  };
  add(boost.upgrade ?? boost.build ?? boost.harvest, body.work);
  add(boost.carry, body.carry);
  add(boost.move, body.move);
  add(boost.attack, body.attack);
  add(boost.heal, body.heal);
  return doses;
}

export function siteLendPriority(type?: StructureConstant): number {
  if (type === "spawn") return 4;
  if (type === "storage") return 3;
  if (type === "terminal") return 2;
  if (type === "lab") return 1;
  return 0;
}

export function donorCompoundReserve(
  room: { ownReserve?: Partial<Record<string, number>>; ownUpgradeWork?: number; ownBuildWork?: number },
  compound: string,
  perPart: number,
  kind?: BoostLendKind
): number {
  const explicit = room.ownReserve?.[compound];
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit >= 0) {
    return Math.ceil(explicit);
  }
  const ownWork =
    kind === "build" ? readNonNeg(room.ownBuildWork) : kind === "upgrade" ? readNonNeg(room.ownUpgradeWork) : 0;
  return ownWork > 0 ? Math.ceil(ownWork * perPart) : 0;
}

export function plainBodyCostForWork(recipientCap: number, work: number): number {
  const local = upgraderBody(recipientCap, work, 0);
  if (local && local.work > 0) return work * (bodyCost(local) / local.work);
  return work * PART_COST.work + PART_COST.carry + PART_COST.move;
}

export function plainBodyPartsForWork(recipientCap: number, work: number): number {
  const local = upgraderBody(recipientCap, work, 0);
  if (local && local.work > 0) return work * (partCount(local) / local.work);
  return work + 2;
}

export function plainBuilderCostForWork(
  recipientCap: number,
  supplyDist: number,
  energyEt: number,
  work: number
): number {
  const local = builderBodyFor(recipientCap, supplyDist, energyEt, 0);
  if (local && local.work > 0) return work * (bodyCost(local) / local.work);
  return work * PART_COST.work + PART_COST.carry + PART_COST.move;
}

export function plainBuilderPartsForWork(
  recipientCap: number,
  supplyDist: number,
  energyEt: number,
  work: number
): number {
  const local = builderBodyFor(recipientCap, supplyDist, energyEt, 0);
  if (local && local.work > 0) return work * (partCount(local) / local.work);
  return work + 2;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isBetterCandidate(next: Candidate, best: Candidate | null): boolean {
  if (!best) return true;
  const gainDiff = next.order.netGainEt - best.order.netGainEt;
  if (Math.abs(gainDiff) > GAIN_EPS) return gainDiff > 0;
  if (next.order.range !== best.order.range) return next.order.range < best.order.range;
  if (next.tier !== best.tier) return next.tier < best.tier;
  const destCmp = compareStrings(next.order.recipientRoom, best.order.recipientRoom);
  if (destCmp !== 0) return destCmp < 0;
  return compareStrings(next.order.donorRoom, best.order.donorRoom) < 0;
}

function isBetterBuildCandidate(next: BuildCandidate, best: BuildCandidate | null): boolean {
  if (!best) return true;
  if (next.recipient.priority !== best.recipient.priority) {
    return next.recipient.priority > best.recipient.priority;
  }
  const gainDiff = next.order.netGainEt - best.order.netGainEt;
  if (Math.abs(gainDiff) > GAIN_EPS) return gainDiff > 0;
  if (next.order.range !== best.order.range) return next.order.range < best.order.range;
  if (next.tier !== best.tier) return next.tier < best.tier;
  const destCmp = compareStrings(next.order.recipientRoom, best.order.recipientRoom);
  if (destCmp !== 0) return destCmp < 0;
  return compareStrings(next.order.donorRoom, best.order.donorRoom) < 0;
}

function buildDonorTrackers(
  rooms: readonly LendRoomState[],
  minDonorRcl: number,
  minDonorEnergyCap: number
): DonorTracker[] {
  const donors: DonorTracker[] = [];
  for (const room of rooms) {
    if (room.owned === false || room.allowDonate === false) continue;
    if (room.rcl < minDonorRcl) continue;
    if (room.hasLabs !== true) continue;
    if (room.labCount !== undefined && room.labCount < 3) continue;
    if (room.hasTerminal === false) continue;
    const energyCapacity = readNonNeg(room.energyCapacity);
    if (energyCapacity < minDonorEnergyCap) continue;
    const spawnLeft = readNonNeg(room.spawnSparePartsEt);
    if (spawnLeft <= 0) continue;
    const energyLeft =
      typeof room.energyAvailable === "number" && Number.isFinite(room.energyAvailable)
        ? Math.max(0, room.energyAvailable)
        : null;
    donors.push({
      room,
      energyCapacity,
      stockLeft: {
        XGH2O: readNonNegFloor(room.stock?.XGH2O),
        GH2O: readNonNegFloor(room.stock?.GH2O),
        GH: readNonNegFloor(room.stock?.GH),
        XLH2O: readNonNegFloor(room.stock?.XLH2O),
        LH2O: readNonNegFloor(room.stock?.LH2O),
        LH: readNonNegFloor(room.stock?.LH)
      },
      spawnLeft,
      energyLeft,
      energyReserve: readNonNeg(room.energyReserve)
    });
  }
  return donors;
}

function buildRecipientTrackers(rooms: readonly LendRoomState[], minRecipientFlowEt: number): RecipientTracker[] {
  const recipients: RecipientTracker[] = [];
  const minRemainingWork = Math.min(2, minRecipientFlowEt);
  for (const room of rooms) {
    if (room.owned === false || room.allowReceive === false) continue;
    if (room.rcl >= 6 && room.hasLabs === true) continue;
    const flow = readNonNeg(room.upgradeFlowEt);
    if (flow < minRecipientFlowEt) continue;
    const remainingWork = Math.max(0, Math.floor(flow) - readNonNegFloor(room.existingLentWork));
    if (remainingWork < minRemainingWork) continue;
    const energyCapacity =
      room.energyCapacity !== undefined ? readNonNeg(room.energyCapacity) : defaultEnergyCapForRcl(room.rcl);
    recipients.push({ room, energyCapacity, remainingWork });
  }
  return recipients;
}

function buildBuildRecipientTrackers(
  rooms: readonly LendRoomState[],
  minMajorSiteProgress: number
): BuildRecipientTracker[] {
  const recipients: BuildRecipientTracker[] = [];
  for (const room of rooms) {
    if (room.owned === false || room.allowReceive === false) continue;
    if (room.rcl >= 6 && room.hasLabs === true) continue;
    const remainingProgress = readNonNeg(room.buildRemainingProgress);
    if (remainingProgress < minMajorSiteProgress) continue;
    const existingBuild = readNonNegFloor(room.existingLentBuildWork);
    const singleCreepCap = room.maxBuildWork === undefined;
    const remainingBuildWork =
      room.maxBuildWork !== undefined
        ? Math.max(0, Math.floor(readNonNeg(room.maxBuildWork)) - existingBuild)
        : existingBuild > 0
        ? 0
        : Infinity;
    if (remainingBuildWork <= 0) continue;
    const energyCapacity =
      room.energyCapacity !== undefined ? readNonNeg(room.energyCapacity) : defaultEnergyCapForRcl(room.rcl);
    const energyEt = readNonNeg(room.buildEnergyEt) || DEFAULT_BUILD_ENERGY_ET;
    const supplyDist = readNonNeg(room.buildSupplyDist) || DEFAULT_BUILD_SUPPLY_DIST;
    recipients.push({
      room,
      energyCapacity,
      remainingProgress,
      priority: siteLendPriority(room.buildStructureType),
      energyEt,
      supplyDist,
      remainingBuildWork,
      singleCreepCap
    });
  }
  return recipients;
}

export function planBoostLends(rooms: readonly LendRoomState[], options: PlanBoostLendsOptions = {}): BoostLendOrder[] {
  const maxRoomDist = options.maxRoomDist ?? DEFAULT_MAX_LEND_DIST;
  const minDonorRcl = options.minDonorRcl ?? DEFAULT_MIN_DONOR_RCL;
  const minDonorEnergyCap = options.minDonorEnergyCap ?? DEFAULT_MIN_DONOR_ENERGY_CAP;
  const minRecipientFlowEt = options.minRecipientFlowEt ?? DEFAULT_MIN_RECIPIENT_FLOW_ET;
  const tilesPerRoom = options.tilesPerRoom ?? DEFAULT_TILES_PER_ROOM;
  const maxWorkPerCreep = options.maxWorkPerCreep ?? DEFAULT_MAX_WORK_PER_CREEP;
  const maxCreepsPerOrder = options.maxCreepsPerOrder ?? DEFAULT_MAX_CREEPS_PER_ORDER;
  const distance = options.distance ?? roomLinearDistance;
  const perPartMineral = labBoostMineralPerPart();
  const perPartEnergy = labBoostEnergyPerPart();
  const minRemainingWork = Math.min(2, minRecipientFlowEt);

  const donors = buildDonorTrackers(rooms, minDonorRcl, minDonorEnergyCap);
  const recipients = buildRecipientTrackers(rooms, minRecipientFlowEt);
  if (
    donors.length === 0 ||
    recipients.length === 0 ||
    maxRoomDist <= 0 ||
    maxWorkPerCreep <= 0 ||
    maxCreepsPerOrder <= 0
  ) {
    return [];
  }

  const orders: BoostLendOrder[] = [];
  const mineralCosts: Record<string, number> | undefined = options.mineralCosts
    ? { ...(options.mineralCosts as Record<string, number>) }
    : undefined;

  for (;;) {
    let best: Candidate | null = null;

    for (const recipient of recipients) {
      if (recipient.remainingWork < minRemainingWork) continue;
      for (const donor of donors) {
        if (donor.room.room === recipient.room.room || donor.spawnLeft <= 0) continue;
        const range = distance(donor.room.room, recipient.room.room);
        if (!Number.isFinite(range) || range <= 0 || range > maxRoomDist) continue;
        const walk = options.walkTiles
          ? options.walkTiles(donor.room.room, recipient.room.room, range)
          : range * tilesPerRoom + readNonNeg(recipient.room.ctrlWalk);
        if (!Number.isFinite(walk) || walk < 0) continue;
        const usableEnergy = donor.energyLeft === null ? Infinity : Math.max(0, donor.energyLeft - donor.energyReserve);
        const maxWorkByEnergy = Math.floor(usableEnergy / perPartEnergy);
        if (maxWorkByEnergy <= 0) continue;

        for (let tier = 0; tier < UPGRADE_BOOSTS.length; tier++) {
          const compound = UPGRADE_BOOSTS[tier];
          const reserve = donorCompoundReserve(donor.room, compound, perPartMineral, "upgrade");
          const surplus = donor.stockLeft[compound] - reserve;
          if (surplus <= 0) continue;
          const maxWorkByStock = Math.floor(surplus / perPartMineral);
          const maxWork = Math.min(maxWorkPerCreep, recipient.remainingWork, maxWorkByStock, maxWorkByEnergy);
          if (maxWork <= 0) continue;

          const body = upgraderBody(donor.energyCapacity, maxWork, walk, { upgrade: compound });
          if (!body || body.work <= 0) continue;

          const activeLife = lendActiveLife(body, walk);
          if (activeLife <= 0) continue;

          const dosePerCreep = body.work * perPartMineral;
          const energyPerCreep = body.work * perPartEnergy;
          const spawnPerCreep = lendPartCount(body) / CREEP_LIFE;

          const maxByNeed = Math.max(1, Math.floor(recipient.remainingWork / body.work));
          const maxByStock = Math.floor(surplus / dosePerCreep);
          const maxBySpawn = Math.floor((donor.spawnLeft + FLOAT_EPS) / spawnPerCreep);
          const maxByEnergy = donor.energyLeft === null ? Infinity : Math.floor(usableEnergy / energyPerCreep);
          const count = Math.min(maxCreepsPerOrder, maxByNeed, maxByStock, maxBySpawn, maxByEnergy);
          if (count < 1) continue;

          const totalWork = count * body.work;
          const mult = boostMult("upgrade", compound);
          const extraPerCreep = Math.max(0, Math.floor(body.work * mult + GAIN_EPS) - body.work);
          if (extraPerCreep <= 0) continue;

          const extraOutputEt = (count * extraPerCreep * activeLife) / CREEP_LIFE;
          const plainBillEt = (count * plainBodyCostForWork(recipient.energyCapacity, body.work)) / CREEP_LIFE;
          const boostedBillEt = (count * bodyCost(body)) / CREEP_LIFE;
          const price = boostNetGainEt({
            boosts: [{ mineral: compound, parts: totalWork }],
            plainBillEt,
            boostedBillEt,
            extraOutputEt,
            lifeTicks: CREEP_LIFE,
            mineralCosts,
            market: options.market,
            credit: options.credit
          });
          if (!price.worthwhile || price.netGainEt <= 0) continue;

          const candidate: Candidate = {
            donor,
            recipient,
            tier,
            order: {
              kind: "upgrade",
              donorRoom: donor.room.room,
              recipientRoom: recipient.room.room,
              compound,
              body,
              count,
              range,
              walk,
              activeLife,
              mineralCost: count * dosePerCreep,
              energyCost: count * energyPerCreep,
              spawnPartsEt: count * spawnPerCreep,
              extraOutputEt: price.extraOutputEt,
              billSavingsEt: price.billSavingsEt,
              mineralCostEt: price.mineralCostEt,
              labEnergyEt: price.labEnergyEt,
              netGainEt: price.netGainEt
            }
          };
          if (isBetterCandidate(candidate, best)) best = candidate;
        }
      }
    }

    if (!best) break;

    orders.push(best.order);
    best.donor.stockLeft[best.order.compound] = Math.max(
      0,
      best.donor.stockLeft[best.order.compound] - best.order.mineralCost
    );
    best.donor.spawnLeft = Math.max(0, best.donor.spawnLeft - best.order.spawnPartsEt);
    if (best.donor.energyLeft !== null) {
      best.donor.energyLeft = Math.max(0, best.donor.energyLeft - best.order.energyCost);
    }
    best.recipient.remainingWork = Math.max(0, best.recipient.remainingWork - best.order.count * best.order.body.work);
  }

  return orders;
}

export function planBuildLends(rooms: readonly LendRoomState[], options: PlanBoostLendsOptions = {}): BoostLendOrder[] {
  const maxRoomDist = options.maxRoomDist ?? DEFAULT_MAX_LEND_DIST;
  const minDonorRcl = options.minDonorRcl ?? DEFAULT_MIN_DONOR_RCL;
  const minDonorEnergyCap = options.minDonorEnergyCap ?? DEFAULT_MIN_DONOR_ENERGY_CAP;
  const minMajorSiteProgress = options.minMajorSiteProgress ?? DEFAULT_MIN_MAJOR_SITE_PROGRESS;
  const tilesPerRoom = options.tilesPerRoom ?? DEFAULT_TILES_PER_ROOM;
  const maxCreepsPerOrder = options.maxCreepsPerOrder ?? DEFAULT_MAX_CREEPS_PER_ORDER;
  const distance = options.distance ?? roomLinearDistance;
  const perPartMineral = labBoostMineralPerPart();
  const perPartEnergy = labBoostEnergyPerPart();

  const donors = buildDonorTrackers(rooms, minDonorRcl, minDonorEnergyCap);
  const recipients = buildBuildRecipientTrackers(rooms, minMajorSiteProgress);
  if (donors.length === 0 || recipients.length === 0 || maxRoomDist <= 0 || maxCreepsPerOrder <= 0) {
    return [];
  }

  const orders: BoostLendOrder[] = [];
  const mineralCosts: Record<string, number> | undefined = options.mineralCosts
    ? { ...(options.mineralCosts as Record<string, number>) }
    : undefined;

  for (;;) {
    let best: BuildCandidate | null = null;

    for (const recipient of recipients) {
      if (recipient.remainingBuildWork <= 0) continue;
      for (const donor of donors) {
        if (donor.room.room === recipient.room.room || donor.spawnLeft <= 0) continue;
        const range = distance(donor.room.room, recipient.room.room);
        if (!Number.isFinite(range) || range <= 0 || range > maxRoomDist) continue;
        const walk = options.walkTiles
          ? options.walkTiles(donor.room.room, recipient.room.room, range)
          : range * tilesPerRoom + readNonNeg(recipient.room.buildSiteWalk);
        if (!Number.isFinite(walk) || walk < 0) continue;
        const usableEnergy = donor.energyLeft === null ? Infinity : Math.max(0, donor.energyLeft - donor.energyReserve);

        for (let tier = 0; tier < BUILD_BOOSTS.length; tier++) {
          const compound = BUILD_BOOSTS[tier];
          const reserve = donorCompoundReserve(donor.room, compound, perPartMineral, "build");
          const surplus = donor.stockLeft[compound] - reserve;
          if (surplus <= 0) continue;

          const body = builderBodyFor(donor.energyCapacity, recipient.supplyDist, recipient.energyEt, walk, {
            build: compound
          });
          if (!body || body.work <= 0 || body.work > recipient.remainingBuildWork) continue;

          const activeLife = lendActiveLife(body, walk);
          if (activeLife <= 0) continue;

          const dosePerCreep = body.work * perPartMineral;
          const energyPerCreep = body.work * perPartEnergy;
          const spawnPerCreep = lendPartCount(body) / CREEP_LIFE;

          const maxByNeed = recipient.singleCreepCap
            ? 1
            : Math.max(1, Math.floor(recipient.remainingBuildWork / body.work));
          const maxByStock = Math.floor(surplus / dosePerCreep);
          const maxBySpawn = Math.floor((donor.spawnLeft + FLOAT_EPS) / spawnPerCreep);
          const maxByEnergy = donor.energyLeft === null ? Infinity : Math.floor(usableEnergy / energyPerCreep);
          const count = Math.min(maxCreepsPerOrder, maxByNeed, maxByStock, maxBySpawn, maxByEnergy);
          if (count < 1) continue;

          const totalWork = count * body.work;
          const rawBoosted = boostedBuildRate(body, recipient.supplyDist, { build: compound });
          const rawPlain = buildRate(body, recipient.supplyDist);
          const extraBuildPerTick = Math.max(0, rawBoosted - rawPlain);
          if (extraBuildPerTick <= 0) continue;

          const extraOutputEt = (count * extraBuildPerTick * activeLife) / CREEP_LIFE;
          const plainBillEt =
            (count *
              plainBuilderCostForWork(recipient.energyCapacity, recipient.supplyDist, recipient.energyEt, body.work)) /
            CREEP_LIFE;
          const boostedBillEt = (count * bodyCost(body)) / CREEP_LIFE;
          const price = boostNetGainEt({
            boosts: [{ mineral: compound, parts: totalWork }],
            plainBillEt,
            boostedBillEt,
            extraOutputEt,
            lifeTicks: CREEP_LIFE,
            mineralCosts,
            market: options.market,
            credit: options.credit
          });
          if (!price.worthwhile || price.netGainEt <= 0) continue;

          const candidate: BuildCandidate = {
            donor,
            recipient,
            tier,
            order: {
              kind: "build",
              donorRoom: donor.room.room,
              recipientRoom: recipient.room.room,
              compound,
              body,
              count,
              range,
              walk,
              activeLife,
              mineralCost: count * dosePerCreep,
              energyCost: count * energyPerCreep,
              spawnPartsEt: count * spawnPerCreep,
              extraOutputEt: price.extraOutputEt,
              billSavingsEt: price.billSavingsEt,
              mineralCostEt: price.mineralCostEt,
              labEnergyEt: price.labEnergyEt,
              netGainEt: price.netGainEt
            }
          };
          if (isBetterBuildCandidate(candidate, best)) best = candidate;
        }
      }
    }

    if (!best) break;

    orders.push(best.order);
    best.donor.stockLeft[best.order.compound] = Math.max(
      0,
      best.donor.stockLeft[best.order.compound] - best.order.mineralCost
    );
    best.donor.spawnLeft = Math.max(0, best.donor.spawnLeft - best.order.spawnPartsEt);
    if (best.donor.energyLeft !== null) {
      best.donor.energyLeft = Math.max(0, best.donor.energyLeft - best.order.energyCost);
    }
    best.recipient.remainingBuildWork = best.recipient.singleCreepCap
      ? 0
      : Math.max(0, best.recipient.remainingBuildWork - best.order.count * best.order.body.work);
  }

  return orders;
}
