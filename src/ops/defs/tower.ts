import { MEND_EVERY, Worn, mendWithTower, towerMend, towerReach } from "../upkeep";
import { Report, amount, flow } from "../flow";
import { INTENT_CPU, boostOf, nowCpu, range } from "./shared";
import type { StructureOpType } from "../contract";

export function towerPower(dist: number): number {
  return Math.floor(TOWER_POWER_ATTACK * towerReach(dist));
}

export const STALL = 12;

interface Fight {
  seen: number;
  least: number;
  since: number;
  began: number;
  scan: boolean;
}

const fights = new Map<string, Fight>();

function followFight(room: string, hostiles: Creep[]): Fight {
  const now = Game.time;
  const hits = hostiles.reduce((n, h) => n + h.hits, 0);
  let fight = fights.get(room);
  if (!fight || now - fight.seen > 1) fight = { seen: now, least: Infinity, since: now, began: now, scan: true };
  if (hits < fight.least) Object.assign(fight, { least: hits, since: now });
  else if (now - fight.since >= STALL) Object.assign(fight, { least: hits, since: now, began: now, scan: !fight.scan });
  fight.seen = now;
  fights.set(room, fight);
  return fight;
}

function focusFire(towers: StructureTower[], hostiles: Creep[]): Creep[] {
  const hurt = (h: Creep): number => {
    const dealt = towers.reduce((n, t) => n + towerPower(range(t.pos.x, t.pos.y, h.pos.x, h.pos.y)), 0);
    const healed = hostiles
      .filter(o => range(o.pos.x, o.pos.y, h.pos.x, h.pos.y) <= 1)
      .reduce((n, o) => n + HEAL_POWER * o.getActiveBodyparts(HEAL), 0);
    return dealt - healed;
  };
  return hostiles
    .map(h => ({ h, worth: hurt(h) }))
    .filter(t => t.worth > 0)
    .sort((a, b) => b.worth - a.worth || a.h.hits - b.h.hits)
    .slice(0, 1)
    .map(t => t.h);
}

const healsOf = (h: Creep): number =>
  h.body.reduce((n, p) => n + (p.type === HEAL && p.hits > 0 ? HEAL_POWER * (boostOf(p).heal ?? 1) : 0), 0);

function healedNow(hostiles: Creep[]): Map<string, number> {
  const got = new Map<string, number>();
  for (const h of hostiles) {
    const inReach = hostiles
      .map(c => ({ c, away: range(h.pos.x, h.pos.y, c.pos.x, c.pos.y) }))
      .filter(x => x.away <= 3);
    const heal = healsOf(h);
    if (inReach.length === 0 || heal === 0) continue;
    const patient = inReach.reduce((best, x) => (x.c.hitsMax - x.c.hits > best.c.hitsMax - best.c.hits ? x : best));
    const amt = patient.away <= 1 ? heal : Math.floor(heal / 3);
    got.set(patient.c.id, (got.get(patient.c.id) ?? 0) + amt);
  }
  return got;
}

function splitFire(towers: StructureTower[], hostiles: Creep[]): Creep[] {
  const healed = healedNow(hostiles);
  const dmg = (h: Creep): number =>
    towers.reduce((n, t) => n + towerPower(range(t.pos.x, t.pos.y, h.pos.x, h.pos.y)), 0);
  const open = hostiles
    .filter(h => (healed.get(h.id) ?? 0) === 0)
    .sort((a, b) => a.hits - b.hits || (a.id < b.id ? -1 : 1));
  if (open.length > 0) return open;
  return [...hostiles]
    .sort((a, b) => dmg(b) - (healed.get(b.id) ?? 0) - (dmg(a) - (healed.get(a.id) ?? 0)))
    .slice(0, 1);
}

function hitsLost(h: Creep, dealt: number): number {
  let left = dealt;
  let lost = 0;
  for (const p of h.body) {
    const share = p.type === TOUGH ? boostOf(p).damage ?? 1 : 1;
    const bite = Math.min(p.hits, left * share);
    lost += bite;
    left -= bite / share;
  }
  return lost;
}

function scanWidths(targets: number, healers: number): number[] {
  return targets <= 1 ? [1] : [targets, ...scanWidths(targets - healers, healers)];
}

function scanFire(towers: StructureTower[], hostiles: Creep[], healers: number, beat: number): Creep[] {
  const widths = scanWidths(Math.min(towers.length, hostiles.length), healers);
  return hostiles
    .map(h => ({
      h,
      hurt: h.hitsMax - h.hits,
      lost: hitsLost(
        h,
        towers.reduce((n, t) => n + towerPower(range(t.pos.x, t.pos.y, h.pos.x, h.pos.y)), 0)
      )
    }))
    .sort((a, b) => b.hurt - a.hurt || b.lost - a.lost)
    .slice(0, widths[beat % widths.length])
    .map(t => t.h);
}

const givesUp = (hostiles: Creep[], healers: number): boolean =>
  healers === hostiles.length && hostiles.every(h => h.owner.username === "Invader");

export function runTowers(
  room: string,
  towers: StructureTower[],
  hostiles: Creep[],
  worn: Worn[] = []
): Report<"damage" | "upkeep"> {
  const c0 = nowCpu();
  let output = 0;
  const mended = hostiles.length === 0 ? mendWithTower(worn, towers) : 0;
  const loaded = towers.filter(t => t.store[RESOURCE_ENERGY] >= TOWER_ENERGY_COST);
  const healers = hostiles.filter(h => h.getActiveBodyparts(HEAL) > 0).length;
  if (loaded.length > 0 && hostiles.length > 0 && !givesUp(hostiles, healers)) {
    const fight = followFight(room, hostiles);
    const healing = hostiles.reduce((n, h) => n + healsOf(h), 0);
    const scans = healers > 0 && healing >= loaded.length * towerPower(TOWER_FALLOFF_RANGE);
    const targets =
      scans && fight.scan
        ? loaded.length === 1 ||
          (healers === 1 &&
            !hostiles.some(
              h =>
                hitsLost(
                  h,
                  loaded.reduce((n, t) => n + towerPower(range(t.pos.x, t.pos.y, h.pos.x, h.pos.y)), 0)
                ) > healing
            ))
          ? splitFire(loaded, hostiles)
          : scanFire(loaded, hostiles, healers, Game.time - fight.began)
        : focusFire(loaded, hostiles);
    loaded.forEach((t, i) => {
      const target = targets[i % targets.length];
      if (target && t.attack(target) === OK) {
        output += towerPower(range(t.pos.x, t.pos.y, target.pos.x, target.pos.y));
      }
    });
  }
  return {
    gave: [amount("damage", room, output), amount("upkeep", room, mended / REPAIR_POWER)],
    cpu: nowCpu() - c0
  };
}

export const towerOp: StructureOpType<"tower"> = {
  actor: "structure",
  traits: { domain: "defense" },
  id: i => `tower:${i.room}`,
  score: i => {
    const mendMax = towerMend(0);
    const mendHits = i.raided ? 0 : Math.min(i.decay, mendMax / MEND_EVERY);
    return {
      gives: [
        flow("damage", i.room, i.raided ? i.count * towerPower(50) : 0),
        flow("upkeep", i.room, mendHits / REPAIR_POWER)
      ],
      takes: [],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: i.raided ? INTENT_CPU * i.count : (INTENT_CPU * mendHits) / mendMax
    };
  },
  run: ({ graph }, i) => runTowers(i.room, graph.towers, graph.hostiles[i.room] ?? [], graph.towerCare?.worn)
};
