/**
 * Steady-state 7888 -> 8888 physics & bottleneck diagnostic gym.
 *
 *   node scripts/gym-7888.js [bot] [options]
 *
 *   --from <path>    Start snapshot (default: test/fixtures/race/2x2/stage-86.39.json)
 *   --warm <n>       Warmup ticks before measuring (default: 3000 on default fixture, 0 with --from)
 *   --ticks <n>      Measurement window length (default: 2000)
 *   --save <path>    Save snapshot after warmup (before measuring)
 *   --bot <path>     Bot bundle path (default: dist/ops-main.js)
 *   --draw <n>       Colony jitter draw index (default: 0)
 *   --json           Emit full JSON report instead of tables
 */
"use strict";

const fs = require("fs");
const path = require("path");
const C = require("@screeps/common/lib/constants");
const { FastSim } = require("../test/sim/fastSim");
const { applyColonyJitter } = require("./audit-gcl");

const DEFAULT_FIXTURE = path.resolve(__dirname, "../test/fixtures/race/2x2/stage-86.39.json");
const DEFAULT_BOT = path.resolve(__dirname, "../dist/ops-main.js");
const ROOMS = ["W0N0", "W0N1", "W1N0", "W1N1"];

function parseArgs(argv) {
  const opts = {
    bot: DEFAULT_BOT,
    from: null,
    warm: null,
    ticks: 2000,
    save: null,
    draw: 0,
    json: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--from") opts.from = path.resolve(argv[++i]);
    else if (a === "--warm") opts.warm = Number(argv[++i]);
    else if (a === "--ticks") opts.ticks = Number(argv[++i]);
    else if (a === "--save") opts.save = path.resolve(argv[++i]);
    else if (a === "--bot") opts.bot = path.resolve(argv[++i]);
    else if (a === "--draw") opts.draw = Number(argv[++i]);
    else if (a === "--json") opts.json = true;
    else if (a === "-h" || a === "--help") {
      console.log(
        "Usage: node scripts/gym-7888.js [bot] [--from <snapshot>] [--warm <n>] [--ticks <n>] [--save <path>] [--bot <bundle>] [--draw <n>] [--json]"
      );
      process.exit(0);
    } else if (!a.startsWith("--")) opts.bot = path.resolve(a);
    else throw new Error(`Unknown option: ${a}`);
  }
  const usingDefault = !opts.from;
  if (!opts.from) opts.from = DEFAULT_FIXTURE;
  if (opts.warm === null) opts.warm = usingDefault ? 3000 : 0;
  return opts;
}

