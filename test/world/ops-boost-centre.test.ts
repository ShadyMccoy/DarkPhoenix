/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { SimObject, objects, opsBot, runFor } from "../sim/opsWorld";
import {
  TIMINGS,
  denSources,
  hunters,
  jobOf,
  keeperWorld,
  loopErrors,
  ours,
  settleBoth,
  sourcesIn,
  watchRooms
} from "../sim/keeperCrew";
const C = require("@screeps/common/lib/constants");
const { CENTRE_ROOM, HOME, KEEPER_ROOM } = require("../sim/keeperGym");

const ROOMS = [KEEPER_ROOM, CENTRE_ROOM];
const LAB_OFFSETS_6: [number, number][] = [
  [1, -1],
  [2, -1],
  [1, 1],
  [2, 1],
  [3, -1],
  [3, 1]
];

function equipHome(
  sim: any,
  opts: { labs?: number; storageEnergy?: number; terminalEnergy?: number; terminalStore?: Record<string, number> }
): void {
  const storage = objects(sim).find(o => o.room === HOME && o.type === "storage");
  const terminal = objects(sim).find(o => o.room === HOME && o.type === "terminal");
  if (storage && opts.storageEnergy !== undefined) {
    storage.store = { ...(storage.store || {}), energy: opts.storageEnergy };
  }
  if (terminal) {
    terminal.store = {
      ...(terminal.store || {}),
      energy: opts.terminalEnergy ?? 20000,
      ...(opts.terminalStore || {})
    };
  }
  const count = opts.labs ?? 0;
  if (count > 0 && terminal) {
    const labs = LAB_OFFSETS_6.slice(0, count).map(([dx, dy], i) => ({
      _id: `boost_lab_${i}`,
      type: "lab",
      x: terminal.x + dx,
      y: terminal.y + dy,
      store: { energy: 2000 }
    }));
    sim.addRoomObjects(HOME, labs);
  }
}

function bodyCost(body: any[]): number {
  return (body || []).reduce((sum, p) => sum + (C.BODYPART_COST[p.type || p] || 0), 0);
}

const boostKindsOf = (c: SimObject): string[] => {
  const seen = new Set<string>();
  for (const p of c.body || []) if (p.boost) seen.add(p.boost);
  return [...seen];
};

const besideLab = (sim: any, c: SimObject): boolean =>
  objects(sim).some(
    l => l.room === HOME && l.type === "lab" && Math.max(Math.abs(l.x - c.x), Math.abs(l.y - c.y)) <= 1
  );

const baseJob = (job: string): string => job.split(":")[0];

function trackBoostStats(
  sim: any,
  tracked: Set<string>,
  boostedCounts: Record<string, number>,
  spawnSeen: Set<string>,
  spawnStats: { energy: number; parts: number; creeps: number },
  remoteOnlyIds?: Set<string>
): void {
  for (const c of ours(sim)) {
    const job = jobOf(sim, c);
    const isRemote = !remoteOnlyIds || [...remoteOnlyIds].some(id => job.includes(`src:${id}`));
    if (isRemote && c.spawning && !spawnSeen.has(c._id)) {
      spawnSeen.add(c._id);
      spawnStats.energy += bodyCost(c.body);
      spawnStats.parts += (c.body || []).length;
      spawnStats.creeps += 1;
    }
    for (const b of boostKindsOf(c)) {
      const key = `${c._id}:${b}`;
      if (!tracked.has(key)) {
        tracked.add(key);
        boostedCounts[b] = (boostedCounts[b] ?? 0) + 1;
      }
    }
  }
}

function liveFleetStats(sim: any, remoteOnlyIds: Set<string>): { creeps: number; parts: number; energy: number } {
  let creeps = 0;
  let parts = 0;
  let energy = 0;
  for (const c of ours(sim)) {
    const job = jobOf(sim, c);
    if (![...remoteOnlyIds].some(id => job.includes(`src:${id}`))) continue;
    creeps += 1;
    parts += (c.body || []).length;
    energy += bodyCost(c.body);
  }
  return { creeps, parts, energy };
}

