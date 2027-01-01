/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, findAll, objects, opsBot, plan, runFor, towers } from "../sim/opsWorld";
import { scoreBuild } from "../../src/ops/defs/build";
import { boostedBuildRate } from "../../src/sizing";
import { CREEP_LIFE } from "../../src/primitives";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2]
];
const BUILD_WORK = 10;
const BUILD_CARRY = 6;
const BUILD_MOVE = 8;
const BUILDER_BODY = [
  ...Array(BUILD_WORK).fill("work"),
  ...Array(BUILD_CARRY).fill("carry"),
  ...Array(BUILD_MOVE).fill("move")
];
const LAB_SITE_POS = { x: 28, y: 23 };

const BOOST_AND_BUILD_BOT = `module.exports.loop = () => {
  const cfg = Memory.boostCfg || {};
  const builder = Game.creeps.builder;
  const room = Game.rooms.${ROOM};
  if (!room || !builder) return;
  const lab = cfg.labId ? Game.getObjectById(cfg.labId) : null;

  if (cfg.wantBoost && lab && !Memory.boostDone) {
    if (builder.pos.isNearTo(lab)) {
      Memory.lastBoostRc = lab.boostCreep(builder, cfg.bodyPartsCount);
      Memory.boostDone = true;
    } else {
      builder.moveTo(lab);
    }
    return;
  }

  const sites = room.find(FIND_MY_CONSTRUCTION_SITES);
  const site = sites[0];
  if (!site) return;

  if (builder.store.getUsedCapacity(RESOURCE_ENERGY) === 0) {
    if (room.storage) {
      if (builder.pos.isNearTo(room.storage)) {
        builder.withdraw(room.storage, RESOURCE_ENERGY);
      } else {
        builder.moveTo(room.storage);
      }
    }
    return;
  }

  if (builder.pos.getRangeTo(site) > 3) {
    builder.moveTo(site, { range: 3 });
  } else {
    builder.build(site);
  }
};`;

function totalMineral(sim: any, res: string): number {
  return objects(sim).reduce((sum, o) => sum + (o.store?.[res] || 0), 0);
}

function makePhysicsWorld(mineral: string | null) {
  const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
  const labStore: Record<string, number> = {};
  if (mineral) {
    labStore.energy = BUILD_WORK * C.LAB_BOOST_ENERGY;
    labStore[mineral] = BUILD_WORK * C.LAB_BOOST_MINERAL;
  }
  const sim = new FastSim({ botCode: BOOST_AND_BUILD_BOT, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 50000 },
    { type: "terminal", ...TERMINAL_POS, store: { energy: 5000 } },
    ...LAB_OFFSETS.map(([dx, dy], i) => ({ type: "lab", ...at(dx, dy), store: i === 0 ? labStore : {} })),
    ...extensions(50, { energy: 50, level: 7 }),
    ...towers(7),
    { type: "constructionSite", structureType: "lab", ...LAB_SITE_POS, progress: 0 },
    {
      type: "creep",
      name: "builder",
      x: 32,
      y: 27,
      body: BUILDER_BODY,
      energy: BUILD_CARRY * C.CARRY_CAPACITY
    }
  ]);

  const labs = findAll(sim, "lab");
  const builder = findAll(sim, "creep").find(c => c.name === "builder")!;
  sim.memoryData.boostCfg = { wantBoost: Boolean(mineral), labId: labs[0]._id };
  return { sim, lab0: labs[0], builder };
}

