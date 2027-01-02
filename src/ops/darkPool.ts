import {
  BUILD_BOOSTS,
  DEFAULT_BUILD_SUPPLY_DIST,
  DEFAULT_MAX_CREEPS_PER_ORDER,
  DEFAULT_MAX_LEND_DIST,
  DEFAULT_MAX_WORK_PER_CREEP,
  DEFAULT_TILES_PER_ROOM,
  LendBodyShape,
  UPGRADE_BOOSTS,
  defaultEnergyCapForRcl,
  donorCompoundReserve,
  labBoostEnergyPerPart,
  labBoostMineralPerPart,
  lendActiveLife,
  lendBoostDoses,
  lendCreepCost,
  lendPartCount,
  plainBodyCostForWork,
  plainBodyPartsForWork,
  plainBuilderCostForWork,
  plainBuilderPartsForWork,
  siteLendPriority
} from "./boostLend";
import {
  BodyShape,
  BoostProfile,
  BuildBoost,
  UpgradeBoost,
  boostMult,
  boostedBuildRate,
  builderBodyFor,
  haulerBodyFor,
  haulerFleetFor,
  hunterBody,
  upgraderBody
} from "../sizing";
import { BoostDose, compoundFallbackCost, creditRate, energyBidNet, nextWorth, takeBidNet } from "./trade";
import { CREEP_LIFE, SPAWN_TICKS_PER_PART, buildRate } from "../primitives";
import { DEFAULT_ENERGY_RESERVE, maxMineralSendable, mineralSendCost, roomLinearDistance } from "./boostShare";
import { MIN_LOT, Market, Use, creditWorth, fullLot, holdWorth, shipShare, usualWorth } from "./worth";
import { scoreHaul } from "./defs/haul";
import { scoreRoadHaul } from "./defs/roadHaul";
import { scoreSpawn } from "./defs/shared";

export const DEFAULT_CREDIT_TARGET = 100000;
export const DEFAULT_DEBT_TILT = 0.25;
export const DEFAULT_ENERGY_SOLD_AT = 85;
export const DEFAULT_ENERGY_BOUGHT_AT = 140;
export const DEFAULT_OVERDRAFT_FLOOR = -500000;
export const DEFAULT_DONOR_RESERVE_FLOOR = 500000;
export const DEFAULT_DONOR_CEILING = 500000;
export const DEFAULT_GROWTH_DRIP_WEIGHT = 1;
export const DEFAULT_FOCUS_DRIP_WEIGHT = 5;
export const DEFAULT_BANKLESS_FLOAT_LOW = 3000;
export const DEFAULT_BANKLESS_FLOAT_HIGH = 6000;
export const DEFAULT_PILE_FLOAT = 10000;
export const DEFAULT_TERMINAL_COOLDOWN = 10;
export const DEFAULT_MIN_TERM_ENERGY_BATCH = 1000;

const GAIN_EPS = 1e-6;
const FLOAT_EPS = 1e-12;
const DEFAULT_MIN_SPAWN_FLOW_ET = 1;
const DEFAULT_MIN_HAUL_FLOW_ET = 1;
const DEFAULT_BUILD_POWER = 5;
const EMPTY_USES: Use[] = [];
const DEFAULT_HUNTER_BOOST_PROFILES: readonly BoostProfile[] = [
  { attack: "XUH2O" },
  { attack: "UH2O" },
  { attack: "UH" },
  { attack: "XUH2O", heal: "XLHO2" },
  { attack: "UH2O", heal: "LHO2" },
  { attack: "UH", heal: "LO" }
];

export interface RoomCreditAccount {
  balance: number;
  /** Minimum allowed balance: negative grants an overdraft line; positive sets a reserve target inducing sales. */
  floor?: number;
  /** Headroom above `floor` across which local credit rate slides from `short` to `rich`. */
  target?: number;
  /** Optional cap above which excess credits sweep into the empire treasury. */
  ceiling?: number;
  /** Relative share of zero-sum treasury drips. */
  dripWeight?: number;
}

export interface EmpireCreditLedger {
  treasury: number;
  accounts: Record<string, RoomCreditAccount>;
}

export interface RoomDarkState {
  room: string;
  rcl: number;
  terminalNodeId: string;
  terminalStore: Partial<Record<ResourceConstant, number>>;
  storageStore?: Partial<Record<ResourceConstant, number>>;
  terminalFree?: number;
  terminalCooldown?: number;
  hasTerminal?: boolean;
  allowSend?: boolean;
  allowOnlyBoostSend?: boolean;
  allowReceive?: boolean;
  energyReserve?: number;
  maxFuelPerSend?: number;
  /** Local consumption uses by resource, valued in energy per unit. */
  uses?: Partial<Record<ResourceConstant, Use[]>>;
  /** Minimum total units kept in the room across terminal and storage. */
  ownReserve?: Partial<Record<ResourceConstant, number>>;
  /** Room-perspective market view when external order ranges differ per room. */
  market?: Market;
  /** Active external buy-order commitments already encumbering this room's credit headroom. */
  committedCredits?: number;
  account: RoomCreditAccount;
}

export interface DarkPoolSend {
  fromRoom: string;
  terminalNodeId: string;
  toRoom: string;
  resource: ResourceConstant;
  amount: number;
  fuelCost: number;
  range: number;
  unitPrice: number;
  creditAmount: number;
  surplusCredits: number;
}

export interface PlanDarkPoolOptions {
  minLot?: number;
  minEnergyBatch?: number;
  defaultEnergyReserve?: number;
  defaultMaxFuel?: number;
  soldAt?: number;
  boughtAt?: number;
  debtTilt?: number;
  market?: Market;
  liquidCredits?: number;
  mineralCosts?: Partial<Record<string, number>>;
  distance?: (fromRoom: string, toRoom: string) => number;
  costFn?: (amount: number, fromRoom: string, toRoom: string, range: number) => number;
}

export interface DarkPoolResult {
  sends: DarkPoolSend[];
  accounts: Record<string, RoomCreditAccount>;
  residualUses: Record<string, Partial<Record<ResourceConstant, Use[]>>>;
  externalBudgets: Record<string, number>;
}

interface WorkingRoom {
  state: RoomDarkState;
  account: RoomCreditAccount;
  termStore: Record<string, number>;
  storStore: Record<string, number>;
  termFree: number;
  creditValue: number;
  availCredits: number;
}

interface MatchCandidate {
  sender: WorkingRoom;
  receiver: WorkingRoom;
  resource: ResourceConstant;
  range: number;
  amount: number;
  fuelCost: number;
  unitPrice: number;
  creditAmount: number;
  surplusCredits: number;
}

function energyResourceKey(): ResourceConstant {
  return (typeof RESOURCE_ENERGY !== "undefined" ? RESOURCE_ENERGY : "energy") as ResourceConstant;
}

function isEnergyResource(resource: string): boolean {
  return resource === energyResourceKey() || resource === "energy";
}

function readStock(store: Partial<Record<string, number>> | undefined, resource: string): number {
  const v = store?.[resource];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function cloneStore(store: Partial<Record<ResourceConstant, number>> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!store) return out;
  for (const k of Object.keys(store)) {
    const v = readStock(store, k);
    if (v > 0) out[k] = v;
  }
  return out;
}

export function roomCreditHeadroom(account: RoomCreditAccount): number {
  return account.balance - (account.floor ?? 0);
}

export function roomAvailableCredits(account: RoomCreditAccount, committed = 0): number {
  return Math.max(0, roomCreditHeadroom(account) - Math.max(0, committed));
}

/**
 * Local energy worth of 1 credit for `account`. Matches `creditRate` when headroom >= 0, and rises smoothly above
 * `1 / soldAt` when `balance < floor` so rooms with a positive reserve floor actively sell to earn credits.
 */
export function roomCreditRate(
  account: RoomCreditAccount,
  soldAt: number,
  boughtAt: number,
  debtTilt = DEFAULT_DEBT_TILT
): number {
  const safeSold = soldAt > 0 ? soldAt : DEFAULT_ENERGY_SOLD_AT;
  const safeBought = boughtAt > 0 ? boughtAt : DEFAULT_ENERGY_BOUGHT_AT;
  const target = Math.max(1, account.target ?? DEFAULT_CREDIT_TARGET);
  const headroom = roomCreditHeadroom(account);
  if (headroom >= 0) return creditRate(headroom, target, safeSold, safeBought);
  const debtShare = Math.min(1, -headroom / target);
  return (1 + Math.max(0, debtTilt) * debtShare) / safeSold;
}

/** Reconciles `treasury` so `treasury + sum(accounts[r].balance) === gameCredits` across `roomNames`. */
export function reconcileCreditLedger(
  ledger: EmpireCreditLedger | undefined,
  gameCredits: number,
  roomNames: readonly string[]
): EmpireCreditLedger {
  const accounts: Record<string, RoomCreditAccount> = {};
  let sumBalances = 0;
  for (const room of roomNames) {
    const prev = ledger?.accounts[room];
    const entry: RoomCreditAccount = prev ? { ...prev } : { balance: 0 };
    accounts[room] = entry;
    sumBalances += entry.balance;
  }
  return {
    treasury: gameCredits - sumBalances,
    accounts
  };
}

/** Books an external market credit delta (+earned or -spent/-fee) directly to `room`'s internal account. */
export function bookExternalDeal(ledger: EmpireCreditLedger, room: string, creditDelta: number): EmpireCreditLedger {
  if (!Number.isFinite(creditDelta) || creditDelta === 0) return ledger;
  const prev = ledger.accounts[room] ?? { balance: 0 };
  return {
    treasury: ledger.treasury,
    accounts: {
      ...ledger.accounts,
      [room]: { ...prev, balance: prev.balance + creditDelta }
    }
  };
}

/**
 * Zero-sum treasury sweep and drip: sweeps balances above `ceiling` into `treasury`, then drips up to `maxDrip`
 * of positive `treasury` across rooms proportionally to `dripWeight` (without exceeding any recipient's `ceiling`).
 */
export function stepTreasury(ledger: EmpireCreditLedger, maxDrip = Infinity): EmpireCreditLedger {
  const accounts: Record<string, RoomCreditAccount> = {};
  let treasury = ledger.treasury;
  const names = Object.keys(ledger.accounts);
  for (const room of names) {
    const acc = { ...ledger.accounts[room] };
    if (acc.ceiling !== undefined && acc.balance > acc.ceiling) {
      treasury += acc.balance - acc.ceiling;
      acc.balance = acc.ceiling;
    }
    accounts[room] = acc;
  }

  if (treasury < 0 && names.length > 0) {
    let deficit = -treasury;
    const positiveHeadroom = names.filter(r => roomCreditHeadroom(accounts[r]) > GAIN_EPS);
    let totalHeadroom = 0;
    for (const r of positiveHeadroom) totalHeadroom += roomCreditHeadroom(accounts[r]);
    if (totalHeadroom > 0) {
      const drawn = Math.min(deficit, totalHeadroom);
      for (const r of positiveHeadroom) {
        accounts[r].balance -= drawn * (roomCreditHeadroom(accounts[r]) / totalHeadroom);
      }
      deficit = Math.max(0, deficit - drawn);
    }
    if (deficit > GAIN_EPS) {
      const weighted = names.filter(r => (accounts[r].dripWeight ?? 0) > 0);
      const payers = weighted.length > 0 ? weighted : names;
      let totalWeight = 0;
      for (const r of payers) totalWeight += weighted.length > 0 ? accounts[r].dripWeight ?? 0 : 1;
      for (const r of payers) {
        const w = weighted.length > 0 ? accounts[r].dripWeight ?? 0 : 1;
        accounts[r].balance -= deficit * (w / totalWeight);
      }
    }
    treasury = 0;
  }

  let pool = Math.max(0, Math.min(treasury, Math.max(0, maxDrip)));
  if (pool <= 0) return { treasury, accounts };

  let eligible = names.filter(r => {
    const acc = accounts[r];
    const cap = acc.ceiling ?? Infinity;
    return (acc.dripWeight ?? 0) > 0 && acc.balance < cap - GAIN_EPS;
  });

  while (pool > GAIN_EPS && eligible.length > 0) {
    let totalWeight = 0;
    for (const r of eligible) totalWeight += accounts[r].dripWeight ?? 0;
    if (totalWeight <= 0) break;
    let distributed = 0;
    let cappedAny = false;
    const nextEligible: string[] = [];
    for (const r of eligible) {
      const acc = accounts[r];
      const share = pool * ((acc.dripWeight ?? 0) / totalWeight);
      const roomLeft = (acc.ceiling ?? Infinity) - acc.balance;
      if (share >= roomLeft - GAIN_EPS) {
        acc.balance += roomLeft;
        distributed += roomLeft;
        cappedAny = true;
      } else {
        nextEligible.push(r);
      }
    }
    if (!cappedAny) {
      for (const r of nextEligible) {
        const acc = accounts[r];
        const share = pool * ((acc.dripWeight ?? 0) / totalWeight);
        acc.balance += share;
        distributed += share;
      }
      treasury -= distributed;
      break;
    }
    pool = Math.max(0, pool - distributed);
    treasury -= distributed;
    eligible = nextEligible;
  }

  return { treasury, accounts };
}

function defaultCost(amount: number, fromRoom: string, toRoom: string, range: number): number {
  void fromRoom;
  void toRoom;
  return mineralSendCost(amount, range);
}

function baseResourceWorth(resource: string, market?: Market): number {
  if (market && typeof REACTIONS !== "undefined") {
    const compound = compoundFallbackCost(resource, market);
    if (compound > 0) return compound;
  }
  return usualWorth(resource, market);
}

function resolveEnergyRates(options: PlanDarkPoolOptions): { soldAt: number; boughtAt: number; empireCredit: number } {
  const mkt = options.market;
  const bidNet = mkt ? energyBidNet(mkt.bids("energy")) : 0;
  const usual = mkt?.usual("energy") ?? null;
  let bestAsk = 0;
  if (mkt?.asks) {
    let cheapest = Infinity;
    for (const a of mkt.asks("energy")) {
      if (a.amount < (options.minLot ?? MIN_LOT)) continue;
      const ship = shipShare(a.range);
      if (ship >= 1) continue;
      const landed = a.price / (1 - ship);
      if (landed < cheapest) cheapest = landed;
    }
    if (Number.isFinite(cheapest)) bestAsk = cheapest;
  }
  const soldAt = options.soldAt ?? (bidNet > 0 ? bidNet : usual !== null && usual > 0 ? usual : DEFAULT_ENERGY_SOLD_AT);
  const boughtAt =
    options.boughtAt ??
    (bestAsk > 0
      ? bestAsk
      : usual !== null && usual > 0
      ? Math.max(soldAt, usual)
      : Math.max(soldAt, DEFAULT_ENERGY_BOUGHT_AT));
  const empireCredit = creditWorth(mkt) ?? 1 / ((soldAt + boughtAt) / 2);
  return { soldAt, boughtAt, empireCredit };
}

function roomTotalStock(w: WorkingRoom, resource: string): number {
  return (w.termStore[resource] ?? 0) + (w.storStore[resource] ?? 0);
}

function roomEnergyWorthAt(w: WorkingRoom, energySlot: number): number {
  const eKey = energyResourceKey();
  const uses = w.state.uses?.[eKey] ?? w.state.uses?.["energy" as ResourceConstant];
  if (uses === undefined) return 1;
  return nextWorth(uses, Math.max(0, energySlot));
}

function normalizeUses(uses: Use[]): Use[] {
  return uses.filter(u => u.amount > 0 && u.worth > 0).sort((a, b) => b.worth - a.worth);
}

function sameUseCurve(a: Use[], b: Use[]): boolean {
  if (a.length !== b.length || a.length < 2) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].amount !== b[i].amount || Math.abs(a[i].worth - b[i].worth) > GAIN_EPS) return false;
  }
  return true;
}

function smoothEnergyWorth(sortedUses: Use[], stock: number): number {
  const s = Math.max(0, stock);
  let pos = 0;
  let prevCenter = 0;
  let prevWorth = 0;
  let hasPrev = false;
  for (const u of sortedUses) {
    const center = pos + u.amount * 0.5;
    if (s <= center) {
      if (!hasPrev) return u.worth;
      const t = (s - prevCenter) / (center - prevCenter);
      return prevWorth + t * (u.worth - prevWorth);
    }
    pos += u.amount;
    prevCenter = center;
    prevWorth = u.worth;
    hasPrev = true;
  }
  return s < pos ? prevWorth : 0;
}

