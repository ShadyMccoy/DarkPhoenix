/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { computeLabSite } from "../../src/ops/labSite";
import { computeRoomPlacement } from "../../src/ops/placement";
import { PLAN_INTERVAL } from "../../src/ops/kinds";
import { findAll, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { makeClusterTerrain, makeOwnedRoomObjects } = require("../sim/expandGyms");
const C = require("@screeps/common/lib/constants");

const ROOM = "W1N1";
const TERRAIN = makeClusterTerrain(ROOM, [ROOM]);
const PRICES: Record<string, number> = { energy: 1, O: 1, H: 1, OH: 40 };

function setPrices(sim: any, prices: Record<string, number>): void {
  for (const r of Object.keys(prices)) {
    sim.setHistory(r, Array(14).fill(prices[r]));
    for (const day of sim.marketHistory[r]) day.volume = 500000;
  }
}

const posKey = (p: { x: number; y: number }): string => `${p.x},${p.y}`;

function makeObjects(opts: {
  rcl: number;
  storageEnergy: number;
  storageStore?: Record<string, number>;
  terminal?: { x: number; y: number; energy?: number; store?: Record<string, number> };
  labs?: { x: number; y: number }[];
  towers: number;
}) {
  const list = makeOwnedRoomObjects(ROOM, {
    rcl: opts.rcl,
    storageEnergy: opts.storageEnergy
  });
  if (opts.storageStore) {
    const storage = list.find((o: any) => o.type === "storage");
    if (storage) storage.store = { ...opts.storageStore };
  }
  const towerSpots = [
    [27, 27],
    [28, 27],
    [29, 27]
  ];
  for (let i = 0; i < opts.towers; i++) {
    const [x, y] = towerSpots[i];
    list.push({ type: "tower", x, y, energy: 1000 });
  }
  list.push({ type: "container", x: 15, y: 22, energy: 0 });
  list.push({ type: "container", x: 35, y: 36, energy: 0 });
  if (opts.terminal) {
    list.push({
      type: "terminal",
      x: opts.terminal.x,
      y: opts.terminal.y,
      energy: opts.terminal.energy ?? 0,
      store: opts.terminal.store ?? {}
    });
  }
  for (const l of opts.labs ?? []) {
    list.push({ type: "lab", x: l.x, y: l.y });
  }
  return list;
}

function expectedLabPlan(objs: any[], roomName: string) {
  const g = global as any;
  const extras: Record<string, any> = {
    ...C,
    TERRAIN_MASK_WALL: 1,
    TERRAIN_MASK_SWAMP: 2,
    Game: {
      cpu: { getUsed: () => 0 },
      map: {
        getRoomTerrain: () => ({
          get: (x: number, y: number) => {
            const ch = TERRAIN[y]?.[x];
            return ch === "#" ? 1 : ch === "~" ? 2 : 0;
          }
        })
      }
    }
  };
  const saved: Record<string, any> = {};
  for (const k of Object.keys(extras)) {
    saved[k] = g[k];
    g[k] = extras[k];
  }
  try {
    const spawn = objs.find(o => o.type === "spawn");
    const ctrl = objs.find(o => o.type === "controller");
    const sources = objs.filter(o => o.type === "source");
    const storage = objs.find(o => o.type === "storage");
    const terminal = objs.find(o => o.type === "terminal");
    const labs = objs.filter(o => o.type === "lab");
    const links = objs.filter(o => o.type === "link");
    const spawnLink = links.find(l => Math.max(Math.abs(l.x - spawn.x), Math.abs(l.y - spawn.y)) <= 2);
    const tile = (p: { x: number; y: number }) => p.x * 50 + p.y;
    const obstacles = objs
      .filter(
        o =>
          o.type !== "controller" &&
          o.type !== "source" &&
          o.type !== "container" &&
          o.type !== "road" &&
          o.type !== "creep" &&
          o !== spawn
      )
      .map(tile);
    const occupied = new Set([...sources.map(tile), tile(ctrl), ...obstacles]);
    const graph: any = {
      roomName,
      spawnNode: {
        id: "spawn",
        room: roomName,
        x: spawn.x,
        y: spawn.y,
        stores: storage ? [{ structureType: "storage", pos: { x: storage.x, y: storage.y } }] : [],
        link: spawnLink ? { pos: { x: spawnLink.x, y: spawnLink.y } } : undefined
      },
      controllerNode: { id: "ctrl", room: roomName, x: ctrl.x, y: ctrl.y },
      sourceNodes: sources.map((s, i) => ({ id: `s${i}`, room: roomName, x: s.x, y: s.y })),
      occupiedPositions: occupied,
      obstaclePositions: new Set(obstacles),
      containerPositions: new Set(objs.filter(o => o.type === "container").map(tile)),
      labPositions: labs.map(l => ({ x: l.x, y: l.y })),
      terminalPosition: terminal ? { x: terminal.x, y: terminal.y } : undefined
    };
    const placement = computeRoomPlacement(graph);
    const site = computeLabSite(graph, placement);
    return { placement, site };
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  }
}

describe("ops lab build", function () {
  this.timeout(60000);
  const bot = opsBot("ops-lab-build");

  it("places a lab-aligned terminal, builds terminal + first 3 labs in computeLabSite order, and reacts OH", () => {
    // Full RCL6 extensions is 40 (CONTROLLER_STRUCTURES.extension[6]); makeOwnedRoomObjects populates all 40.
    const objs = makeObjects({
      rcl: 6,
      storageEnergy: 20000,
      storageStore: { O: 1500, H: 1500 },
      towers: 2
    });
    const plan0 = expectedLabPlan(objs, `${ROOM}-lab-build-1`);
    assert.isOk(plan0.site);
    assert.isAtLeast(plan0.site!.labs.length, 3);
    assert.isOk(plan0.placement.terminal);
    // Ensure TERM-LAB-ALIGN actually overrides the core placement.terminal spot in this room.
    assert.notDeepEqual(plan0.site!.terminal, {
      x: plan0.placement.terminal!.x,
      y: plan0.placement.terminal!.y
    });
    const expectedLabs = plan0.site!.labs.slice(0, 3).map(posKey);

    const sim = new FastSim({ botFile: bot.file, gclLevel: 1, logConsole: false, audit: true });
    sim.addRoom(ROOM, TERRAIN, objs);
    setPrices(sim, PRICES);

    const seenLabs: string[] = [];
    const builtLabs: string[] = [];
    const started = new Set<string>();
    let termPos: string | null = null;
    let termBuilt = false;
    const totalOH = () => objects(sim).reduce((s, o) => s + (o.store?.OH || 0), 0);

    const ok = runUntil(sim, 1500, () => {
      const term = findAll(sim, "terminal")[0];
      if (term && !termPos) termPos = posKey(term);
      if (term && term.type === "terminal") termBuilt = true;
      for (const l of findAll(sim, "lab")) {
        const k = posKey(l);
        if (!seenLabs.includes(k)) seenLabs.push(k);
        if (l.type === "lab" && !builtLabs.includes(k)) builtLabs.push(k);
      }
      // With storage standing, planner caps non-spawn/extension sites at 1 builder (~13 e/t), so raw
      // 250k construction energy would take ~19k ticks. Only after opsBot's own builder advances a
      // placed site (progress > 0), jump it to 1 energy left so the builder finishes it via engine intents.
      for (const s of objects(sim)) {
        if (s.type !== "constructionSite") continue;
        if (s.structureType !== "terminal" && s.structureType !== "lab") continue;
        const k = `${s.structureType}@${posKey(s)}`;
        if (s.progress > 0 && !started.has(k)) {
          started.add(k);
          s.progress = Math.max(s.progress, s.progressTotal - 1);
        }
      }
      return totalOH() > 0;
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(ok, "opsBot never reacted OH");
    assert.equal(termPos, posKey(plan0.site!.terminal), "terminal did not align to computeLabSite.terminal");
    assert.isTrue(termBuilt, "terminal was never built");
    assert.deepEqual(seenLabs, expectedLabs, "labs were not placed in computeLabSite.labs order");
    assert.deepEqual(builtLabs, expectedLabs, "first 3 labs were not built in computeLabSite.labs order");
    assert.isAbove(totalOH(), 0, "expected OH output");
  });

  it("places 0 additional lab sites with 3 standing labs and dust stock at RCL7", () => {
    // RCL7 raises CONTROLLER_STRUCTURES.lab from 3 to 6, exercising the 522aaa3 dust-batch guard on labs 4+.
    const baseObjs = makeObjects({
      rcl: 7,
      storageEnergy: 20000,
      storageStore: { O: 10, H: 10 },
      towers: 3
    });
    const plan0 = expectedLabPlan(baseObjs, `${ROOM}-lab-build-2-pre`);
    assert.isOk(plan0.site);
    assert.isAtLeast(plan0.site!.labs.length, 4);

    const objs = makeObjects({
      rcl: 7,
      storageEnergy: 20000,
      storageStore: { O: 10, H: 10 },
      terminal: { x: plan0.site!.terminal.x, y: plan0.site!.terminal.y, energy: 0, store: {} },
      labs: plan0.site!.labs.slice(0, 3),
      towers: 3
    });
    const withLabs = expectedLabPlan(objs, `${ROOM}-lab-build-2-post`);
    assert.isOk(withLabs.site);
    assert.deepEqual(withLabs.site!.terminal, plan0.site!.terminal);
    assert.isAtLeast(withLabs.site!.labs.length, 4);

    const sim = new FastSim({ botFile: bot.file, gclLevel: 1, logConsole: false, audit: true });
    sim.addRoom(ROOM, TERRAIN, objs);
    setPrices(sim, PRICES);

    let extraLabSeen = false;
    const watch = () => {
      if (findAll(sim, "lab").length > 3) extraLabSeen = true;
    };
    const active = runUntil(sim, 300, () => {
      watch();
      const ops = plan(sim, ROOM)?.ops ?? [];
      return ops.some((o: any) => o.kind === "mine") && ops.some((o: any) => o.kind === "upgrade" || o.kind === "build");
    });
    assert.isTrue(active, "room never reached active mining/sinking plan so labSite may not have been evaluated");
    // Run through multiple additional replan intervals while the room is healthy and sinking surplus energy.
    runFor(sim, PLAN_INTERVAL * 2, watch);

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(C.CONTROLLER_STRUCTURES.lab[7], 6);
    assert.isFalse(extraLabSeen, "placed a 4th lab site on 10 O + 10 H dust stock");
    assert.lengthOf(findAll(sim, "lab"), 3);
  });
});