function measurePhysics(mineral: string | null, maxTicks = 1200) {
  const { sim, lab0, builder } = makePhysicsWorld(mineral);
  const storage = findAll(sim, "storage")[0];
  const startStorageE = storage.store.energy || 0;
  const startBuilderE = builder.store.energy || 0;
  const startLabE = lab0.store.energy || 0;
  const startMineral = mineral ? lab0.store[mineral] || 0 : 0;
  const startProgressTotal = C.CONSTRUCTION_COST.lab;

  let progressBuilt = 0;
  let finishTick: number | null = null;
  let buildEvents = 0;
  let energySpentBuilding = 0;
  let prevBuilderE = startBuilderE;

  runFor(sim, maxTicks, tick => {
    const events: any[] = sim.eventLogs?.[ROOM] || [];
    let builtThisTick = false;
    for (const ev of events) {
      if (ev.event === C.EVENT_BUILD) {
        progressBuilt += ev.data.amount;
        buildEvents++;
        builtThisTick = true;
      }
    }
    const curBuilderE = builder.store.energy || 0;
    if (builtThisTick && curBuilderE < prevBuilderE) {
      energySpentBuilding += prevBuilderE - curBuilderE;
    }
    prevBuilderE = curBuilderE;

    if (finishTick === null && progressBuilt >= startProgressTotal) {
      finishTick = tick + 1;
    }
  });

  const labEnergyConsumed = startLabE - (lab0.store.energy || 0);
  const mineralConsumed = mineral ? startMineral - (lab0.store[mineral] || 0) : 0;
  const storageDrawn = startStorageE - (storage.store.energy || 0);
  const boostedWorkParts = mineral
    ? builder.body.filter((p: any) => p.type === "work" && p.boost === mineral).length
    : 0;
  const grossProgPerE = energySpentBuilding > 0 ? progressBuilt / energySpentBuilding : 0;
  const netProgPerE =
    energySpentBuilding + labEnergyConsumed > 0 ? progressBuilt / (energySpentBuilding + labEnergyConsumed) : 0;

  return {
    sim,
    finishTick,
    progressBuilt,
    buildEvents,
    energySpentBuilding,
    storageDrawn,
    labEnergyConsumed,
    mineralConsumed,
    boostedWorkParts,
    grossProgPerE,
    netProgPerE,
    lastBoostRc: sim.memoryData.lastBoostRc as number | undefined,
    lab0
  };
}