function usesFor(w: WorkingRoom, resource: ResourceConstant): Use[] {
  if (isEnergyResource(resource)) {
    return w.state.uses?.[energyResourceKey()] ?? w.state.uses?.["energy" as ResourceConstant] ?? EMPTY_USES;
  }
  return w.state.uses?.[resource] ?? EMPTY_USES;
}

function ownReserveFor(w: WorkingRoom, resource: ResourceConstant): number {
  if (isEnergyResource(resource)) {
    return Math.max(readStock(w.state.ownReserve, energyResourceKey()), readStock(w.state.ownReserve, "energy"));
  }
  return readStock(w.state.ownReserve, resource);
}

function externalBuyCeiling(
  receiver: WorkingRoom,
  resource: ResourceConstant,
  sharedMarket: Market | undefined,
  liquidCredits: number,
  minLot: number
): number {
  const mkt = receiver.state.market ?? sharedMarket;
  if (!mkt?.asks || liquidCredits <= 0) return Infinity;
  const asks = mkt.asks(resource);
  if (asks.length === 0) return Infinity;
  const eStock = roomTotalStock(receiver, energyResourceKey());
  const fuelCreditPerEnergy = roomEnergyWorthAt(receiver, Math.max(0, eStock - 1)) / receiver.creditValue;
  const isEnergy = isEnergyResource(resource);
  let best = Infinity;
  for (const ask of asks) {
    if (ask.amount < minLot || ask.price * minLot > liquidCredits) continue;
    const ship = shipShare(ask.range);
    if (isEnergy) {
      if (ship >= 1) continue;
      const landed = ask.price / (1 - ship);
      if (landed < best) best = landed;
    } else {
      const landed = ask.price + ship * fuelCreditPerEnergy;
      if (landed < best) best = landed;
    }
  }
  return best;
}

function externalSellFloor(
  sender: WorkingRoom,
  resource: ResourceConstant,
  unitShip: number,
  sharedMarket: Market | undefined,
  minLot: number
): number {
  const mkt = sender.state.market ?? sharedMarket;
  if (!mkt) return 0;
  if (isEnergyResource(resource)) {
    const eBids = mkt.bids("energy").filter(b => b.amount >= minLot);
    return (1 + unitShip) * energyBidNet(eBids);
  }
  const eStock = roomTotalStock(sender, energyResourceKey());
  const eWorth0 = roomEnergyWorthAt(sender, Math.max(0, eStock - 1));
  const fuelCreditPerEnergy = eWorth0 / sender.creditValue;
  const bids = mkt.bids(resource);
  if (bids.length === 0) return 0;
  if (fuelCreditPerEnergy <= 0) {
    let bestRaw = 0;
    for (const b of bids) {
      if (b.amount >= minLot && b.price > bestRaw) bestRaw = b.price;
    }
    return bestRaw;
  }
  return takeBidNet(resource, bids, 1 / fuelCreditPerEnergy);
}

function maxEnergySendable(
  usableEnergy: number,
  maxFuel: number,
  destFree: number,
  fromRoom: string,
  toRoom: string,
  range: number,
  costFn: (amount: number, fromRoom: string, toRoom: string, range: number) => number
): number {
  const hi0 = Math.floor(Math.min(usableEnergy, destFree));
  if (hi0 <= 0 || maxFuel < 0 || !Number.isFinite(range) || range < 0) return 0;
  const fits = (q: number): boolean => {
    const fuel = costFn(q, fromRoom, toRoom, range);
    return fuel <= maxFuel && q + fuel <= usableEnergy;
  };
  if (fits(hi0)) return hi0;
  let lo = 0;
  let hi = hi0;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const EULER_GAMMA = 0.5772156649015329;

function harmonic(n: number): number {
  if (n <= 0) return 0;
  if (n < 16) {
    let s = 0;
    for (let i = 1; i <= n; i++) s += 1 / i;
    return s;
  }
  const inv = 1 / n;
  return Math.log(n) + EULER_GAMMA + 0.5 * inv - (inv * inv) / 12;
}

function sumCappedSegment(kFrom: number, kTo: number, cap: number, availCredits: number): number {
  if (kTo < kFrom || cap <= 0 || availCredits <= 0) return 0;
  const split = Math.floor(availCredits / cap);
  if (split >= kTo) return (kTo - kFrom + 1) * cap;
  if (split < kFrom) return availCredits * (harmonic(kTo) - harmonic(kFrom - 1));
  const flat = (split - kFrom + 1) * cap;
  const tail = availCredits * (harmonic(kTo) - harmonic(split));
  return flat + tail;
}

function sumBuyerBidCredits(
  uses: Use[],
  stock0: number,
  amount: number,
  creditValue: number,
  ceiling: number,
  availCredits: number
): number {
  if (amount <= 0 || uses.length === 0 || !Number.isFinite(creditValue) || creditValue <= 0 || availCredits <= 0) {
    return 0;
  }
  const sorted = uses.slice().sort((a, b) => b.worth - a.worth);
  let start = stock0;
  let left = amount;
  let kDone = 0;
  let covered = 0;
  let sum = 0;
  for (const u of sorted) {
    const nextCovered = covered + u.amount;
    if (nextCovered > start && u.worth > 0) {
      const segStart = Math.max(start, covered);
      const take = Math.min(left, nextCovered - segStart);
      if (take > 0) {
        const unitBid = Math.min(u.worth / creditValue, ceiling);
        sum += sumCappedSegment(kDone + 1, kDone + take, unitBid, availCredits);
        kDone += take;
        start += take;
        left -= take;
        if (left <= 0) break;
      }
    }
    covered = nextCovered;
  }
  return sum;
}

const RAW_MINERALS = new Set<string>(["H", "O", "U", "L", "K", "Z", "X"]);

function totalUseAmount(uses: Use[]): number {
  let sum = 0;
  for (const u of uses) {
    if (u.amount > 0 && u.worth > 0) sum += u.amount;
  }
  return sum;
}

function rawTransferCap(
  sender: WorkingRoom,
  receiver: WorkingRoom,
  resource: ResourceConstant,
  senderUses: Use[],
  receiverUses: Use[],
  minLot: number
): number {
  if (!RAW_MINERALS.has(resource)) return Infinity;
  const senderTotal = roomTotalStock(sender, resource);
  const receiverTotal = roomTotalStock(receiver, resource);
  const senderReserve = ownReserveFor(sender, resource);
  if (senderUses.length === 0 && senderReserve <= 0 && senderTotal > totalUseAmount(receiverUses)) {
    return Infinity;
  }
  if (receiverTotal < minLot && senderUses.length > 0) {
    return Infinity;
  }
  return Math.max(0, Math.floor((senderTotal - receiverTotal) / 2));
}

function evaluatePair(
  sender: WorkingRoom,
  receiver: WorkingRoom,
  resource: ResourceConstant,
  options: {
    minLot: number;
    minEnergyBatch: number;
    defaultEnergyReserve: number;
    defaultMaxFuel: number;
    empireCredit: number;
    liquidCredits: number;
    sharedMarket?: Market;
    mineralCosts?: Partial<Record<string, number>>;
    distance: (fromRoom: string, toRoom: string) => number;
    costFn: (amount: number, fromRoom: string, toRoom: string, range: number) => number;
    useDefaultCost: boolean;
  }
): MatchCandidate | null {
  const { minLot, defaultEnergyReserve, defaultMaxFuel, empireCredit, liquidCredits, distance, costFn } = options;
  if (receiver.availCredits <= 0 || receiver.termFree < minLot) return null;
  const receiverUses = usesFor(receiver, resource);
  if (receiverUses.length === 0) return null;

  const range = distance(sender.state.room, receiver.state.room);
  if (!Number.isFinite(range) || range < 0) return null;

  const eKey = energyResourceKey();
  const senderTermEnergy = sender.termStore[eKey] ?? 0;
  const energyReserve = Math.max(0, sender.state.energyReserve ?? defaultEnergyReserve);
  const maxFuel = Math.max(0, sender.state.maxFuelPerSend ?? defaultMaxFuel);
  const isEnergy = isEnergyResource(resource);
  const senderUses = usesFor(sender, resource);

  let maxPhys: number;
  if (isEnergy) {
    const ownKeep = Math.max(0, ownReserveFor(sender, resource) - (sender.storStore[eKey] ?? 0));
    const keepInTerm = Math.max(energyReserve, ownKeep);
    const usableEnergy = Math.max(0, senderTermEnergy - keepInTerm);
    maxPhys = maxEnergySendable(
      usableEnergy,
      maxFuel,
      receiver.termFree,
      sender.state.room,
      receiver.state.room,
      range,
      costFn
    );
  } else {
    const inTerm = sender.termStore[resource] ?? 0;
    if (inTerm < minLot) return null;
    const ownKeep = Math.max(0, ownReserveFor(sender, resource) - (sender.storStore[resource] ?? 0));
    const availTerm = Math.max(0, inTerm - ownKeep);
    const rawCap = rawTransferCap(sender, receiver, resource, senderUses, receiverUses, minLot);
    const fuelBudget = Math.max(0, Math.min(senderTermEnergy - energyReserve, maxFuel));
    maxPhys = maxMineralSendable(
      Math.min(availTerm, receiver.termFree, rawCap),
      fuelBudget,
      sender.state.room,
      receiver.state.room,
      range,
      costFn
    );
  }
  const effectiveMinLot = isEnergy ? Math.max(minLot, options.minEnergyBatch) : minLot;
  if (maxPhys < effectiveMinLot) return null;

  const unitShip =
    range <= 0
      ? 0
      : options.useDefaultCost
      ? shipShare(range)
      : costFn(10000, sender.state.room, receiver.state.room, range) / 10000;

  const buyCeiling = externalBuyCeiling(receiver, resource, options.sharedMarket, liquidCredits, minLot);
  const sellFloor = externalSellFloor(sender, resource, unitShip, options.sharedMarket, minLot);
  const senderStock0 = roomTotalStock(sender, isEnergy ? eKey : resource);
  const senderEnergy0 = roomTotalStock(sender, eKey);
  const receiverStock0 = roomTotalStock(receiver, isEnergy ? eKey : resource);
  const sMarket = sender.state.market ?? options.sharedMarket;
  const baseWorth = isEnergy ? 1 : options.mineralCosts?.[resource] ?? baseResourceWorth(resource, sMarket);
  const holdDenom = Math.max(sender.creditValue, empireCredit);

  const normSenderUses = isEnergy ? normalizeUses(senderUses) : EMPTY_USES;
  const normReceiverUses = isEnergy ? normalizeUses(receiverUses) : EMPTY_USES;
  const useSmoothEnergy = isEnergy && sameUseCurve(normSenderUses, normReceiverUses);

  const recvEnergyWorthAt = (slot: number): number =>
    useSmoothEnergy ? smoothEnergyWorth(normReceiverUses, slot) : nextWorth(receiverUses, slot);

  const sendEnergyWorthAt = (slot: number): number =>
    useSmoothEnergy ? smoothEnergyWorth(normSenderUses, slot) : roomEnergyWorthAt(sender, slot);

  const energyWelfareOk = (k: number): boolean => {
    const recvWorth = isEnergy
      ? recvEnergyWorthAt(receiverStock0 + k - 1)
      : nextWorth(receiverUses, receiverStock0 + k - 1);
    if (recvWorth <= 0) return false;
    if (isEnergy) {
      const eDrawn = Math.ceil(k * (1 + unitShip));
      const eWorthEnergy = sendEnergyWorthAt(Math.max(0, senderEnergy0 - eDrawn));
      return recvWorth > (1 + unitShip) * eWorthEnergy + GAIN_EPS;
    }
    const rSlot = Math.max(0, senderStock0 - k);
    const senderUseWorth = nextWorth(senderUses, rSlot);
    if (senderUseWorth <= 0) return true;
    const fuelDrawn = unitShip > 0 ? Math.max(1, Math.ceil(k * unitShip)) : 0;
    const eWorth = roomEnergyWorthAt(sender, Math.max(0, senderEnergy0 - fuelDrawn));
    return recvWorth > senderUseWorth + unitShip * eWorth + GAIN_EPS;
  };

  const marginalBid = (k: number): number => {
    const w = isEnergy ? recvEnergyWorthAt(receiverStock0 + k - 1) : nextWorth(receiverUses, receiverStock0 + k - 1);
    if (w <= 0) return 0;
    return Math.min(w / receiver.creditValue, buyCeiling, receiver.availCredits / k);
  };

  const marginalAsk = (k: number): number => {
    if (isEnergy) {
      const eDrawn = Math.ceil(k * (1 + unitShip));
      const eWorthEnergy = sendEnergyWorthAt(Math.max(0, senderEnergy0 - eDrawn));
      const internalAsk = ((1 + unitShip) * eWorthEnergy) / sender.creditValue;
      return Math.max(internalAsk, sellFloor);
    }
    const rSlot = Math.max(0, senderStock0 - k);
    const useCredits = nextWorth(senderUses, rSlot) / sender.creditValue;
    const holdCredits = holdWorth(baseWorth, rSlot) / holdDenom;
    const fuelDrawn = unitShip > 0 ? Math.max(1, Math.ceil(k * unitShip)) : 0;
    const eWorth = roomEnergyWorthAt(sender, Math.max(0, senderEnergy0 - fuelDrawn));
    const fuelCredits = (unitShip * eWorth) / sender.creditValue;
    return Math.max(Math.max(useCredits, holdCredits) + fuelCredits, sellFloor);
  };

  const clearsAt = (k: number): boolean => energyWelfareOk(k) && marginalBid(k) > marginalAsk(k) + GAIN_EPS;

  if (!clearsAt(effectiveMinLot)) return null;

  let lo = effectiveMinLot;
  let hi = maxPhys;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (clearsAt(mid)) lo = mid;
    else hi = mid - 1;
  }
  const qEquil = lo;

  const midPriceAt = (qty: number): number => 0.5 * (marginalBid(qty) + marginalAsk(qty));
  const recvMkt = receiver.state.market ?? options.sharedMarket;
  const usualCap = !isEnergy && RAW_MINERALS.has(resource) && recvMkt ? recvMkt.usual(resource) : null;
  const settlePriceAt = (qty: number): number => {
    const rawMid = midPriceAt(qty);
    if (usualCap === null || usualCap <= 0) return rawMid;
    return Math.min(rawMid, Math.max(marginalAsk(qty), usualCap));
  };
  let q = qEquil;

  if (options.useDefaultCost && range > 0) {
    const rounded = Math.min(fullLot(q, range), qEquil, maxPhys);
    if (rounded > q && rounded * settlePriceAt(rounded) <= receiver.availCredits + GAIN_EPS) {
      q = rounded;
    }
  }

  const fuelCost = costFn(q, sender.state.room, receiver.state.room, range);
  const unitPrice = settlePriceAt(q);
  const creditAmount = q * unitPrice;
  const totalBid = sumBuyerBidCredits(
    receiverUses,
    receiverStock0,
    q,
    receiver.creditValue,
    buyCeiling,
    receiver.availCredits
  );
  const avgAsk = 0.5 * (marginalAsk(1) + marginalAsk(q));
  const surplusCredits = Math.max(GAIN_EPS, totalBid - q * avgAsk);

  return {
    sender,
    receiver,
    resource,
    range,
    amount: q,
    fuelCost,
    unitPrice,
    creditAmount,
    surplusCredits
  };
}

function isBetterMatch(next: MatchCandidate, best: MatchCandidate | null): boolean {
  if (!best) return true;
  if (Math.abs(next.surplusCredits - best.surplusCredits) > GAIN_EPS) {
    return next.surplusCredits > best.surplusCredits;
  }
  if (next.range !== best.range) return next.range < best.range;
  if (next.receiver.state.room !== best.receiver.state.room) {
    return next.receiver.state.room < best.receiver.state.room;
  }
  if (next.resource !== best.resource) return next.resource < best.resource;
  return next.sender.state.room < best.sender.state.room;
}

function computeResidualUses(w: WorkingRoom): Partial<Record<ResourceConstant, Use[]>> {
  const out: Partial<Record<ResourceConstant, Use[]>> = {};
  const usesMap = w.state.uses;
  if (!usesMap) return out;
  const eKey = energyResourceKey();
  for (const rawKey of Object.keys(usesMap) as ResourceConstant[]) {
    const list = usesMap[rawKey];
    if (!list || list.length === 0) continue;
    const stockKey = isEnergyResource(rawKey) ? eKey : rawKey;
    let covered = roomTotalStock(w, stockKey);
    const sorted = list.slice().sort((a, b) => b.worth - a.worth);
    const rem: Use[] = [];
    for (const u of sorted) {
      if (u.amount <= 0 || u.worth <= 0) continue;
      if (covered >= u.amount) {
        covered -= u.amount;
      } else {
        rem.push({ worth: u.worth, amount: u.amount - covered });
        covered = 0;
      }
    }
    if (rem.length > 0) out[rawKey] = rem;
  }
  return out;
}

