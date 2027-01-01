import { MIN_LOT, Market, creditWorth, shipShare } from "./worth";
import { effectiveWorth, gainOf } from "./trade";

export const DEFAULT_ENERGY_RESERVE = 1000;

export interface RoomMineralState {
  room: string;
  rcl: number;
  terminalNodeId: string;
  terminalStore: Partial<Record<ResourceConstant, number>>;
  storageStore?: Partial<Record<ResourceConstant, number>>;
  terminalFree?: number;
  terminalCooldown?: number;
  hasTerminal?: boolean;
  needs?: Partial<Record<ResourceConstant, number>>;
  ownReserve?: Partial<Record<ResourceConstant, number>>;
  localWorth?: Partial<Record<ResourceConstant, number>>;
  needWorth?: Partial<Record<ResourceConstant, number>>;
  energyReserve?: number;
  maxFuelPerSend?: number;
  allowSend?: boolean;
  urgentResources?: Partial<Record<ResourceConstant, boolean>>;
}

export interface MineralSendPlan {
  fromRoom: string;
  terminalNodeId: string;
  toRoom: string;
  resource: ResourceConstant;
  amount: number;
  cost: number;
  range: number;
  needRemaining: number;
  unitGain?: number;
}

export interface PlanMineralSendsOptions {
  minLot?: number;
  defaultEnergyReserve?: number;
  defaultMaxFuel?: number;
  distance?: (fromRoom: string, toRoom: string) => number;
  costFn?: (amount: number, fromRoom: string, toRoom: string, range: number) => number;
  isEligibleReceiver?: (room: RoomMineralState) => boolean;
  market?: Pick<Market, "usual" | "bids">;
  credit?: number;
  worthOf?: (room: RoomMineralState, resource: ResourceConstant, side: "here" | "there") => number | undefined;
}

interface Deficit {
  receiver: RoomMineralState;
  resource: ResourceConstant;
  remaining: number;
  urgent: boolean;
}

interface Candidate {
  deficit: Deficit;
  sender: RoomMineralState;
  range: number;
  surplus: number;
  fuelBudget: number;
  sendable: number;
  unitGain?: number;
}

const ROOM_NAME_RE = /^([WE])(\d+)([NS])(\d+)$/;

function parseRoomCoord(room: string): { x: number; y: number } | null {
  const m = ROOM_NAME_RE.exec(room);
  if (!m) return null;
  const xVal = Number(m[2]);
  const yVal = Number(m[4]);
  return {
    x: m[1] === "E" ? xVal : -xVal - 1,
    y: m[3] === "S" ? yVal : -yVal - 1
  };
}

export function roomLinearDistance(fromRoom: string, toRoom: string): number {
  const from = parseRoomCoord(fromRoom);
  const to = parseRoomCoord(toRoom);
  if (!from || !to) return Infinity;
  return Math.max(Math.abs(from.x - to.x), Math.abs(from.y - to.y));
}

export function mineralSendCost(amount: number, range: number): number {
  if (amount <= 0 || range <= 0) return 0;
  return Math.ceil(amount * shipShare(range));
}