function runOpsBuildScenario(opts: {
  rcl: 6 | 7;
  sites: { structureType: string; x: number; y: number; progress?: number; name?: string }[];
  mineral?: string;
  amount?: number;
  where?: "terminal" | "storage";
  ticks: number;
  botFile: string;
}) {
  const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
  const terminalStore: Record<string, number> = { energy: 5000 };
  const storageStore: Record<string, number> = { energy: 50000 };
  if (opts.mineral && (opts.amount ?? 0) > 0) {
    if (opts.where === "storage") storageStore[opts.mineral] = opts.amount!;
    else terminalStore[opts.mineral] = opts.amount!;
  }

  const extCount = opts.rcl === 7 ? 50 : 40;
  const sim = new FastSim({ botFile: opts.botFile, logConsole: false, audit: true });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: opts.rcl, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, store: storageStore },
    { type: "terminal", ...TERMINAL_POS, store: terminalStore },
    ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
    ...extensions(extCount, { energy: 50, level: opts.rcl }),
    ...towers(opts.rcl),
    ...opts.sites.map(s => ({ type: "constructionSite", progress: 0, ...s }))
  ]);

  const res = opts.mineral || "LH";
  const startMineral = totalMineral(sim, res);
  const startStorageE = findAll(sim, "storage")[0].store.energy || 0;
  const totalTarget = opts.sites.reduce((s, x) => s + (C.CONSTRUCTION_COST[x.structureType] || 0) - (x.progress || 0), 0);

  let progressBuilt = 0;
  let energySpentBuilding = 0;
  let buildEvents = 0;
  let boostedBuildEvents = 0;
  let boostedProgress = 0;
  let boostedEnergy = 0;
  let finishTick: number | null = null;
  let firstBoostTick: number | null = null;
  let firstBoostPlanTick: number | null = null;
  let planBoostMineral: string | null = null;
  let maxBoostedMineralNeeded = 0;
  let maxBoostedWork = 0;
  const seenBuilderIds = new Set<string>();
  let builderBodyPartsSpawned = 0;
  let builderSpawnCost = 0;
  const prevCreepE = new Map<string, number>();

  const siteCoords = new Set(opts.sites.map(s => `${s.x},${s.y},${s.structureType}`));

  for (let tick = 0; tick < opts.ticks; tick++) {
    sim.tick();
    const p = plan(sim, ROOM);
    const buildOps = (p?.ops || []).filter((o: any) => o.kind === "build" && !o.retiring);
    for (const op of buildOps) {
      const m = op.inputs?.boost?.minerals?.[0] || op.inputs?.boost?.mineral;
      if (m) {
        const needed = (op.target || 0) * (op.body?.work || 0) * C.LAB_BOOST_MINERAL;
        if (needed > maxBoostedMineralNeeded) maxBoostedMineralNeeded = needed;
        if (firstBoostPlanTick === null) {
          firstBoostPlanTick = tick;
          planBoostMineral = m;
        }
      }
    }

    const creeps = findAll(sim, "creep");
    const creepById = new Map<string, any>();
    for (const c of creeps) {
      creepById.set(c._id, c);
      const mem = sim.memoryData.creeps?.[c.name];
      if (mem?.job?.startsWith("build:") && !seenBuilderIds.has(c._id)) {
        seenBuilderIds.add(c._id);
        builderBodyPartsSpawned += c.body.length;
        builderSpawnCost += c.body.reduce((s: number, part: any) => s + (C.BODYPART_COST[part.type] || 0), 0);
      }
      const bw = c.body.filter((part: any) => part.type === "work" && part.boost === res).length;
      if (bw > maxBoostedWork) maxBoostedWork = bw;
    }

    if (firstBoostTick === null && opts.mineral && totalMineral(sim, res) < startMineral) {
      firstBoostTick = tick;
    }

    const events: any[] = sim.eventLogs?.[ROOM] || [];
    for (const ev of events) {
      if (ev.event === C.EVENT_BUILD) {
        const key = `${ev.data.x},${ev.data.y},${ev.data.structureType}`;
        if (!siteCoords.has(key)) continue;
        const c = creepById.get(ev.objectId);
        const amt = ev.data.amount;
        progressBuilt += amt;
        buildEvents++;
        let spent = 0;
        if (c) {
          const prevE = prevCreepE.get(c._id) ?? c.store?.energy ?? 0;
          const workParts = c.body.filter((part: any) => part.type === "work" && part.hits > 0).length;
          spent = Math.min(workParts * C.BUILD_POWER, prevE, amt);
          energySpentBuilding += spent;
          if (c.body.some((part: any) => part.type === "work" && part.boost === res)) {
            boostedBuildEvents++;
            boostedProgress += amt;
            boostedEnergy += spent;
          }
        }
      }
    }

    for (const c of creeps) {
      prevCreepE.set(c._id, c.store?.energy || 0);
    }

    if (finishTick === null && progressBuilt >= totalTarget) {
      finishTick = tick + 1;
      break;
    }
  }

  const endMineral = totalMineral(sim, res);
  const endStorageE = findAll(sim, "storage")[0]?.store.energy || 0;
  const mineralConsumed = startMineral - endMineral;
  const sitesRemaining = findAll(sim, "constructionSite").filter(s =>
    siteCoords.has(`${s.x},${s.y},${s.structureType}`)
  ).length;
  const labEnergyEst = (mineralConsumed / C.LAB_BOOST_MINERAL) * C.LAB_BOOST_ENERGY;
  const progPerE = energySpentBuilding > 0 ? progressBuilt / energySpentBuilding : 0;
  const netProgPerE =
    energySpentBuilding + labEnergyEst > 0 ? progressBuilt / (energySpentBuilding + labEnergyEst) : 0;
  const boostedProgPerE = boostedEnergy > 0 ? boostedProgress / boostedEnergy : 0;
  const spawnTicksUsed = builderBodyPartsSpawned * C.CREEP_SPAWN_TIME;

  return {
    sim,
    totalTarget,
    progressBuilt,
    energySpentBuilding,
    labEnergyEst,
    buildEvents,
    boostedBuildEvents,
    boostedProgress,
    boostedEnergy,
    progPerE,
    netProgPerE,
    boostedProgPerE,
    finishTick,
    sitesRemaining,
    firstBoostTick,
    firstBoostPlanTick,
    planBoostMineral,
    maxBoostedMineralNeeded,
    mineralConsumed,
    maxBoostedWork,
    buildersSpawned: seenBuilderIds.size,
    builderBodyPartsSpawned,
    builderSpawnCost,
    spawnTicksUsed,
    storageDelta: startStorageE - endStorageE
  };
}