/**
 * Clears the internal dark pool across all resource types (`energy`, raw minerals, intermediates, boosts), settling
 * trades in per-room credits at 0% fee and returning residual demand and liquid-clamped external market budgets.
 */
export function planDarkPool(rooms: readonly RoomDarkState[], options: PlanDarkPoolOptions = {}): DarkPoolResult {
  const minLot = options.minLot ?? MIN_LOT;
  const minEnergyBatch = Math.max(minLot, Math.floor(options.minEnergyBatch ?? minLot));
  const defaultEnergyReserve = options.defaultEnergyReserve ?? DEFAULT_ENERGY_RESERVE;
  const defaultMaxFuel = options.defaultMaxFuel ?? Infinity;
  const debtTilt = options.debtTilt ?? DEFAULT_DEBT_TILT;
  const distance = options.distance ?? roomLinearDistance;
  const useDefaultCost = options.costFn === undefined;
  const costFn = options.costFn ?? defaultCost;
  const { soldAt, boughtAt, empireCredit } = resolveEnergyRates(options);
  const liquidCredits = Math.max(0, options.liquidCredits ?? options.market?.credits ?? 0);
  const eKey = energyResourceKey();

  const working: WorkingRoom[] = rooms.map(state => {
    const account: RoomCreditAccount = { ...state.account };
    const termStore = cloneStore(state.terminalStore);
    const storStore = cloneStore(state.storageStore);
    if (state.terminalStore.energy !== undefined && termStore[eKey] === undefined) {
      termStore[eKey] = readStock(state.terminalStore, "energy");
    }
    if (state.storageStore?.energy !== undefined && storStore[eKey] === undefined) {
      storStore[eKey] = readStock(state.storageStore, "energy");
    }
    const termFree = state.terminalFree === undefined ? Infinity : Math.max(0, Math.floor(state.terminalFree));
    return {
      state,
      account,
      termStore,
      storStore,
      termFree,
      creditValue: roomCreditRate(account, soldAt, boughtAt, debtTilt),
      availCredits: roomAvailableCredits(account, state.committedCredits)
    };
  });

  const hasActiveTerminal = (w: WorkingRoom): boolean => w.state.rcl >= 6 && w.state.hasTerminal !== false;

  const resourceSet = new Set<ResourceConstant>();
  for (const w of working) {
    if (hasActiveTerminal(w)) {
      for (const k of Object.keys(w.termStore)) {
        if (w.termStore[k] >= minLot) resourceSet.add((isEnergyResource(k) ? eKey : k) as ResourceConstant);
      }
    }
    if (w.state.uses) {
      for (const k of Object.keys(w.state.uses)) {
        resourceSet.add((isEnergyResource(k) ? eKey : k) as ResourceConstant);
      }
    }
  }
  const resources = Array.from(resourceSet);

  const usedSenders = new Set<string>();
  const sends: DarkPoolSend[] = [];

  const canSend = (w: WorkingRoom): boolean =>
    hasActiveTerminal(w) &&
    w.state.allowSend !== false &&
    (w.state.terminalCooldown ?? 0) <= 0 &&
    !usedSenders.has(w.state.room);

  const canReceive = (w: WorkingRoom): boolean =>
    hasActiveTerminal(w) && w.state.allowReceive !== false && w.termFree >= minLot && w.availCredits > 0;

  if (working.length >= 2 && resources.length > 0) {
    for (;;) {
      let best: MatchCandidate | null = null;
      for (const candSender of working) {
        if (!canSend(candSender)) continue;
        for (const candReceiver of working) {
          if (candSender.state.room === candReceiver.state.room || !canReceive(candReceiver)) continue;
          for (const candResource of resources) {
            if (
              candSender.state.allowOnlyBoostSend &&
              (isEnergyResource(candResource) || RAW_MINERALS.has(candResource))
            ) {
              continue;
            }
            const cand = evaluatePair(candSender, candReceiver, candResource, {
              minLot,
              minEnergyBatch,
              defaultEnergyReserve,
              defaultMaxFuel,
              empireCredit,
              liquidCredits,
              sharedMarket: options.market,
              mineralCosts: options.mineralCosts,
              distance,
              costFn,
              useDefaultCost
            });
            if (cand && isBetterMatch(cand, best)) best = cand;
          }
        }
      }
      if (!best) break;

      const { sender, receiver, resource, amount, fuelCost, range, unitPrice, creditAmount, surplusCredits } = best;
      usedSenders.add(sender.state.room);
      if (isEnergyResource(resource)) {
        sender.termStore[eKey] = Math.max(0, (sender.termStore[eKey] ?? 0) - amount - fuelCost);
        receiver.termStore[eKey] = (receiver.termStore[eKey] ?? 0) + amount;
      } else {
        sender.termStore[resource] = Math.max(0, (sender.termStore[resource] ?? 0) - amount);
        sender.termStore[eKey] = Math.max(0, (sender.termStore[eKey] ?? 0) - fuelCost);
        receiver.termStore[resource] = (receiver.termStore[resource] ?? 0) + amount;
      }
      if (Number.isFinite(receiver.termFree)) {
        receiver.termFree = Math.max(0, receiver.termFree - amount);
      }

      sender.account.balance += creditAmount;
      receiver.account.balance -= creditAmount;
      sender.creditValue = roomCreditRate(sender.account, soldAt, boughtAt, debtTilt);
      sender.availCredits = roomAvailableCredits(sender.account, sender.state.committedCredits);
      receiver.creditValue = roomCreditRate(receiver.account, soldAt, boughtAt, debtTilt);
      receiver.availCredits = roomAvailableCredits(receiver.account, receiver.state.committedCredits);

      sends.push({
        fromRoom: sender.state.room,
        terminalNodeId: sender.state.terminalNodeId,
        toRoom: receiver.state.room,
        resource,
        amount,
        fuelCost,
        range,
        unitPrice,
        creditAmount,
        surplusCredits
      });
    }
  }

  const accounts: Record<string, RoomCreditAccount> = {};
  const residualUses: Record<string, Partial<Record<ResourceConstant, Use[]>>> = {};
  const externalBudgets: Record<string, number> = {};
  let totalHeadroom = 0;
  for (const w of working) {
    accounts[w.state.room] = w.account;
    residualUses[w.state.room] = computeResidualUses(w);
    if (hasActiveTerminal(w)) totalHeadroom += w.availCredits;
  }
  const scale = totalHeadroom > liquidCredits && totalHeadroom > 0 ? liquidCredits / totalHeadroom : 1;
  for (const w of working) {
    externalBudgets[w.state.room] = hasActiveTerminal(w) ? w.availCredits * scale : 0;
  }

  return { sends, accounts, residualUses, externalBudgets };
}

export interface OpsCreditAccountConfig {
  floor: number;
  target: number;
  ceiling?: number;
  dripWeight: number;
}

export interface OpsCreditMemory extends EmpireCreditLedger {
  settledTick?: number;
}

export interface CreditMemoryHost {
  opsCredits?: OpsCreditMemory;
}

export interface MarketTxLike {
  time: number;
  from: string;
  to: string;
  resourceType: string;
  amount: number;
  order?: { price: number };
}

export interface MarketLedgerInput {
  credits: number;
  incomingTransactions?: readonly MarketTxLike[];
  outgoingTransactions?: readonly MarketTxLike[];
}

export function readCreditLedger(memory: CreditMemoryHost): OpsCreditMemory | undefined {
  return memory.opsCredits;
}

export function writeCreditLedger(memory: CreditMemoryHost, ledger: OpsCreditMemory): void {
  memory.opsCredits = ledger;
}

export const MIN_RANK_DRIP_SCALE = 0.5;
export const MAX_RANK_DRIP_SCALE = 2;

export function rankDripScale(rank: number | undefined, avgRank: number | undefined): number {
  if (rank === undefined || avgRank === undefined || !(rank > 0) || !(avgRank > 0)) return 1;
  return Math.max(MIN_RANK_DRIP_SCALE, Math.min(MAX_RANK_DRIP_SCALE, rank / avgRank));
}

export function defaultRoomCreditPolicy(
  rcl: number,
  isFocus: boolean,
  hasClimbingRooms: boolean,
  isDonor = false,
  rankScale = 1
): OpsCreditAccountConfig {
  if (rcl >= 6 && (rcl >= 8 || isDonor) && hasClimbingRooms) {
    return {
      floor: DEFAULT_DONOR_RESERVE_FLOOR,
      target: DEFAULT_CREDIT_TARGET,
      ceiling: DEFAULT_DONOR_CEILING,
      dripWeight: 0
    };
  }
  const safeScale = rankScale > 0 && Number.isFinite(rankScale) ? rankScale : 1;
  if (rcl >= 8) {
    return {
      floor: DEFAULT_OVERDRAFT_FLOOR,
      target: DEFAULT_CREDIT_TARGET,
      ceiling: DEFAULT_DONOR_CEILING,
      dripWeight: DEFAULT_GROWTH_DRIP_WEIGHT
    };
  }
  return {
    floor: DEFAULT_OVERDRAFT_FLOOR,
    target: DEFAULT_CREDIT_TARGET,
    dripWeight: (isFocus ? DEFAULT_FOCUS_DRIP_WEIGHT : DEFAULT_GROWTH_DRIP_WEIGHT) * safeScale
  };
}

export function settleCreditLedger(
  ledger: OpsCreditMemory | undefined,
  market: MarketLedgerInput,
  roomNames: readonly string[],
  tick: number,
  policies?: Record<string, OpsCreditAccountConfig>,
  maxDrip = Infinity
): OpsCreditMemory {
  const roomSet = new Set(roomNames);
  let working: OpsCreditMemory = ledger
    ? { treasury: ledger.treasury, accounts: { ...ledger.accounts }, settledTick: ledger.settledTick }
    : { treasury: market.credits, accounts: {} };

  if (working.settledTick !== tick) {
    const prevTick = tick - 1;
    if (market.incomingTransactions) {
      for (const tx of market.incomingTransactions) {
        if (tx.time === prevTick && tx.order && roomSet.has(tx.to)) {
          const next = bookExternalDeal(working, tx.to, -tx.amount * tx.order.price);
          working = { treasury: next.treasury, accounts: next.accounts, settledTick: working.settledTick };
        }
      }
    }
    if (market.outgoingTransactions) {
      for (const tx of market.outgoingTransactions) {
        if (tx.time === prevTick && tx.order && roomSet.has(tx.from)) {
          const next = bookExternalDeal(working, tx.from, tx.amount * tx.order.price);
          working = { treasury: next.treasury, accounts: next.accounts, settledTick: working.settledTick };
        }
      }
    }
    working.settledTick = tick;
  }

  const reconciled = reconcileCreditLedger(working, market.credits, roomNames);
  if (policies) {
    for (const room of roomNames) {
      const p = policies[room];
      if (!p) continue;
      const acc = reconciled.accounts[room];
      acc.floor = p.floor;
      acc.target = p.target;
      if (p.ceiling !== undefined) acc.ceiling = p.ceiling;
      else delete acc.ceiling;
      acc.dripWeight = p.dripWeight;
    }
  }
  const stepped = stepTreasury(reconciled, maxDrip);
  return { treasury: stepped.treasury, accounts: stepped.accounts, settledTick: tick };
}

export function applyDarkPoolSend(
  ledger: OpsCreditMemory,
  send: Pick<DarkPoolSend, "fromRoom" | "toRoom" | "creditAmount">
): OpsCreditMemory {
  if (!Number.isFinite(send.creditAmount) || send.creditAmount === 0) return ledger;
  const fromPrev = ledger.accounts[send.fromRoom] ?? { balance: 0 };
  const toPrev = ledger.accounts[send.toRoom] ?? { balance: 0 };
  return {
    treasury: ledger.treasury,
    settledTick: ledger.settledTick,
    accounts: {
      ...ledger.accounts,
      [send.fromRoom]: { ...fromPrev, balance: fromPrev.balance + send.creditAmount },
      [send.toRoom]: { ...toPrev, balance: toPrev.balance - send.creditAmount }
    }
  };
}

export type SpawnLendKind = "upgrade" | "build" | "hunter" | "generic";

export interface SpawnLendRoomState {
  room: string;
  rcl: number;
  terminalNodeId?: string;
  terminalStore?: Partial<Record<ResourceConstant, number>>;
  storageStore?: Partial<Record<ResourceConstant, number>>;
  stock?: Partial<Record<ResourceConstant, number>>;
  hasTerminal?: boolean;
  hasLabs?: boolean;
  labCount?: number;
  energyCapacity?: number;
  energyAvailable?: number;
  energyReserve?: number;
  spawnSparePartsEt?: number;
  spawnTickWorth?: number;
  ownUpgradeWork?: number;
  ownBuildWork?: number;
  upgradeFlowEt?: number;
  buildEnergyEt?: number;
  buildSupplyDist?: number;
  buildSiteWalk?: number;
  ctrlWalk?: number;
  ctrlSpots?: number;
  allowDonate?: boolean;
  allowReceive?: boolean;
  uses?: Partial<Record<ResourceConstant, Use[]>>;
  ownReserve?: Partial<Record<ResourceConstant, number>>;
  market?: Market;
  committedCredits?: number;
  account: RoomCreditAccount;
}

export interface UpgradeSpawnDemand {
  kind: "upgrade";
  recipientRoom: string;
  workNeeded?: number;
  existingLentWork?: number;
  existingLentCreeps?: number;
  upgradeFlowEt?: number;
  ctrlSpots?: number;
  ctrlWalk?: number;
  worthPerWorkEt?: number;
  maxWorkPerCreep?: number;
  maxCreepsPerOrder?: number;
  maxCreeps?: number;
  allowUnboosted?: boolean;
  boosts?: readonly UpgradeBoost[];
}

export interface BuildSpawnDemand {
  kind: "build";
  recipientRoom: string;
  remainingProgress: number;
  structureType?: StructureConstant;
  buildEnergyEt?: number;
  buildSupplyDist?: number;
  buildSiteWalk?: number;
  existingLentBuildWork?: number;
  existingLentBuildEnergyEt?: number;
  maxBuildWork?: number;
  worthPerWorkEt?: number;
  maxCreepsPerOrder?: number;
  maxCreeps?: number;
  allowUnboosted?: boolean;
  boosts?: readonly BuildBoost[];
}

export interface HunterSpawnDemand {
  kind: "hunter";
  recipientRoom: string;
  lairs: number;
  lap: number;
  countNeeded?: number;
  existingLentCount?: number;
  worthEt: number;
  siteWalk?: number;
  allowUnboosted?: boolean;
  boostProfiles?: readonly BoostProfile[];
  maxCreepsPerOrder?: number;
}

export interface GenericSpawnDemand {
  kind: "generic";
  recipientRoom: string;
  role: string;
  body: LendBodyShape;
  countNeeded: number;
  existingLentCount?: number;
  boost?: BoostProfile;
  worthPerCreep: number;
  siteWalk?: number;
  maxCreepsPerOrder?: number;
}

export type SpawnLendDemand = UpgradeSpawnDemand | BuildSpawnDemand | HunterSpawnDemand | GenericSpawnDemand;

export interface SpawnAskInput {
  body: LendBodyShape;
  boost?: BoostProfile;
  energyWorth: number;
  spawnTickWorth: number;
  creditValue: number;
  mineralWorth?: Partial<Record<string, number>>;
}

export interface SpawnAskBreakdown {
  bodyEnergy: number;
  labEnergy: number;
  mineralEnergy: number;
  spawnTicks: number;
  spawnEnergy: number;
  energyWorth: number;
  spawnTickWorth: number;
  doses: BoostDose[];
  askEnergy: number;
  askCredits: number;
}

export interface DarkPoolSpawnOrder {
  kind: SpawnLendKind;
  role?: string;
  donorRoom: string;
  recipientRoom: string;
  body: LendBodyShape;
  boost?: BoostProfile;
  compound?: ResourceConstant;
  doses: BoostDose[];
  count: number;
  range: number;
  walk: number;
  activeLife: number;
  bodyEnergyCost: number;
  labEnergyCost: number;
  mineralCost: number;
  energyCost: number;
  spawnTicks: number;
  spawnPartsEt: number;
  spawnTickWorth: number;
  askEnergy: number;
  bidEnergy: number;
  askCredits: number;
  bidCredits: number;
  unitPrice: number;
  creditAmount: number;
  surplusCredits: number;
}

