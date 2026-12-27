/**
 * Prepared-in-advance Phase 2 acceptance tests for expansion mechanics (Suite 1: gym:expand).
 *
 * Lives in test/backlog/ (not active in test:fast / test:world yet) until each mechanic is
 * activated in src/ops. Promote individual cases into test/world/ as each capability lands.
 */
import { assert } from "chai";
import { Home, Leg, offers, Vein, World } from "../../src/ops/offers";
import { Place, TerrainOf, walkPath } from "../../src/ops/paths";
import { solve } from "../../src/ops/search";
import { opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findCase, runClusterCase } = require("../sim/expandGyms");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DEFAULT_CPU_PRICE } = require("../sim/profit");

/**
 * Evaluate every GCL-capped claim portfolio on `caseSpec` using the bot's own pure
 * ops scoring & planning engine (`walkPath` + `offers` + `solve`), keeping rooms with
 * standing spawns and varying which remote controllers hold the remaining GCL claim slots.
 */
function scoreGclPortfolios(caseSpec: any, cpuCap = 10, cpuPrice = DEFAULT_CPU_PRICE) {
  const sim = new FastSim({ botCode: "module.exports.loop = () => {};", gclLevel: caseSpec.gclLevel, logConsole: false });
  caseSpec.setup(sim);

  const terrainOf: TerrainOf = (room: string) => {
    const raw: Uint8Array | undefined = sim.staticTerrainData[room];
    if (!raw) return undefined;
    const fn = ((x: number, y: number) => raw[y * 50 + x] & 3) as ReturnType<TerrainOf>;
    return fn;
  };

  const objs = Object.values(sim.roomObjects) as any[];
  const controllers = objs.filter(o => o && o.type === "controller");
  const sources = objs.filter(o => o && o.type === "source");
  const spawns = objs.filter(o => o && o.type === "spawn" && o.user === "bot");
  const exts = objs.filter(o => o && o.type === "extension" && o.user === "bot");

  const places: Record<string, Place> = {};
  const homes: Home[] = [];
  const spawnRooms = new Set<string>();
  const initialClaimed = controllers
    .filter(c => c.user === "bot")
    .map(c => c.room as string)
    .sort();

  for (const c of controllers) {
    places[`ctrl:${c.room}`] = { room: c.room, x: c.x, y: c.y };
  }
  for (const sp of spawns) {
    if (spawnRooms.has(sp.room)) continue;
    spawnRooms.add(sp.room);
    const roomSpawns = spawns.filter(s => s.room === sp.room);
    const roomExts = exts.filter(e => e.room === sp.room);
    const ctrl = controllers.find(c => c.room === sp.room);
    const extCap = ctrl && ctrl.level >= 8 ? 200 : ctrl && ctrl.level >= 7 ? 100 : 50;
    const budget = roomSpawns.length * 300 + roomExts.length * extCap;
    places[`hub:${sp.room}`] = { room: sp.room, x: sp.x, y: sp.y };
    homes.push({
      name: sp.room,
      hub: `hub:${sp.room}`,
      controller: `ctrl:${sp.room}`,
      budget,
      spawns: roomSpawns.length
    });
  }
  sources.forEach((s, idx) => {
    places[`src:${s.room}:${idx}`] = { room: s.room, x: s.x, y: s.y };
  });

  const legs: Record<string, Record<string, Leg>> = {};
  for (const [ia, a] of Object.entries(places)) {
    legs[ia] = {};
    for (const [ib, b] of Object.entries(places)) {
      if (ia === ib) continue;
      const w = walkPath(terrainOf, a, b, 1);
      if (w) legs[ia][ib] = w;
    }
  }

  const candidateRemotes = controllers.map(c => c.room as string).filter(r => !spawnRooms.has(r));
  const remoteSlots = Math.max(0, (caseSpec.gclLevel as number) - spawnRooms.size);

  const choose = (list: string[], k: number): string[][] =>
    k === 0
      ? [[]]
      : list.reduce<string[][]>((all, head, i) => all.concat(choose(list.slice(i + 1), k - 1).map(rest => [head, ...rest])), []);

  const portfolios = choose(candidateRemotes, remoteSlots).map(claimedRemotes => {
    const ownedSet = new Set<string>([...spawnRooms, ...claimedRemotes]);
    const veins: Vein[] = sources.map((s, idx) => ({
      id: `src:${s.room}:${idx}`,
      room: s.room,
      spots: 3,
      controller: `ctrl:${s.room}`,
      unowned: !ownedSet.has(s.room)
    }));
    const world: World = { homes, veins, legs };
    const plan = solve(offers(world), cpuCap);
    const netVal = plan.worth - cpuPrice * plan.cpu;
    return {
      owned: [...ownedSet].sort(),
      worth: plan.worth,
      cpu: plan.cpu,
      netVal
    };
  });

  portfolios.sort((a, b) => b.netVal - a.netVal || b.worth - a.worth);
  const best = portfolios[0];
  const shedFromInitial = initialClaimed.filter(r => !best.owned.includes(r));
  const sourcesByRoom = Object.fromEntries(controllers.map(c => [c.room, sources.filter(s => s.room === c.room).length]));

  return { initialClaimed, sourcesByRoom, portfolios, best, shedFromInitial };
}