describe("gym: lab LH/LH2O/XLH2O builder boost physics & depletion", function () {
  this.timeout(15000);

  it("LH, LH2O, and XLH2O yield 1.5x, 1.8x, and 2.0x progress/energy and finish faster with less energy", () => {
    const control = measurePhysics(null, 1200);
    const lh = measurePhysics("LH", 1200);
    const lh2o = measurePhysics("LH2O", 1200);
    const xlh2o = measurePhysics("XLH2O", 1200);

    for (const r of [control, lh, lh2o, xlh2o]) {
      assert.equal(r.sim.errors.length, 0, r.sim.errors[0]);
      assert.equal(r.progressBuilt, C.CONSTRUCTION_COST.lab);
      assert.isNotNull(r.finishTick);
    }

    assert.closeTo(control.grossProgPerE, 1.0, 0.005);
    assert.closeTo(lh.grossProgPerE, 1.5, 0.01);
    assert.closeTo(lh2o.grossProgPerE, 1.8, 0.01);
    assert.closeTo(xlh2o.grossProgPerE, 2.0, 0.01);

    assert.isBelow(lh.energySpentBuilding, control.energySpentBuilding);
    assert.isBelow(lh2o.energySpentBuilding, lh.energySpentBuilding);
    assert.isBelow(xlh2o.energySpentBuilding, lh2o.energySpentBuilding);

    assert.isBelow(lh.finishTick!, control.finishTick!);
    assert.isBelow(lh2o.finishTick!, lh.finishTick!);
    assert.isBelow(xlh2o.finishTick!, lh2o.finishTick!);

    for (const [min, r, mult] of [
      ["LH", lh, 1.5],
      ["LH2O", lh2o, 1.8],
      ["XLH2O", xlh2o, 2.0]
    ] as const) {
      assert.equal(r.lastBoostRc, C.OK);
      assert.equal(r.boostedWorkParts, BUILD_WORK);
      assert.equal(r.mineralConsumed, BUILD_WORK * C.LAB_BOOST_MINERAL);
      assert.equal(r.labEnergyConsumed, BUILD_WORK * C.LAB_BOOST_ENERGY);
      assert.equal(r.lab0.store[min] || 0, 0);
      assert.equal(r.lab0.store.energy || 0, 0);
      assert.isNull(r.lab0.storeCapacityResource[min]);

      const shape = { work: BUILD_WORK, carry: BUILD_CARRY, move: BUILD_MOVE };
      const sc = scoreBuild(shape, 3, CREEP_LIFE, 100, { mineral: min });
      assert.isTrue(sc.ok);
      assert.closeTo(sc.outputEt, boostedBuildRate(shape, 3, { build: min }), 1e-9);
      const bodyEt = sc.outputEt - sc.value;
      assert.closeTo(sc.outputEt / (sc.consumes.energyEt - bodyEt), mult, 1e-9);
    }

    // eslint-disable-next-line no-console
    console.log(
      `[ops-boost-build-physics] ` +
        `ctrl(tick=${control.finishTick} e=${control.energySpentBuilding} p/e=${control.grossProgPerE.toFixed(3)}) | ` +
        `LH(tick=${lh.finishTick} e=${lh.energySpentBuilding} labE=${lh.labEnergyConsumed} p/e=${lh.grossProgPerE.toFixed(3)} net=${lh.netProgPerE.toFixed(3)}) | ` +
        `LH2O(tick=${lh2o.finishTick} e=${lh2o.energySpentBuilding} p/e=${lh2o.grossProgPerE.toFixed(3)}) | ` +
        `XLH2O(tick=${xlh2o.finishTick} e=${xlh2o.energySpentBuilding} p/e=${xlh2o.grossProgPerE.toFixed(3)})`
    );
  });
});

