/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, SimObject, objects, opsBot, rangeTo } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 16, y: 25 };
const SOURCE = { x: 34, y: 25 };
const CONTAINER = { x: 33, y: 25 };
const MINER = ["work", "work", "work", "work", "work", "carry", "move"];

function makeSwampTerrain(): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (x % 49 === 0 || y % 49 === 0) return "#";
      if (x >= 19 && x <= 30 && y >= 17 && y <= 33) return "~";
      return ".";
    }).join("")
  );
}

const SWAMP_TERRAIN = makeSwampTerrain();

function detourRoad(): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [{ x: 17, y: 25 }, { x: 18, y: 24 }];
  for (let y = 23; y >= 17; y--) pts.push({ x: 18, y });
  for (let x = 19; x <= 30; x++) pts.push({ x, y: 16 });
  for (let y = 17; y <= 24; y++) pts.push({ x: 31, y });
  pts.push({ x: 32, y: 25 });
  return pts;
}

function straightRoad(): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  for (let x = 17; x <= 32; x++) pts.push({ x, y: 25 });
  return pts;
}

const isSwamp = (terrain: string[], x: number, y: number): boolean => terrain[y]?.[x] === "~";

function makeWorld(
  botFile: string,
  terrain: string[],
  roads: { x: number; y: number }[],
  haulerBody: string[],
  opts: {
    energy?: number;
    x?: number;
    y?: number;
    storage?: boolean;
    job?: string;
    extra?: Record<string, unknown>[];
  } = {}
) {
  const sim = new FastSim({ botFile, logConsole: false });
  const objs: Record<string, unknown>[] = [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "s0", ...SOURCE },
    { type: "container", ...CONTAINER, energy: 2000 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "creep", name: "m1", body: MINER, x: SOURCE.x - 1, y: SOURCE.y + 1 },
    {
      type: "creep",
      name: "h1",
      body: haulerBody,
      x: opts.x ?? 17,
      y: opts.y ?? 25,
      ...(opts.energy !== undefined ? { energy: opts.energy } : {})
    },
    ...roads.map(r => ({ type: "road", ...r })),
    ...(opts.extra ?? [])
  ];
  if (opts.storage) {
    objs.push({ type: "storage", x: 15, y: 25, energy: 0 });
  }
  sim.addRoom(ROOM, terrain, objs);
  if (opts.job) {
    sim.memoryData.creeps = { ...(sim.memoryData.creeps ?? {}), h1: { job: opts.job, opRoom: ROOM } };
  }
  return sim;
}

function keepFed(sim: any): void {
  for (const o of objects(sim)) {
    if (o.type === "container" && o.x === CONTAINER.x && o.y === CONTAINER.y) o.store.energy = 2000;
    if (o.type === "spawn") o.store.energy = 300;
  }
}

const hauler = (sim: any): SimObject | undefined => objects(sim).find(o => o.type === "creep" && o.name === "h1");

function trackReturn(
  sim: any,
  terrain: string[],
  roads: { x: number; y: number }[],
  maxTicks: number,
  onTick?: () => void
) {
  const roadKeys = new Set(roads.map(r => `${r.x},${r.y}`));
  let swampSteps = 0;
  let roadSteps = 0;
  let topRoadSteps = 0;
  let fatigueTicks = 0;
  let arrivedTick = -1;
  let job = "";
  const path: string[] = [];
  for (let t = 1; t <= maxTicks; t++) {
    keepFed(sim);
    if (onTick) onTick();
    sim.tick();
    const h = hauler(sim);
    if (!h) break;
    job = sim.memoryData.creeps?.h1?.job ?? job;
    path.push(`${h.x},${h.y}`);
    if (isSwamp(terrain, h.x, h.y)) swampSteps++;
    if (roadKeys.has(`${h.x},${h.y}`)) roadSteps++;
    if (h.y === 16 && h.x >= 19 && h.x <= 30) topRoadSteps++;
    if (h.fatigue > 0) fatigueTicks++;
    if (rangeTo(h, CONTAINER) <= 1 || (h.store?.energy ?? 0) > 0) {
      arrivedTick = t;
      break;
    }
  }
  return { swampSteps, roadSteps, topRoadSteps, fatigueTicks, arrivedTick, path, job };
}

