import { CREEP_LIFE, PART_COST, WorkmanShape, bodyCost, partCount, walkPace } from "../primitives";
import { UpgradeBoost, boostMult, upgraderBody } from "../sizing";
import { Market } from "./worth";
import { boostNetGainEt } from "./trade";
import { roomLinearDistance } from "./boostShare";

export const UPGRADE_BOOSTS: readonly UpgradeBoost[] = ["XGH2O", "GH2O", "GH"];
export const DEFAULT_MAX_LEND_DIST = 2;
export const DEFAULT_MIN_DONOR_RCL = 6;
export const DEFAULT_MIN_DONOR_ENERGY_CAP = 2300;
export const DEFAULT_MIN_RECIPIENT_FLOW_ET = 5;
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
  spawnSparePartsEt?: number;
  stock?: Partial<Record<ResourceConstant, number>>;
  ownReserve?: Partial<Record<UpgradeBoost, number>>;
  ownUpgradeWork?: number;
  energyAvailable?: number;
  energyReserve?: number;
  allowDonate?: boolean;
  allowReceive?: boolean;
  ctrlWalk?: number;
}

export interface BoostLendOrder {
  donorRoom: string;
  recipientRoom: string;
  compound: UpgradeBoost;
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
  tilesPerRoom?: number;
  maxWorkPerCreep?: number;
  maxCreepsPerOrder?: number;
  mineralCosts?: Partial<Record<UpgradeBoost, number>>;
  market?: Market;
  credit?: number;
  distance?: (fromRoom: string, toRoom: string) => number;
  walkTiles?: (fromRoom: string, toRoom: string, range: number) => number;
}

interface DonorTracker {
  room: LendRoomState;
  energyCapacity: number;
  stockLeft: Record<UpgradeBoost, number>;
  spawnLeft: number;
  energyLeft: number | null;
  energyReserve: number;
}

interface RecipientTracker {
  room: LendRoomState;
  energyCapacity: number;
  remainingWork: number;
}

interface Candidate {
  donor: DonorTracker;
  recipient: RecipientTracker;
  order: BoostLendOrder;
  tier: number;
}

function readNonNeg(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function readNonNegFloor(value: number | undefined): number {
  return Math.floor(readNonNeg(value));
}

function mineralPerPart(): number {
  return typeof LAB_BOOST_MINERAL === "number" ? LAB_BOOST_MINERAL : DEFAULT_MINERAL_PER_PART;
}

function energyPerPart(): number {
  return typeof LAB_BOOST_ENERGY === "number" ? LAB_BOOST_ENERGY : DEFAULT_ENERGY_PER_PART;
}

function defaultEnergyCapForRcl(rcl: number): number {
  if (rcl >= 8) return 12900;
  if (rcl >= 7) return 5600;
  if (rcl >= 6) return 2300;
  if (rcl >= 5) return 1800;
  if (rcl >= 4) return 1300;
  if (rcl >= 3) return 800;
  if (rcl >= 2) return 550;
  return 300;
}

function donorReserve(room: LendRoomState, compound: UpgradeBoost, perPart: number): number {
  const explicit = room.ownReserve?.[compound];
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit >= 0) {
    return Math.ceil(explicit);
  }
  const ownWork = readNonNeg(room.ownUpgradeWork);
  return ownWork > 0 ? Math.ceil(ownWork * perPart) : 0;
}

function plainBodyCostForWork(recipientCap: number, work: number): number {
  const local = upgraderBody(recipientCap, work, 0);
  if (local && local.work > 0) return work * (bodyCost(local) / local.work);
  return work * PART_COST.work + PART_COST.carry + PART_COST.move;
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
        GH: readNonNegFloor(room.stock?.GH)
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

export function planBoostLends(rooms: readonly LendRoomState[], options: PlanBoostLendsOptions = {}): BoostLendOrder[] {
  const maxRoomDist = options.maxRoomDist ?? DEFAULT_MAX_LEND_DIST;
  const minDonorRcl = options.minDonorRcl ?? DEFAULT_MIN_DONOR_RCL;
  const minDonorEnergyCap = options.minDonorEnergyCap ?? DEFAULT_MIN_DONOR_ENERGY_CAP;
  const minRecipientFlowEt = options.minRecipientFlowEt ?? DEFAULT_MIN_RECIPIENT_FLOW_ET;
  const tilesPerRoom = options.tilesPerRoom ?? DEFAULT_TILES_PER_ROOM;
  const maxWorkPerCreep = options.maxWorkPerCreep ?? DEFAULT_MAX_WORK_PER_CREEP;
  const maxCreepsPerOrder = options.maxCreepsPerOrder ?? DEFAULT_MAX_CREEPS_PER_ORDER;
  const distance = options.distance ?? roomLinearDistance;
  const perPartMineral = mineralPerPart();
  const perPartEnergy = energyPerPart();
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
          const reserve = donorReserve(donor.room, compound, perPartMineral);
          const surplus = donor.stockLeft[compound] - reserve;
          if (surplus <= 0) continue;
          const maxWorkByStock = Math.floor(surplus / perPartMineral);
          const maxWork = Math.min(maxWorkPerCreep, recipient.remainingWork, maxWorkByStock, maxWorkByEnergy);
          if (maxWork <= 0) continue;

          const body = upgraderBody(donor.energyCapacity, maxWork, walk, { upgrade: compound });
          if (!body || body.work <= 0) continue;

          const activeLife = CREEP_LIFE - walk * walkPace(body);
          if (activeLife <= 0) continue;

          const dosePerCreep = body.work * perPartMineral;
          const energyPerCreep = body.work * perPartEnergy;
          const spawnPerCreep = partCount(body) / CREEP_LIFE;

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