describe("backlog: expansion mechanics (gym:expand)", function () {
  this.timeout(180000);
  const bot = opsBot("ops-expand-backlog");

  it("claim-1hop: RCL4 mother claims adjacent 2-source room and stops spawning claimers", () => {
    const r = runClusterCase(findCase("claim-1hop"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isTrue(r.claimed, "W1N2 controller is claimed");
    assert.isNotNull(r.tClaimed);
    assert.isAtMost(r.tClaimed, 400, "claimed within 400 ticks");
    assert.isAtMost(r.claimerSpawns, 2, "does not spam claimers once owned");
  });

  it("claim-2hop: RCL5 mother claims 2-hop target across swampy transit room", () => {
    const r = runClusterCase(findCase("claim-2hop"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isTrue(r.claimed, "W1N3 controller is claimed");
    assert.isNotNull(r.tClaimed);
    assert.isAtMost(r.tClaimed, 750, "claimed across 2 hops within 750 ticks");
  });

  it("spawn-place: freshly owned spawnless room places Spawn1 cleanly without errors", () => {
    const r = runClusterCase(findCase("spawn-place"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors on spawnless room");
    assert.isNotNull(r.tSpawnSite, "Spawn1 construction site placed in W1N2");
    assert.isAtMost(r.tSpawnSite, 100, "Spawn1 site placed promptly");
  });

  it("boot-early-r3: RCL3 mother bootstraps child Spawn1 via local child-source harvesting", () => {
    const r = runClusterCase(findCase("boot-early-r3"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isNotNull(r.tSpawnBuilt, "Spawn1 finished in W1N2");
    assert.isAtMost(r.tSpawnBuilt, 1800, "Spawn1 built within 1,800 ticks from RCL3");
    assert.isAtLeast(r.targetHarvestEt, 8, "pioneers harvest child room sources locally");
  });

  it("boot-early-r5: RCL5 mother bootstraps child Spawn1 quickly without stalling", () => {
    const r = runClusterCase(findCase("boot-early-r5"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isNotNull(r.tSpawnBuilt, "Spawn1 finished in W1N2");
    assert.isAtMost(r.tSpawnBuilt, 1400, "Spawn1 built within 1,400 ticks from RCL5");
  });

  it("boot-high-r8: RCL8 powerhouse slams child Spawn1 up quickly and lifts colony GCL", () => {
    const r = runClusterCase(findCase("boot-high-r8"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isNotNull(r.tSpawnBuilt, "Spawn1 finished in W1N2");
    assert.isAtMost(r.tSpawnBuilt, 800, "RCL8 mother finishes Spawn1 within 800 ticks");
  });

  it("boot-multi-3x8: 3x RCL8 mothers coordinate child Spawn1 faster than a single mother", () => {
    const single = runClusterCase(findCase("boot-high-r8"), { botFile: bot.file });
    const multi = runClusterCase(findCase("boot-multi-3x8"), { botFile: bot.file });
    assert.equal(multi.errors, 0, "no bot errors");
    assert.isNotNull(multi.tSpawnBuilt, "Spawn1 finished in W1N2");
    assert.isAtMost(multi.tSpawnBuilt, 650, "3x RCL8 mothers finish Spawn1 within 650 ticks");
    if (single.tSpawnBuilt !== null) {
      assert.isAtMost(multi.tSpawnBuilt, single.tSpawnBuilt, "multi-mother bootstrap is no slower than single mother");
    }
  });

  it("handover: child with fresh Spawn1 starts spawning its own crew and upgrades locally", () => {
    const r = runClusterCase(findCase("handover"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.isNotNull(r.tChildOwnCreep, "child Spawn1 spawned its own creep");
    assert.isAtMost(r.tChildOwnCreep, 250, "child spawn begins producing creeps promptly");
    assert.isAtLeast(r.targetRclEnd, 2, "child reaches at least RCL2");
    assert.isAtLeast(r.targetHarvestEt, 10, "child harvests its own local sources");
  });

  it("claim-shed-gcl3: at GCL 3 with 3/3 claimed rooms and a better 4th room, unclaims the ops-scored weakest claim and claims the 4th", () => {
    const spec = findCase("claim-shed-gcl3");
    // Economic oracle from the bot's own ops planner & scorer (offers + solve):
    // All 4 rooms have 2 sources (naive source-counting ties!), yet ops scoring uniquely picks W2N1 to shed.
    for (const cpuCap of [4.5, 10]) {
      const oracle = scoreGclPortfolios(spec, cpuCap);
      assert.deepEqual(oracle.sourcesByRoom, { W1N1: 2, W0N1: 2, W2N1: 2, W1N2: 2 }, "all 4 rooms have 2 sources");
      assert.deepEqual(oracle.initialClaimed, ["W0N1", "W1N1", "W2N1"]);
      assert.deepEqual(oracle.best.owned, ["W0N1", "W1N1", "W1N2"], `ops scorer picks [W0N1,W1N1,W1N2] at cpu<=${cpuCap}`);
      assert.isAbove(
        oracle.best.netVal,
        oracle.portfolios[1].netVal + 2.0,
        `winning GCL-3 portfolio beats runner-up by >2 NetVal/t at cpu<=${cpuCap}`
      );
      assert.deepEqual(oracle.shedFromInitial, ["W2N1"]);
    }

    const oracle = scoreGclPortfolios(spec, 10);
    const r = runClusterCase(spec, { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.deepEqual(r.shedRooms, oracle.shedFromInitial, "unclaimed the least valuable room according to ops scoring");
    assert.isNotNull(r.tUnclaimed, "unclaim executed to free GCL-3 slot");
    assert.isTrue(r.claimed, "better 4th room W1N2 is claimed");
    assert.isNotNull(r.tClaimed);
    assert.isAtMost(r.tClaimed, 500, "W1N2 claimed within 500 ticks after shedding W2N1");
    assert.deepEqual(r.ownedRoomNamesEnd, oracle.best.owned, "ends owning the ops-optimal GCL-3 room set");
    assert.isAtMost(r.claimerSpawns, 2, "does not thrash or ping-pong claimers after swapping claims");
  });

  it("plus1-2x8-3x3: 2x RCL8 in 3x3 at GCL 3 (R+1) claims a 2-source room and coordinates faster <RCL8 growth than 1x RCL8", () => {
    const r1 = runClusterCase(findCase("plus1-1x8-3x3"), { botFile: bot.file });
    const r2 = runClusterCase(findCase("plus1-2x8-3x3"), { botFile: bot.file });
    assert.equal(r1.errors, 0, "no bot errors on 1x8");
    assert.equal(r2.errors, 0, "no bot errors on 2x8");
    assert.isTrue(r2.claimed, "claims the 1 available GCL-3 room slot");
    assert.equal(r2.targetSources, 2, "picks a 2-source room in the 3x3 rather than a 1-source room");
    assert.isNotNull(r2.tSpawnBuilt, "coordinates child Spawn1 construction");
    assert.isAtMost(r2.tSpawnBuilt, 750, "2x RCL8 mothers finish child Spawn1 within 750 ticks");
    assert.isAtLeast(r2.rclCpPerTick, 10, "pumps >=10 <RCL8 CP/t into the new room");
    assert.isAbove(r2.gclPerTick, 35, "breaks well above the 2x15 = 30 GCL/t capped RCL8 ceiling");
    assert.isAbove(r2.weightedGclPerTick, 22, "weighted score (1.0*RCL<8 + 0.5*RCL8) beats passive 15.0/t ceiling");
    assert.isAbove(r2.rclCpDelta, r1.rclCpDelta, "coordination bonus: 2x RCL8 pumps more <RCL8 CP into child than 1x RCL8");
  });

  it("plus1-3x8-3x3: 3x RCL8 in 3x3 at GCL 4 (R+1) claims a 2-source room and coordinates faster <RCL8 growth than 2x RCL8", () => {
    const r2 = runClusterCase(findCase("plus1-2x8-3x3"), { botFile: bot.file });
    const r3 = runClusterCase(findCase("plus1-3x8-3x3"), { botFile: bot.file });
    assert.equal(r3.errors, 0, "no bot errors on 3x8");
    assert.isTrue(r3.claimed, "claims the 1 available GCL-4 room slot");
    assert.equal(r3.targetSources, 2, "picks one of the remaining 2-source rooms (W1N2 or W0N2)");
    assert.isNotNull(r3.tSpawnBuilt, "coordinates child Spawn1 construction");
    assert.isAtMost(r3.tSpawnBuilt, 650, "3x RCL8 mothers finish child Spawn1 within 650 ticks");
    assert.isAtLeast(r3.rclCpPerTick, 14, "pumps >=14 <RCL8 CP/t into the new room");
    assert.isAbove(r3.gclPerTick, 50, "breaks well above the 3x15 = 45 GCL/t capped RCL8 ceiling");
    assert.isAbove(r3.weightedGclPerTick, 32, "weighted score (1.0*RCL<8 + 0.5*RCL8) beats passive 22.5/t ceiling");
    assert.isAbove(r3.rclCpDelta, r2.rclCpDelta, "coordination bonus: 3x RCL8 pumps more <RCL8 CP into child than 2x RCL8");
    assert.isAbove(r3.weightedGcl, r2.weightedGcl, "3x RCL8 achieves higher total weighted GCL than 2x RCL8");
  });

  it("plus1-shed-2x8-3x3: 2x RCL8 + weak 1-source claim at GCL 3 sheds the weak claim to free 1 slot and pumps a 2-source room", () => {
    const r = runClusterCase(findCase("plus1-shed-2x8-3x3"), { botFile: bot.file });
    assert.equal(r.errors, 0, "no bot errors");
    assert.include(r.shedRooms, "W2N0", "sheds weak 1-source SW corner claim W2N0 to free 1 GCL slot");
    assert.isTrue(r.claimed, "claims a better replacement room in the 3x3");
    assert.equal(r.targetSources, 2, "replaces 1-source W2N0 with a 2-source room");
    assert.isNotNull(r.tSpawnBuilt, "coordinates child Spawn1 construction in the newly claimed room");
    assert.isAtLeast(r.rclCpPerTick, 8, "pumps >=8 <RCL8 CP/t into the new room");
    assert.isAbove(r.weightedGclPerTick, 20, "weighted score (1.0*RCL<8 + 0.5*RCL8) beats passive 15.0/t ceiling");
  });
});
