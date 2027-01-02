import { DEFAULT_ENERGY_RESERVE, maxMineralSendable, mineralSendCost, roomLinearDistance } from "./boostShare";
import { MIN_LOT, Market, Use, creditWorth, fullLot, holdWorth, shipShare, usualWorth } from "./worth";
import { compoundFallbackCost, creditRate, energyBidNet, nextWorth, takeBidNet } from "./trade";

export const DEFAULT_CREDIT_TARGET = 100000;
export const DEFAULT_DEBT_TILT = 0.25;
export const DEFAULT_ENERGY_SOLD_AT = 85;
export const DEFAULT_ENERGY_BOUGHT_AT = 140;
export const DEFAULT_OVERDRAFT_FLOOR = -500000;
export const DEFAULT_DONOR_RESERVE_FLOOR = 500000;
export const DEFAULT_DONOR_CEILING = 500000;
export const DEFAULT_GROWTH_DRIP_WEIGHT = 1;
export const DEFAULT_FOCUS_DRIP_WEIGHT = 3;

const GAIN_EPS = 1e-6;
const EMPTY_USES: Use[] = [];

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
  receiverUses: Use[]
): number {
  if (!RAW_MINERALS.has(resource)) return Infinity;
  const senderTotal = roomTotalStock(sender, resource);
  const receiverTotal = roomTotalStock(receiver, resource);
  const senderReserve = ownReserveFor(sender, resource);
  if (senderUses.length === 0 && senderReserve <= 0 && senderTotal > totalUseAmount(receiverUses)) {
    return Infinity;
  }
  if (receiverTotal <= 0 && senderUses.length > 0) {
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
    const rawCap = rawTransferCap(sender, receiver, resource, senderUses, receiverUses);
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
  if (maxPhys < minLot) return null;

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

  if (!clearsAt(minLot)) return null;

  let lo = minLot;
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

  const resourceSet = new Set<ResourceConstant>();
  for (const w of working) {
    for (const k of Object.keys(w.termStore)) {
      if (w.termStore[k] >= minLot) resourceSet.add((isEnergyResource(k) ? eKey : k) as ResourceConstant);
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
    w.state.hasTerminal !== false &&
    w.state.allowSend !== false &&
    (w.state.terminalCooldown ?? 0) <= 0 &&
    !usedSenders.has(w.state.room);

  const canReceive = (w: WorkingRoom): boolean =>
    w.state.rcl >= 6 &&
    w.state.hasTerminal !== false &&
    w.state.allowReceive !== false &&
    w.termFree >= minLot &&
    w.availCredits > 0;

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
    totalHeadroom += w.availCredits;
  }
  const scale = totalHeadroom > liquidCredits && totalHeadroom > 0 ? liquidCredits / totalHeadroom : 1;
  for (const w of working) {
    externalBudgets[w.state.room] = w.availCredits * scale;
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

export function defaultRoomCreditPolicy(
  rcl: number,
  isFocus: boolean,
  hasClimbingRooms: boolean,
  isDonor = false
): OpsCreditAccountConfig {
  if ((rcl >= 8 || isDonor) && hasClimbingRooms) {
    return {
      floor: DEFAULT_DONOR_RESERVE_FLOOR,
      target: DEFAULT_CREDIT_TARGET,
      ceiling: DEFAULT_DONOR_CEILING,
      dripWeight: 0
    };
  }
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
    dripWeight: isFocus ? DEFAULT_FOCUS_DRIP_WEIGHT : DEFAULT_GROWTH_DRIP_WEIGHT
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
