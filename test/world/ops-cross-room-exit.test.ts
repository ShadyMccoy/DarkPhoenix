import { assert } from "chai";
import { walkPath } from "../../src/ops/paths";
import { objects, opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

const terrainOf = () => (x: number, y: number) => (TERRAIN[y][x] === "#" ? 1 : 0);

const parts = (w: number, c: number, m: number): { type: string; hits: number }[] => [
  ...Array(w).fill({ type: "work", hits: 100 }),
  ...Array(c).fill({ type: "carry", hits: 100 }),
  ...Array(m).fill({ type: "move", hits: 100 })
];

interface Case {
  label: string;
  srcRoom: string;
  srcPos: { x: number; y: number };
  carry: number;
  allowedRooms: string[];
}

const CASES: Case[] = [
  { label: "001e (W1N2 10,40 -> W1N1 ctrl)", srcRoom: "W1N2", srcPos: { x: 10, y: 40 }, carry: 7, allowedRooms: ["W1N1", "W1N2"] },
  { label: "001f (W1N2 40,40 -> W1N1 ctrl)", srcRoom: "W1N2", srcPos: { x: 40, y: 40 }, carry: 7, allowedRooms: ["W1N1", "W1N2"] },
  { label: "0009 (W0N1 10,40 -> W1N1 ctrl)", srcRoom: "W0N1", srcPos: { x: 10, y: 40 }, carry: 13, allowedRooms: ["W1N1", "W0N1"] },
  { label: "000e (W0N2 10,40 -> W1N1 ctrl, 2-room)", srcRoom: "W0N2", srcPos: { x: 10, y: 40 }, carry: 13, allowedRooms: ["W1N1", "W0N1", "W1N2", "W0N2"] }
];

const HOME = "W1N1";
const CTRL = { x: 25, y: 10 };

describe("ops cross-room exit routing guard", function () {
  this.timeout(120000);
  const bot = opsBot("ops-cross-room-exit");

  function measureRoundTrips(c: Case): { avgRt: number; optRt: number; visited: Set<string>; trips: number; diffs: number[] } {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const srcId = `src_${c.srcRoom}_${c.srcPos.x}_${c.srcPos.y}`;
    const ctrlId = "ctrl_home";
    const remoteRooms = new Set(["W1N2", "W0N1", "W0N2"]);
    const haulerName = "probe_hauler";
    const job = `haul:src:${srcId}->ctrl:${ctrlId}`;

    sim.addRoom(HOME, TERRAIN, [
      { _id: ctrlId, type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { _id: "src_home", type: "source", x: 10, y: 10 },
      { type: "creep", name: "home_miner", body: parts(5, 1, 1), x: 10, y: 11 }
    ]);
    for (const r of remoteRooms) {
      const objs: any[] = [{ type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 }];
      if (r === c.srcRoom) {
        objs.push({ _id: srcId, type: "source", x: c.srcPos.x, y: c.srcPos.y });
        objs.push({ _id: "src_box", type: "container", x: c.srcPos.x + 1, y: c.srcPos.y, energy: 2000, freezeDecay: true });
        objs.push({ type: "creep", name: "remote_miner", body: parts(5, 0, 1), x: c.srcPos.x + 1, y: c.srcPos.y });
        objs.push({
          type: "creep",
          name: haulerName,
          body: parts(0, c.carry, c.carry),
          x: c.srcPos.x + 2,
          y: c.srcPos.y,
          store: { energy: 0 }
        });
      }
      sim.addRoom(r, TERRAIN, objs);
    }

    sim.memoryData.creeps = {
      home_miner: { job: "mine:src:src_home", opRoom: HOME, arrived: true },
      remote_miner: { job: `mine:src:${srcId}`, opRoom: HOME, arrived: true },
      [haulerName]: { job, opRoom: HOME, arrived: true, d: false }
    };

    const visited = new Set<string>();
    const dropTicks: number[] = [];
    const origAction = sim.onCreepAction;
    sim.onCreepAction = (cr: any, action: string, delta: number) => {
      if (origAction) origAction(cr, action, delta);
      if (cr.name === haulerName && action === "drop" && cr.room === HOME) {
        dropTicks.push(sim.gameTime);
      }
    };

    const totalTicks = 450;
    for (let t = 0; t < totalTicks; t++) {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      // Keep source container full and pin probe_hauler to the target job
      const box = sim.roomObjects.src_box;
      if (box && box.store) box.store.energy = 2000;
      sim.memoryData.creeps[haulerName] = {
        ...(sim.memoryData.creeps[haulerName] || {}),
        job,
        opRoom: HOME,
        arrived: true
      };
      sim.tick();
      const live = objects(sim).find(o => o.type === "creep" && o.name === haulerName);
      if (live) visited.add(live.room);
    }

    const optOneWay = walkPath(terrainOf, { room: c.srcRoom, ...c.srcPos }, { room: HOME, ...CTRL }, 3)!.dist;
    const optRt = 2 * (optOneWay + 2);
    const diffs: number[] = [];
    for (let i = 1; i < dropTicks.length; i++) diffs.push(dropTicks[i] - dropTicks[i - 1]);
    const avgRt = diffs.length > 0 ? diffs.reduce((a, b) => a + b, 0) / diffs.length : Infinity;
    return { avgRt, optRt, visited, trips: diffs.length, diffs };
  }

  for (const c of CASES) {
    it(`${c.label} takes near-optimal round trips without bouncing into other rooms`, () => {
      const res = measureRoundTrips(c);
      console.log(`CROSS-ROOM|${c.label}|opt=${res.optRt}|avg=${res.avgRt.toFixed(1)}|diffs=${res.diffs.join(",")}|visited=${[...res.visited].join(",")}`);
      assert.isAtLeast(res.trips, 2, `${c.label}: expected >=2 completed round trips, got ${res.trips}`);
      const badRooms = [...res.visited].filter(r => !c.allowedRooms.includes(r));
      assert.deepEqual(badRooms, [], `${c.label}: entered unexpected room(s) ${badRooms.join(",")}`);
      assert.isAtMost(
        res.avgRt,
        res.optRt + 4,
        `${c.label}: avg RT ${res.avgRt.toFixed(1)}t exceeded optimal ${res.optRt}t + 4t`
      );
    });
  }
});