export interface PlanDarkPoolSpawnsOptions {
  maxRoomDist?: number;
  tilesPerRoom?: number;
  minRecipientFlowEt?: number;
  minBuildEnergyEt?: number;
  defaultEnergyReserve?: number;
  maxWorkPerCreep?: number;
  maxCreepsPerOrder?: number;
  soldAt?: number;
  boughtAt?: number;
  debtTilt?: number;
  market?: Market;
  mineralCosts?: Partial<Record<string, number>>;
  distance?: (fromRoom: string, toRoom: string) => number;
  walkTiles?: (fromRoom: string, toRoom: string, range: number) => number;
}

export interface DarkPoolSpawnResult {
  orders: DarkPoolSpawnOrder[];
  accounts: Record<string, RoomCreditAccount>;
  residualDemands: SpawnLendDemand[];
}

interface SpawnWorkingRoom {
  state: SpawnLendRoomState;
  account: RoomCreditAccount;
  energyCapacity: number;
  energyLeft: number;
  energyReserve: number;
  spawnLeft: number;
  stockLeft: Record<string, number>;
  creditValue: number;
  availCredits: number;
}

interface DemandTracker {
  demand: SpawnLendDemand;
  recipient: SpawnWorkingRoom;
  remainingFlowEt: number;
  remainingWork: number;
  remainingSpots: number;
  remainingMaxCreeps: number;
  remainingProgress: number;
  remainingBuildWork: number;
  remainingCount: number;
  supplyDist: number;
  priority: number;
}

interface SpawnCandidate {
  donor: SpawnWorkingRoom;
  tracker: DemandTracker;
  order: DarkPoolSpawnOrder;
  priority: number;
}

function readNonNegNumber(v: number | undefined): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

function buildPowerValue(): number {
  return typeof BUILD_POWER === "number" ? BUILD_POWER : DEFAULT_BUILD_POWER;
}

function firstBoostMineral(doses: readonly BoostDose[]): ResourceConstant | undefined {
  return doses.length > 0 ? (doses[0].mineral as ResourceConstant) : undefined;
}

export function spawnAskBreakdown(input: SpawnAskInput): SpawnAskBreakdown {
  const perPartMineral = labBoostMineralPerPart();
  const perPartEnergy = labBoostEnergyPerPart();
  const bodyEnergy = lendCreepCost(input.body);
  const parts = lendPartCount(input.body);
  const spawnTicks = parts * SPAWN_TICKS_PER_PART;
  const energyWorth = Math.max(0, input.energyWorth);
  const spawnTickWorth = Math.max(0, input.spawnTickWorth);
  const doses = lendBoostDoses(input.body, input.boost);
  let totalBoostParts = 0;
  let mineralEnergy = 0;
  for (const dose of doses) {
    totalBoostParts += dose.parts;
    const qm = dose.parts * perPartMineral;
    const vm = Math.max(0, input.mineralWorth?.[dose.mineral] ?? 0);
    mineralEnergy += qm * vm;
  }
  const labEnergy = totalBoostParts * perPartEnergy;
  const spawnEnergy = spawnTicks * spawnTickWorth;
  const askEnergy = bodyEnergy * energyWorth + spawnEnergy + mineralEnergy + labEnergy * energyWorth;
  const askCredits = input.creditValue > 0 ? askEnergy / input.creditValue : Infinity;
  return {
    bodyEnergy,
    labEnergy,
    mineralEnergy,
    spawnTicks,
    spawnEnergy,
    energyWorth,
    spawnTickWorth,
    doses,
    askEnergy,
    askCredits
  };
}

function roomEnergyWorthFromUses(
  uses: Partial<Record<ResourceConstant, Use[]>> | undefined,
  energySlot: number
): number {
  const eKey = energyResourceKey();
  const list = uses?.[eKey] ?? uses?.["energy" as ResourceConstant];
  if (list === undefined) return 1;
  return nextWorth(list, Math.max(0, energySlot));
}

function donorMineralWorth(
  donor: SpawnWorkingRoom,
  mineral: string,
  amount: number,
  mineralCosts: Partial<Record<string, number>> | undefined,
  sharedMarket: Market | undefined
): number {
  const rSlot = Math.max(0, (donor.stockLeft[mineral] ?? 0) - amount);
  const list = donor.state.uses?.[mineral as ResourceConstant] ?? EMPTY_USES;
  const useWorth = list.length > 0 ? nextWorth(list, rSlot) : 0;
  const baseWorth =
    mineralCosts && mineralCosts[mineral] !== undefined
      ? Math.max(0, mineralCosts[mineral] as number)
      : baseResourceWorth(mineral, donor.state.market ?? sharedMarket);
  return Math.max(useWorth, baseWorth);
}

function buildSpawnStock(state: SpawnLendRoomState, eKey: ResourceConstant): Record<string, number> {
  const stock: Record<string, number> = {};
  const addStore = (src: Partial<Record<ResourceConstant, number>> | undefined): void => {
    if (!src) return;
    for (const k of Object.keys(src)) {
      const v = readStock(src, k);
      if (v > 0) {
        const key = isEnergyResource(k) ? eKey : k;
        stock[key] = (stock[key] ?? 0) + v;
      }
    }
  };
  addStore(state.terminalStore);
  addStore(state.storageStore);
  if (state.stock) {
    for (const k of Object.keys(state.stock)) {
      const key = isEnergyResource(k) ? eKey : k;
      if (stock[key] === undefined) {
        const v = readStock(state.stock, k);
        if (v > 0) stock[key] = v;
      }
    }
  }
  return stock;
}

function isBetterSpawnCandidate(next: SpawnCandidate, best: SpawnCandidate | null): boolean {
  if (!best) return true;
  const diff = next.order.surplusCredits - best.order.surplusCredits;
  if (Math.abs(diff) > GAIN_EPS) return diff > 0;
  if (next.priority !== best.priority) return next.priority > best.priority;
  if (next.order.range !== best.order.range) return next.order.range < best.order.range;
  if (next.order.recipientRoom !== best.order.recipientRoom) {
    return next.order.recipientRoom < best.order.recipientRoom;
  }
  if (next.order.donorRoom !== best.order.donorRoom) {
    return next.order.donorRoom < best.order.donorRoom;
  }
  const nc = next.order.compound ?? next.order.role ?? "";
  const bc = best.order.compound ?? best.order.role ?? "";
  return nc < bc;
}

function donorCanBoost(donor: SpawnWorkingRoom): boolean {
  return donor.state.hasLabs === true && (donor.state.labCount === undefined || donor.state.labCount >= 3);
}

function buildDemandTracker(demand: SpawnLendDemand, recipient: SpawnWorkingRoom): DemandTracker {
  if (demand.kind === "upgrade") {
    const flowEt = readNonNegNumber(demand.upgradeFlowEt ?? recipient.state.upgradeFlowEt);
    const existingWork = Math.floor(readNonNegNumber(demand.existingLentWork));
    const existingCreeps = Math.floor(readNonNegNumber(demand.existingLentCreeps));
    const spots = demand.ctrlSpots;
    return {
      demand,
      recipient,
      remainingFlowEt: Math.max(0, flowEt - existingWork),
      remainingWork:
        demand.workNeeded !== undefined
          ? Math.max(0, Math.floor(readNonNegNumber(demand.workNeeded)) - existingWork)
          : Infinity,
      remainingSpots:
        spots !== undefined ? Math.max(0, Math.floor(readNonNegNumber(spots)) - existingCreeps) : Infinity,
      remainingMaxCreeps:
        demand.maxCreeps !== undefined ? Math.max(0, Math.floor(readNonNegNumber(demand.maxCreeps))) : Infinity,
      remainingProgress: 0,
      remainingBuildWork: Infinity,
      remainingCount: Infinity,
      supplyDist: 0,
      priority: 0
    };
  }
  if (demand.kind === "build") {
    const rawEnergy = readNonNegNumber(demand.buildEnergyEt ?? recipient.state.buildEnergyEt);
    const existingWork = Math.floor(readNonNegNumber(demand.existingLentBuildWork));
    const existingFlow =
      demand.existingLentBuildEnergyEt !== undefined
        ? readNonNegNumber(demand.existingLentBuildEnergyEt)
        : existingWork * buildPowerValue();
    return {
      demand,
      recipient,
      remainingFlowEt: Math.max(0, rawEnergy - existingFlow),
      remainingWork: Infinity,
      remainingSpots: Infinity,
      remainingMaxCreeps:
        demand.maxCreeps !== undefined ? Math.max(0, Math.floor(readNonNegNumber(demand.maxCreeps))) : Infinity,
      remainingProgress: readNonNegNumber(demand.remainingProgress),
      remainingBuildWork:
        demand.maxBuildWork !== undefined
          ? Math.max(0, Math.floor(readNonNegNumber(demand.maxBuildWork)) - existingWork)
          : Infinity,
      remainingCount: Infinity,
      supplyDist:
        readNonNegNumber(demand.buildSupplyDist ?? recipient.state.buildSupplyDist) || DEFAULT_BUILD_SUPPLY_DIST,
      priority: siteLendPriority(demand.structureType)
    };
  }
  const needed = Math.floor(readNonNegNumber(demand.kind === "hunter" ? demand.countNeeded ?? 1 : demand.countNeeded));
  const existing = Math.floor(readNonNegNumber(demand.existingLentCount));
  return {
    demand,
    recipient,
    remainingFlowEt: 0,
    remainingWork: 0,
    remainingSpots: Infinity,
    remainingMaxCreeps: Infinity,
    remainingProgress: 0,
    remainingBuildWork: Infinity,
    remainingCount: Math.max(0, needed - existing),
    supplyDist: 0,
    priority: 0
  };
}

function toResidualDemand(tracker: DemandTracker): SpawnLendDemand | null {
  const d = tracker.demand;
  if (d.kind === "upgrade") {
    if (
      tracker.remainingFlowEt <= 0 ||
      tracker.remainingWork <= 0 ||
      tracker.remainingSpots <= 0 ||
      tracker.remainingMaxCreeps <= 0
    ) {
      return null;
    }
    return {
      ...d,
      upgradeFlowEt: tracker.remainingFlowEt,
      ...(Number.isFinite(tracker.remainingWork) ? { workNeeded: tracker.remainingWork } : {}),
      ...(Number.isFinite(tracker.remainingSpots) ? { ctrlSpots: tracker.remainingSpots } : {}),
      ...(Number.isFinite(tracker.remainingMaxCreeps) ? { maxCreeps: tracker.remainingMaxCreeps } : {}),
      existingLentWork: 0,
      existingLentCreeps: 0
    };
  }
  if (d.kind === "build") {
    if (
      tracker.remainingProgress <= 0 ||
      tracker.remainingFlowEt <= 0 ||
      tracker.remainingBuildWork <= 0 ||
      tracker.remainingMaxCreeps <= 0
    ) {
      return null;
    }
    return {
      ...d,
      remainingProgress: tracker.remainingProgress,
      buildEnergyEt: tracker.remainingFlowEt,
      ...(Number.isFinite(tracker.remainingBuildWork) ? { maxBuildWork: tracker.remainingBuildWork } : {}),
      ...(Number.isFinite(tracker.remainingMaxCreeps) ? { maxCreeps: tracker.remainingMaxCreeps } : {}),
      existingLentBuildWork: 0,
      existingLentBuildEnergyEt: 0
    };
  }
  if (tracker.remainingCount <= 0) return null;
  return {
    ...d,
    countNeeded: tracker.remainingCount,
    existingLentCount: 0
  };
}

function finalizeSpawnCandidate(params: {
  donor: SpawnWorkingRoom;
  tracker: DemandTracker;
  kind: SpawnLendKind;
  role?: string;
  body: LendBodyShape;
  boost?: BoostProfile;
  range: number;
  walk: number;
  activeLife: number;
  bidEnergyPerCreep: number;
  maxCount: number;
  mineralCosts?: Partial<Record<string, number>>;
  sharedMarket?: Market;
}): SpawnCandidate | null {
  const { donor, tracker, body, boost, maxCount } = params;
  if (maxCount < 1) return null;
  const recipient = tracker.recipient;
  if (recipient.availCredits <= 0) return null;
  const perPartMineral = labBoostMineralPerPart();
  const perPartEnergy = labBoostEnergyPerPart();
  const doses = lendBoostDoses(body, boost);
  if (doses.length > 0 && !donorCanBoost(donor)) return null;

  let maxByStock = Infinity;
  let totalBoostParts = 0;
  let totalDoseMineral = 0;
  for (const dose of doses) {
    const reserve = donorCompoundReserve(
      donor.state,
      dose.mineral,
      perPartMineral,
      params.kind === "upgrade" || params.kind === "build" ? params.kind : undefined
    );
    const surplus = (donor.stockLeft[dose.mineral] ?? 0) - reserve;
    const perCreepDose = dose.parts * perPartMineral;
    if (perCreepDose <= 0) continue;
    const fit = Math.floor(Math.max(0, surplus) / perCreepDose);
    if (fit < maxByStock) maxByStock = fit;
    totalBoostParts += dose.parts;
    totalDoseMineral += perCreepDose;
  }
  if (maxByStock < 1) return null;

  const parts = lendPartCount(body);
  const bodyEnergy = lendCreepCost(body);
  const labEnergy = totalBoostParts * perPartEnergy;
  const totalEnergyPerCreep = bodyEnergy + labEnergy;
  const usableEnergy = Math.max(0, donor.energyLeft - donor.energyReserve);
  const maxByEnergy = totalEnergyPerCreep > 0 ? Math.floor(usableEnergy / totalEnergyPerCreep) : Infinity;
  const spawnPerCreep = parts / CREEP_LIFE;
  const maxBySpawn = spawnPerCreep > 0 ? Math.floor((donor.spawnLeft + FLOAT_EPS) / spawnPerCreep) : Infinity;
  let count = Math.min(maxCount, maxByStock, maxByEnergy, maxBySpawn);
  if (count < 1) return null;

  const bidPerCreep = recipient.creditValue > 0 ? params.bidEnergyPerCreep / recipient.creditValue : Infinity;
  const computeAsk = (qty: number): SpawnAskBreakdown => {
    const mineralWorth: Record<string, number> = {};
    for (const dose of doses) {
      const perCreepDose = dose.parts * perPartMineral;
      if (perCreepDose <= 0) continue;
      mineralWorth[dose.mineral] = donorMineralWorth(
        donor,
        dose.mineral,
        qty * perCreepDose,
        params.mineralCosts,
        params.sharedMarket
      );
    }
    const vDonorEnergy = roomEnergyWorthFromUses(
      donor.state.uses,
      Math.max(0, donor.energyLeft - qty * totalEnergyPerCreep)
    );
    return spawnAskBreakdown({
      body,
      boost,
      energyWorth: vDonorEnergy,
      spawnTickWorth: donor.state.spawnTickWorth ?? 0,
      creditValue: donor.creditValue,
      mineralWorth
    });
  };

  let ask = computeAsk(count);
  if (ask.askCredits > 0) {
    const cappedCount = Math.min(count, Math.floor(recipient.availCredits / ask.askCredits));
    if (cappedCount < count) {
      count = cappedCount;
      if (count < 1) return null;
      ask = computeAsk(count);
    }
  }
  while (count >= 1) {
    if (
      params.bidEnergyPerCreep > ask.askEnergy + GAIN_EPS &&
      Math.min(bidPerCreep, recipient.availCredits / count) > ask.askCredits + GAIN_EPS
    ) {
      break;
    }
    count--;
    if (count >= 1) ask = computeAsk(count);
  }
  if (count < 1) return null;

  const askPerCreep = ask.askCredits;

  const cappedBidPerCreep = Math.min(bidPerCreep, recipient.availCredits / count);
  const unitPrice = 0.5 * (cappedBidPerCreep + askPerCreep);
  const creditAmount = count * unitPrice;
  const surplusCredits = count * (cappedBidPerCreep - askPerCreep);

  return {
    donor,
    tracker,
    priority: tracker.priority,
    order: {
      kind: params.kind,
      ...(params.role ? { role: params.role } : {}),
      donorRoom: donor.state.room,
      recipientRoom: recipient.state.room,
      body,
      ...(boost ? { boost } : {}),
      ...(doses.length > 0 ? { compound: firstBoostMineral(doses) } : {}),
      doses,
      count,
      range: params.range,
      walk: params.walk,
      activeLife: params.activeLife,
      bodyEnergyCost: count * bodyEnergy,
      labEnergyCost: count * labEnergy,
      mineralCost: count * totalDoseMineral,
      energyCost: count * totalEnergyPerCreep,
      spawnTicks: count * ask.spawnTicks,
      spawnPartsEt: count * spawnPerCreep,
      spawnTickWorth: ask.spawnTickWorth,
      askEnergy: count * ask.askEnergy,
      bidEnergy: count * params.bidEnergyPerCreep,
      askCredits: count * askPerCreep,
      bidCredits: count * bidPerCreep,
      unitPrice,
      creditAmount,
      surplusCredits
    }
  };
}