function cheb(a, b) {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function totalCp(ctrl) {
  if (!ctrl) return 0;
  let sum = ctrl.level < 8 ? ctrl.progress || 0 : 0;
  for (let l = 1; l < (ctrl.level || 0); l++) sum += C.CONTROLLER_LEVELS[l] || 0;
  return sum;
}

function countParts(creep, partType) {
  let n = 0;
  const body = creep.body || [];
  for (let i = 0; i < body.length; i++) {
    const p = body[i];
    if ((typeof p === "string" ? p : p.type) === partType && (typeof p === "string" || p.hits > 0)) n++;
  }
  return n;
}

function bankEnergyOf(roomObjects, roomName) {
  let storage = 0;
  let terminal = 0;
  for (const id in roomObjects) {
    const o = roomObjects[id];
    if (!o || o.room !== roomName) continue;
    if (o.type === "storage") storage += (o.store && o.store.energy) || 0;
    else if (o.type === "terminal") terminal += (o.store && o.store.energy) || 0;
  }
  return { storage, terminal, total: storage + terminal };
}

function summarizeRoomState(roomObjects, roomName) {
  const counts = {
    level: 0,
    sources: 0,
    spawns: 0,
    extensions: 0,
    links: 0,
    containers: 0,
    roads: 0,
    towers: 0,
    storage: 0,
    terminal: 0,
    sites: 0,
    storageE: 0,
    terminalE: 0,
    creeps: 0
  };
  for (const id in roomObjects) {
    const o = roomObjects[id];
    if (!o || o.room !== roomName) continue;
    if (o.type === "controller") counts.level = o.level || 0;
    else if (o.type === "source") counts.sources++;
    else if (o.type === "spawn") counts.spawns++;
    else if (o.type === "extension") counts.extensions++;
    else if (o.type === "link") counts.links++;
    else if (o.type === "container") counts.containers++;
    else if (o.type === "road") counts.roads++;
    else if (o.type === "tower") counts.towers++;
    else if (o.type === "storage") {
      counts.storage++;
      counts.storageE += (o.store && o.store.energy) || 0;
    } else if (o.type === "terminal") {
      counts.terminal++;
      counts.terminalE += (o.store && o.store.energy) || 0;
    } else if (o.type === "constructionSite") counts.sites++;
    else if (o.type === "creep") counts.creeps++;
  }
  return counts;
}

function classifyLink(link, roomObjects) {
  let ctrl = null;
  const sources = [];
  let bank = null;
  let spawn = null;
  for (const id in roomObjects) {
    const o = roomObjects[id];
    if (!o || o.room !== link.room) continue;
    if (o.type === "controller") ctrl = o;
    else if (o.type === "source") sources.push(o);
    else if (o.type === "storage") bank = o;
    else if (o.type === "spawn" && !spawn) spawn = o;
  }
  if (ctrl && cheb(link, ctrl) <= 2) return "ctrl";
  if ((bank && cheb(link, bank) <= 2) || (spawn && cheb(link, spawn) <= 2)) return "spawn";
  for (const s of sources) if (cheb(link, s) <= 2) return "source";
  return "relay";
}

function classifyJobBucket(job) {
  if (!job) return "none";
  if (job.startsWith("mine:")) return "mine";
  if (job.startsWith("upgrade:")) return "upgrade";
  if (job.startsWith("fill:")) return "fill";
  if (job.startsWith("tell:")) return "tell";
  if (job.startsWith("build:")) return "build";
  if (job.startsWith("repair:")) return "repair";
  if (job.startsWith("send:")) return "send";
  if (job.startsWith("haul:") || job.startsWith("roadHaul:") || job.startsWith("bridge:")) return "haul";
  return job.split(":")[0] || "other";
}

function classifySpawnJob(job) {
  if (!job) return "other";
  if (job.startsWith("mine:")) return "mine";
  if (job.startsWith("upgrade:")) return "upgrade";
  if (job.startsWith("fill:")) return "fill";
  if (job.startsWith("build:")) return "build";
  if (job.startsWith("repair:")) return "repair";
  if (job.includes("->bank:") || job.startsWith("send:")) return "send";
  if (job.includes("->ctrl:")) return "bridge";
  if (job.includes("->term:") || job.startsWith("haul:term:")) return "termHaul";
  if (job.startsWith("haul:spawn:") && job.includes("->spawn:")) return "tell";
  if (job.startsWith("haul:src:") || job.startsWith("roadHaul:src:")) return "srcHaul";
  return classifyJobBucket(job);
}

function createTracker(sim, rooms) {
  const perRoom = {};
  for (const r of rooms) {
    const b = bankEnergyOf(sim.roomObjects, r);
    const ctrl = Object.values(sim.roomObjects).find(o => o && o.room === r && o.type === "controller");
    perRoom[r] = {
      startCp: totalCp(ctrl),
      endCp: totalCp(ctrl),
      bankStart: b.total,
      bankEnd: b.total,
      bankMin: b.total,
      bankMax: b.total,
      storageStart: b.storage,
      storageEnd: b.storage,
      termStart: b.terminal,
      termEnd: b.terminal,
      selfUpgradeE: 0,
      repairE: 0,
      buildE: 0,
      harvestE: 0,
      creepSentOut: 0,
      creepArrivedIn: 0,
      creepFlowTo: {},
      creepFlowFrom: {},
      spawnSlots: 0,
      spawnBusyTicks: 0,
      spawnIdleFullTicks: 0,
      spawnIdleLowTicks: 0,
      spawnByBucket: {},
      towerEnergySpent: 0,
      pileHotspots: {},
      links: {},
      upgrader: {
        workTicks: 0,
        adjWorkTicks: 0,
        creepTicks: 0,
        upgradingTicks: 0,
        idleNoEnergyTicks: 0,
        idleWithEnergyTicks: 0,
        walkTicks: 0,
        unique: new Set(),
        ctrlContSamples: 0,
        ctrlContSum: 0,
        ctrlContZeroTicks: 0,
        ctrlContFullTicks: 0
      },
      haulJobs: {}
    };
  }

  const creepPrev = new Map();
  const creepTickActed = new Set();
  const creepTickUpgraded = new Set();
  const seenSpawns = new Set();
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (o && o.type === "spawn" && o.spawning) seenSpawns.add(`${o._id || id}:${o.spawning.name}`);
  }
  let towerEnergyPrev = new Map();

  const snapshotCreepsAndTowers = () => {
    creepPrev.clear();
    towerEnergyPrev.clear();
    for (const id in sim.roomObjects) {
      const o = sim.roomObjects[id];
      if (!o) continue;
      if (o.type === "creep") {
        creepPrev.set(o._id || id, {
          name: o.name,
          room: o.room,
          x: o.x,
          y: o.y,
          energy: (o.store && o.store.energy) || 0,
          work: countParts(o, "work"),
          carry: countParts(o, "carry")
        });
      } else if (o.type === "tower") {
        towerEnergyPrev.set(o._id || id, { room: o.room, energy: (o.store && o.store.energy) || 0 });
      }
    }
  };

  snapshotCreepsAndTowers();

  sim.onCreepAction = (creep, name, delta) => {
    const r = perRoom[creep.room];
    if (!r) return;
    const cid = creep._id;
    creepTickActed.add(cid);
    if (name === "upgradeController" && delta < 0) {
      r.selfUpgradeE += -delta;
      creepTickUpgraded.add(cid);
    } else if (name === "repair" && delta < 0) {
      r.repairE += -delta;
    } else if (name === "build" && delta < 0) {
      r.buildE += -delta;
    } else if (name === "harvest" && delta > 0) {
      r.harvestE += delta;
    }
    const mem = sim.memoryData && sim.memoryData.creeps && sim.memoryData.creeps[creep.name];
    const job = (mem && mem.job) || "none";
    if (
      (name === "transfer" && delta < 0) ||
      (name === "drop" && delta < 0)
    ) {
      if (r.haulJobs[job]) {
        r.haulJobs[job].deliveredE += -delta;
      }
    }
  };

  sim.onLinkSend = (link, sent) => {
    const r = perRoom[link.room];
    if (!r) return;
    const key = `${link.x},${link.y}`;
    const ls = (r.links[key] = r.links[key] || {
      key,
      role: classifyLink(link, sim.roomObjects),
      shots: 0,
      sent: 0,
      cdTicks: 0,
      readyFullTicks: 0,
      emptyTicks: 0,
      fullTicks: 0,
      freeTicks: 0,
      obsTicks: 0
    });
    ls.shots++;
    ls.sent += sent;
  };

  sim.onPileDecay = (pile, _before, lost) => {
    const r = perRoom[pile.room];
    if (!r) return;
    const k = `${pile.x},${pile.y}`;
    r.pileHotspots[k] = (r.pileHotspots[k] || 0) + lost;
  };

  function afterTick() {
    const objs = sim.roomObjects;
    const ctrls = {};
    const roomAvail = {};
    const roomCap = {};
    const roomSpawns = {};
    const ctrlCont = {};

    for (const r of rooms) {
      roomAvail[r] = 0;
      roomCap[r] = 0;
      roomSpawns[r] = [];
    }

    for (const id in objs) {
      const o = objs[id];
      if (!o || !perRoom[o.room]) continue;
      if (o.type === "controller") ctrls[o.room] = o;
      else if (o.type === "spawn") {
        roomSpawns[o.room].push(o);
        if (!o.off) {
          roomAvail[o.room] += (o.store && o.store.energy) || 0;
          roomCap[o.room] += 300;
        }
      } else if (o.type === "extension" && !o.off) {
        roomAvail[o.room] += (o.store && o.store.energy) || 0;
        roomCap[o.room] += (o.storeCapacityResource && o.storeCapacityResource.energy) || (C.EXTENSION_ENERGY_CAPACITY[ctrls[o.room] ? ctrls[o.room].level : 8] || 50);
      } else if (o.type === "link") {
        const pr = perRoom[o.room];
        const key = `${o.x},${o.y}`;
        const ls = (pr.links[key] = pr.links[key] || {
          key,
          role: classifyLink(o, objs),
          shots: 0,
          sent: 0,
          cdTicks: 0,
          readyFullTicks: 0,
          emptyTicks: 0,
          fullTicks: 0,
          freeTicks: 0,
          obsTicks: 0
        });
        const e = (o.store && o.store.energy) || 0;
        ls.obsTicks++;
        if (o.cooldown > 0) ls.cdTicks++;
        if (o.cooldown === 0 && e >= 400) ls.readyFullTicks++;
        if (e === 0) ls.emptyTicks++;
        if (e >= 800) ls.fullTicks++;
        if (e <= 200) ls.freeTicks++;
      }
    }

    for (const id in objs) {
      const o = objs[id];
      if (!o || o.type !== "container" || !ctrls[o.room]) continue;
      if (cheb(o, ctrls[o.room]) <= 3) ctrlCont[o.room] = o;
    }

    for (const r of rooms) {
      const pr = perRoom[r];
      const b = bankEnergyOf(objs, r);
      pr.bankEnd = b.total;
      pr.storageEnd = b.storage;
      pr.termEnd = b.terminal;
      if (b.total < pr.bankMin) pr.bankMin = b.total;
      if (b.total > pr.bankMax) pr.bankMax = b.total;
      if (ctrls[r]) pr.endCp = totalCp(ctrls[r]);

      const capActual = roomSpawns[r].length * 300 + (ctrls[r] && ctrls[r].level === 8 ? 60 * 200 : ctrls[r] && ctrls[r].level === 7 ? 50 * 100 : 0);
      const cap = capActual || roomCap[r];
      for (const sp of roomSpawns[r]) {
        pr.spawnSlots++;
        if (sp.spawning) {
          pr.spawnBusyTicks++;
          const key = `${sp._id}:${sp.spawning.name}`;
          if (!seenSpawns.has(key)) {
            seenSpawns.add(key);
            const mem = sim.memoryData && sim.memoryData.creeps && sim.memoryData.creeps[sp.spawning.name];
            const bucket = classifySpawnJob(mem && mem.job);
            const creepObj = Object.values(objs).find(c => c && c.type === "creep" && c.name === sp.spawning.name);
            const cost = creepObj
              ? (creepObj.body || []).reduce((s, p) => s + (C.BODYPART_COST[typeof p === "string" ? p : p.type] || 0), 0)
              : 0;
            const entry = (pr.spawnByBucket[bucket] = pr.spawnByBucket[bucket] || { count: 0, energy: 0 });
            entry.count++;
            entry.energy += cost;
          }
        } else if (roomAvail[r] >= cap) pr.spawnIdleFullTicks++;
        else pr.spawnIdleLowTicks++;
      }

      if (ctrlCont[r]) {
        const e = (ctrlCont[r].store && ctrlCont[r].store.energy) || 0;
        pr.upgrader.ctrlContSamples++;
        pr.upgrader.ctrlContSum += e;
        if (e === 0) pr.upgrader.ctrlContZeroTicks++;
        if (e >= 2000) pr.upgrader.ctrlContFullTicks++;
      }
    }

    for (const id in objs) {
      const o = objs[id];
      if (!o) continue;
      const oid = o._id || id;
      if (o.type === "tower") {
        const prev = towerEnergyPrev.get(oid);
        if (prev && perRoom[o.room]) {
          const cur = (o.store && o.store.energy) || 0;
          if (cur < prev.energy) perRoom[o.room].towerEnergySpent += prev.energy - cur;
        }
        continue;
      }
      if (o.type !== "creep") continue;
      const prev = creepPrev.get(oid);
      const curE = (o.store && o.store.energy) || 0;
      const mem = sim.memoryData && sim.memoryData.creeps && sim.memoryData.creeps[o.name];
      const job = (mem && mem.job) || "none";
      const home = (mem && mem.home) || (prev && prev.room) || o.room;

      if (prev && prev.room !== o.room && perRoom[prev.room] && perRoom[o.room]) {
        const carried = curE;
        if (carried > 0) {
          perRoom[prev.room].creepSentOut += carried;
          perRoom[o.room].creepArrivedIn += carried;
          perRoom[prev.room].creepFlowTo[o.room] = (perRoom[prev.room].creepFlowTo[o.room] || 0) + carried;
          perRoom[o.room].creepFlowFrom[prev.room] = (perRoom[o.room].creepFlowFrom[prev.room] || 0) + carried;
        }
      }

      const pr = perRoom[o.room];
      const bucket = classifyJobBucket(job);
      if (pr && bucket === "upgrade") {
        const ctrl = ctrls[o.room];
        const work = countParts(o, "work");
        const up = pr.upgrader;
        up.unique.add(o.name);
        up.creepTicks++;
        up.workTicks += work;
        const atCtrl = ctrl && cheb(o, ctrl) <= 3;
        if (atCtrl) {
          up.adjWorkTicks += work;
          if (creepTickUpgraded.has(oid)) up.upgradingTicks++;
          else if ((prev ? prev.energy : curE) === 0 && curE === 0) up.idleNoEnergyTicks++;
          else up.idleWithEnergyTicks++;
        } else {
          up.walkTicks++;
        }
      }

      if (perRoom[home] && (bucket === "haul" || bucket === "send" || bucket === "fill" || bucket === "tell")) {
        const hp = perRoom[home].haulJobs;
        const hj = (hp[job] = hp[job] || {
          job,
          home,
          unique: new Set(),
          carrySum: 0,
          ticks: 0,
          loadedTicks: 0,
          emptyTicks: 0,
          fatiguedTicks: 0,
          stuckTicks: 0,
          crossTicks: 0,
          deliveredE: 0
        });
        hj.unique.add(o.name);
        hj.carrySum += countParts(o, "carry");
        hj.ticks++;
        if (curE > 0) hj.loadedTicks++;
        else hj.emptyTicks++;
        if (o.fatigue > 0) hj.fatiguedTicks++;
        if (prev && prev.room === o.room && prev.x === o.x && prev.y === o.y && o.fatigue === 0 && !creepTickActed.has(oid)) {
          hj.stuckTicks++;
        }
        if (prev && prev.room !== o.room) hj.crossTicks++;
      }
    }

    creepTickActed.clear();
    creepTickUpgraded.clear();
    snapshotCreepsAndTowers();
  }

  return { perRoom, afterTick };
}

