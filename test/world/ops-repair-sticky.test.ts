import { assert } from "chai";
import { extensions, objects, opsBot, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W0N0";
const REMOTE = "W1N0";
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const FILLER = [...Array(8).fill("carry"), ...Array(8).fill("move")];

function openTerrain(swamps: Array<{ x: number; y: number }> = []): string[] {
  const rows = Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
  );
  for (const { x, y } of swamps) {
    rows[y] = rows[y].slice(0, x) + "~" + rows[y].slice(x + 1);
  }
  return rows;
}

const HOME_ROADS = [
  [39, 26], [38, 27], [37, 28], [36, 29], [35, 30], [34, 31], [33, 32],
  [32, 31], [31, 30], [30, 29], [29, 28], [28, 27], [27, 28], [26, 27],
  [25, 26], [24, 25], [23, 24], [22, 23], [21, 22], [20, 21], [19, 20], [18, 19],
  [11, 24], [12, 23], [13, 22], [14, 21], [15, 20], [16, 19],
  [17, 18], [18, 17], [19, 16], [20, 15], [21, 14], [22, 13], [23, 12],
  [24, 11], [25, 11], [25, 12]
];

describe("ops sticky scoped repair", function () {
  this.timeout(120000);
  const bot = opsBot("ops-repair-sticky");

  it("finishes each home container and remote swamp road without cross-room target ping-pong", () => {
    const remoteSwamps = [
      { x: 45, y: 25 },
      { x: 44, y: 25 },
      { x: 43, y: 25 }
    ];
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(HOME, openTerrain(), [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "s1", x: 40, y: 25 },
      { type: "source", _id: "s2", x: 10, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(20, { level: 4, energy: 50 }),
      { type: "storage", x: 25, y: 27, store: { energy: 5000 } },
      { _id: "c_s1", type: "container", x: 39, y: 25, store: { energy: 500 } },
      { _id: "c_s2", type: "container", x: 11, y: 25, store: { energy: 500 }, freezeDecay: true },
      { _id: "c_ctrl", type: "container", x: 25, y: 12, store: { energy: 500 }, freezeDecay: true },
      ...HOME_ROADS.map(([x, y], idx) => ({ _id: `h_road_${idx}`, type: "road", x, y })),
      { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
      { type: "creep", name: "m2", body: MINER, x: 11, y: 25 },
      { type: "creep", name: "h1", body: HAULER, x: 35, y: 30 },
      { type: "creep", name: "h2", body: HAULER, x: 15, y: 20 },
      { type: "creep", name: "f1", body: FILLER, x: 26, y: 26 }
    ]);
    sim.addRoom(REMOTE, openTerrain(remoteSwamps), [
      { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
      { type: "source", _id: "rs1", x: 40, y: 25 },
      ...remoteSwamps.map((t, idx) => ({ _id: `rs_road_${idx}`, type: "road", ...t })),
      { type: "creep", name: "rm1", body: MINER, x: 41, y: 25 },
      { type: "creep", name: "rh1", body: HAULER, x: 46, y: 25 }
    ]);
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s1", opRoom: HOME, arrived: true },
      m2: { job: "mine:src:s2", opRoom: HOME, arrived: true },
      h1: { job: "haul:src:s1->spawn:W0N0", opRoom: HOME, arrived: true },
      h2: { job: "haul:src:s2->spawn:W0N0", opRoom: HOME, arrived: true },
      f1: { job: "fill:spawn:W0N0", opRoom: HOME, arrived: true },
      rm1: { job: "mine:src:rs1", opRoom: HOME, arrived: true },
      rh1: { job: "haul:src:rs1->spawn:W0N0", opRoom: HOME, arrived: true }
    };

    for (const o of objects(sim)) {
      if (o._id === "c_s1") o.hits = Math.round(o.hitsMax * 0.48);
      if (o.type === "road" && o.room === REMOTE) o.hits = Math.round(o.hitsMax * 0.45);
      if (o._id === "h_road_0") o.hits = Math.round(o.hitsMax * 0.42);
    }

    let switches = 0;
    let roomSwitches = 0;
    let repairIntents = 0;
    let lastId: string | null = null;
    let lastRoom: string | null = null;
    const origProcess = sim._processRooms.bind(sim);
    sim._processRooms = function (intentList: any) {
      for (const id in sim.roomObjects) {
        const o = sim.roomObjects[id];
        if (!o || o.type !== "creep" || o.spawning) continue;
        if (!(sim.memoryData.creeps?.[o.name]?.job || "").startsWith("repair:")) continue;
        const m = intentList[id];
        if (m && m.repair) {
          repairIntents++;
          const tid = m.repair.id;
          if (lastId && lastId !== tid) switches++;
          lastId = tid;
          const tgt = sim.roomObjects[tid];
          if (tgt) {
            if (lastRoom && lastRoom !== tgt.room) roomSwitches++;
            lastRoom = tgt.room;
          }
        }
      }
      origProcess(intentList);
    };

    const allDone = runUntil(sim, 4500, () => {
      const targets = objects(sim).filter(
        o => o._id === "c_s1" || o._id === "c_ctrl" || o._id === "h_road_0" || (o.type === "road" && o.room === REMOTE)
      );
      return targets.every(t => t.hits >= t.hitsMax * 0.9);
    });

    const summary = () =>
      objects(sim)
        .filter(
          o => o._id === "c_s1" || o._id === "c_ctrl" || o._id === "h_road_0" || (o.type === "road" && o.room === REMOTE)
        )
        .map(t => `${t._id || t.type}@${t.room}:${((t.hits / t.hitsMax) * 100).toFixed(1)}%`)
        .join(", ");
    const sites = objects(sim).filter(o => o.type === "constructionSite").length;
    const reps = objects(sim)
      .filter(o => o.type === "creep" && (sim.memoryData.creeps?.[o.name]?.job || "").startsWith("repair:"))
      .map(c => `${c.name}@${c.room}(${c.x},${c.y},e=${c.store?.energy ?? c.energy ?? 0})`);
    assert.isTrue(
      allDone,
      `repairer did not lift all targets >= 90%: ${summary()} | switches=${switches} roomSwitches=${roomSwitches} intents=${repairIntents} sites=${sites} reps=${reps.join(";")}`
    );
    assert.isAbove(repairIntents, 100, "expected active repair intents");
    assert.isAtMost(switches, 16, `expected <= 16 target switches, got ${switches}`);
    assert.isAtMost(
      switches / repairIntents,
      0.03,
      `expected <= 0.03 switches/intent, got ${switches}/${repairIntents}`
    );
    assert.isAtMost(roomSwitches, 8, `expected <= 8 room switches, got ${roomSwitches}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
