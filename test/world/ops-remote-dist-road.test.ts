/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W7S34";
const MID1 = "W8S34";
const MID2 = "W8S35";
const REMOTE = "W8S36";
const SPAWN = { x: 25, y: 25 };
const STORAGE = { x: 25, y: 26 };
const CTRL = { x: 40, y: 25 };
const LOCAL_SRC = { x: 25, y: 18 };

const openTerrain = (exits: { left?: boolean; right?: boolean; top?: boolean; bottom?: boolean }) =>
  Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (y === 0) return exits.top && x >= 20 && x <= 30 ? "." : "#";
      if (y === 49) return exits.bottom && x >= 20 && x <= 30 ? "." : "#";
      if (x === 0) return exits.left && y >= 20 && y <= 30 ? "." : "#";
      if (x === 49) return exits.right && y >= 20 && y <= 30 ? "." : "#";
      return ".";
    }).join("")
  );

function roadLine(x0: number, y0: number, x1: number, y1: number) {
  const out: { type: string; x: number; y: number }[] = [];
  let cx = x0;
  let cy = y0;
  const max = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let i = 1; i < max; i++) {
    cx += Math.sign(x1 - cx);
    cy += Math.sign(y1 - cy);
    if (Math.max(Math.abs(cx - x1), Math.abs(cy - y1)) <= 1) break;
    out.push({ type: "road", x: cx, y: cy });
  }
  return out;
}

function makeWorld(botFile: string, withExpiringHaulers: boolean) {
  const sim = new FastSim({ botFile, logConsole: false });
  const homeObjects: any[] = [
    { type: "controller", _id: "c0", ...CTRL, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "h0", ...LOCAL_SRC },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "storage", ...STORAGE, energy: 5000 },
    { type: "container", x: LOCAL_SRC.x, y: LOCAL_SRC.y + 1, energy: 1000 },
    { type: "container", x: CTRL.x - 1, y: CTRL.y, energy: 0 },
    ...extensions(20, { level: 4, energy: 50 }),
    { type: "tower", x: 27, y: 22, energy: 1000 },
    ...roadLine(LOCAL_SRC.x, LOCAL_SRC.y + 1, STORAGE.x, STORAGE.y),
    ...roadLine(STORAGE.x, STORAGE.y, CTRL.x - 1, CTRL.y),
    { type: "creep", name: "m0", body: ["work", "work", "work", "work", "work", "move"], x: LOCAL_SRC.x, y: LOCAL_SRC.y + 1, ttl: 1200 },
    { type: "creep", name: "h0", body: [...Array(4).fill("carry"), ...Array(2).fill("move")], x: STORAGE.x + 1, y: STORAGE.y, ttl: 1200 },
    { type: "creep", name: "f0", body: [...Array(8).fill("carry"), ...Array(8).fill("move")], x: SPAWN.x + 1, y: SPAWN.y + 1, ttl: 1200 },
    { type: "creep", name: "u0", body: [...Array(8).fill("work"), ...Array(2).fill("carry"), ...Array(5).fill("move")], x: CTRL.x - 1, y: CTRL.y + 1, ttl: 1200 }
  ];
  if (withExpiringHaulers) {
    for (let i = 0; i < 5; i++) {
      homeObjects.push({
        type: "creep",
        name: `rh${i}`,
        body: [...Array(11).fill("carry"), ...Array(11).fill("move")],
        x: SPAWN.x - 2 - i,
        y: SPAWN.y,
        ttl: i === 4 ? 120 : i === 3 ? 170 : 900 - i * 100
      });
    }
    homeObjects.push({
      type: "creep",
      name: "rm0",
      body: [...Array(5).fill("work"), ...Array(3).fill("move")],
      x: 25,
      y: 26,
      ttl: 1100
    });
  }
  const mid2Terrain = withExpiringHaulers
    ? openTerrain({ top: true, bottom: true })
    : openTerrain({ top: true, bottom: true }).map((row, y) => {
        if (y === 15) return row.split("").map((ch, x) => (x < 46 ? "#" : ".")).join("");
        if (y === 35) return row.split("").map((ch, x) => (x > 4 ? "#" : ".")).join("");
        return row;
      });
  sim.addRoom(HOME, openTerrain({ left: true }), homeObjects);
  sim.addRoom(MID1, openTerrain({ right: true, bottom: true }), [
    { type: "controller", x: 25, y: 25, owned: false, level: 0, progress: 0 }
  ]);
  sim.addRoom(MID2, mid2Terrain, [
    { type: "controller", x: 25, y: 25, owned: false, level: 0, progress: 0 }
  ]);
  sim.addRoom(REMOTE, openTerrain({ top: true }), [
    { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
    { type: "source", _id: "r0", x: 25, y: 40 }
  ]);
  sim.memoryData.creeps = {
    m0: { job: "mine:src:h0", opRoom: HOME, arrived: true },
    h0: { job: `roadHaul:src:h0->spawn:${HOME}`, opRoom: HOME, arrived: true },
    f0: { job: `fill:spawn:${HOME}`, opRoom: HOME, arrived: true },
    u0: { job: "upgrade:ctrl:c0", opRoom: HOME, arrived: true }
  };
  if (withExpiringHaulers) {
    sim.memoryData.creeps.rm0 = { job: "mine:src:r0", opRoom: HOME, arrived: true };
    for (let i = 0; i < 5; i++) {
      sim.memoryData.creeps[`rh${i}`] = { job: `haul:src:r0->spawn:${HOME}`, opRoom: HOME, arrived: true };
    }
  }
  return sim;
}

describe("ops remote distance and bridge starvation (REMOTE-DIST-ROAD)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-remote-dist-road");

  it("rejects an unroaded single-source reserved remote past d=150 (W7S34->W8S36)", () => {
    const sim = makeWorld(bot.file, false);
    runUntil(sim, 40, () => Boolean(plan(sim, HOME)?.ops?.length));
    const p = plan(sim, HOME);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isOk(p, `expected plan for home room (opsPlans=${Object.keys(sim.memoryData.opsPlans ?? {})}, opsWorld=${JSON.stringify(Object.keys(sim.memoryData.opsWorld ?? {}))})`);
    const remoteMines = (p.ops ?? []).filter((o: any) => o.kind === "mine" && o.inputs?.sourceNodeId === "src:r0");
    assert.equal(remoteMines.length, 0, `expected d>150 single-source reserved remote rejected, got ${p.chains?.join(" ; ")}`);
  });

  it("spawns roadHaul:spawn->ctrl instead of starving behind remote multi-hauler replacement churn", () => {
    const sim = makeWorld(bot.file, true);
    let spawnedFirst = "";
    const spawnedBridge = runUntil(sim, 55, () => {
      const creeps = objects(sim).filter(o => o.type === "creep");
      for (const c of creeps) {
        const job = sim.memoryData.creeps?.[c.name]?.job ?? "";
        if (!spawnedFirst && c.spawning) spawnedFirst = job;
        if (/^(haul|roadHaul):spawn:W7S34->ctrl:/.test(job)) return true;
      }
      return false;
    });
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const p = plan(sim, HOME);
    assert.isTrue(
      spawnedBridge,
      `expected spawn->ctrl bridge hauler to spawn ahead of remote hauler churn (first=${spawnedFirst}); chains=${p?.chains?.join(" ; ")}`
    );
  });
});