export function planDarkPoolSpawns(
  rooms: readonly SpawnLendRoomState[],
  demands: readonly SpawnLendDemand[],
  options: PlanDarkPoolSpawnsOptions = {}
): DarkPoolSpawnResult {
  const maxRoomDist = options.maxRoomDist ?? DEFAULT_MAX_LEND_DIST;
  const tilesPerRoom = options.tilesPerRoom ?? DEFAULT_TILES_PER_ROOM;
  const minRecipientFlowEt = options.minRecipientFlowEt ?? DEFAULT_MIN_SPAWN_FLOW_ET;
  const minBuildEnergyEt = options.minBuildEnergyEt ?? DEFAULT_MIN_SPAWN_FLOW_ET;
  const defaultEnergyReserve = options.defaultEnergyReserve ?? DEFAULT_ENERGY_RESERVE;
  const defaultMaxWork = options.maxWorkPerCreep ?? DEFAULT_MAX_WORK_PER_CREEP;
  const defaultMaxOrder = options.maxCreepsPerOrder ?? DEFAULT_MAX_CREEPS_PER_ORDER;
  const debtTilt = options.debtTilt ?? DEFAULT_DEBT_TILT;
  const distance = options.distance ?? roomLinearDistance;
  const { soldAt, boughtAt } = resolveEnergyRates(options);
  const perPartMineral = labBoostMineralPerPart();
  const perPartEnergy = labBoostEnergyPerPart();
  const eKey = energyResourceKey();

  const working: SpawnWorkingRoom[] = rooms.map(state => {
    const account: RoomCreditAccount = { ...state.account };
    const stockLeft = buildSpawnStock(state, eKey);
    const energyLeft = state.energyAvailable !== undefined ? Math.max(0, state.energyAvailable) : stockLeft[eKey] ?? 0;
    const energyReserve = Math.max(
      readStock(state.ownReserve, eKey),
      readStock(state.ownReserve, "energy"),
      Math.max(0, state.energyReserve ?? defaultEnergyReserve)
    );
    return {
      state,
      account,
      energyCapacity:
        state.energyCapacity !== undefined ? readNonNegNumber(state.energyCapacity) : defaultEnergyCapForRcl(state.rcl),
      energyLeft,
      energyReserve,
      spawnLeft: readNonNegNumber(state.spawnSparePartsEt),
      stockLeft,
      creditValue: roomCreditRate(account, soldAt, boughtAt, debtTilt),
      availCredits: roomAvailableCredits(account, state.committedCredits)
    };
  });

  const roomByName = new Map<string, SpawnWorkingRoom>();
  for (const w of working) roomByName.set(w.state.room, w);

  const trackers: DemandTracker[] = [];
  for (const demand of demands) {
    const recipient = roomByName.get(demand.recipientRoom);
    if (!recipient || recipient.state.allowReceive === false) continue;
    trackers.push(buildDemandTracker(demand, recipient));
  }

  const orders: DarkPoolSpawnOrder[] = [];
  if (working.length >= 2 && trackers.length > 0 && maxRoomDist > 0) {
    for (;;) {
      let best: SpawnCandidate | null = null;
      let bestMeta: { effWork?: number; energyRate?: number; progressRate?: number; activeLife: number } | null = null;

      for (const tracker of trackers) {
        const recipient = tracker.recipient;
        if (recipient.availCredits <= 0) continue;
        const d = tracker.demand;

        for (const donor of working) {
          if (donor.state.room === recipient.state.room) continue;
          if (donor.state.allowDonate === false || donor.spawnLeft <= 0) continue;
          const range = distance(donor.state.room, recipient.state.room);
          if (!Number.isFinite(range) || range <= 0 || range > maxRoomDist) continue;

          const extraWalk =
            d.kind === "upgrade"
              ? readNonNegNumber(d.ctrlWalk ?? recipient.state.ctrlWalk)
              : d.kind === "build"
              ? readNonNegNumber(d.buildSiteWalk ?? recipient.state.buildSiteWalk)
              : readNonNegNumber(d.siteWalk);
          const walk = options.walkTiles
            ? options.walkTiles(donor.state.room, recipient.state.room, range)
            : range * tilesPerRoom + extraWalk;
          if (!Number.isFinite(walk) || walk < 0) continue;

          const usableEnergy = Math.max(0, donor.energyLeft - donor.energyReserve);
          const vRecvEnergy = roomEnergyWorthFromUses(recipient.state.uses, recipient.energyLeft);
          const vRecvSpawn = Math.max(0, recipient.state.spawnTickWorth ?? 0);

          if (d.kind === "upgrade") {
            if (
              tracker.remainingFlowEt < minRecipientFlowEt ||
              tracker.remainingWork <= 0 ||
              tracker.remainingSpots <= 0 ||
              tracker.remainingMaxCreeps <= 0
            ) {
              continue;
            }
            const maxOrder = Math.max(0, Math.floor(d.maxCreepsPerOrder ?? defaultMaxOrder));
            const maxWorkCreep = Math.max(0, Math.floor(d.maxWorkPerCreep ?? defaultMaxWork));
            if (maxOrder <= 0 || maxWorkCreep <= 0) continue;
            const profiles: (BoostProfile | undefined)[] = [];
            if (d.allowUnboosted !== false) profiles.push(undefined);
            if (donorCanBoost(donor)) {
              for (const compound of d.boosts ?? UPGRADE_BOOSTS) profiles.push({ upgrade: compound });
            }
            for (const boost of profiles) {
              const compound = boost?.upgrade;
              const mult = compound ? boostMult("upgrade", compound) : 1;
              const maxWorkByFlow = Math.floor((tracker.remainingFlowEt + FLOAT_EPS) / mult);
              let maxWork = Math.min(maxWorkCreep, tracker.remainingWork, maxWorkByFlow);
              if (compound) {
                const reserve = donorCompoundReserve(donor.state, compound, perPartMineral, "upgrade");
                const surplus = (donor.stockLeft[compound] ?? 0) - reserve;
                const maxByStock = Math.floor(Math.max(0, surplus) / perPartMineral);
                const maxByLabE = Math.floor(usableEnergy / perPartEnergy);
                maxWork = Math.min(maxWork, maxByStock, maxByLabE);
              }
              if (maxWork <= 0) continue;
              const body = upgraderBody(donor.energyCapacity, maxWork, walk, boost);
              if (!body || body.work <= 0) continue;
              const activeLife = lendActiveLife(body, walk);
              if (activeLife <= 0) continue;
              const effWork = compound ? Math.floor(body.work * mult + GAIN_EPS) : body.work;
              if (effWork <= 0) continue;
              const maxByFlow = Math.floor((tracker.remainingFlowEt + FLOAT_EPS) / effWork);
              const maxByWork = Number.isFinite(tracker.remainingWork)
                ? Math.floor(tracker.remainingWork / body.work)
                : Infinity;
              const maxCount = Math.min(
                maxOrder,
                maxByFlow,
                maxByWork,
                tracker.remainingSpots,
                tracker.remainingMaxCreeps
              );
              const bidEnergyPerCreep =
                d.worthPerWorkEt !== undefined
                  ? effWork * activeLife * Math.max(0, d.worthPerWorkEt)
                  : (plainBodyCostForWork(recipient.energyCapacity, body.work) * vRecvEnergy +
                      plainBodyPartsForWork(recipient.energyCapacity, body.work) * SPAWN_TICKS_PER_PART * vRecvSpawn) *
                      (activeLife / CREEP_LIFE) +
                    Math.max(0, effWork - body.work) * activeLife;
              const cand = finalizeSpawnCandidate({
                donor,
                tracker,
                kind: "upgrade",
                body,
                boost,
                range,
                walk,
                activeLife,
                bidEnergyPerCreep,
                maxCount,
                mineralCosts: options.mineralCosts,
                sharedMarket: options.market
              });
              if (cand && isBetterSpawnCandidate(cand, best)) {
                best = cand;
                bestMeta = { effWork, activeLife };
              }
            }
          } else if (d.kind === "build") {
            if (
              tracker.remainingProgress <= 0 ||
              tracker.remainingFlowEt < minBuildEnergyEt ||
              tracker.remainingBuildWork <= 0 ||
              tracker.remainingMaxCreeps <= 0
            ) {
              continue;
            }
            const maxOrder = Math.max(0, Math.floor(d.maxCreepsPerOrder ?? defaultMaxOrder));
            if (maxOrder <= 0) continue;
            const profiles: (BoostProfile | undefined)[] = [];
            if (d.allowUnboosted !== false) profiles.push(undefined);
            if (donorCanBoost(donor)) {
              for (const compound of d.boosts ?? BUILD_BOOSTS) profiles.push({ build: compound });
            }
            for (const boost of profiles) {
              const body = builderBodyFor(
                donor.energyCapacity,
                tracker.supplyDist,
                tracker.remainingFlowEt,
                walk,
                boost
              );
              if (!body || body.work <= 0 || body.work > tracker.remainingBuildWork) continue;
              const activeLife = lendActiveLife(body, walk);
              if (activeLife <= 0) continue;
              const energyRate = buildRate(body, tracker.supplyDist);
              const progressRate = boost ? boostedBuildRate(body, tracker.supplyDist, boost) : energyRate;
              if (energyRate <= 0 || progressRate <= 0) continue;
              let maxByFlow = Math.floor((tracker.remainingFlowEt + FLOAT_EPS) / energyRate);
              if (maxByFlow === 0 && energyRate <= tracker.remainingFlowEt * (CREEP_LIFE / activeLife) + 0.05) {
                maxByFlow = 1;
              }
              const maxByProgress = Math.max(1, Math.ceil(tracker.remainingProgress / (progressRate * activeLife)));
              const maxByBuildWork = Number.isFinite(tracker.remainingBuildWork)
                ? Math.floor(tracker.remainingBuildWork / body.work)
                : Infinity;
              const maxCount = Math.min(maxOrder, maxByFlow, maxByProgress, maxByBuildWork, tracker.remainingMaxCreeps);
              const workShare = Math.min(1, tracker.remainingProgress / (progressRate * activeLife));
              const extraBuildPerTick = Math.max(0, progressRate - energyRate);
              const bidEnergyPerCreep =
                d.worthPerWorkEt !== undefined
                  ? Math.min(tracker.remainingProgress, progressRate * activeLife) * Math.max(0, d.worthPerWorkEt)
                  : (plainBuilderCostForWork(
                      recipient.energyCapacity,
                      tracker.supplyDist,
                      tracker.remainingFlowEt,
                      body.work
                    ) *
                      vRecvEnergy +
                      plainBuilderPartsForWork(
                        recipient.energyCapacity,
                        tracker.supplyDist,
                        tracker.remainingFlowEt,
                        body.work
                      ) *
                        SPAWN_TICKS_PER_PART *
                        vRecvSpawn) *
                      (activeLife / CREEP_LIFE) *
                      workShare +
                    extraBuildPerTick * activeLife * workShare;
              const cand = finalizeSpawnCandidate({
                donor,
                tracker,
                kind: "build",
                body,
                boost,
                range,
                walk,
                activeLife,
                bidEnergyPerCreep,
                maxCount,
                mineralCosts: options.mineralCosts,
                sharedMarket: options.market
              });
              if (cand && isBetterSpawnCandidate(cand, best)) {
                best = cand;
                bestMeta = { energyRate, progressRate, activeLife };
              }
            }
          } else if (d.kind === "hunter") {
            if (tracker.remainingCount <= 0 || d.lairs <= 0) continue;
            const maxOrder = Math.max(0, Math.floor(d.maxCreepsPerOrder ?? defaultMaxOrder));
            if (maxOrder <= 0) continue;
            const profiles: (BoostProfile | undefined)[] = [];
            if (d.allowUnboosted !== false) profiles.push(undefined);
            if (donorCanBoost(donor)) {
              for (const profile of d.boostProfiles ?? DEFAULT_HUNTER_BOOST_PROFILES) profiles.push(profile);
            }
            for (const boost of profiles) {
              const body = hunterBody(donor.energyCapacity, d.lairs, d.lap, boost);
              if (!body) continue;
              const activeLife = lendActiveLife(body, walk);
              if (activeLife <= 0) continue;
              const bidEnergyPerCreep = Math.max(0, d.worthEt) * activeLife;
              const maxCount = Math.min(maxOrder, tracker.remainingCount);
              const cand = finalizeSpawnCandidate({
                donor,
                tracker,
                kind: "hunter",
                body,
                boost,
                range,
                walk,
                activeLife,
                bidEnergyPerCreep,
                maxCount,
                mineralCosts: options.mineralCosts,
                sharedMarket: options.market
              });
              if (cand && isBetterSpawnCandidate(cand, best)) {
                best = cand;
                bestMeta = { activeLife };
              }
            }
          } else {
            if (tracker.remainingCount <= 0) continue;
            const maxOrder = Math.max(0, Math.floor(d.maxCreepsPerOrder ?? defaultMaxOrder));
            if (maxOrder <= 0) continue;
            if (lendPartCount(d.body) <= 0 || lendCreepCost(d.body) > donor.energyCapacity) continue;
            const activeLife = lendActiveLife(d.body, walk);
            if (activeLife <= 0) continue;
            const bidEnergyPerCreep = Math.max(0, d.worthPerCreep) * (activeLife / CREEP_LIFE);
            const maxCount = Math.min(maxOrder, tracker.remainingCount);
            const cand = finalizeSpawnCandidate({
              donor,
              tracker,
              kind: "generic",
              role: d.role,
              body: d.body,
              boost: d.boost,
              range,
              walk,
              activeLife,
              bidEnergyPerCreep,
              maxCount,
              mineralCosts: options.mineralCosts,
              sharedMarket: options.market
            });
            if (cand && isBetterSpawnCandidate(cand, best)) {
              best = cand;
              bestMeta = { activeLife };
            }
          }
        }
      }

      if (!best || !bestMeta) break;
      const { donor: winDonor, tracker: winTracker, order } = best;
      const winRecipient = winTracker.recipient;

      winDonor.spawnLeft = Math.max(0, winDonor.spawnLeft - order.spawnPartsEt);
      winDonor.energyLeft = Math.max(0, winDonor.energyLeft - order.energyCost);
      for (const dose of order.doses) {
        winDonor.stockLeft[dose.mineral] = Math.max(
          0,
          (winDonor.stockLeft[dose.mineral] ?? 0) - order.count * dose.parts * perPartMineral
        );
      }

      winDonor.account.balance += order.creditAmount;
      winRecipient.account.balance -= order.creditAmount;
      winDonor.creditValue = roomCreditRate(winDonor.account, soldAt, boughtAt, debtTilt);
      winDonor.availCredits = roomAvailableCredits(winDonor.account, winDonor.state.committedCredits);
      winRecipient.creditValue = roomCreditRate(winRecipient.account, soldAt, boughtAt, debtTilt);
      winRecipient.availCredits = roomAvailableCredits(winRecipient.account, winRecipient.state.committedCredits);

      if (winTracker.demand.kind === "upgrade") {
        winTracker.remainingFlowEt = Math.max(
          0,
          winTracker.remainingFlowEt - order.count * (bestMeta.effWork ?? order.body.work)
        );
        if (Number.isFinite(winTracker.remainingWork)) {
          winTracker.remainingWork = Math.max(0, winTracker.remainingWork - order.count * order.body.work);
        }
        if (Number.isFinite(winTracker.remainingSpots)) {
          winTracker.remainingSpots = Math.max(0, winTracker.remainingSpots - order.count);
        }
        if (Number.isFinite(winTracker.remainingMaxCreeps)) {
          winTracker.remainingMaxCreeps = Math.max(0, winTracker.remainingMaxCreeps - order.count);
        }
      } else if (winTracker.demand.kind === "build") {
        winTracker.remainingFlowEt = Math.max(0, winTracker.remainingFlowEt - order.count * (bestMeta.energyRate ?? 0));
        winTracker.remainingProgress = Math.max(
          0,
          winTracker.remainingProgress - order.count * (bestMeta.progressRate ?? 0) * bestMeta.activeLife
        );
        if (Number.isFinite(winTracker.remainingBuildWork)) {
          winTracker.remainingBuildWork = Math.max(0, winTracker.remainingBuildWork - order.count * order.body.work);
        }
        if (Number.isFinite(winTracker.remainingMaxCreeps)) {
          winTracker.remainingMaxCreeps = Math.max(0, winTracker.remainingMaxCreeps - order.count);
        }
      } else {
        winTracker.remainingCount = Math.max(0, winTracker.remainingCount - order.count);
      }

      orders.push(order);
    }
  }

  const accounts: Record<string, RoomCreditAccount> = {};
  for (const w of working) accounts[w.state.room] = w.account;

  const residualDemands: SpawnLendDemand[] = [];
  for (const tracker of trackers) {
    const rem = toResidualDemand(tracker);
    if (rem) residualDemands.push(rem);
  }

  return { orders, accounts, residualDemands };
}