export function maxMineralSendable(
  cap: number,
  fuelBudget: number,
  fromRoom: string,
  toRoom: string,
  range: number,
  costFn: (amount: number, fromRoom: string, toRoom: string, range: number) => number
): number {
  const hi0 = Math.floor(cap);
  if (hi0 <= 0 || fuelBudget < 0 || !Number.isFinite(range) || range < 0) return 0;
  if (costFn(hi0, fromRoom, toRoom, range) <= fuelBudget) return hi0;
  let lo = 0;
  let hi = hi0;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (costFn(mid, fromRoom, toRoom, range) <= fuelBudget) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function readStock(store: Partial<Record<ResourceConstant, number>> | undefined, resource: ResourceConstant): number {
  const v = store?.[resource];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

export function senderMineralSurplus(room: RoomMineralState, resource: ResourceConstant): number {
  const inTerminal = readStock(room.terminalStore, resource);
  if (inTerminal <= 0) return 0;
  const inStorage = readStock(room.storageStore, resource);
  const ownNeed = readStock(room.needs, resource);
  const reserveInTerminal = readStock(room.ownReserve, resource);
  const keepInTerminal = Math.max(0, ownNeed - inStorage, reserveInTerminal);
  return Math.max(0, inTerminal - keepInTerminal);
}

function defaultCost(amount: number, _fromRoom: string, _toRoom: string, range: number): number {
  return mineralSendCost(amount, range);
}

function defaultReceiverEligible(room: RoomMineralState): boolean {
  return room.rcl >= 6 && room.hasTerminal !== false;
}

function isEnergyResource(resource: ResourceConstant): boolean {
  return resource === (typeof RESOURCE_ENERGY !== "undefined" ? RESOURCE_ENERGY : "energy");
}

function fuelBudgetOf(sender: RoomMineralState, defaultEnergyReserve: number, defaultMaxFuel: number): number {
  const energyKey = (typeof RESOURCE_ENERGY !== "undefined" ? RESOURCE_ENERGY : "energy") as ResourceConstant;
  const energy = readStock(sender.terminalStore, energyKey);
  const reserve = Math.max(0, sender.energyReserve ?? defaultEnergyReserve);
  const cap = Math.max(0, sender.maxFuelPerSend ?? defaultMaxFuel);
  return Math.max(0, Math.min(energy - reserve, cap));
}

const BOOST_FAMILY_TIER: Partial<Record<string, { family: string; tier: number }>> = {
  XUH2O: { family: "attack", tier: 3 },
  UH2O: { family: "attack", tier: 2 },
  UH: { family: "attack", tier: 1 },
  XGH2O: { family: "upgrade", tier: 3 },
  GH2O: { family: "upgrade", tier: 2 },
  GH: { family: "upgrade", tier: 1 },
  XKH2O: { family: "carry", tier: 3 },
  KH2O: { family: "carry", tier: 2 },
  KH: { family: "carry", tier: 1 },
  XZHO2: { family: "move", tier: 3 },
  ZHO2: { family: "move", tier: 2 },
  ZO: { family: "move", tier: 1 },
  XUHO2: { family: "harvest", tier: 3 },
  UHO2: { family: "harvest", tier: 2 },
  UO: { family: "harvest", tier: 1 },
  XLH2O: { family: "build", tier: 3 },
  LH2O: { family: "build", tier: 2 },
  LH: { family: "build", tier: 1 },
  XLHO2: { family: "heal", tier: 3 },
  LHO2: { family: "heal", tier: 2 },
  LO: { family: "heal", tier: 1 },
  XKHO2: { family: "ranged", tier: 3 },
  KHO2: { family: "ranged", tier: 2 },
  KO: { family: "ranged", tier: 1 },
  XZH2O: { family: "dismantle", tier: 3 },
  ZH2O: { family: "dismantle", tier: 2 },
  ZH: { family: "dismantle", tier: 1 },
  XGHO2: { family: "tough", tier: 3 },
  GHO2: { family: "tough", tier: 2 },
  GO: { family: "tough", tier: 1 }
};

const RAW_MINERALS = new Set<string>(["H", "O", "U", "L", "K", "Z", "X"]);
const ATTACK_BOOST_SET = new Set<string>(["UH", "UH2O", "XUH2O"]);

function rawTransferCap(sender: RoomMineralState, receiver: RoomMineralState, resource: ResourceConstant): number {
  if (!RAW_MINERALS.has(resource)) return Infinity;
  const senderTotal = readStock(sender.terminalStore, resource) + readStock(sender.storageStore, resource);
  const receiverTotal = readStock(receiver.terminalStore, resource) + readStock(receiver.storageStore, resource);
  if (
    readStock(sender.needs, resource) <= 0 &&
    readStock(sender.ownReserve, resource) <= 0 &&
    senderTotal > readStock(receiver.needs, resource)
  ) {
    return Infinity;
  }
  return Math.max(0, Math.floor((senderTotal - receiverTotal) / 2));
}

function attackConsolidationTargets(deficits: readonly Deficit[]): Map<ResourceConstant, string> {
  const byRes = new Map<ResourceConstant, { room: RoomMineralState; have: number; oneDose: number }[]>();
  for (const d of deficits) {
    if (!ATTACK_BOOST_SET.has(d.resource)) continue;
    const need = readStock(d.receiver.needs, d.resource);
    const oneDose = Math.ceil(need / 2);
    const have = readStock(d.receiver.terminalStore, d.resource) + readStock(d.receiver.storageStore, d.resource);
    if (have <= 0 || have >= oneDose || readStock(d.receiver.ownReserve, d.resource) > 0) continue;
    let list = byRes.get(d.resource);
    if (!list) {
      list = [];
      byRes.set(d.resource, list);
    }
    list.push({ room: d.receiver, have, oneDose });
  }
  const targets = new Map<ResourceConstant, string>();
  for (const [res, list] of byRes) {
    if (list.length < 2) continue;
    let best = list[0];
    let poolTotal = 0;
    for (const entry of list) {
      poolTotal += entry.have;
      if (entry.have > best.have || (entry.have === best.have && entry.room.room < best.room.room)) {
        best = entry;
      }
    }
    if (poolTotal >= best.oneDose) targets.set(res, best.room.room);
  }
  return targets;
}

function resolveSendGain(
  sender: RoomMineralState,
  receiver: RoomMineralState,
  resource: ResourceConstant,
  range: number,
  options: PlanMineralSendsOptions,
  credit: number
): number | undefined {
  const explicitHere = sender.localWorth?.[resource] ?? options.worthOf?.(sender, resource, "here");
  const explicitThere = receiver.needWorth?.[resource] ?? options.worthOf?.(receiver, resource, "there");
  const here =
    explicitHere !== undefined ? explicitHere : options.market ? effectiveWorth(resource, options.market) : undefined;
  if (here === undefined || explicitThere === undefined) return undefined;
  if (!Number.isFinite(here) || !Number.isFinite(explicitThere)) return undefined;
  return gainOf("send", { price: 0, credit, range, here, there: explicitThere });
}

export function planMineralSends(
  rooms: readonly RoomMineralState[],
  options: PlanMineralSendsOptions = {}
): MineralSendPlan[] {
  const minLot = options.minLot ?? MIN_LOT;
  const defaultEnergyReserve = options.defaultEnergyReserve ?? DEFAULT_ENERGY_RESERVE;
  const defaultMaxFuel = options.defaultMaxFuel ?? Infinity;
  const distance = options.distance ?? roomLinearDistance;
  const costFn = options.costFn ?? defaultCost;
  const isEligibleReceiver = options.isEligibleReceiver ?? defaultReceiverEligible;
  const credit = options.credit ?? creditWorth(options.market) ?? 0;

  const deficits: Deficit[] = [];
  const freeByReceiver = new Map<string, number>();

  for (const room of rooms) {
    if (!isEligibleReceiver(room) || !room.needs) continue;
    freeByReceiver.set(
      room.room,
      room.terminalFree === undefined ? Infinity : Math.max(0, Math.floor(room.terminalFree))
    );
    const resources = Object.keys(room.needs) as ResourceConstant[];
    for (const resource of resources) {
      if (isEnergyResource(resource)) continue;
      const need = readStock(room.needs, resource);
      if (need <= 0) continue;
      const have = readStock(room.terminalStore, resource) + readStock(room.storageStore, resource);
      const missing = need - have;
      const urgent = Boolean(room.urgentResources?.[resource]);
      const minSend =
        !urgent && options.minLot === undefined && RAW_MINERALS.has(resource) && have >= minLot ? minLot * 2 : minLot;
      if (missing >= minSend) {
        deficits.push({ receiver: room, resource, remaining: missing, urgent });
      }
    }
  }

  if (deficits.length === 0) return [];

  const senders = rooms.filter(
    room => room.hasTerminal !== false && room.allowSend !== false && (room.terminalCooldown ?? 0) <= 0
  );
  if (senders.length === 0) return [];

  const consolidateTargets = attackConsolidationTargets(deficits);

  const candidates: Candidate[] = [];
  for (const deficit of deficits) {
    const consolidateTo = consolidateTargets.get(deficit.resource);
    for (const sender of senders) {
      if (sender.room === deficit.receiver.room) continue;
      const range = distance(sender.room, deficit.receiver.room);
      if (!Number.isFinite(range) || range < 0) continue;
      const urgentOverride = deficit.urgent && !sender.urgentResources?.[deficit.resource];
      const senderNeed = readStock(sender.needs, deficit.resource);
      const senderHave =
        readStock(sender.terminalStore, deficit.resource) + readStock(sender.storageStore, deficit.resource);
      const consolidateOverride =
        consolidateTo === deficit.receiver.room &&
        senderNeed > 0 &&
        readStock(sender.ownReserve, deficit.resource) === 0 &&
        senderHave < Math.ceil(senderNeed / 2);
      const isAttack = ATTACK_BOOST_SET.has(deficit.resource);
      const receiverNeed = readStock(deficit.receiver.needs, deficit.resource);
      const receiverHave =
        readStock(deficit.receiver.terminalStore, deficit.resource) +
        readStock(deficit.receiver.storageStore, deficit.resource);
      const receiverOneDose = Math.ceil(receiverNeed / 2);
      const senderOneDose = Math.ceil(senderNeed / 2);
      const oneDoseSpare = isAttack && senderNeed > 0 && receiverHave < receiverOneDose && senderHave > senderOneDose;
      const spareFromOneDose = oneDoseSpare
        ? Math.max(
            0,
            readStock(sender.terminalStore, deficit.resource) -
              Math.max(
                0,
                senderOneDose - readStock(sender.storageStore, deficit.resource),
                readStock(sender.ownReserve, deficit.resource)
              )
          )
        : 0;
      const surplus = consolidateOverride
        ? readStock(sender.terminalStore, deficit.resource)
        : Math.max(
            spareFromOneDose,
            Math.min(
              urgentOverride
                ? readStock(sender.terminalStore, deficit.resource)
                : senderMineralSurplus(sender, deficit.resource),
              rawTransferCap(sender, deficit.receiver, deficit.resource)
            )
          );
      if (surplus < minLot) continue;
      const fuelBudget = fuelBudgetOf(sender, defaultEnergyReserve, defaultMaxFuel);
      const possible = maxMineralSendable(
        Math.min(surplus, deficit.remaining),
        fuelBudget,
        sender.room,
        deficit.receiver.room,
        range,
        costFn
      );
      if (possible < minLot) continue;
      const destFree = freeByReceiver.get(deficit.receiver.room) ?? Infinity;
      const sendable = Math.min(possible, destFree);
      if (sendable < minLot) continue;
      const unitGain = resolveSendGain(sender, deficit.receiver, deficit.resource, range, options, credit);
      if (unitGain !== undefined && unitGain <= 0) continue;
      candidates.push({ deficit, sender, range, surplus, fuelBudget, sendable, unitGain });
    }
  }

  candidates.sort((a, b) => {
    if (a.deficit.urgent !== b.deficit.urgent) return a.deficit.urgent ? -1 : 1;
    const aHasGain = a.unitGain !== undefined;
    const bHasGain = b.unitGain !== undefined;
    if (aHasGain !== bHasGain) return aHasGain ? -1 : 1;
    if (aHasGain && bHasGain) {
      const aTotal = a.unitGain! * a.sendable;
      const bTotal = b.unitGain! * b.sendable;
      if (aTotal !== bTotal) return bTotal - aTotal;
      if (a.unitGain! !== b.unitGain!) return b.unitGain! - a.unitGain!;
    }
    if (a.range !== b.range) return a.range - b.range;
    if (a.deficit.receiver.room === b.deficit.receiver.room) {
      const fa = BOOST_FAMILY_TIER[a.deficit.resource];
      const fb = BOOST_FAMILY_TIER[b.deficit.resource];
      if (fa && fb && fa.family === fb.family && fa.tier !== fb.tier) return fb.tier - fa.tier;
    }
    return (
      b.deficit.remaining - a.deficit.remaining ||
      b.surplus - a.surplus ||
      (a.deficit.receiver.room < b.deficit.receiver.room
        ? -1
        : a.deficit.receiver.room > b.deficit.receiver.room
        ? 1
        : 0) ||
      (a.deficit.resource < b.deficit.resource ? -1 : a.deficit.resource > b.deficit.resource ? 1 : 0) ||
      (a.sender.room < b.sender.room ? -1 : a.sender.room > b.sender.room ? 1 : 0)
    );
  });

  const usedSenders = new Set<string>();
  const filledFamilies = new Set<string>();
  const plans: MineralSendPlan[] = [];

  for (const c of candidates) {
    if (usedSenders.has(c.sender.room)) continue;
    const fam = BOOST_FAMILY_TIER[c.deficit.resource];
    const famKey = fam ? `${c.deficit.receiver.room}:${fam.family}` : null;
    const consolidating = consolidateTargets.get(c.deficit.resource) === c.deficit.receiver.room;
    if (famKey && filledFamilies.has(famKey) && !consolidating) continue;
    if (c.deficit.remaining < minLot) continue;
    const destFree = freeByReceiver.get(c.deficit.receiver.room) ?? Infinity;
    if (destFree < minLot) continue;
    const cap = Math.min(c.surplus, c.deficit.remaining, destFree);
    const amount = maxMineralSendable(cap, c.fuelBudget, c.sender.room, c.deficit.receiver.room, c.range, costFn);
    if (amount < minLot) continue;
    const cost = costFn(amount, c.sender.room, c.deficit.receiver.room, c.range);
    if (cost > c.fuelBudget) continue;

    usedSenders.add(c.sender.room);
    if (famKey) filledFamilies.add(famKey);
    c.deficit.remaining -= amount;
    if (Number.isFinite(destFree)) {
      freeByReceiver.set(c.deficit.receiver.room, destFree - amount);
    }
    plans.push({
      fromRoom: c.sender.room,
      terminalNodeId: c.sender.terminalNodeId,
      toRoom: c.deficit.receiver.room,
      resource: c.deficit.resource,
      amount,
      cost,
      range: c.range,
      needRemaining: c.deficit.remaining,
      ...(c.unitGain !== undefined ? { unitGain: c.unitGain } : {})
    });
  }

  return plans;
}
