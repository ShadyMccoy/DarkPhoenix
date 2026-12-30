import { assert } from "chai";
import { walkPath } from "../../src/ops/paths";
import { objects, opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

const terrainOf = (sim: any) => (room: string) => (x: number, y: number): number =>
  sim.staticTerrainData[room]?.[y * 50 + x] ?? 1;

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
    const dropSpots: { x: number; y: number }[] = [];
    const origAction = sim.onCreepAction;
    sim.onCreepAction = (cr: any, action: string, delta: number) => {
      if (origAction) origAction(cr, action, delta);
      if (cr.name === haulerName && action === "drop" && cr.room === HOME) {
        dropTicks.push(sim.gameTime);
        dropSpots.push({ x: cr.x, y: cr.y });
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

    const dropPos = dropSpots[0];
    if (dropPos) {
      assert.isAtMost(
        Math.max(Math.abs(dropPos.x - CTRL.x), Math.abs(dropPos.y - CTRL.y)),
        2,
        `${c.label}: drop tile (${dropPos.x},${dropPos.y}) is too far from controller`
      );
    }
    const target = dropPos ?? CTRL;
    const range = dropPos ? 0 : 1;
    const optOneWay = walkPath(
      terrainOf(sim),
      { room: c.srcRoom, x: c.srcPos.x + 1, y: c.srcPos.y },
      { room: HOME, x: target.x, y: target.y },
      range
    )!.dist;
    const optRt = 2 * optOneWay;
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

describe("ops diagonal cross-room exit routing (MOVE-EXIT-ROUTE)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-cross-room-exit");

  function borderTerrain(exits: { top?: [number, number]; right?: [number, number]; bottom?: [number, number]; left?: [number, number] }): string[] {
    return Array.from({ length: 50 }, (_, y) =>
      Array.from({ length: 50 }, (_, x) => {
        if (y === 0) return exits.top && x >= exits.top[0] && x <= exits.top[1] ? "." : "#";
        if (y === 49) return exits.bottom && x >= exits.bottom[0] && x <= exits.bottom[1] ? "." : "#";
        if (x === 0) return exits.left && y >= exits.left[0] && y <= exits.left[1] ? "." : "#";
        if (x === 49) return exits.right && y >= exits.right[0] && y <= exits.right[1] ? "." : "#";
        return ".";
      }).join("")
    );
  }

  function runDiagonalRelay(opts: {
    srcRoom: string;
    srcPos: { x: number; y: number };
    relayPos: { x: number; y: number };
    rooms: Record<string, string[]>;
    closedRoom?: string;
    maxTicks?: number;
  }): { visited: Set<string>; deliveredTick: number } {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const srcId = "diag_src";
    const relayId = "diag_relay";
    const haulerName = "diag_hauler";
    const job = `haul:src:${srcId}->relay:${relayId}`;

    for (const [roomName, terrain] of Object.entries(opts.rooms)) {
      const objs: any[] = [];
      if (roomName === HOME) {
        objs.push(
          { type: "controller", x: 24, y: 12, owned: true, level: 7, progress: 0 },
          { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
          { type: "storage", x: 25, y: 23, energy: 50000 },
          { _id: relayId, type: "link", x: opts.relayPos.x, y: opts.relayPos.y, energy: 0 },
          { _id: "ctrl_link", type: "link", x: 23, y: 14, energy: 0 }
        );
      } else {
        objs.push({ type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 });
      }
      if (roomName === opts.srcRoom) {
        objs.push(
          { _id: srcId, type: "source", x: opts.srcPos.x, y: opts.srcPos.y },
          { _id: "diag_box", type: "container", x: opts.srcPos.x + 1, y: opts.srcPos.y, energy: 2000, freezeDecay: true },
          {
            type: "creep",
            name: haulerName,
            body: parts(0, 10, 10),
            x: opts.srcPos.x + 1,
            y: opts.srcPos.y,
            store: { energy: 500 }
          }
        );
      }
      if (opts.closedRoom === roomName) {
        objs.push({ type: "keeperLair", x: 25, y: 25 });
      }
      sim.addRoom(roomName, terrain, objs);
    }

    sim.memoryData.creeps = {
      [haulerName]: { job, opRoom: HOME, arrived: true, d: true }
    };

    const visited = new Set<string>();
    let deliveredTick = -1;
    const maxTicks = opts.maxTicks ?? 180;
    for (let t = 1; t <= maxTicks; t++) {
      sim.memoryData.creeps[haulerName] = {
        ...(sim.memoryData.creeps[haulerName] || {}),
        job,
        opRoom: HOME,
        arrived: true
      };
      sim.tick();
      const h = objects(sim).find(o => o.type === "creep" && o.name === haulerName);
      if (!h) break;
      visited.add(h.room);
      if (h.room === HOME && (h.store?.energy ?? 0) === 0) {
        deliveredTick = t;
        break;
      }
    }
    assert.deepEqual(sim.errors, []);
    return { visited, deliveredTick };
  }

  it("routes W0N2 (32,18) -> W1N1 east relay (47,12) through W0N1 instead of detouring through W1N2", () => {
    const res = runDiagonalRelay({
      srcRoom: "W0N2",
      srcPos: { x: 32, y: 18 },
      relayPos: { x: 47, y: 12 },
      rooms: {
        W1N1: borderTerrain({ top: [14, 38], right: [10, 40] }),
        W1N2: borderTerrain({ right: [18, 30], bottom: [14, 38] }),
        W0N1: borderTerrain({ top: [18, 30], left: [10, 40] }),
        W0N2: borderTerrain({ bottom: [18, 30], left: [18, 30] })
      }
    });
    assert.isAbove(res.deliveredTick, 0, "hauler never delivered to W1N1 east relay");
    assert.include([...res.visited], "W0N1", `expected route via W0N1, visited=[${[...res.visited].join(",")}]`);
    assert.notInclude([...res.visited], "W1N2", `detoured through W1N2, visited=[${[...res.visited].join(",")}]`);
  });

  it("routes W2N0 (22,22) -> W1N1 west relay (2,21) through W2N1 instead of detouring through W1N0", () => {
    const res = runDiagonalRelay({
      srcRoom: "W2N0",
      srcPos: { x: 22, y: 22 },
      relayPos: { x: 2, y: 21 },
      rooms: {
        W1N1: borderTerrain({ left: [21, 29], bottom: [14, 38] }),
        W2N1: borderTerrain({ right: [21, 29], bottom: [20, 30] }),
        W1N0: borderTerrain({ top: [14, 38], left: [18, 30] }),
        W2N0: borderTerrain({ top: [20, 30], right: [18, 30] })
      }
    });
    assert.isAbove(res.deliveredTick, 0, "hauler never delivered to W1N1 west relay");
    assert.include([...res.visited], "W2N1", `expected route via W2N1, visited=[${[...res.visited].join(",")}]`);
    assert.notInclude([...res.visited], "W1N0", `detoured through W1N0, visited=[${[...res.visited].join(",")}]`);
  });

  it("respects closed rooms on diagonal routes (W0N1 closed forces W0N2 -> W1N2 -> W1N1)", () => {
    const res = runDiagonalRelay({
      srcRoom: "W0N2",
      srcPos: { x: 32, y: 18 },
      relayPos: { x: 47, y: 12 },
      closedRoom: "W0N1",
      rooms: {
        W1N1: borderTerrain({ top: [14, 38], right: [10, 40] }),
        W1N2: borderTerrain({ right: [18, 30], bottom: [14, 38] }),
        W0N1: borderTerrain({ top: [18, 30], left: [10, 40] }),
        W0N2: borderTerrain({ bottom: [18, 30], left: [18, 30] })
      }
    });
    assert.isAbove(res.deliveredTick, 0, "hauler never delivered around closed W0N1");
    assert.include([...res.visited], "W1N2", `expected fallback via W1N2, visited=[${[...res.visited].join(",")}]`);
    assert.notInclude([...res.visited], "W0N1", `entered closed room W0N1, visited=[${[...res.visited].join(",")}]`);
  });

  it("falls back cleanly when the shorter corner room lacks an exit to the destination", () => {
    const res = runDiagonalRelay({
      srcRoom: "W0N2",
      srcPos: { x: 32, y: 18 },
      relayPos: { x: 47, y: 12 },
      rooms: {
        W1N1: borderTerrain({ top: [14, 38] }),
        W1N2: borderTerrain({ right: [18, 30], bottom: [14, 38] }),
        W0N1: borderTerrain({ top: [18, 30] }),
        W0N2: borderTerrain({ bottom: [18, 30], left: [18, 30] })
      }
    });
    assert.isAbove(res.deliveredTick, 0, "hauler never delivered when W0N1->W1N1 was blocked");
    assert.include([...res.visited], "W1N2", `expected route via W1N2, visited=[${[...res.visited].join(",")}]`);
    assert.notInclude([...res.visited], "W0N1", `entered dead-end room W0N1, visited=[${[...res.visited].join(",")}]`);
  });
});