export function applyDarkPoolSpawn(
  ledger: OpsCreditMemory,
  order: Pick<DarkPoolSpawnOrder, "donorRoom" | "recipientRoom" | "creditAmount">
): OpsCreditMemory {
  if (order.donorRoom === order.recipientRoom || !Number.isFinite(order.creditAmount) || order.creditAmount === 0) {
    return ledger;
  }
  const donorPrev = ledger.accounts[order.donorRoom] ?? { balance: 0 };
  const recipientPrev = ledger.accounts[order.recipientRoom] ?? { balance: 0 };
  return {
    treasury: ledger.treasury,
    settledTick: ledger.settledTick,
    accounts: {
      ...ledger.accounts,
      [order.donorRoom]: { ...donorPrev, balance: donorPrev.balance + order.creditAmount },
      [order.recipientRoom]: { ...recipientPrev, balance: recipientPrev.balance - order.creditAmount }
    }
  };
}

export type EnergyTransportChannel = "terminal" | "haul";

export interface HaulRouteSpec {
  fromRoom: string;
  toRoom: string;
  dist: number;
  roaded?: boolean;
  tileCount?: number;
  swampTiles?: number;
  haulLoss?: number;
  partsPerEnergy?: number;
}

export interface HaulAskInput {
  haulLoss: number;
  partsPerEnergy?: number;
  energyWorth: number;
  spawnTickWorth: number;
  creditValue: number;
}

export interface HaulAskBreakdown {
  haulLoss: number;
  partsPerEnergy: number;
  energyWorth: number;
  spawnTickWorth: number;
  transportEnergy: number;
  spawnEnergy: number;
  askEnergy: number;
  askCredits: number;
}

export interface HaulRoomState {
  room: string;
  rcl: number;
  bankNodeId?: string;
  terminalNodeId?: string;
  hasBank?: boolean;
  hasTerminal?: boolean;
  terminalCooldown?: number;
  terminalFree?: number;
  terminalStore?: Partial<Record<ResourceConstant, number>>;
  storageStore?: Partial<Record<ResourceConstant, number>>;
  stock?: Partial<Record<ResourceConstant, number>>;
  energyCapacity?: number;
  energyAvailable?: number;
  bufferedEnergy?: number;
  energyReserve?: number;
  exportFlowEt?: number;
  spawnSparePartsEt?: number;
  spawnTickWorth?: number;
  inflowEt?: number;
  maxInflowEt?: number;
  targetFloat?: number;
  allowSend?: boolean;
  allowHaul?: boolean;
  allowReceive?: boolean;
  uses?: Partial<Record<ResourceConstant, Use[]>>;
  ownReserve?: Partial<Record<ResourceConstant, number>>;
  market?: Market;
  committedCredits?: number;
  account: RoomCreditAccount;
}

export interface EnergyHaulDemand {
  recipientRoom: string;
  flowEt: number;
  existingInflowEt?: number;
  maxInflowEt?: number;
  targetFloat?: number;
  bufferedEnergy?: number;
  worthPerEnergy?: number;
  dist?: number;
  allowTerminal?: boolean;
  allowHaul?: boolean;
}

export interface DarkPoolHaulOrder {
  channel: EnergyTransportChannel;
  donorRoom: string;
  recipientRoom: string;
  flowEt: number;
  haulLoss: number;
  partsPerEnergy: number;
  donorDrawEt: number;
  range: number;
  dist?: number;
  body?: BodyShape;
  count?: number;
  lotAmount?: number;
  fuelCost?: number;
  sendEveryTicks?: number;
  spawnPartsEt: number;
  spawnTickWorth: number;
  askEnergy: number;
  bidEnergy: number;
  askCredits: number;
  bidCredits: number;
  unitPrice: number;
  creditRateEt: number;
  surplusCredits: number;
}

export interface PlanDarkPoolHaulsOptions {
  minLot?: number;
  minTermEnergyBatch?: number;
  minFlowEt?: number;
  maxHaulRoomDist?: number;
  tilesPerRoom?: number;
  terminalCooldown?: number;
  defaultEnergyReserve?: number;
  defaultMaxFuel?: number;
  settlementTicks?: number;
  soldAt?: number;
  boughtAt?: number;
  debtTilt?: number;
  market?: Market;
  routes?: readonly HaulRouteSpec[];
  distance?: (fromRoom: string, toRoom: string) => number;
  distFn?: (fromRoom: string, toRoom: string, range: number) => number;
  costFn?: (amount: number, fromRoom: string, toRoom: string, range: number) => number;
}

export interface TerminalEnergyBatchInput {
  flowEt: number;
  range: number;
  maxSendable: number;
  terminalFree: number;
  haveEnergy?: number;
  terminalCooldown?: number;
  minBatch?: number;
  minLot?: number;
  useFullLot?: boolean;
  costFn?: (amount: number, fromRoom: string, toRoom: string, range: number) => number;
  fromRoom?: string;
  toRoom?: string;
}

export interface TerminalEnergyBatch {
  amount: number;
  cost: number;
  cadenceTicks: number;
  batched: boolean;
}

export interface SpawnlessHaulInput {
  room: string;
  rcl: number;
  account: RoomCreditAccount;
  buildEnergyEt: number;
  upgradeEnergyEt?: number;
  remainingBuildProgress?: number;
  bufferedEnergy?: number;
  existingInflowEt?: number;
  maxInflowEt?: number;
  targetFloat?: number;
  dist?: number;
  worthPerEnergy?: number;
  uses?: Partial<Record<ResourceConstant, Use[]>>;
  committedCredits?: number;
}

export interface SpawnlessHaulTarget {
  state: HaulRoomState;
  demand: EnergyHaulDemand;
}

export interface DarkPoolHaulResult {
  orders: DarkPoolHaulOrder[];
  accounts: Record<string, RoomCreditAccount>;
  residualDemands: EnergyHaulDemand[];
  residualDonorExportEt: Record<string, number>;
  residualDonorSpawnPartsEt: Record<string, number>;
}

export type DarkPoolHaulSettlement =
  | { donorRoom: string; recipientRoom: string; creditAmount: number }
  | { donorRoom: string; recipientRoom: string; amount: number; unitPrice: number };

interface HaulWorkingRoom {
  state: HaulRoomState;
  account: RoomCreditAccount;
  energyCapacity: number;
  energyStock: number;
  termEnergyLeft: number;
  storEnergyLeft: number;
  hasSeparateTermStore: boolean;
  termFree: number;
  energyReserve: number;
  ownEnergyReserve: number;
  exportLeft: number;
  spawnLeft: number;
  normEnergyUses: Use[];
  creditValue: number;
  availCredits: number;
}

interface HaulDemandTracker {
  demand: EnergyHaulDemand;
  recipient: HaulWorkingRoom;
  initialExistingInflowEt: number;
  allocatedInflowEt: number;
  remainingDemandEt: number;
  maxInflowEt: number;
  explicitTargetFloat: number;
  buffered: number;
  committedFloat: number;
}

interface HaulCandidate {
  donor: HaulWorkingRoom;
  tracker: HaulDemandTracker;
  order: DarkPoolHaulOrder;
  unitSurplusEnergy: number;
}

function hasActiveHaulTerminal(state: Pick<HaulRoomState, "rcl" | "hasTerminal">): boolean {
  return state.rcl >= 6 && state.hasTerminal !== false;
}

function readEnergyFromMap(src: Partial<Record<ResourceConstant, number>> | undefined, eKey: ResourceConstant): number {
  if (!src) return 0;
  if (src[eKey] !== undefined) return readStock(src, eKey);
  return readStock(src, "energy");
}

function hasEnergyKey(src: Partial<Record<ResourceConstant, number>> | undefined, eKey: ResourceConstant): boolean {
  return src !== undefined && (src[eKey] !== undefined || src["energy" as ResourceConstant] !== undefined);
}

function energyUsesForRoom(uses: Partial<Record<ResourceConstant, Use[]>> | undefined): Use[] {
  if (!uses) return EMPTY_USES;
  const eKey = energyResourceKey();
  return uses[eKey] ?? uses["energy" as ResourceConstant] ?? EMPTY_USES;
}

export function banklessTargetFloat(rcl: number, dist: number, pileFloat = DEFAULT_PILE_FLOAT): number {
  const base = rcl <= 2 ? DEFAULT_BANKLESS_FLOAT_LOW : DEFAULT_BANKLESS_FLOAT_HIGH;
  const rate = rcl <= 2 ? 30 : 60;
  const d = Number.isFinite(dist) && dist > 0 ? dist : 0;
  return Math.min(Math.max(0, pileFloat), Math.max(base, 2 * d * rate));
}

export function isTerminalFullForEnergy(
  terminalFree: number | undefined,
  minBatch = DEFAULT_MIN_TERM_ENERGY_BATCH
): boolean {
  if (terminalFree === undefined || !Number.isFinite(terminalFree)) return false;
  return Math.max(0, Math.floor(terminalFree)) < Math.max(1, Math.floor(minBatch));
}

export function resolveTerminalEnergyBatch(input: TerminalEnergyBatchInput): TerminalEnergyBatch | null {
  const flowEt = readNonNegNumber(input.flowEt);
  const minLot = Math.max(1, Math.floor(input.minLot ?? MIN_LOT));
  const minBatch = Math.max(minLot, Math.floor(input.minBatch ?? DEFAULT_MIN_TERM_ENERGY_BATCH));
  const maxSendable = Math.max(0, Math.floor(input.maxSendable));
  if (flowEt <= 0 || maxSendable < minBatch || isTerminalFullForEnergy(input.terminalFree, minBatch)) return null;
  const terminalFree = Math.max(0, Math.floor(input.terminalFree));
  const cooldown = Math.max(1, Math.floor(input.terminalCooldown ?? DEFAULT_TERMINAL_COOLDOWN));
  const range = Number.isFinite(input.range) && input.range > 0 ? input.range : 0;
  const rawDesired = Math.floor(flowEt * cooldown);
  const baseAmount = Math.min(maxSendable, terminalFree, Math.max(minBatch, rawDesired));
  if (baseAmount < minBatch) return null;
  const costAt = (q: number): number =>
    input.costFn && input.fromRoom !== undefined && input.toRoom !== undefined
      ? input.costFn(q, input.fromRoom, input.toRoom, range)
      : range > 0
      ? Math.ceil(q * shipShare(range))
      : 0;
  let amount = baseAmount;
  let cost = costAt(amount);
  if (input.useFullLot !== false && range > 0) {
    const full = Math.min(fullLot(baseAmount, range), maxSendable, terminalFree);
    if (full > amount) {
      const fullCost = costAt(full);
      if (input.haveEnergy === undefined || input.haveEnergy >= full + fullCost) {
        amount = full;
        cost = fullCost;
      }
    }
  }
  if (input.haveEnergy !== undefined && input.haveEnergy < amount + cost) return null;
  const batched = baseAmount > rawDesired;
  const cadenceTicks = batched ? Math.max(cooldown, Math.ceil(amount / flowEt)) : cooldown;
  return {
    amount,
    cost,
    cadenceTicks,
    batched
  };
}

export function shouldSendTerminalEnergyBatch(
  elapsedTicks: number,
  batch: Pick<TerminalEnergyBatch, "amount" | "cost" | "cadenceTicks">,
  haveEnergy: number,
  terminalFree: number | undefined,
  terminalCooldown = 0
): boolean {
  if (terminalCooldown > 0) return false;
  if (isTerminalFullForEnergy(terminalFree, batch.amount)) return false;
  if (haveEnergy < batch.amount + batch.cost) return false;
  return elapsedTicks >= batch.cadenceTicks;
}

export function buildSpawnlessHaulTarget(input: SpawnlessHaulInput): SpawnlessHaulTarget | null {
  const buildEt = readNonNegNumber(input.buildEnergyEt);
  const upgradeEt = readNonNegNumber(input.upgradeEnergyEt);
  const hasBuildRemaining =
    input.remainingBuildProgress === undefined || readNonNegNumber(input.remainingBuildProgress) > 0;
  const demandFlowEt = (hasBuildRemaining ? buildEt : 0) + upgradeEt;
  if (demandFlowEt <= 0) return null;
  const bufferedEnergy = readNonNegNumber(input.bufferedEnergy);
  const existingInflowEt = readNonNegNumber(input.existingInflowEt);
  const maxInflowEt = input.maxInflowEt !== undefined ? Math.max(0, input.maxInflowEt) : demandFlowEt;
  const explicitTargetFloat = input.targetFloat !== undefined ? Math.max(0, input.targetFloat) : undefined;
  const computedTargetFloat =
    explicitTargetFloat !== undefined
      ? explicitTargetFloat
      : input.dist !== undefined
      ? banklessTargetFloat(input.rcl, input.dist)
      : undefined;
  const worthPerEnergy = input.worthPerEnergy !== undefined ? Math.max(0, input.worthPerEnergy) : 1.4;
  const state: HaulRoomState = {
    room: input.room,
    rcl: input.rcl,
    hasBank: false,
    hasTerminal: false,
    bufferedEnergy,
    inflowEt: existingInflowEt,
    maxInflowEt,
    ...(computedTargetFloat !== undefined ? { targetFloat: computedTargetFloat } : {}),
    allowSend: false,
    allowHaul: false,
    allowReceive: true,
    uses: input.uses ?? { [energyResourceKey()]: [{ worth: worthPerEnergy, amount: DEFAULT_PILE_FLOAT }] },
    ...(input.committedCredits !== undefined ? { committedCredits: input.committedCredits } : {}),
    account: { ...input.account }
  };
  const demand: EnergyHaulDemand = {
    recipientRoom: input.room,
    flowEt: demandFlowEt,
    existingInflowEt,
    maxInflowEt,
    ...(computedTargetFloat !== undefined ? { targetFloat: computedTargetFloat } : {}),
    bufferedEnergy,
    worthPerEnergy,
    ...(input.dist !== undefined ? { dist: input.dist } : {}),
    allowTerminal: false,
    allowHaul: true
  };
  return { state, demand };
}

function resolveExplicitTargetFloat(demand: EnergyHaulDemand, recipient: HaulRoomState): number {
  const fromDemand = demand.targetFloat !== undefined ? Math.max(0, demand.targetFloat) : Infinity;
  const fromRoom = recipient.targetFloat !== undefined ? Math.max(0, recipient.targetFloat) : Infinity;
  return Math.min(fromDemand, fromRoom);
}

function buildHaulEnergyState(
  state: HaulRoomState,
  eKey: ResourceConstant
): { energyStock: number; termEnergyLeft: number; storEnergyLeft: number; hasSeparateTermStore: boolean } {
  const hasSeparateTermStore = state.terminalStore !== undefined;
  const hasTerm = hasEnergyKey(state.terminalStore, eKey);
  const hasStor = hasEnergyKey(state.storageStore, eKey);
  const termEnergyLeft = readEnergyFromMap(state.terminalStore, eKey);
  const storEnergyLeft = readEnergyFromMap(state.storageStore, eKey);
  let energyStock = termEnergyLeft + storEnergyLeft;
  if (!hasTerm && !hasStor) {
    if (hasEnergyKey(state.stock, eKey)) energyStock = readEnergyFromMap(state.stock, eKey);
    else if (state.bufferedEnergy !== undefined) energyStock = readNonNegNumber(state.bufferedEnergy);
    else if (state.energyAvailable !== undefined) energyStock = readNonNegNumber(state.energyAvailable);
  }
  return { energyStock, termEnergyLeft, storEnergyLeft, hasSeparateTermStore };
}