function runGym7888(opts) {
  const tStartWall = Date.now();
  const sim = FastSim.loadSnapshot(opts.from, { botFile: opts.bot, logConsole: false, audit: true });
  if (opts.draw) applyColonyJitter(sim, opts.draw);

  const warmWall0 = Date.now();
  for (let i = 0; i < opts.warm; i++) sim.tick();
  const warmSec = (Date.now() - warmWall0) / 1000;

  if (opts.save) {
    sim.saveSnapshot(opts.save);
  }

  if (opts.ticks <= 0) {
    return { saved: opts.save, warmTicks: opts.warm, warmSec, gameTime: sim.gameTime, rooms: Object.fromEntries(ROOMS.map(r => [r, summarizeRoomState(sim.roomObjects, r)])) };
  }

  sim.resetAudit();
  const cpu0 = sim.intentCpuTotal || 0;
  const err0 = sim.errors.length;
  const tick0 = sim.gameTime;
  const tracker = createTracker(sim, ROOMS);

  const measWall0 = Date.now();
  for (let i = 0; i < opts.ticks; i++) {
    sim.tick();
    tracker.afterTick();
  }
  const measSec = (Date.now() - measWall0) / 1000;
  const ticks = opts.ticks;
  const intentCpuPerTick = ((sim.intentCpuTotal || 0) - cpu0) / ticks;
  const errors = sim.errors.length - err0;
  const errorSamples = sim.errors.slice(err0, err0 + 5);

  const report = {
    bot: path.relative(process.cwd(), opts.bot),
    from: path.relative(process.cwd(), opts.from),
    draw: opts.draw,
    warmTicks: opts.warm,
    warmSec: Number(warmSec.toFixed(2)),
    tickStart: tick0,
    tickEnd: sim.gameTime,
    ticks,
    measSec: Number(measSec.toFixed(2)),
    totalSec: Number(((Date.now() - tStartWall) / 1000).toFixed(2)),
    intentCpuPerTick: Number(intentCpuPerTick.toFixed(2)),
    errors,
    errorSamples,
    w0n0CpPerTick: Number(((tracker.perRoom.W0N0.endCp - tracker.perRoom.W0N0.startCp) / ticks).toFixed(3)),
    rooms: {}
  };

  let totalBankDelta = 0;
  for (const r of ROOMS) {
    const a = sim.getEnergyAudit(r);
    const pr = tracker.perRoom[r];
    const bankDelta = pr.bankEnd - pr.bankStart;
    totalBankDelta += bankDelta;
    const nonBankBufDelta = a.bufDelta - bankDelta;
    const rot = a.pileDecay + a.tombstoneDecay + a.otherDeathLoss;
    const sentTotal = pr.creepSentOut + a.terminalSent;
    const arrivedTotal = pr.creepArrivedIn + a.terminalReceived;
    const netSent = sentTotal - arrivedTotal;
    const inflows = a.harvested + a.spawnRegen + arrivedTotal;
    const outflows =
      a.spawnedTotal +
      pr.repairE +
      rot +
      bankDelta +
      nonBankBufDelta +
      pr.selfUpgradeE +
      a.built +
      a.linkTax +
      a.terminalTax +
      pr.towerEnergySpent +
      sentTotal;
    const residual = inflows - outflows;

    const hotspots = Object.entries(pr.pileHotspots)
      .sort((x, y) => y[1] - x[1])
      .slice(0, 3)
      .map(([xy, amt]) => ({ xy, ePerT: Number((amt / ticks).toFixed(3)) }));

    const links = Object.values(pr.links).map(l => ({
      key: l.key,
      role: l.role,
      shots: l.shots,
      sentPerT: Number((l.sent / ticks).toFixed(2)),
      avgShot: l.shots ? Math.round(l.sent / l.shots) : 0,
      cdPct: Number(((100 * l.cdTicks) / Math.max(1, l.obsTicks)).toFixed(1)),
      readyFullPct: Number(((100 * l.readyFullTicks) / Math.max(1, l.obsTicks)).toFixed(1)),
      emptyPct: Number(((100 * l.emptyTicks) / Math.max(1, l.obsTicks)).toFixed(1)),
      fullPct: Number(((100 * l.fullTicks) / Math.max(1, l.obsTicks)).toFixed(1)),
      freePct: Number(((100 * l.freeTicks) / Math.max(1, l.obsTicks)).toFixed(1))
    }));

    const up = pr.upgrader;
    const haulJobs = Object.values(pr.haulJobs)
      .sort((x, y) => x.job.localeCompare(y.job))
      .map(h => ({
        job: h.job,
        unique: h.unique.size,
        avgLive: Number((h.ticks / ticks).toFixed(2)),
        avgCarry: Number((h.carrySum / Math.max(1, h.ticks)).toFixed(1)),
        loadedPct: Number(((100 * h.loadedTicks) / Math.max(1, h.ticks)).toFixed(1)),
        fatiguedPct: Number(((100 * h.fatiguedTicks) / Math.max(1, h.ticks)).toFixed(1)),
        stuckPct: Number(((100 * h.stuckTicks) / Math.max(1, h.ticks)).toFixed(1)),
        crossTrips: h.crossTicks,
        deliveredPerT: Number((h.deliveredE / ticks).toFixed(2))
      }));

    report.rooms[r] = {
      state: summarizeRoomState(sim.roomObjects, r),
      energy: {
        potential: a.potential / ticks,
        harvest: a.harvested / ticks,
        spawnRegen: a.spawnRegen / ticks,
        bodies: a.spawnedTotal / ticks,
        repair: pr.repairE / ticks,
        auditRepair: a.repaired / ticks,
        towerSpent: pr.towerEnergySpent / ticks,
        rot: rot / ticks,
        pileDecay: a.pileDecay / ticks,
        tombstoneDecay: a.tombstoneDecay / ticks,
        otherDeathLoss: a.otherDeathLoss / ticks,
        bankDelta: bankDelta / ticks,
        nonBankBufDelta: nonBankBufDelta / ticks,
        selfUpgrade: pr.selfUpgradeE / ticks,
        cpPerTick: (pr.endCp - pr.startCp) / ticks,
        build: a.built / ticks,
        linkTax: a.linkTax / ticks,
        termTax: a.terminalTax / ticks,
        creepSentOut: pr.creepSentOut / ticks,
        creepArrivedIn: pr.creepArrivedIn / ticks,
        termSent: a.terminalSent / ticks,
        termArrived: a.terminalReceived / ticks,
        netSent: netSent / ticks,
        residual: residual / ticks,
        creepFlowTo: Object.fromEntries(Object.entries(pr.creepFlowTo).map(([k, v]) => [k, Number((v / ticks).toFixed(2))])),
        creepFlowFrom: Object.fromEntries(Object.entries(pr.creepFlowFrom).map(([k, v]) => [k, Number((v / ticks).toFixed(2))]))
      },
      bank: {
        start: pr.bankStart,
        end: pr.bankEnd,
        min: pr.bankMin,
        max: pr.bankMax,
        storageStart: pr.storageStart,
        storageEnd: pr.storageEnd,
        termStart: pr.termStart,
        termEnd: pr.termEnd
      },
      spawn: {
        busyPct: Number(((100 * pr.spawnBusyTicks) / Math.max(1, pr.spawnSlots)).toFixed(1)),
        idleFullPct: Number(((100 * pr.spawnIdleFullTicks) / Math.max(1, pr.spawnSlots)).toFixed(1)),
        idleLowPct: Number(((100 * pr.spawnIdleLowTicks) / Math.max(1, pr.spawnSlots)).toFixed(1)),
        byOp: Object.fromEntries(
          Object.entries(pr.spawnByBucket).map(([k, v]) => [k, { count: v.count, ePerT: Number((v.energy / ticks).toFixed(2)) }])
        )
      },
      links,
      hotspots,
      upgrader: {
        unique: up.unique.size,
        avgLive: Number((up.creepTicks / ticks).toFixed(2)),
        avgWork: Number((up.workTicks / ticks).toFixed(2)),
        avgAdjWork: Number((up.adjWorkTicks / ticks).toFixed(2)),
        upgradingPct: Number(((100 * up.upgradingTicks) / Math.max(1, up.creepTicks)).toFixed(1)),
        idleNoEnergyPct: Number(((100 * up.idleNoEnergyTicks) / Math.max(1, up.creepTicks)).toFixed(1)),
        idleWithEnergyPct: Number(((100 * up.idleWithEnergyTicks) / Math.max(1, up.creepTicks)).toFixed(1)),
        walkPct: Number(((100 * up.walkTicks) / Math.max(1, up.creepTicks)).toFixed(1)),
        avgCtrlContE: up.ctrlContSamples ? Math.round(up.ctrlContSum / up.ctrlContSamples) : null,
        ctrlContZeroPct: up.ctrlContSamples ? Number(((100 * up.ctrlContZeroTicks) / up.ctrlContSamples).toFixed(1)) : null,
        ctrlContFullPct: up.ctrlContSamples ? Number(((100 * up.ctrlContFullTicks) / up.ctrlContSamples).toFixed(1)) : null
      },
      haulJobs
    };
  }

  report.w0n0SustCpPerTick = Number((report.w0n0CpPerTick + Math.min(0, totalBankDelta / ticks)).toFixed(3));
  report.totalBankDeltaPerTick = Number((totalBankDelta / ticks).toFixed(3));
  return report;
}