function trackDelivery(
  sim: any,
  terrain: string[],
  roads: { x: number; y: number }[],
  maxTicks: number
) {
  const roadKeys = new Set(roads.map(r => `${r.x},${r.y}`));
  let swampSteps = 0;
  let roadSteps = 0;
  let fatigueTicks = 0;
  let deliveredTick = -1;
  for (let t = 1; t <= maxTicks; t++) {
    keepFed(sim);
    sim.tick();
    const h = hauler(sim);
    if (!h) break;
    if (isSwamp(terrain, h.x, h.y)) swampSteps++;
    if (roadKeys.has(`${h.x},${h.y}`)) roadSteps++;
    if (h.fatigue > 0) fatigueTicks++;
    if ((h.store?.energy ?? 0) === 0 || rangeTo(h, SPAWN) <= 2) {
      deliveredTick = t;
      break;
    }
  }
  return { swampSteps, roadSteps, fatigueTicks, deliveredTick };
}

describe("ops empty hauler off-road pathing (W6-11)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-empty-hauler-offroad");

  for (const spec of [
    { name: "5C5M", body: [...Array(5).fill("carry"), ...Array(5).fill("move")] },
    { name: "8C4M", body: [...Array(8).fill("carry"), ...Array(4).fill("move")] }
  ]) {
    it(`routes an empty ${spec.name} hauler across the swamp shortcut at 1 tile/tick without the road detour`, () => {
      const roads = detourRoad();
      const sim = makeWorld(bot.file, SWAMP_TERRAIN, roads, spec.body, { x: 17, y: 25 });
      const res = trackReturn(sim, SWAMP_TERRAIN, roads, 40);
      assert.isAtLeast(res.arrivedTick, 1, `empty ${spec.name} never reached container; path=[${res.path.join(" ")}]`);
      assert.isAtMost(
        res.arrivedTick,
        18,
        `empty ${spec.name} took ${res.arrivedTick}t (detoured instead of swamp shortcut); roadSteps=${res.roadSteps} swampSteps=${res.swampSteps}`
      );
      assert.isAtLeast(res.swampSteps, 10, `empty ${spec.name} avoided swamp shortcut: path=[${res.path.join(" ")}]`);
      assert.equal(res.topRoadSteps, 0, `empty ${spec.name} detoured onto top road: path=[${res.path.join(" ")}]`);
      assert.equal(res.fatigueTicks, 0, `empty ${spec.name} accrued fatigue on swamp`);
      assert.equal(sim.errors.length, 0);
    });
  }

  it("keeps an empty 1W5C4M hauler (WORK*5 > MOVE) on the road detour around swamp", () => {
    const roads = detourRoad();
    const body = ["work", ...Array(5).fill("carry"), ...Array(4).fill("move")];
    const sim = makeWorld(bot.file, SWAMP_TERRAIN, roads, body, {
      x: 17,
      y: 25,
      job: "roadHaul:src:s0->spawn:W0N0"
    });
    const res = trackReturn(sim, SWAMP_TERRAIN, roads, 40);
    assert.equal(res.job, "roadHaul:src:s0->spawn:W0N0", "1W5C4M was not kept on roadHaul");
    assert.isAtLeast(res.arrivedTick, 1, `empty 1W5C4M never reached container; path=[${res.path.join(" ")}]`);
    assert.equal(res.swampSteps, 0, `empty 1W5C4M stepped into swamp (${res.swampSteps} ticks) despite WORK*5 > MOVE`);
    assert.isAbove(res.topRoadSteps, 0, `empty 1W5C4M did not use the road detour around swamp`);
    assert.equal(res.fatigueTicks, 0, `empty 1W5C4M accrued fatigue`);
    assert.equal(sim.errors.length, 0);
  });

  it("routes an empty 1W5C5M hauler (WORK*5 <= MOVE) across the swamp shortcut with zero fatigue", () => {
    const roads = detourRoad();
    const body = ["work", ...Array(5).fill("carry"), ...Array(5).fill("move")];
    const sim = makeWorld(bot.file, SWAMP_TERRAIN, roads, body, {
      x: 17,
      y: 25,
      job: "roadHaul:src:s0->spawn:W0N0"
    });
    const res = trackReturn(sim, SWAMP_TERRAIN, roads, 40);
    assert.equal(res.job, "roadHaul:src:s0->spawn:W0N0", "1W5C5M was not kept on roadHaul");
    assert.isAtLeast(res.arrivedTick, 1, `empty 1W5C5M never reached container; path=[${res.path.join(" ")}]`);
    assert.isAtMost(
      res.arrivedTick,
      18,
      `empty 1W5C5M took ${res.arrivedTick}t (detoured instead of swamp shortcut); roadSteps=${res.roadSteps} swampSteps=${res.swampSteps}`
    );
    assert.isAtLeast(res.swampSteps, 10, `empty 1W5C5M avoided swamp shortcut: path=[${res.path.join(" ")}]`);
    assert.equal(res.topRoadSteps, 0, `empty 1W5C5M detoured onto top road: path=[${res.path.join(" ")}]`);
    assert.equal(res.fatigueTicks, 0, `empty 1W5C5M accrued fatigue on swamp`);
    assert.equal(sim.errors.length, 0);
  });

  it("keeps a loaded 8C4M hauler on the road detour around swamp", () => {
    const roads = detourRoad();
    const body = [...Array(8).fill("carry"), ...Array(4).fill("move")];
    const sim = makeWorld(bot.file, SWAMP_TERRAIN, roads, body, { x: 32, y: 25, energy: 400, storage: true });
    sim.memoryData.creeps = {
      ...(sim.memoryData.creeps ?? {}),
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true }
    };
    const res = trackDelivery(sim, SWAMP_TERRAIN, roads, 40);
    assert.isAtLeast(res.deliveredTick, 1, "loaded 8C4M never delivered to storage");
    assert.equal(res.swampSteps, 0, `loaded 8C4M entered swamp (${res.swampSteps} ticks)`);
    assert.isAtLeast(res.roadSteps, 20, `loaded 8C4M left the road detour (roadSteps=${res.roadSteps})`);
    assert.equal(res.fatigueTicks, 0, "loaded 8C4M accrued fatigue on road detour");
    assert.equal(sim.errors.length, 0);
  });

  it("avoids an occupied straight road tile when an empty 8C4M hauler returns along a plain corridor", () => {
    const roads = straightRoad();
    const body = [...Array(8).fill("carry"), ...Array(4).fill("move")];
    const sim = makeWorld(bot.file, BORDERED_TERRAIN, roads, body, {
      x: 17,
      y: 25,
      extra: [{ type: "creep", name: "blocker", x: 24, y: 25, body: ["carry", "move"], memory: { job: "idle", opRoom: ROOM } }]
    });
    const res = trackReturn(sim, BORDERED_TERRAIN, roads, 30, () => {
      const b = objects(sim).find(o => o.type === "creep" && o.name === "blocker");
      if (b) {
        b.x = 24;
        b.y = 25;
      }
    });
    assert.isAtLeast(res.arrivedTick, 1, "empty 8C4M never reached container along plain corridor");
    assert.isAtMost(res.arrivedTick, 17, `empty 8C4M took ${res.arrivedTick}t`);
    assert.notInclude(res.path, "24,25", "empty 8C4M bumped occupied road tile (24,25)");
    assert.equal(res.fatigueTicks, 0);
    assert.equal(sim.errors.length, 0);
  });
});
