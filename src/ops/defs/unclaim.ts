import { MIN_LOT, shipShare } from "../worth";
import { amount, flow } from "../flow";
import { INTENT_CPU } from "./shared";
import type { StructureOpType } from "../contract";

interface SalvagePartner {
  room: string;
  dist: number;
  free: number;
}

interface SalvageLot {
  res: ResourceConstant;
  qty: number;
  dest: string;
}

const energyKey = (): ResourceConstant =>
  (typeof RESOURCE_ENERGY !== "undefined" ? RESOURCE_ENERGY : "energy") as ResourceConstant;

function activeTerminal(room: Room | undefined): StructureTerminal | undefined {
  const term = room?.terminal;
  if (!term?.my || !term.store) return undefined;
  if (typeof term.isActive === "function" && !term.isActive()) return undefined;
  return term;
}

function readAmount(store: Record<string, unknown>, key: string): number {
  const v = store[key];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function roomRange(from: string, to: string): number {
  const d = typeof Game !== "undefined" ? Game.map?.getRoomLinearDistance?.(from, to, true) : undefined;
  return typeof d === "number" && Number.isFinite(d) ? d : Infinity;
}

function transferCost(qty: number, from: string, to: string, range: number): number {
  if (qty <= 0) return 0;
  const c = typeof Game !== "undefined" ? Game.market?.calcTransactionCost?.(qty, from, to) : undefined;
  if (typeof c === "number" && Number.isFinite(c)) return c;
  return Number.isFinite(range) ? Math.ceil(qty * shipShare(range)) : Infinity;
}

function maxSendable(
  have: number,
  energy: number,
  destFree: number,
  isEnergy: boolean,
  from: string,
  to: string,
  range: number
): number {
  let hi = Math.floor(Math.min(have, destFree, isEnergy ? energy : Infinity));
  if (hi <= 0) return 0;
  const fits = (q: number): boolean => {
    const cost = transferCost(q, from, to, range);
    return isEnergy ? q + cost <= energy : cost <= energy;
  };
  if (fits(hi)) return hi;
  let lo = 0;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function salvagePartners(fromRoom: string): SalvagePartner[] {
  if (typeof Game === "undefined" || !Game.rooms) return [];
  const partners: SalvagePartner[] = [];
  for (const r of Object.values(Game.rooms)) {
    if (!r?.name || r.name === fromRoom || !r.controller?.my) continue;
    const term = activeTerminal(r);
    if (!term) continue;
    const free = term.store.getFreeCapacity?.() ?? 0;
    if (free <= 0) continue;
    partners.push({ room: r.name, dist: roomRange(fromRoom, r.name), free });
  }
  partners.sort((a, b) => (a.dist === b.dist ? (a.room < b.room ? -1 : a.room > b.room ? 1 : 0) : a.dist - b.dist));
  return partners;
}

function underActivePlayerRaid(room: Room | undefined): boolean {
  if (!room?.name || room.storage || typeof FIND_MY_SPAWNS === "undefined") return false;
  const spawns = room.find?.(FIND_MY_SPAWNS);
  if (!spawns || spawns.length > 0) return false;
  const raid = typeof Memory !== "undefined" ? Memory.opsRooms?.[room.name]?.raid : undefined;
  return Boolean(raid && raid.until > Game.time && raid.npc === false);
}

export function salvageTerminal(room: Room | undefined): boolean {
  if (!room?.name) return false;
  const term = activeTerminal(room);
  if (!term || typeof term.send !== "function") return false;
  const partners = salvagePartners(room.name);
  if (partners.length === 0) return false;

  const store = term.store as unknown as Record<string, unknown>;
  const eKey = energyKey();
  const energy = readAmount(store, eKey);
  const minerals = Object.keys(store)
    .filter(res => res !== eKey && readAmount(store, res) > 0)
    .sort() as ResourceConstant[];

  const candidates: SalvageLot[] = [];
  for (const partner of partners) {
    for (const res of minerals) {
      const qty = maxSendable(
        readAmount(store, res),
        energy,
        partner.free,
        false,
        room.name,
        partner.room,
        partner.dist
      );
      if (qty >= 1) candidates.push({ res, qty, dest: partner.room });
    }
  }
  if (energy >= MIN_LOT) {
    for (const partner of partners) {
      const qty = maxSendable(energy, energy, partner.free, true, room.name, partner.room, partner.dist);
      if (qty >= MIN_LOT) candidates.push({ res: eKey, qty, dest: partner.room });
    }
  }

  if (candidates.length === 0) return false;
  if ((term.cooldown ?? 0) > 0) return true;
  for (const lot of candidates) {
    if (term.send(lot.res, lot.qty, lot.dest) === OK) return true;
  }
  return false;
}

export interface SwapTarget {
  room: string;
  controllerNodeId: string;
}

function myUsername(): string | undefined {
  if (typeof Game === "undefined" || !Game.spawns) return undefined;
  return Object.values(Game.spawns)[0]?.owner?.username;
}

/**
 * True when a live claimer assigned to `target.controllerNodeId` is adjacent to
 * an unowned, unreserved (or self-reserved) controller in `target.room` with enough
 * life left to issue `claimController` on the next tick after we unclaim.
 */
export function claimerReadyForSwap(target: SwapTarget): boolean {
  if (typeof Game === "undefined" || !Game.rooms || !Game.creeps) return false;
  const room = Game.rooms[target.room];
  const ctrl = room?.controller;
  if (!ctrl || ctrl.my || ctrl.owner) return false;
  const me = myUsername();
  const resUser = ctrl.reservation?.username;
  if (resUser && (!me || resUser !== me)) return false;
  const job = `claim:${target.controllerNodeId}`;
  for (const c of Object.values(Game.creeps)) {
    if (!c || c.my === false) continue;
    if (c.memory?.job !== job) continue;
    if (c.room?.name !== target.room) continue;
    if (typeof c.ticksToLive === "number" && c.ticksToLive < 2) continue;
    const claimParts =
      typeof c.getActiveBodyparts === "function" && typeof CLAIM !== "undefined" ? c.getActiveBodyparts(CLAIM) : 1;
    if (claimParts <= 0) continue;
    if (typeof c.pos?.getRangeTo === "function" && c.pos.getRangeTo(ctrl) <= 1) return true;
  }
  return false;
}

export function runUnclaim(
  ctrl: StructureController | undefined,
  nodeId = `ctrl:${ctrl?.id ?? ""}`,
  target?: SwapTarget
): boolean {
  if (!ctrl?.my) return false;
  if (!underActivePlayerRaid(ctrl.room) && salvageTerminal(ctrl.room)) return false;
  if (target && !claimerReadyForSwap(target)) return false;
  if (ctrl.unclaim() !== OK) return false;
  const known = typeof Memory !== "undefined" ? Memory.opsWorld?.[nodeId] : undefined;
  if (known) known.owned = false;
  return true;
}

export const unclaimOp: StructureOpType<"unclaim"> = {
  actor: "structure",
  traits: { domain: "territory", boundary: true },
  id: i => `unclaim:${i.room}`,
  score: i => ({
    gives: [flow("room", i.controllerNodeId, 0)],
    takes: [],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: INTENT_CPU
  }),
  run: (_ctx, i) => {
    const target =
      i.targetRoom && i.targetControllerNodeId
        ? { room: i.targetRoom, controllerNodeId: i.targetControllerNodeId }
        : undefined;
    return runUnclaim(Game.rooms[i.room]?.controller, i.controllerNodeId, target)
      ? { gave: [amount("room", i.controllerNodeId, 1)], cpu: INTENT_CPU }
      : null;
  }
};