describe("gym: end-to-end real opsBot LH/LH2O/XLH2O builder boosting", function () {
  this.timeout(60000);
  const bot = opsBot("ops-boost-build-e2e");

  it("boosts builders with pre-stocked LH, LH2O, and XLH2O on a 50k lab site and beats unboosted control", () => {
    const sites = [{ structureType: "lab", ...LAB_SITE_POS }];
    const TICKS = 1400;
    const control = runOpsBuildScenario({ rcl: 7, sites, ticks: TICKS, botFile: bot.file });
    const lh = runOpsBuildScenario({
      rcl: 7,
      sites,
      mineral: "LH",
      amount: 3000,
      where: "terminal",
      ticks: TICKS,
      botFile: bot.file
    });
    const lh2o = runOpsBuildScenario({
      rcl: 7,
      sites,
      mineral: "LH2O",
      amount: 3000,
      where: "terminal",
      ticks: TICKS,
      botFile: bot.file
    });
    const xlh2o = runOpsBuildScenario({
      rcl: 7,
      sites,
      mineral: "XLH2O",
      amount: 3000,
      where: "terminal",
      ticks: TICKS,
      botFile: bot.file
    });

    // eslint-disable-next-line no-console
    console.log(
      `[ops-boost-build-e2e:lab50k] ` +
        `ctrl(p/e=${control.progPerE.toFixed(3)} e=${control.energySpentBuilding} t=${control.finishTick} sp=${control.spawnTicksUsed}) | ` +
        `LH(p/e=${lh.progPerE.toFixed(3)} bp/e=${lh.boostedProgPerE.toFixed(3)} e=${lh.energySpentBuilding} t=${lh.finishTick} min=${lh.mineralConsumed} b=${lh.firstBoostTick} ev=${lh.boostedBuildEvents}/${lh.buildEvents}) | ` +
        `LH2O(p/e=${lh2o.progPerE.toFixed(3)} bp/e=${lh2o.boostedProgPerE.toFixed(3)} e=${lh2o.energySpentBuilding} t=${lh2o.finishTick} min=${lh2o.mineralConsumed}) | ` +
        `XLH2O(p/e=${xlh2o.progPerE.toFixed(3)} bp/e=${xlh2o.boostedProgPerE.toFixed(3)} e=${xlh2o.energySpentBuilding} t=${xlh2o.finishTick} min=${xlh2o.mineralConsumed})`
    );

    for (const r of [control, lh, lh2o, xlh2o]) {
      assert.equal(r.sim.errors.length, 0, r.sim.errors[0]);
      assert.equal(r.progressBuilt, C.CONSTRUCTION_COST.lab);
      assert.isNotNull(r.finishTick);
    }

    assert.equal(lh.planBoostMineral, "LH");
    assert.isAtLeast(lh.mineralConsumed, 300);
    assert.isAtLeast(lh.boostedProgPerE, 1.45);
    assert.isBelow(lh.energySpentBuilding, control.energySpentBuilding);
    assert.isBelow(lh.finishTick!, control.finishTick!);

    assert.equal(lh2o.planBoostMineral, "LH2O");
    assert.isAtLeast(lh2o.mineralConsumed, 300);
    assert.isAtLeast(lh2o.boostedProgPerE, 1.75);
    assert.isBelow(lh2o.energySpentBuilding, lh.energySpentBuilding);
    assert.isBelow(lh2o.finishTick!, lh.finishTick!);

    assert.equal(xlh2o.planBoostMineral, "XLH2O");
    assert.isAtLeast(xlh2o.mineralConsumed, 300);
    assert.isAtLeast(xlh2o.boostedProgPerE, 1.95);
    assert.isBelow(xlh2o.energySpentBuilding, lh2o.energySpentBuilding);
    assert.isBelow(xlh2o.finishTick!, lh2o.finishTick!);
  });

  it("does NOT waste LH or LH2O on a small road or container site (< 20,000 progress)", () => {
    const TICKS = 400;
    const containerRes = runOpsBuildScenario({
      rcl: 7,
      sites: [{ structureType: "container", x: 24, y: 24 }],
      mineral: "LH",
      amount: 3000,
      where: "terminal",
      ticks: TICKS,
      botFile: bot.file
    });
    const roadRes = runOpsBuildScenario({
      rcl: 7,
      sites: [{ structureType: "road", x: 24, y: 24 }],
      mineral: "LH2O",
      amount: 3000,
      where: "terminal",
      ticks: TICKS,
      botFile: bot.file
    });

    // eslint-disable-next-line no-console
    console.log(
      `[ops-boost-build-e2e:small] ` +
        `container(LH): prog=${containerRes.progressBuilt}/${containerRes.totalTarget} finish=${containerRes.finishTick} ` +
        `planBoost=${containerRes.planBoostMineral} lh=${containerRes.mineralConsumed} | ` +
        `road(LH2O): prog=${roadRes.progressBuilt}/${roadRes.totalTarget} finish=${roadRes.finishTick} ` +
        `planBoost=${roadRes.planBoostMineral} lh2o=${roadRes.mineralConsumed}`
    );

    assert.equal(containerRes.sim.errors.length, 0, containerRes.sim.errors[0]);
    assert.equal(roadRes.sim.errors.length, 0, roadRes.sim.errors[0]);
    assert.isNull(containerRes.planBoostMineral, "should not assign LH boost to 5k container site");
    assert.equal(containerRes.mineralConsumed, 0, "should not consume LH for 5k container site");
    assert.isNull(roadRes.planBoostMineral, "should not assign LH2O boost to 300 road site");
    assert.equal(roadRes.mineralConsumed, 0, "should not consume LH2O for 300 road site");
  });

  it("does NOT plan LH on a 15k spawn site or over-commit target on LH:300 for a 50k lab site", () => {
    const spawnRes = runOpsBuildScenario({
      rcl: 7,
      sites: [{ structureType: "spawn", name: "Spawn2", x: 22, y: 23 }],
      mineral: "LH",
      amount: 3000,
      where: "terminal",
      ticks: 600,
      botFile: bot.file
    });
    const shortLh = runOpsBuildScenario({
      rcl: 7,
      sites: [{ structureType: "lab", ...LAB_SITE_POS }],
      mineral: "LH",
      amount: 300,
      where: "terminal",
      ticks: 1400,
      botFile: bot.file
    });

    // eslint-disable-next-line no-console
    console.log(
      `[ops-boost-build-e2e:reg] ` +
        `spawn15k(LH:3000): prog=${spawnRes.progressBuilt}/${spawnRes.totalTarget} finish=${spawnRes.finishTick} ` +
        `planBoost=${spawnRes.planBoostMineral} lh=${spawnRes.mineralConsumed} | ` +
        `lab50k(LH:300): prog=${shortLh.progressBuilt}/${shortLh.totalTarget} finish=${shortLh.finishTick} ` +
        `planBoost=${shortLh.planBoostMineral} maxNeed=${shortLh.maxBoostedMineralNeeded} lh=${shortLh.mineralConsumed} bp/e=${shortLh.boostedProgPerE.toFixed(3)}`
    );

    assert.equal(spawnRes.sim.errors.length, 0, spawnRes.sim.errors[0]);
    assert.equal(spawnRes.progressBuilt, C.CONSTRUCTION_COST.spawn);
    assert.isNotNull(spawnRes.finishTick);
    assert.isNull(spawnRes.planBoostMineral, "should not assign LH boost to 15k spawn site");
    assert.equal(spawnRes.mineralConsumed, 0, "should not consume LH for 15k spawn site");

    assert.equal(shortLh.sim.errors.length, 0, shortLh.sim.errors[0]);
    assert.equal(shortLh.progressBuilt, C.CONSTRUCTION_COST.lab);
    assert.isNotNull(shortLh.finishTick);
    assert.isAtMost(shortLh.maxBoostedMineralNeeded, 300, "must not over-commit boosted target beyond LH:300");
    if (shortLh.mineralConsumed > 0) {
      assert.isAtLeast(shortLh.boostedProgPerE, 1.45);
      assert.isAtMost(shortLh.mineralConsumed, 300);
    }
  });
});
