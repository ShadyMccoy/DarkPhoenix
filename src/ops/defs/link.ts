import { INTENT_CPU, RELAY_SHOT_MIN, haulPath, nowCpu } from "./shared";
import type { OpScore, WorldNode } from "../types";
import { Report, amount, flow } from "../flow";
import type { StructureOpType } from "../contract";

export function scoreLink(flowEt: number, linkRange: number): OpScore {
  const r = Math.max(linkRange, 1);
  const capEt = 800 / r;
  const sent = Math.min(flowEt, capEt);
  const netOut = sent * 0.97;
  const cpuPerTick = INTENT_CPU / r + 0.01;
  return {
    ok: sent > 0,
    outputEt: netOut,
    cpEt: 0,
    consumes: { energyEt: sent - netOut, spawnPartsEt: 0, cpuPerTick },
    value: netOut,
    note: `link r=${r} cap=${capEt.toFixed(1)} e/t => ${netOut.toFixed(2)} e/t (3% loss)`
  };
}

let linkShotTick = -1;
const linkShotTargets = new Set<string>();
let linkInflowTick = -1;
const linkAddedEnergy = new Map<string, number>();

export function noteLinkInflow(link: StructureLink | undefined, delta: number): void {
  if (!link?.id || delta <= 0 || typeof Game === "undefined" || Game.time === undefined) return;
  if (linkInflowTick !== Game.time) {
    linkInflowTick = Game.time;
    linkAddedEnergy.clear();
  }
  linkAddedEnergy.set(link.id, (linkAddedEnergy.get(link.id) ?? 0) + delta);
}

function linkCanFire(fromNode: WorldNode, toNode: WorldNode): number {
  const from = fromNode.link;
  const to = toNode.link;
  if (!from || !to || from.cooldown !== 0) return 0;
  const have = from.store[RESOURCE_ENERGY];
  const cap = from.store.getCapacity(RESOURCE_ENERGY) || 800;
  const pending =
    to.id && typeof Game !== "undefined" && linkInflowTick === Game.time ? linkAddedEnergy.get(to.id) ?? 0 : 0;
  const free = Math.max(0, to.store.getFreeCapacity(RESOURCE_ENERGY) - pending);
  const coreReady = fromNode.kind === "spawn" && have >= cap - Math.ceil(cap * 0.03) && free >= cap / 2;
  const minFree = fromNode.kind === "relay" ? RELAY_SHOT_MIN : 1;
  const relayReady = fromNode.kind === "relay" && have >= RELAY_SHOT_MIN;
  const fitsController =
    toNode.kind === "controller" &&
    have >= cap / 2 &&
    ((to.store[RESOURCE_ENERGY] === 0 && pending === 0) || (fromNode.kind !== "relay" && have <= free));
  if (
    free >= minFree &&
    (coreReady ||
      (have >= cap && (toNode.kind !== "controller" || free >= 400)) ||
      relayReady ||
      fitsController ||
      (free < cap && have >= free && free >= 400))
  ) {
    return Math.min(have, free);
  }
  return 0;
}

export function noteIncomingLinkShot(fromNode: WorldNode, toNode: WorldNode): void {
  if (linkShotTick !== Game.time) {
    linkShotTick = Game.time;
    linkShotTargets.clear();
  }
  if (
    (fromNode.kind === "relay" || (fromNode.kind === "spawn" && toNode.kind === "controller")) &&
    toNode.link &&
    linkCanFire(fromNode, toNode) > 0
  ) {
    linkShotTargets.add(toNode.link.id);
  }
}

export function linkExpectingShot(link: StructureLink | undefined): boolean {
  return link !== undefined && linkShotTick === Game.time && linkShotTargets.has(link.id);
}

export function runLink(fromNode: WorldNode, toNode: WorldNode): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  const done = (): Report<"energy"> => ({ gave: [amount("energy", toNode.id, output)], cpu: nowCpu() - c0 });
  const sent = linkCanFire(fromNode, toNode);
  if (sent > 0 && fromNode.link!.transferEnergy(toNode.link!, sent) === OK) {
    output = sent - Math.ceil(sent * 0.03);
    noteLinkInflow(toNode.link, sent);
  }
  return done();
}

export const linkOp: StructureOpType<"link"> = {
  actor: "structure",
  traits: { domain: "logistics" },
  id: i => `link:${haulPath(i)}`,
  score: i => {
    const wire = scoreLink(i.supply.rate, i.range);
    return {
      gives: [flow("energy", i.toNodeId, wire.outputEt)],
      takes: [flow("energy", i.supply.at, wire.outputEt + wire.consumes.energyEt)],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: wire.consumes.cpuPerTick
    };
  },
  prepare: ({ graph }, i) => {
    const from = graph.nodes[i.supply.at];
    const to = graph.nodes[i.toNodeId];
    if (!from || !to) return;
    if (from.kind === "spawn") to.linkFed = true;
    else if (from.kind === "relay") to.linkWired = true;
    if (from.kind === "spawn" || from.kind === "relay" || to.kind === "spawn") {
      to.linkInflowEt = (to.linkInflowEt ?? 0) + scoreLink(i.supply.rate, i.range).outputEt;
    }
    noteIncomingLinkShot(from, to);
  },
  run: ({ graph }, i) => {
    const from = graph.nodes[i.supply.at];
    const to = graph.nodes[i.toNodeId];
    return from && to && !from.saving ? runLink(from, to) : null;
  }
};
