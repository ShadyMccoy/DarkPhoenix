import { assert } from "chai";
import { BORDERED_TERRAIN, SimObject, objects, opsBot, rangeTo, runUntil, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const STORAGE = { x: 25, y: 23 };
const SOURCE = { x: 10, y: 10 };
const CONTAINER = { x: 9, y: 10 };
const CTRL = { x: 25, y: 10 };
const CTRL_CONTAINER = { x: 22, y: 13 };

const FAR_EXTS = Array.from({ length: 20 }, (_, i) => ({
  type: "extension",
  x: 30 + (i % 5) * 2,
  y: 20 + Math.floor(i / 5) * 2,
  energy: 50,
  level: 4
}));

const W1N1_EXTS = [
  [22, 21],
  [23, 20],
  [24, 20],
  [21, 21],
  [21, 22],
  [22, 23],
  [20, 22],
  [20, 23],
  [21, 24],
  [22, 24],
  [19, 23],
  [19, 24],
  [20, 25],
  [21, 25],
  [18, 24],
  [18, 25],
  [19, 26],
  [20, 26],
  [17, 25],
  [17, 26]
].map(([x, y]) => ({ type: "extension", x, y, energy: 50, level: 4 }));

function lineTo(from: { x: number; y: number }, to: { x: number; y: number }, stopAdj = true) {
  const tiles: { x: number; y: number }[] = [];
  let { x, y } = from;
  for (;;) {
    x += Math.sign(to.x - x);
    y += Math.sign(to.y - y);
    if (stopAdj && Math.max(Math.abs(x - to.x), Math.abs(y - to.y)) <= 1) return tiles;
    if (x === to.x && y === to.y) return tiles;
    tiles.push({ x, y });
  }
}

const CTRL_ROAD = lineTo(SPAWN, CTRL, false).filter(t => t.y !== STORAGE.y && t.y !== CTRL.y);

function makeWorld(botFile: string, exts: object[], roads: { x: number; y: number }[], extra: object[] = []) {
  const base = [
    { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
    { type: "source", ...SOURCE },
    { type: "container", ...CONTAINER, energy: 2000 },
    { type: "container", ...CTRL_CONTAINER, energy: 0 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "storage", ...STORAGE, energy: 5000 },
    ...exts,
    ...towers(4),
    ...extra
  ];
  const occ = new Set(base.filter((o: any) => o.type !== "creep").map((o: any) => `${o.x},${o.y}`));
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    ...base,
    ...[...CTRL_ROAD, ...roads]
      .filter((r, i, arr) => !occ.has(`${r.x},${r.y}`) && arr.findIndex(q => q.x === r.x && q.y === r.y) === i)
      .map(r => ({ type: "road", ...r }))
  ]);
  return sim;
}