describe("ops boost centre gym: multi-role boosting on keeper and centre worlds", function () {
  this.timeout(120000);
  const bot = opsBot("ops-boost-centre");

  it("boosted centre mining (KH+ZO+UO) boosts haulers and miners, cuts spawn parts/cost, and holds landed efficiency", () => {
    const runTwin = (withBoosts: boolean) => {
      const sim = keeperWorld(bot.file, { rcl: 7, layout: "live W6S25", centre: true }, TIMINGS[0]);
      equipHome(sim, {
        storageEnergy: 120000,
        terminalEnergy: 20000,
        ...(withBoosts ? { labs: 6, terminalStore: { KH: 12000, ZO: 12000, UO: 12000 } } : {})
      });
      const remoteSrcIds = new Set([...denSources(sim), ...sourcesIn(sim, CENTRE_ROOM)].map(s => s._id));
      const tracked = new Set<string>();
      const boostedCounts: Record<string, number> = {};
      const spawnSeen = new Set<string>();
      const spawnStats = { energy: 0, parts: 0, creeps: 0 };

      assert.isTrue(settleBoth(sim), withBoosts ? "boosted centre never settled" : "plain centre never settled");
      const fleet = liveFleetStats(sim, remoteSrcIds);
      const books = watchRooms(sim, 1200, ROOMS, () =>
        trackBoostStats(sim, tracked, boostedCounts, spawnSeen, spawnStats, remoteSrcIds)
      );
      const [keeper, centre] = ROOMS.map(r => books[r]);
      const sum = (k: "dug" | "loot" | "landed" | "paved"): number => keeper[k] + centre[k];
      const landedEff = (sum("landed") + sum("paved")) / Math.max(1e-6, sum("dug") + sum("loot"));
      const deaths = ROOMS.flatMap(r => books[r].killed);
      const landedTotal = (keeper.landed + centre.landed) * 1200;
      return {
        sim,
        keeper,
        centre,
        fleet,
        landedEff,
        deaths,
        boostedCounts,
        spawnStats,
        spawnEnergyPerLanded: spawnStats.energy / Math.max(1, landedTotal),
        errors: loopErrors(sim)
      };
    };

    const plain = runTwin(false);
    const boosted = runTwin(true);

    // eslint-disable-next-line no-console
    console.log(
      `[centre-mining] plain: dug=${plain.keeper.dug.toFixed(1)}/${plain.centre.dug.toFixed(1)} ` +
        `eff=${plain.landedEff.toFixed(3)} fleet=${plain.fleet.creeps}c/${plain.fleet.parts}p/${plain.fleet.energy}e ` +
        `spawn=${plain.spawnStats.creeps}c/${plain.spawnStats.parts}p/${plain.spawnStats.energy}e ` +
        `(${plain.spawnEnergyPerLanded.toFixed(3)} e/landed) err=${plain.errors.length}\n` +
        `[centre-mining] boost: dug=${boosted.keeper.dug.toFixed(1)}/${boosted.centre.dug.toFixed(1)} ` +
        `eff=${boosted.landedEff.toFixed(3)} fleet=${boosted.fleet.creeps}c/${boosted.fleet.parts}p/${boosted.fleet.energy}e ` +
        `spawn=${boosted.spawnStats.creeps}c/${boosted.spawnStats.parts}p/${boosted.spawnStats.energy}e ` +
        `(${boosted.spawnEnergyPerLanded.toFixed(3)} e/landed) boosts=${JSON.stringify(boosted.boostedCounts)} err=${boosted.errors.length}`
    );

    assert.deepEqual(plain.errors, []);
    assert.deepEqual(boosted.errors, []);
    assert.deepEqual(boosted.deaths, []);
    assert.isAbove(
      boosted.boostedCounts.KH ?? 0,
      0,
      `expected KH-boosted haulers, got ${JSON.stringify(boosted.boostedCounts)}`
    );
    assert.isAbove(
      boosted.boostedCounts.ZO ?? 0,
      0,
      `expected ZO-boosted haulers, got ${JSON.stringify(boosted.boostedCounts)}`
    );
    assert.isAbove(
      boosted.boostedCounts.UO ?? 0,
      0,
      `expected UO-boosted miners, got ${JSON.stringify(boosted.boostedCounts)}`
    );
    assert.isAtLeast(boosted.keeper.dug, 35);
    assert.isAtLeast(boosted.centre.dug, 35);
    assert.isBelow(boosted.fleet.parts, plain.fleet.parts, "expected boosted centre fleet to cut live parts");
    assert.isBelow(boosted.fleet.energy, plain.fleet.energy, "expected boosted centre fleet to cut live energy cost");
    assert.isAtLeast(boosted.landedEff, Math.min(0.85, plain.landedEff - 0.03));
  });

  // Blocked outside surface lock: src/ops/nodes.ts:1518 (nearestHunts) and src/ops/nodes.ts:1666 (rankKeeperRooms)
  // gate keeper rooms with unboosted hunterBody(cap, here.length, ...), filtering out RCL6 (2300e) before
  // planner.ts planHunts can consider stocked UH/UH2O/XUH2O (hunterBody(2300, 4, 80, { attack: "UH" }) fits at 2300e).
  it.skip("RCL6 with 3 labs and stocked UH hunts a keeper room and lands positive energy where plain RCL6 cannot", () => {
    const runRcl6 = (withBoosts: boolean) => {
      const sim = keeperWorld(bot.file, { rcl: 6, layout: "near" }, TIMINGS[0]);
      equipHome(sim, {
        storageEnergy: 80000,
        terminalEnergy: 20000,
        ...(withBoosts ? { labs: 3, terminalStore: { UH: 4000 } } : {})
      });
      let uhBoostedHunters = 0;
      const seenUh = new Set<string>();
      const books = watchRooms(sim, 1600, [KEEPER_ROOM], () => {
        for (const h of hunters(sim)) {
          if (h.body?.some((p: any) => p.type === "attack" && p.boost === "UH") && !seenUh.has(h._id)) {
            seenUh.add(h._id);
            uhBoostedHunters += 1;
          }
        }
      });
      return {
        sim,
        book: books[KEEPER_ROOM],
        uhBoostedHunters,
        anyHunter: hunters(sim).length,
        errors: loopErrors(sim)
      };
    };

    const plain = runRcl6(false);
    const boosted = runRcl6(true);

    // eslint-disable-next-line no-console
    console.log(
      `[rcl6-uh] plain: dug=${plain.book.dug.toFixed(1)} landed=${plain.book.landed.toFixed(1)} hunters=${plain.anyHunter} err=${plain.errors.length}\n` +
        `[rcl6-uh] boost: dug=${boosted.book.dug.toFixed(1)} landed=${boosted.book.landed.toFixed(1)} uhHunters=${boosted.uhBoostedHunters} killed=${boosted.book.killed.length} err=${boosted.errors.length}`
    );

    assert.deepEqual(plain.errors, []);
    assert.deepEqual(boosted.errors, []);
    assert.equal(plain.book.dug, 0, "plain RCL6 should not mine keeper room");
    assert.isAbove(boosted.uhBoostedHunters, 0, "RCL6 with UH should boost at least one hunter");
    assert.isAbove(boosted.book.dug, 0, "RCL6 UH hunter should enable keeper mining");
    assert.isAbove(boosted.book.landed, 0, "RCL6 UH hunter should land positive energy");
  });

  it("multi-role 6-lab contention (GH+KH+ZO+UO) boosts every role without deadlock or lab jam", () => {
    const sim = keeperWorld(bot.file, { rcl: 7, layout: "live W6S25", centre: true }, TIMINGS[0]);
    equipHome(sim, {
      labs: 6,
      storageEnergy: 200000,
      terminalEnergy: 30000,
      terminalStore: { GH: 8000, KH: 8000, ZO: 8000, UO: 8000 }
    });

    const TILE = 10;
    const boostedCounts: Record<string, number> = {};
    const seenBoost = new Set<string>();
    const wantedMinerals = (op: any): string[] => {
      const b = op?.inputs?.boost;
      if (!b) return [];
      if (Array.isArray(b.minerals) && b.minerals.length > 0) return b.minerals;
      return b.mineral ? [b.mineral] : [];
    };
    const watches = new Map<
      string,
      {
        job: string;
        waitStreak: number;
        unservedStreak: number;
        lingerStreak: number;
        maxWait: number;
        maxUnserved: number;
        maxLinger: number;
        fullyBoosted: boolean;
      }
    >();

    runFor(sim, 1200, () => {
      const term = objects(sim).find(o => o.room === HOME && o.type === "terminal");
      if (term?.store) {
        for (const r of ["GH", "KH", "ZO", "UO"]) term.store[r] = Math.max(term.store[r] || 0, 4000);
        term.store.energy = Math.max(term.store.energy || 0, 20000);
      }
      const stor = objects(sim).find(o => o.room === HOME && o.type === "storage");
      if (stor?.store) stor.store.energy = Math.max(stor.store.energy || 0, 120000);

      const ops = sim.memoryData.opsPlans?.[HOME]?.ops ?? [];
      const jobBoosts = new Map<string, string[]>();
      for (const op of ops) {
        const ms = wantedMinerals(op);
        if (ms.length > 0) jobBoosts.set(op.id, ms);
      }

      const tended = ours(sim).some(c => !c.spawning && baseJob(jobOf(sim, c)) === "react");
      for (const c of ours(sim)) {
        if (c.spawning || c.room !== HOME) continue;
        const fullJob = jobOf(sim, c);
        const job = baseJob(fullJob);
        if (job === "react") continue;
        const boosts = boostKindsOf(c);
        for (const b of boosts) {
          const key = `${c._id}:${b}`;
          if (!seenBoost.has(key)) {
            seenBoost.add(key);
            boostedCounts[b] = (boostedCounts[b] ?? 0) + 1;
          }
        }
        const need = jobBoosts.get(fullJob) ?? [];
        if (need.length === 0) continue;
        const hasAll = need.every(m => boosts.includes(m));
        const was = watches.get(c.name) ?? {
          job,
          waitStreak: 0,
          unservedStreak: 0,
          lingerStreak: 0,
          maxWait: 0,
          maxUnserved: 0,
          maxLinger: 0,
          fullyBoosted: false
        };
        was.fullyBoosted = was.fullyBoosted || hasAll;
        if (besideLab(sim, c)) {
          if (was.fullyBoosted) {
            was.lingerStreak += 1;
            was.waitStreak = 0;
            was.unservedStreak = 0;
            was.maxLinger = Math.max(was.maxLinger, was.lingerStreak);
          } else {
            was.waitStreak += 1;
            was.lingerStreak = 0;
            was.maxWait = Math.max(was.maxWait, was.waitStreak);
            if (!tended) {
              was.unservedStreak += 1;
              was.maxUnserved = Math.max(was.maxUnserved, was.unservedStreak);
            } else {
              was.unservedStreak = 0;
            }
          }
        } else {
          was.waitStreak = 0;
          was.unservedStreak = 0;
          was.lingerStreak = 0;
        }
        watches.set(c.name, was);
      }
    });

    const errors = loopErrors(sim);
    const list = [...watches.values()];
    const maxUnserved = Math.max(0, ...list.map(w => w.maxUnserved));
    const maxWaited = Math.max(0, ...list.map(w => w.maxWait));
    const maxLingered = Math.max(0, ...list.map(w => w.maxLinger));
    const empty = {
      job: "none",
      waitStreak: 0,
      unservedStreak: 0,
      lingerStreak: 0,
      maxWait: 0,
      maxUnserved: 0,
      maxLinger: 0,
      fullyBoosted: false
    };
    const worstWait = list.reduce((a, b) => (b.maxWait > a.maxWait ? b : a), empty);
    const worstLinger = list.reduce((a, b) => (b.maxLinger > a.maxLinger ? b : a), empty);

    // eslint-disable-next-line no-console
    console.log(
      `[contention] boosts=${JSON.stringify(boostedCounts)} maxUnserved=${maxUnserved} ` +
        `maxWaited=${maxWaited}(${worstWait.job}) maxLingered=${maxLingered}(${worstLinger.job}) err=${errors.length}`
    );

    assert.deepEqual(errors, []);
    for (const mineral of ["GH", "KH", "ZO", "UO"]) {
      assert.isAbove(boostedCounts[mineral] ?? 0, 0, `starved ${mineral}: ${JSON.stringify(boostedCounts)}`);
    }
    assert.isAtMost(maxUnserved, TILE, "creep stood waiting beside lab with no tender");
    assert.isAtMost(maxWaited, 8 * TILE, `creep stuck waiting beside lab (${worstWait.job}: ${worstWait.maxWait}t)`);
    assert.isAtMost(maxLingered, 4 * TILE, `creep lingered beside lab after boost (${worstLinger.job}: ${worstLinger.maxLinger}t)`);
  });
});
