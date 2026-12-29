/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as path from "path";
import { extensions, objects, opsBot, plan, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W0N0";
const REMOTE = "W1N0";
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const FILLER = [...Array(8).fill("carry"), ...Array(8).fill("move")];

function walledRemoteTerrain(extraWalls: Array<{ x: number; y: number }>, swamps: Array<{ x: number; y: number }>): string[] {
  const rows = Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
  );
  const set = (x: number, y: number, ch: string) => {
    rows[y] = rows[y].slice(0, x) + ch + rows[y].slice(x + 1);
  };
  for (const w of extraWalls) set(w.x, w.y, "#");
  for (const s of swamps) set(s.x, s.y, "~");
  return rows;
}

function walledRemoteWorld(botFile: string, walls: Array<{ x: number; y: number }>, swamps: Array<{ x: number; y: number }>) {
  const sim = new FastSim({ botFile, logConsole: false });
  const homeTerrain = walledRemoteTerrain([], []);
  sim.addRoom(HOME, homeTerrain, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "s1", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(20, { level: 4, energy: 50 }),
    { type: "storage", x: 25, y: 27, energy: 20000 },
    { type: "container", x: 39, y: 25, energy: 500 },
    { type: "container", x: 25, y: 12, energy: 500 },
    { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
    { type: "creep", name: "h1", body: HAULER, x: 32, y: 25 },
    { type: "creep", name: "f1", body: FILLER, x: 26, y: 26 }
  ]);
  sim.addRoom(REMOTE, walledRemoteTerrain(walls, swamps), [
    { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
    { type: "source", _id: "rs1", x: 15, y: 25 },
    { type: "creep", name: "rm1", body: MINER, x: 16, y: 25 },
    { type: "creep", name: "rh1", body: HAULER, x: 20, y: 25 }
  ]);
  sim.memoryData.creeps = {
    m1: { job: "mine:src:s1", opRoom: HOME, arrived: true },
    h1: { job: "haul:src:s1->spawn:W0N0", opRoom: HOME, arrived: true },
    f1: { job: "fill:spawn:W0N0", opRoom: HOME, arrived: true },
    rm1: { job: "mine:src:rs1", opRoom: HOME, arrived: true },
    rh1: { job: "haul:src:rs1->spawn:W0N0", opRoom: HOME, arrived: true }
  };
  return sim;
}

describe("ops remoteRoads walked corridor (V2-R6-REMOTE-ROADS)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-r6-remote-roads");

  it("does not emit phantom wall-crossing swamp road sites in W0N1 on 3x3v2-rcl6-ss", () => {
    const snap = path.join(__dirname, "../fixtures/remodel/3x3v2-rcl6-ss-jam-516f6d0.json");
    const sim = FastSim.loadSnapshot(snap, { botFile: bot.file, logConsole: false });
    const badBuilds: string[] = [];
    const badSites: string[] = [];
    runFor(sim, 80, () => {
      const ops = plan(sim, "W1N1")?.ops ?? [];
      for (const o of ops) {
        if (o.kind !== "build") continue;
        const s = o.inputs?.site;
        if (s?.room === "W0N1" && s?.structureType === "road") {
          badBuilds.push(`t=${sim.gameTime}:${o.id}(cost=${s.cost},tiles=${s.tiles?.length ?? 0})`);
        }
      }
      for (const o of objects(sim)) {
        if (o.type === "constructionSite" && o.room === "W0N1" && o.structureType === "road") {
          badSites.push(`t=${sim.gameTime}@(${o.x},${o.y})`);
        }
      }
    });
    assert.deepEqual(badBuilds, [], `phantom W0N1 remote road build op emitted: ${badBuilds.join(", ")}`);
    assert.deepEqual(badSites, [], `phantom W0N1 remote road site placed: ${badSites.join(", ")}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("ignores swamps behind a wall when the walked detour in a remote room stays on plain ground", () => {
    const walls = [
      { x: 25, y: 24 },
      { x: 25, y: 25 },
      { x: 25, y: 26 }
    ];
    const phantomSwamps = Array.from({ length: 10 }, (_, i) => ({ x: 26 + i, y: 25 }));
    const sim = walledRemoteWorld(bot.file, walls, phantomSwamps);
    const badBuilds: string[] = [];
    const badSites: string[] = [];
    runFor(sim, 60, () => {
      for (const o of plan(sim, HOME)?.ops ?? []) {
        if (o.kind === "build" && o.inputs?.site?.room === REMOTE && o.inputs?.site?.structureType === "road") {
          badBuilds.push(`t=${sim.gameTime}:${o.id}`);
        }
      }
      for (const o of objects(sim)) {
        if (o.type === "constructionSite" && o.room === REMOTE && o.structureType === "road") {
          badSites.push(`t=${sim.gameTime}@(${o.x},${o.y})`);
        }
      }
    });
    assert.deepEqual(badBuilds, [], `emitted remote road build for unreachable straight-line swamps: ${badBuilds.join(", ")}`);
    assert.deepEqual(badSites, [], `placed remote road site on unreachable straight-line swamps: ${badSites.join(", ")}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("only offers swamp tiles on the walked detour when straight-line swamps sit behind a wall", () => {
    const walls = Array.from({ length: 20 }, (_, i) => ({ x: 25, y: 15 + i }));
    walls.push(...Array.from({ length: 5 }, (_, i) => ({ x: 20 + i, y: 15 })));
    const phantomSwamps = Array.from({ length: 8 }, (_, i) => ({ x: 26 + i, y: 25 }));
    const detourSwamps = [
      { x: 25, y: 14 },
      { x: 25, y: 13 }
    ];
    // Force walked path through detourSwamps by walling above y=12 too
    const ceiling = Array.from({ length: 11 }, (_, i) => ({ x: 20 + i, y: 12 }));
    const sim = walledRemoteWorld(bot.file, [...walls, ...ceiling], [...phantomSwamps, ...detourSwamps]);
    const offeredTiles: string[] = [];
    runFor(sim, 60, () => {
      for (const o of plan(sim, HOME)?.ops ?? []) {
        if (o.kind === "build" && o.inputs?.site?.room === REMOTE && o.inputs?.site?.structureType === "road") {
          for (const t of o.inputs.site.tiles ?? []) {
            const key = `${t.x},${t.y}`;
            if (!offeredTiles.includes(key)) offeredTiles.push(key);
          }
        }
      }
    });
    const phantomHit = offeredTiles.filter(k => phantomSwamps.some(s => `${s.x},${s.y}` === k));
    assert.deepEqual(phantomHit, [], `offered phantom straight-line swamps behind wall: ${phantomHit.join(", ")}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
