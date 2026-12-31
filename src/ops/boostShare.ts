import { MIN_LOT, shipShare } from "./worth";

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
  energyReserve?: number;
  maxFuelPerSend?: number;
  allowSend?: boolean;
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
}

export interface PlanMineralSendsOptions {
  minLot?: number;
  defaultEnergyReserve?: number;
  defaultMaxFuel?: number;
  distance?: (fromRoom: string, toRoom: string) => number;
  costFn?: (amount: number, fromRoom: string, toRoom: string, range: number) => number;
  isEligibleReceiver?: (room: RoomMineralState) => boolean;
}

interface Deficit {
  receiver: RoomMineralState;
  resource: ResourceConstant;
  remaining: number;
}

interface Candidate {
  deficit: Deficit;
  sender: RoomMineralState;
  range: number;
  surplus: number;
  fuelBudget: number;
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
      if (missing >= minLot) {
        deficits.push({ receiver: room, resource, remaining: missing });
      }
    }
  }

  if (deficits.length === 0) return [];

  const senders = rooms.filter(
    room => room.hasTerminal !== false && room.allowSend !== false && (room.terminalCooldown ?? 0) <= 0
  );
  if (senders.length === 0) return [];

  const candidates: Candidate[] = [];
  for (const deficit of deficits) {
    for (const sender of senders) {
      if (sender.room === deficit.receiver.room) continue;
      const range = distance(sender.room, deficit.receiver.room);
      if (!Number.isFinite(range) || range < 0) continue;
      const surplus = senderMineralSurplus(sender, deficit.resource);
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
      candidates.push({ deficit, sender, range, surplus, fuelBudget });
    }
  }

  candidates.sort(
    (a, b) =>
      a.range - b.range ||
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

  const usedSenders = new Set<string>();
  const plans: MineralSendPlan[] = [];

  for (const c of candidates) {
    if (usedSenders.has(c.sender.room)) continue;
    if (c.deficit.remaining < minLot) continue;
    const destFree = freeByReceiver.get(c.deficit.receiver.room) ?? Infinity;
    if (destFree < minLot) continue;
    const cap = Math.min(c.surplus, c.deficit.remaining, destFree);
    const amount = maxMineralSendable(cap, c.fuelBudget, c.sender.room, c.deficit.receiver.room, c.range, costFn);
    if (amount < minLot) continue;
    const cost = costFn(amount, c.sender.room, c.deficit.receiver.room, c.range);
    if (cost > c.fuelBudget) continue;

    usedSenders.add(c.sender.room);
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
      needRemaining: c.deficit.remaining
    });
  }

  return plans;
}