function keepFed(sim: any): void {
  for (const o of objects(sim)) {
    if (o.type === "container" && o.x === CONTAINER.x && o.y === CONTAINER.y) o.store.energy = 2000;
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
}

function isRoadHauler(sim: any, o: SimObject): boolean {
  if (o.type !== "creep") return false;
  const job = sim.memoryData.creeps?.[o.name]?.job ?? "";
  if (!job.startsWith("roadHaul:src:")) return false;
  const carry = o.body.filter((p: { type: string }) => p.type === "carry").length;
  const move = o.body.filter((p: { type: string }) => p.type === "move").length;
  return carry > move;
}

function roadSet(sim: any): Set<string> {
  return new Set(objects(sim).filter(o => o.type === "road").map(o => `${o.x},${o.y}`));
}

describe("ops roadHaul corridor paving and road hugging", function () {
  this.timeout(120000);
  const bot = opsBot("ops-roadhaul-path");

  it("finishes paving a roadHaul corridor past 80% around a blocking extension to storage", () => {
    const diag = lineTo(SOURCE, SPAWN, true).filter(t => t.x !== 21 || t.y !== 21);
    const sim = makeWorld(bot.file, W1N1_EXTS, diag);
    keepFed(sim);

    const placed = runUntil(sim, 250, () => {
      keepFed(sim);
      const site = objects(sim).find(o => o.type === "constructionSite" && o.structureType === "road");
      return Boolean(site && site.x >= 20 && site.y >= 19 && site.x <= 24 && site.y <= 23);
    });

    const sites = objects(sim)
      .filter(o => o.type === "constructionSite")
      .map(s => `${s.structureType}@(${s.x},${s.y})`);
    assert.isTrue(placed, `never placed road detour around blocked (21,21) toward storage(25,23); sites=[${sites.join(",")}]`);
    assert.equal(sim.errors.length, 0);
  });

  it("paves the drop-off tile adjacent to storage on a roadHaul corridor", () => {
    const diag = lineTo(SOURCE, SPAWN, true).slice(0, -1);
    const sim = makeWorld(bot.file, FAR_EXTS, diag);
    keepFed(sim);

    const pavedAdj = runUntil(sim, 250, () => {
      keepFed(sim);
      return objects(sim).some(
        o => o.type === "constructionSite" && o.structureType === "road" && o.x <= 24 && rangeTo(o, STORAGE) === 1
      );
    });

    const sites = objects(sim)
      .filter(o => o.type === "constructionSite")
      .map(s => `${s.structureType}@(${s.x},${s.y})`);
    assert.isTrue(pavedAdj, `never paved a tile adjacent to storage(25,23); sites=[${sites.join(",")}]`);
    assert.equal(sim.errors.length, 0);
  });

  it("keeps loaded 2C:1M roadHaul creeps on the paved diagonal when a movable creep crosses it", () => {
    const roads = lineTo(SOURCE, STORAGE, false).filter(t => t.x !== STORAGE.x || t.y !== STORAGE.y);
    const sim = makeWorld(bot.file, FAR_EXTS, roads, [
      { type: "creep", name: "w1", x: 13, y: 13, body: ["carry", "move"], memory: { job: "idle", opRoom: ROOM } }
    ]);
    keepFed(sim);

    let seenLoaded = 0;
    const offRoad: string[] = [];
    const fatStalls: string[] = [];
    const prevPos = new Map<string, string>();
    const paved = roadSet(sim);

    for (let t = 0; t < 160; t++) {
      keepFed(sim);
      const rh = objects(sim).find(o => isRoadHauler(sim, o));
      const w1 = objects(sim).find(o => o.type === "creep" && o.name === "w1");
      if (w1 && (!rh || (rangeTo(rh, { x: 13, y: 13 }) > 1 && rh.x < 13))) {
        w1.x = 13;
        w1.y = 13;
      }
      const minerOnRoad = objects(sim).some(
        o =>
          o.type === "creep" &&
          (sim.memoryData.creeps?.[o.name]?.job ?? "").startsWith("mine:") &&
          paved.has(`${o.x},${o.y}`)
      );
      sim.tick();
      for (const o of objects(sim)) {
        if (!isRoadHauler(sim, o)) continue;
        const energy = o.store?.energy ?? 0;
        const key = `${o.x},${o.y}`;
        const prev = prevPos.get(o.name);
        prevPos.set(o.name, key);
        if (energy === 0) continue;
        seenLoaded++;
        const nearSource = rangeTo(o, SOURCE) <= 1;
        const nearStorage = rangeTo(o, STORAGE) <= 1;
        if (!minerOnRoad && prev && prev !== key && !nearSource && !nearStorage && !paved.has(key)) {
          offRoad.push(`t=${sim.gameTime}@(${o.x},${o.y})`);
        }
        if (!minerOnRoad && o.fatigue > 0 && !nearSource) {
          fatStalls.push(`t=${sim.gameTime}@(${o.x},${o.y})f=${o.fatigue}`);
        }
      }
    }

    assert.isAbove(seenLoaded, 10, "never observed a loaded 2C:1M roadHaul moving past w1");
    assert.deepEqual(offRoad, [], `loaded roadHaul stepped off-road onto plain tiles: ${offRoad.join(" ")}`);
    assert.deepEqual(fatStalls, [], `loaded roadHaul generated fatigue stalls on paved route: ${fatStalls.join(" ")}`);
    assert.equal(sim.errors.length, 0);
  });

  it("promotes a detoured storage corridor around blocked (21,21) to roadHaul when straight Chebyshev coverage is <80%", () => {
    const detour = [
      ...lineTo(SOURCE, { x: 21, y: 21 }, false),
      { x: 21, y: 20 },
      { x: 22, y: 20 },
      { x: 23, y: 21 },
      { x: 24, y: 22 }
    ];
    const sim = makeWorld(bot.file, W1N1_EXTS, detour);
    keepFed(sim);

    const promoted = runUntil(sim, 30, () => {
      keepFed(sim);
      const ops = sim.memoryData.opsPlans?.[ROOM]?.ops ?? [];
      return ops.some((op: any) => op.kind === "roadHaul" && /^roadHaul:src:.*->spawn:/.test(op.id));
    });

    const haulOps = (sim.memoryData.opsPlans?.[ROOM]?.ops ?? [])
      .filter((op: any) => op.kind === "haul" || op.kind === "roadHaul")
      .map((op: any) => op.id);
    assert.isTrue(promoted, `expected roadHaul promotion along detoured storage corridor; got [${haulOps.join(", ")}]`);
    assert.equal(sim.errors.length, 0);
  });
});