const f2 = n => n.toFixed(2).padStart(6);
const f1 = n => n.toFixed(1).padStart(5);

function printReport(rep) {
  if (rep.saved && !rep.rooms.W0N0.energy) {
    console.log(`warmed ${rep.warmTicks}t in ${rep.warmSec}s -> saved ${rep.saved} (gameTime=${rep.gameTime})`);
    return;
  }
  console.log(
    `gym-7888 | bot=${rep.bot} | from=${rep.from} | warm=${rep.warmTicks}t (${rep.warmSec}s) | window=${rep.tickStart}..${rep.tickEnd} (${rep.ticks}t, ${rep.measSec}s) | draw=${rep.draw}`
  );
  console.log(
    `W0N0 CP/t = ${rep.w0n0CpPerTick.toFixed(3)} | sust = ${rep.w0n0SustCpPerTick.toFixed(3)} | totalBankDelta = ${rep.totalBankDeltaPerTick.toFixed(2)} e/t | intentCPU = ${rep.intentCpuPerTick.toFixed(2)}/t | errors = ${rep.errors}`
  );
  if (rep.errorSamples.length) {
    console.log(`error samples: ${rep.errorSamples.map(e => String(e).slice(0, 160)).join(" | ")}`);
  }

  console.log("\nENERGY ACCOUNTING (e/t):");
  console.log("room |  harv  | bodies | repair |  tower |   rot  | bankD  | bufD   | selfUp |  build | lnkTax | trmTax |  sent  |  arrv  | netOut | resid");
  const tot = { harv: 0, bodies: 0, repair: 0, tower: 0, rot: 0, bankD: 0, bufD: 0, selfUp: 0, build: 0, lnkTax: 0, trmTax: 0, sent: 0, arrv: 0, resid: 0 };
  for (const r of ROOMS) {
    const e = rep.rooms[r].energy;
    const sent = e.creepSentOut + e.termSent;
    const arrv = e.creepArrivedIn + e.termArrived;
    tot.harv += e.harvest;
    tot.bodies += e.bodies;
    tot.repair += e.repair;
    tot.tower += e.towerSpent;
    tot.rot += e.rot;
    tot.bankD += e.bankDelta;
    tot.bufD += e.nonBankBufDelta;
    tot.selfUp += e.selfUpgrade;
    tot.build += e.build;
    tot.lnkTax += e.linkTax;
    tot.trmTax += e.termTax;
    tot.sent += sent;
    tot.arrv += arrv;
    tot.resid += e.residual;
    console.log(
      `${r} | ${f2(e.harvest)} | ${f2(e.bodies)} | ${f2(e.repair)} | ${f2(e.towerSpent)} | ${f2(e.rot)} | ${f2(e.bankDelta)} | ${f2(e.nonBankBufDelta)} | ${f2(e.selfUpgrade)} | ${f2(e.build)} | ${f2(e.linkTax)} | ${f2(e.termTax)} | ${f2(sent)} | ${f2(arrv)} | ${f2(sent - arrv)} | ${f2(e.residual)}`
    );
  }
  console.log(
    `SUM  | ${f2(tot.harv)} | ${f2(tot.bodies)} | ${f2(tot.repair)} | ${f2(tot.tower)} | ${f2(tot.rot)} | ${f2(tot.bankD)} | ${f2(tot.bufD)} | ${f2(tot.selfUp)} | ${f2(tot.build)} | ${f2(tot.lnkTax)} | ${f2(tot.trmTax)} | ${f2(tot.sent)} | ${f2(tot.arrv)} | ${f2(tot.sent - tot.arrv)} | ${f2(tot.resid)}`
  );

  console.log("\nINTER-ROOM FLOWS (creep e/t | term e/t) & BANKS:");
  for (const r of ROOMS) {
    const rm = rep.rooms[r];
    const b = rm.bank;
    const st = rm.state;
    const toStr = Object.entries(rm.energy.creepFlowTo).map(([k, v]) => `${k}:${v}`).join(", ") || "-";
    const fromStr = Object.entries(rm.energy.creepFlowFrom).map(([k, v]) => `${k}:${v}`).join(", ") || "-";
    console.log(
      `${r} R${st.level} (sp=${st.spawns} ext=${st.extensions} lnk=${st.links} trm=${st.terminal} rd=${st.roads} sites=${st.sites}) | bank ${b.start}->${b.end} [${b.min}..${b.max}] | to:[${toStr}] from:[${fromStr}]`
    );
  }

  console.log("\nSPAWN, LINKS, UPGRADERS, HOTSPOTS:");
  for (const r of ROOMS) {
    const rm = rep.rooms[r];
    const sp = rm.spawn;
    const byOp = Object.entries(sp.byOp)
      .sort((a, b) => b[1].ePerT - a[1].ePerT)
      .map(([k, v]) => `${k}:${v.count}(${v.ePerT})`)
      .join(" ");
    console.log(`${r} spawn busy=${f1(sp.busyPct)}% idleFull=${f1(sp.idleFullPct)}% idleLow=${f1(sp.idleLowPct)}% | ${byOp}`);
    for (const l of rm.links) {
      console.log(
        `  link ${l.role.padEnd(6)} ${l.key.padEnd(5)} shots=${String(l.shots).padStart(3)} sent=${l.sentPerT.toFixed(2).padStart(5)}/t avg=${String(l.avgShot).padStart(3)} cd=${f1(l.cdPct)}% rdy>=400=${f1(l.readyFullPct)}% emp=${f1(l.emptyPct)}% full=${f1(l.fullPct)}% free=${f1(l.freePct)}%`
      );
    }
    const u = rm.upgrader;
    if (u.unique > 0 || r === "W0N0") {
      console.log(
        `  upg  uniq=${u.unique} live=${u.avgLive} W=${u.avgWork} adjW=${u.avgAdjWork} upg=${u.upgradingPct}% noE=${u.idleNoEnergyPct}% hasE=${u.idleWithEnergyPct}% walk=${u.walkPct}% | ctrlCont=${u.avgCtrlContE} (0:${u.ctrlContZeroPct}% full:${u.ctrlContFullPct}%)`
      );
    }
    if (rm.hotspots.length) {
      console.log(`  rot  ${rm.hotspots.map(h => `${h.xy}:${h.ePerT}/t`).join(" ")} (pile=${rm.energy.pileDecay.toFixed(2)} tomb=${rm.energy.tombstoneDecay.toFixed(2)} other=${rm.energy.otherDeathLoss.toFixed(2)})`);
    }
  }

  console.log("\nHAUL / SEND / FILL / TELL JOBS:");
  for (const r of ROOMS) {
    for (const h of rep.rooms[r].haulJobs) {
      console.log(
        `  ${h.job.padEnd(36)} u=${String(h.unique).padStart(2)} live=${h.avgLive.toFixed(2)} C=${h.avgCarry.toFixed(1).padStart(4)} load=${f1(h.loadedPct)}% fat=${f1(h.fatiguedPct)}% stk=${f1(h.stuckPct)}% x=${String(h.crossTrips).padStart(3)} del=${h.deliveredPerT.toFixed(2)}/t`
      );
    }
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  require("./stale-bundle")(opts.bot);
  const rep = runGym7888(opts);
  if (opts.json) console.log(JSON.stringify(rep, null, 2));
  else printReport(rep);
}

module.exports = { runGym7888, printReport, ROOMS };
if (require.main === module) main();