function scoreHaulChannelTerms(
  flowEt: number,
  dist: number,
  energyCapacity: number,
  spawnLeft: number,
  exportLeft: number,
  route: HaulRouteSpec | undefined,
  minFlowEt: number
): {
  flowEt: number;
  haulLoss: number;
  partsPerEnergy: number;
  donorDrawEt: number;
  spawnPartsEt: number;
  body?: BodyShape;
  count?: number;
} | null {
  if (flowEt < minFlowEt || !Number.isFinite(dist) || dist <= 0 || exportLeft <= 0) return null;
  if (route?.haulLoss !== undefined) {
    const explicitLoss = Math.max(0, route.haulLoss);
    const explicitPartsPerE = Math.max(0, route.partsPerEnergy ?? 0);
    const maxByExport = exportLeft / (1 + explicitLoss);
    const maxByExplicitSpawn = explicitPartsPerE > 0 ? spawnLeft / explicitPartsPerE : Infinity;
    const explicitFlow = Math.min(flowEt, maxByExport, maxByExplicitSpawn);
    if (explicitFlow < minFlowEt) return null;
    return {
      flowEt: explicitFlow,
      haulLoss: explicitLoss,
      partsPerEnergy: explicitPartsPerE,
      donorDrawEt: explicitFlow * (1 + explicitLoss),
      spawnPartsEt: explicitFlow * explicitPartsPerE
    };
  }
  if (spawnLeft <= 0 || energyCapacity <= 0) return null;
  const roaded = route?.roaded === true;
  const tileCount = route?.tileCount !== undefined ? Math.max(0, route.tileCount) : Math.max(0, dist);
  const swampTiles = route?.swampTiles !== undefined ? Math.max(0, route.swampTiles) : 0;
  const scoreOne = (b: BodyShape, targetFlow: number, n: number) => {
    const hire = scoreSpawn(b, dist);
    const ttl = hire.arrivalTtl ?? 0;
    const perHaulerFlow = targetFlow / Math.max(1, n);
    return roaded
      ? scoreRoadHaul(b, dist, ttl, perHaulerFlow, true, tileCount, swampTiles, Math.max(1, n))
      : scoreHaul(b, dist, ttl, perHaulerFlow);
  };
  const quoteBody = haulerBodyFor(flowEt, dist, energyCapacity, roaded);
  if (!quoteBody) return null;
  const quoteScore = scoreOne(quoteBody, flowEt, 1);
  if (!quoteScore.ok || quoteScore.outputEt <= 0) return null;
  const roughLoss = quoteScore.consumes.energyEt / quoteScore.outputEt;
  const sizedFlow = Math.min(flowEt, exportLeft / (1 + roughLoss));
  if (sizedFlow < minFlowEt) return null;
  const fleet = haulerFleetFor(sizedFlow, dist, energyCapacity, roaded);
  const body = fleet?.body ?? quoteBody;
  const wantCount = fleet?.count ?? Math.max(1, Math.ceil(sizedFlow / quoteScore.outputEt));
  let each = scoreOne(body, sizedFlow, wantCount);
  if (!each.ok || each.outputEt <= 0 || each.consumes.spawnPartsEt <= 0) return null;
  const maxBySpawn = Math.floor((spawnLeft + FLOAT_EPS) / each.consumes.spawnPartsEt);
  const count = Math.min(wantCount, maxBySpawn);
  if (count < 1) return null;
  let settledFlow = Math.min(sizedFlow, count * each.outputEt);
  if (settledFlow < minFlowEt) return null;
  each = scoreOne(body, settledFlow, count);
  if (!each.ok || each.outputEt <= 0) return null;
  const bodyCostEt = count * each.consumes.energyEt;
  if (settledFlow + bodyCostEt > exportLeft + FLOAT_EPS) {
    settledFlow = Math.min(settledFlow, Math.max(0, exportLeft - bodyCostEt));
    if (settledFlow < minFlowEt) return null;
    each = scoreOne(body, settledFlow, count);
    if (!each.ok || each.outputEt <= 0) return null;
  }
  const actualBodyCostEt = count * each.consumes.energyEt;
  const totalSpawnPartsEt = count * each.consumes.spawnPartsEt;
  if (settledFlow + actualBodyCostEt > exportLeft + FLOAT_EPS || totalSpawnPartsEt > spawnLeft + FLOAT_EPS) {
    return null;
  }
  const haulLoss = each.consumes.energyEt / each.outputEt;
  const partsPerEnergy = each.consumes.spawnPartsEt / each.outputEt;
  return {
    flowEt: settledFlow,
    haulLoss,
    partsPerEnergy,
    donorDrawEt: settledFlow + actualBodyCostEt,
    spawnPartsEt: totalSpawnPartsEt,
    body,
    count
  };
}

function pickCheaperHaulCandidate(current: HaulCandidate | null, next: HaulCandidate): HaulCandidate {
  if (!current) return next;
  if (Math.abs(next.order.askCredits - current.order.askCredits) > GAIN_EPS) {
    return next.order.askCredits < current.order.askCredits ? next : current;
  }
  if (Math.abs(next.order.askEnergy - current.order.askEnergy) > GAIN_EPS) {
    return next.order.askEnergy < current.order.askEnergy ? next : current;
  }
  if (next.order.channel === "terminal" && current.order.channel !== "terminal") return next;
  return current;
}

function isBetterHaulCandidate(next: HaulCandidate, best: HaulCandidate | null): boolean {
  if (!best) return true;
  if (Math.abs(next.unitSurplusEnergy - best.unitSurplusEnergy) > GAIN_EPS) {
    return next.unitSurplusEnergy > best.unitSurplusEnergy;
  }
  if (Math.abs(next.order.surplusCredits - best.order.surplusCredits) > GAIN_EPS) {
    return next.order.surplusCredits > best.order.surplusCredits;
  }
  if (next.order.channel !== best.order.channel) return next.order.channel === "terminal";
  if (next.order.range !== best.order.range) return next.order.range < best.order.range;
  if (next.order.recipientRoom !== best.order.recipientRoom) {
    return next.order.recipientRoom < best.order.recipientRoom;
  }
  return next.order.donorRoom < best.order.donorRoom;
}

export function haulAskBreakdown(input: HaulAskInput): HaulAskBreakdown {
  const haulLoss = Math.max(0, input.haulLoss);
  const partsPerEnergy = Math.max(0, input.partsPerEnergy ?? 0);
  const energyWorth = Math.max(0, input.energyWorth);
  const spawnTickWorth = Math.max(0, input.spawnTickWorth);
  const transportEnergy = (1 + haulLoss) * energyWorth;
  const spawnEnergy = partsPerEnergy * spawnTickWorth;
  const askEnergy = transportEnergy + spawnEnergy;
  const askCredits = input.creditValue > 0 ? askEnergy / input.creditValue : Infinity;
  return {
    haulLoss,
    partsPerEnergy,
    energyWorth,
    spawnTickWorth,
    transportEnergy,
    spawnEnergy,
    askEnergy,
    askCredits
  };
}

export function planDarkPoolHauls(
  rooms: readonly HaulRoomState[],
  demands: readonly EnergyHaulDemand[],
  options: PlanDarkPoolHaulsOptions = {}
): DarkPoolHaulResult {
  const minLot = options.minLot ?? MIN_LOT;
  const hasExplicitTermBatch = options.minTermEnergyBatch !== undefined;
  const minTermBatch = Math.max(minLot, Math.floor(options.minTermEnergyBatch ?? minLot));
  const minFlowEt = Math.max(GAIN_EPS, options.minFlowEt ?? DEFAULT_MIN_HAUL_FLOW_ET);
  const maxHaulRoomDist = options.maxHaulRoomDist ?? DEFAULT_MAX_LEND_DIST;
  const tilesPerRoom = options.tilesPerRoom ?? DEFAULT_TILES_PER_ROOM;
  const terminalCooldown = Math.max(1, options.terminalCooldown ?? DEFAULT_TERMINAL_COOLDOWN);
  const defaultEnergyReserve = options.defaultEnergyReserve ?? DEFAULT_ENERGY_RESERVE;
  const defaultMaxFuel = options.defaultMaxFuel ?? Infinity;
  const settlementTicks =
    options.settlementTicks !== undefined && Number.isFinite(options.settlementTicks)
      ? Math.max(0, options.settlementTicks)
      : 1;
  const debtTilt = options.debtTilt ?? DEFAULT_DEBT_TILT;
  const distance = options.distance ?? roomLinearDistance;
  const useDefaultCost = options.costFn === undefined;
  const costFn = options.costFn ?? defaultCost;
  const { soldAt, boughtAt } = resolveEnergyRates(options);
  const eKey = energyResourceKey();

  const routeMap = new Map<string, HaulRouteSpec>();
  if (options.routes) {
    for (const r of options.routes) {
      routeMap.set(`${r.fromRoom}->${r.toRoom}`, r);
    }
  }

  const working: HaulWorkingRoom[] = rooms.map(state => {
    const account: RoomCreditAccount = { ...state.account };
    const { energyStock, termEnergyLeft, storEnergyLeft, hasSeparateTermStore } = buildHaulEnergyState(state, eKey);
    const ownEnergyReserve = Math.max(readStock(state.ownReserve, eKey), readStock(state.ownReserve, "energy"));
    const energyReserve = Math.max(ownEnergyReserve, Math.max(0, state.energyReserve ?? defaultEnergyReserve));
    return {
      state,
      account,
      energyCapacity:
        state.energyCapacity !== undefined ? readNonNegNumber(state.energyCapacity) : defaultEnergyCapForRcl(state.rcl),
      energyStock,
      termEnergyLeft,
      storEnergyLeft,
      hasSeparateTermStore,
      termFree: state.terminalFree === undefined ? Infinity : Math.max(0, Math.floor(state.terminalFree)),
      energyReserve,
      ownEnergyReserve,
      exportLeft: state.exportFlowEt !== undefined ? readNonNegNumber(state.exportFlowEt) : Infinity,
      spawnLeft: readNonNegNumber(state.spawnSparePartsEt),
      normEnergyUses: normalizeUses(energyUsesForRoom(state.uses)),
      creditValue: roomCreditRate(account, soldAt, boughtAt, debtTilt),
      availCredits: roomAvailableCredits(account, state.committedCredits)
    };
  });

  const roomByName = new Map<string, HaulWorkingRoom>();
  for (const w of working) roomByName.set(w.state.room, w);

  const trackers: HaulDemandTracker[] = [];
  for (const demand of demands) {
    const recipient = roomByName.get(demand.recipientRoom);
    if (!recipient || recipient.state.allowReceive === false) continue;
    const initialExistingInflowEt = readNonNegNumber(
      demand.existingInflowEt !== undefined ? demand.existingInflowEt : recipient.state.inflowEt
    );
    const remainingDemandEt = Math.max(0, readNonNegNumber(demand.flowEt) - initialExistingInflowEt);
    const explicitTargetFloat = resolveExplicitTargetFloat(demand, recipient.state);
    const buffered = readNonNegNumber(
      demand.bufferedEnergy !== undefined
        ? demand.bufferedEnergy
        : recipient.state.bufferedEnergy !== undefined
        ? recipient.state.bufferedEnergy
        : recipient.energyStock
    );
    const maxInflowEt = Math.min(
      demand.maxInflowEt !== undefined ? Math.max(0, demand.maxInflowEt) : Infinity,
      recipient.state.maxInflowEt !== undefined ? Math.max(0, recipient.state.maxInflowEt) : Infinity
    );
    trackers.push({
      demand,
      recipient,
      initialExistingInflowEt,
      allocatedInflowEt: initialExistingInflowEt,
      remainingDemandEt,
      maxInflowEt,
      explicitTargetFloat,
      buffered,
      committedFloat: 0
    });
  }

  const usedTerminalSenders = new Set<string>();
  const orders: DarkPoolHaulOrder[] = [];

  const evaluateChannelEnergy = (
    donor: HaulWorkingRoom,
    recipient: HaulWorkingRoom,
    demand: EnergyHaulDemand,
    donorDraw: number,
    recvAdd: number
  ): { vDonor: number; vRecv: number } => {
    const useSmooth = sameUseCurve(donor.normEnergyUses, recipient.normEnergyUses);
    const donorUses = energyUsesForRoom(donor.state.uses);
    const recvUses = energyUsesForRoom(recipient.state.uses);
    const donorSlot = Math.max(0, donor.energyStock - Math.ceil(donorDraw));
    const recvSlot = recipient.energyStock + Math.floor(recvAdd);
    const vDonor = useSmooth
      ? smoothEnergyWorth(donor.normEnergyUses, donorSlot)
      : donorUses.length > 0 || donor.state.uses !== undefined
      ? nextWorth(donorUses, donorSlot)
      : 1;
    const vRecv =
      demand.worthPerEnergy !== undefined
        ? Math.max(0, demand.worthPerEnergy)
        : useSmooth
        ? smoothEnergyWorth(recipient.normEnergyUses, recvSlot)
        : recvUses.length > 0 || recipient.state.uses !== undefined
        ? nextWorth(recvUses, recvSlot)
        : 1;
    return { vDonor, vRecv };
  };

  if (working.length >= 2 && trackers.length > 0) {
    for (;;) {
      let best: HaulCandidate | null = null;

      for (const tracker of trackers) {
        const recipient = tracker.recipient;
        if (recipient.availCredits <= 0 || tracker.remainingDemandEt < minFlowEt) continue;
        const d = tracker.demand;
        const inflowHeadroomEt = Number.isFinite(tracker.maxInflowEt)
          ? Math.max(0, tracker.maxInflowEt - tracker.allocatedInflowEt)
          : Infinity;
        if (inflowHeadroomEt < minFlowEt) continue;

        for (const donor of working) {
          if (donor.state.room === recipient.state.room || donor.state.allowSend === false) continue;
          const usableTotal = Math.max(0, donor.energyStock - donor.energyReserve);
          if (usableTotal <= 0 || donor.exportLeft < minFlowEt) continue;

          const range = distance(donor.state.room, recipient.state.room);
          if (!Number.isFinite(range) || range <= 0) continue;
          const route = routeMap.get(`${donor.state.room}->${recipient.state.room}`);
          const dist =
            route?.dist !== undefined
              ? route.dist
              : d.dist !== undefined
              ? d.dist
              : options.distFn
              ? options.distFn(donor.state.room, recipient.state.room, range)
              : range * tilesPerRoom;

          const effTargetFloat = Number.isFinite(tracker.explicitTargetFloat)
            ? tracker.explicitTargetFloat
            : recipient.state.hasBank === false
            ? banklessTargetFloat(recipient.state.rcl, dist)
            : Infinity;
          const remainingFloat = Number.isFinite(effTargetFloat)
            ? Math.max(0, effTargetFloat - tracker.buffered - tracker.committedFloat)
            : Infinity;
          const floatCapEt = Number.isFinite(remainingFloat)
            ? Math.max(0, remainingFloat / (2 * Math.max(1, dist)) - tracker.initialExistingInflowEt)
            : Infinity;
          const capDemandEt = Math.min(tracker.remainingDemandEt, inflowHeadroomEt, floatCapEt);
          if (capDemandEt < minFlowEt) continue;

          let bestPairCand: HaulCandidate | null = null;

          const termEligible =
            d.allowTerminal !== false &&
            hasActiveHaulTerminal(donor.state) &&
            hasActiveHaulTerminal(recipient.state) &&
            (donor.state.terminalCooldown ?? 0) <= 0 &&
            !usedTerminalSenders.has(donor.state.room) &&
            !isTerminalFullForEnergy(recipient.termFree, minTermBatch);

          if (termEligible) {
            const termLoss = useDefaultCost
              ? shipShare(range)
              : costFn(10000, donor.state.room, recipient.state.room, range) / 10000;
            const ownKeep = Math.max(0, donor.ownEnergyReserve - donor.storEnergyLeft);
            const keepInTerm = Math.max(donor.energyReserve, ownKeep);
            const usableTermEnergy = donor.hasSeparateTermStore
              ? Math.max(0, donor.termEnergyLeft - keepInTerm)
              : usableTotal;
            const maxLot = maxEnergySendable(
              usableTermEnergy,
              defaultMaxFuel,
              recipient.termFree,
              donor.state.room,
              recipient.state.room,
              range,
              costFn
            );
            if (maxLot >= minTermBatch) {
              const maxByExport = donor.exportLeft / (1 + termLoss);
              const maxByTermFree = maxLot / terminalCooldown;
              let flowEt = Math.min(capDemandEt, maxByExport, maxByTermFree);
              if (flowEt >= minFlowEt) {
                let lotAmount = 0;
                let fuelCost = 0;
                let sendEveryTicks = terminalCooldown;
                let haveLot = false;
                if (hasExplicitTermBatch) {
                  const batch = resolveTerminalEnergyBatch({
                    flowEt,
                    range,
                    maxSendable: maxLot,
                    terminalFree: recipient.termFree,
                    terminalCooldown,
                    minBatch: minTermBatch,
                    minLot,
                    useFullLot: useDefaultCost,
                    costFn,
                    fromRoom: donor.state.room,
                    toRoom: recipient.state.room
                  });
                  if (batch) {
                    lotAmount = batch.amount;
                    fuelCost = batch.cost;
                    sendEveryTicks = batch.cadenceTicks;
                    haveLot = true;
                  }
                } else {
                  lotAmount = Math.min(maxLot, Math.floor(flowEt * terminalCooldown));
                  if (lotAmount >= minLot) {
                    if (useDefaultCost && lotAmount * termLoss > 0) {
                      const rounded = Math.min(fullLot(lotAmount, range), maxLot);
                      if (rounded > lotAmount && rounded / terminalCooldown <= Math.min(capDemandEt, maxByExport)) {
                        lotAmount = rounded;
                      }
                    }
                    fuelCost = costFn(lotAmount, donor.state.room, recipient.state.room, range);
                    haveLot = true;
                  }
                }
                if (haveLot) {
                  const donorDrawEt = flowEt * (1 + termLoss);
                  const { vDonor, vRecv } = evaluateChannelEnergy(donor, recipient, d, lotAmount + fuelCost, lotAmount);
                  const ask = haulAskBreakdown({
                    haulLoss: termLoss,
                    partsPerEnergy: 0,
                    energyWorth: vDonor,
                    spawnTickWorth: 0,
                    creditValue: donor.creditValue
                  });
                  const bidCredits = recipient.creditValue > 0 ? vRecv / recipient.creditValue : Infinity;
                  if (vRecv > ask.askEnergy + GAIN_EPS && bidCredits > ask.askCredits + GAIN_EPS) {
                    if (settlementTicks > 0 && ask.askCredits > 0) {
                      flowEt = Math.min(flowEt, recipient.availCredits / (ask.askCredits * settlementTicks));
                    }
                    let settledLot = 0;
                    let settledFuel = 0;
                    let settledEvery = sendEveryTicks;
                    let haveSettled = false;
                    if (flowEt >= minFlowEt) {
                      if (hasExplicitTermBatch) {
                        const settledBatch = resolveTerminalEnergyBatch({
                          flowEt,
                          range,
                          maxSendable: maxLot,
                          terminalFree: recipient.termFree,
                          terminalCooldown,
                          minBatch: minTermBatch,
                          minLot,
                          useFullLot: useDefaultCost,
                          costFn,
                          fromRoom: donor.state.room,
                          toRoom: recipient.state.room
                        });
                        if (settledBatch) {
                          settledLot = settledBatch.amount;
                          settledFuel = settledBatch.cost;
                          settledEvery = settledBatch.cadenceTicks;
                          haveSettled = true;
                        }
                      } else {
                        settledLot = Math.min(lotAmount, Math.floor(flowEt * terminalCooldown));
                        if (settledLot >= minLot) {
                          settledFuel = costFn(settledLot, donor.state.room, recipient.state.room, range);
                          haveSettled = true;
                        }
                      }
                    }
                    if (haveSettled) {
                      const cappedBid =
                        settlementTicks > 0
                          ? Math.min(bidCredits, recipient.availCredits / (flowEt * settlementTicks))
                          : bidCredits;
                      if (cappedBid > ask.askCredits + GAIN_EPS) {
                        const unitPrice = 0.5 * (cappedBid + ask.askCredits);
                        const creditRateEt = flowEt * unitPrice;
                        bestPairCand = pickCheaperHaulCandidate(bestPairCand, {
                          donor,
                          tracker,
                          unitSurplusEnergy: vRecv - ask.askEnergy,
                          order: {
                            channel: "terminal",
                            donorRoom: donor.state.room,
                            recipientRoom: recipient.state.room,
                            flowEt,
                            haulLoss: termLoss,
                            partsPerEnergy: 0,
                            donorDrawEt: Math.min(donorDrawEt, flowEt * (1 + termLoss)),
                            range,
                            lotAmount: settledLot,
                            fuelCost: settledFuel,
                            sendEveryTicks: settledEvery,
                            spawnPartsEt: 0,
                            spawnTickWorth: 0,
                            askEnergy: ask.askEnergy,
                            bidEnergy: vRecv,
                            askCredits: ask.askCredits,
                            bidCredits: cappedBid,
                            unitPrice,
                            creditRateEt,
                            surplusCredits: flowEt * (cappedBid - ask.askCredits)
                          }
                        });
                      }
                    }
                  }
                }
              }
            }
          }

          const haulRangeOk = route !== undefined || d.dist !== undefined || range <= maxHaulRoomDist;
          const haulEligible = d.allowHaul !== false && donor.state.allowHaul !== false && haulRangeOk;
          if (haulEligible) {
            const haulCap = Math.min(capDemandEt, usableTotal);
            const terms = scoreHaulChannelTerms(
              haulCap,
              dist,
              donor.energyCapacity,
              donor.spawnLeft,
              Math.min(donor.exportLeft, usableTotal),
              route,
              minFlowEt
            );
            if (terms) {
              const { vDonor, vRecv } = evaluateChannelEnergy(
                donor,
                recipient,
                d,
                terms.donorDrawEt * Math.max(1, settlementTicks),
                terms.flowEt * Math.max(1, settlementTicks)
              );
              const spawnTickWorth = Math.max(0, donor.state.spawnTickWorth ?? 0);
              const ask = haulAskBreakdown({
                haulLoss: terms.haulLoss,
                partsPerEnergy: terms.partsPerEnergy,
                energyWorth: vDonor,
                spawnTickWorth,
                creditValue: donor.creditValue
              });
              const bidCredits = recipient.creditValue > 0 ? vRecv / recipient.creditValue : Infinity;
              if (vRecv > ask.askEnergy + GAIN_EPS && bidCredits > ask.askCredits + GAIN_EPS) {
                let flowEt = terms.flowEt;
                if (settlementTicks > 0 && ask.askCredits > 0) {
                  flowEt = Math.min(flowEt, recipient.availCredits / (ask.askCredits * settlementTicks));
                }
                if (flowEt >= minFlowEt) {
                  const ratio = terms.flowEt > 0 ? flowEt / terms.flowEt : 0;
                  const donorDrawEt = terms.donorDrawEt * ratio;
                  const spawnPartsEt = terms.spawnPartsEt * ratio;
                  const cappedBid =
                    settlementTicks > 0
                      ? Math.min(bidCredits, recipient.availCredits / (flowEt * settlementTicks))
                      : bidCredits;
                  if (cappedBid > ask.askCredits + GAIN_EPS) {
                    const unitPrice = 0.5 * (cappedBid + ask.askCredits);
                    const creditRateEt = flowEt * unitPrice;
                    bestPairCand = pickCheaperHaulCandidate(bestPairCand, {
                      donor,
                      tracker,
                      unitSurplusEnergy: vRecv - ask.askEnergy,
                      order: {
                        channel: "haul",
                        donorRoom: donor.state.room,
                        recipientRoom: recipient.state.room,
                        flowEt,
                        haulLoss: terms.haulLoss,
                        partsPerEnergy: terms.partsPerEnergy,
                        donorDrawEt,
                        range,
                        dist,
                        ...(terms.body ? { body: terms.body } : {}),
                        ...(terms.count !== undefined ? { count: terms.count } : {}),
                        spawnPartsEt,
                        spawnTickWorth,
                        askEnergy: ask.askEnergy,
                        bidEnergy: vRecv,
                        askCredits: ask.askCredits,
                        bidCredits: cappedBid,
                        unitPrice,
                        creditRateEt,
                        surplusCredits: flowEt * (cappedBid - ask.askCredits)
                      }
                    });
                  }
                }
              }
            }
          }

          if (bestPairCand && isBetterHaulCandidate(bestPairCand, best)) {
            best = bestPairCand;
          }
        }
      }

      if (!best) break;
      const { donor: winDonor, tracker: winTracker, order } = best;
      const winRecipient = winTracker.recipient;

      if (order.channel === "terminal") {
        usedTerminalSenders.add(winDonor.state.room);
        const lot = order.lotAmount ?? 0;
        const fuel = order.fuelCost ?? 0;
        if (winDonor.hasSeparateTermStore) {
          winDonor.termEnergyLeft = Math.max(0, winDonor.termEnergyLeft - lot - fuel);
        }
        winDonor.energyStock = Math.max(0, winDonor.energyStock - lot - fuel);
        winRecipient.energyStock += lot;
        if (Number.isFinite(winRecipient.termFree)) {
          winRecipient.termFree = Math.max(0, winRecipient.termFree - lot);
        }
      } else {
        winDonor.spawnLeft = Math.max(0, winDonor.spawnLeft - order.spawnPartsEt);
        const energyDelta = order.donorDrawEt * settlementTicks;
        winDonor.energyStock = Math.max(0, winDonor.energyStock - energyDelta);
        winRecipient.energyStock += order.flowEt * settlementTicks;
      }

      if (Number.isFinite(winDonor.exportLeft)) {
        winDonor.exportLeft = Math.max(0, winDonor.exportLeft - order.donorDrawEt);
      }

      const settledCredits = order.creditRateEt * settlementTicks;
      if (settledCredits > 0) {
        winDonor.account.balance += settledCredits;
        winRecipient.account.balance -= settledCredits;
        winDonor.creditValue = roomCreditRate(winDonor.account, soldAt, boughtAt, debtTilt);
        winDonor.availCredits = roomAvailableCredits(winDonor.account, winDonor.state.committedCredits);
        winRecipient.creditValue = roomCreditRate(winRecipient.account, soldAt, boughtAt, debtTilt);
        winRecipient.availCredits = roomAvailableCredits(winRecipient.account, winRecipient.state.committedCredits);
      }

      winTracker.remainingDemandEt = Math.max(0, winTracker.remainingDemandEt - order.flowEt);
      winTracker.allocatedInflowEt += order.flowEt;
      if (order.dist !== undefined) {
        winTracker.committedFloat += order.flowEt * 2 * Math.max(1, order.dist);
      }

      orders.push(order);
    }
  }

  const accounts: Record<string, RoomCreditAccount> = {};
  const residualDonorExportEt: Record<string, number> = {};
  const residualDonorSpawnPartsEt: Record<string, number> = {};
  for (const w of working) {
    accounts[w.state.room] = w.account;
    residualDonorExportEt[w.state.room] = Number.isFinite(w.exportLeft)
      ? w.exportLeft
      : Math.max(0, w.energyStock - w.energyReserve);
    residualDonorSpawnPartsEt[w.state.room] = w.spawnLeft;
  }

  const residualDemands: EnergyHaulDemand[] = [];
  for (const tracker of trackers) {
    if (tracker.remainingDemandEt < minFlowEt) continue;
    const inflowHeadroom = Number.isFinite(tracker.maxInflowEt)
      ? Math.max(0, tracker.maxInflowEt - tracker.allocatedInflowEt)
      : Infinity;
    if (inflowHeadroom < minFlowEt) continue;
    const hasFloatCap = Number.isFinite(tracker.explicitTargetFloat) || tracker.recipient.state.hasBank === false;
    residualDemands.push({
      ...tracker.demand,
      flowEt: tracker.remainingDemandEt,
      existingInflowEt: tracker.allocatedInflowEt,
      ...(hasFloatCap
        ? {
            ...(Number.isFinite(tracker.explicitTargetFloat) ? { targetFloat: tracker.explicitTargetFloat } : {}),
            bufferedEnergy: tracker.buffered + tracker.committedFloat
          }
        : {})
    });
  }

  return { orders, accounts, residualDemands, residualDonorExportEt, residualDonorSpawnPartsEt };
}

export function applyDarkPoolHaul(ledger: OpsCreditMemory, haul: DarkPoolHaulSettlement): OpsCreditMemory {
  if (haul.donorRoom === haul.recipientRoom) return ledger;
  const creditAmount = "creditAmount" in haul ? haul.creditAmount : haul.amount * haul.unitPrice;
  if (!Number.isFinite(creditAmount) || creditAmount <= 0) return ledger;
  const donorPrev = ledger.accounts[haul.donorRoom] ?? { balance: 0 };
  const recipientPrev = ledger.accounts[haul.recipientRoom] ?? { balance: 0 };
  return {
    treasury: ledger.treasury,
    settledTick: ledger.settledTick,
    accounts: {
      ...ledger.accounts,
      [haul.donorRoom]: { ...donorPrev, balance: donorPrev.balance + creditAmount },
      [haul.recipientRoom]: { ...recipientPrev, balance: recipientPrev.balance - creditAmount }
    }
  };
}

let darkPoolExternalBudgets: Record<string, number> = {};
let darkPoolResidualUses: Record<string, Partial<Record<ResourceConstant, Use[]>>> = {};

export function setDarkPoolExternalBudgets(budgets: Record<string, number>): void {
  darkPoolExternalBudgets = budgets;
}

export function getDarkPoolExternalBudgets(): Readonly<Record<string, number>> {
  return darkPoolExternalBudgets;
}

export function setDarkPoolResidualUses(uses: Record<string, Partial<Record<ResourceConstant, Use[]>>>): void {
  darkPoolResidualUses = uses;
}

export function getDarkPoolResidualUses(): Readonly<Record<string, Partial<Record<ResourceConstant, Use[]>>>> {
  return darkPoolResidualUses;
}

export interface RawBuyerCandidate {
  room: string;
  needWorth: Partial<Record<ResourceConstant, number>>;
  hasActiveOrder?: Partial<Record<ResourceConstant, boolean>>;
}

export interface DisplacedRawBuyer {
  room: string;
  resource: ResourceConstant;
}

export interface RawBuyerElection {
  buyers: Record<string, string>;
  displaced: DisplacedRawBuyer[];
}

export const DEFAULT_RAW_BUYER_HYSTERESIS = 1.2;

export function electRawMineralBuyers(
  rooms: RawBuyerCandidate[],
  prevBuyers: Readonly<Record<string, string>> = {},
  hysteresis = DEFAULT_RAW_BUYER_HYSTERESIS
): RawBuyerElection {
  const buyers: Record<string, string> = {};
  const displaced: DisplacedRawBuyer[] = [];
  const resources = new Set<ResourceConstant>();
  for (const entry of rooms) {
    for (const key in entry.needWorth) {
      if (RAW_MINERALS.has(key)) resources.add(key as ResourceConstant);
    }
    if (entry.hasActiveOrder) {
      for (const key in entry.hasActiveOrder) {
        if (RAW_MINERALS.has(key) && entry.hasActiveOrder[key as ResourceConstant]) {
          resources.add(key as ResourceConstant);
        }
      }
    }
  }
  const factor = Number.isFinite(hysteresis) && hysteresis >= 1 ? hysteresis : 1;
  const sortedResources = Array.from(resources).sort();
  for (const resource of sortedResources) {
    const prev = prevBuyers[resource];
    let bestRoom: string | undefined;
    let bestWorth = 0;
    let incumbentWorth = 0;
    for (const entry of rooms) {
      const w = entry.needWorth[resource] ?? 0;
      if (!Number.isFinite(w) || w <= 0) continue;
      if (entry.room === prev) incumbentWorth = w;
      if (
        bestRoom === undefined ||
        w > bestWorth + GAIN_EPS ||
        (Math.abs(w - bestWorth) <= GAIN_EPS && entry.room < bestRoom)
      ) {
        bestRoom = entry.room;
        bestWorth = w;
      }
    }
    let winner: string | undefined;
    if (bestRoom !== undefined) {
      if (prev !== undefined && incumbentWorth > 0 && bestRoom !== prev) {
        winner = bestWorth > incumbentWorth * factor + GAIN_EPS ? bestRoom : prev;
      } else {
        winner = bestRoom;
      }
    }
    if (winner !== undefined) buyers[resource] = winner;
    for (const entry of rooms) {
      if (entry.room !== winner && entry.hasActiveOrder?.[resource]) {
        displaced.push({ room: entry.room, resource });
      }
    }
  }
  displaced.sort((a, b) => a.resource.localeCompare(b.resource) || a.room.localeCompare(b.room));
  return { buyers, displaced };
}

let darkPoolRawBuyers: Record<string, string> = {};

export function getDarkPoolRawBuyers(): Record<string, string> {
  return { ...darkPoolRawBuyers };
}

export function setDarkPoolRawBuyers(buyers: Record<string, string>): void {
  darkPoolRawBuyers = { ...buyers };
}

export function resetDarkPoolRawBuyers(): void {
  darkPoolRawBuyers = {};
}
