/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { loadRoom, rank } = require("../../scripts/spawn-spots");

const body = (spec: string): string[] => {
  const out: string[] = [];
  const map: Record<string, string> = { W: "work", C: "carry", M: "move" };
  for (const [, n, t] of Array.from(spec.matchAll(/(\d+)([WCM])/g))) {
    for (let i = 0; i < Number(n); i++) out.push(map[t]);
  }
  return out;
};

function setupRoom(botFile: string, name: string, extra: any[]): { sim: any; spawn: { x: number; y: number } } {
  const { terrain, points } = loadRoom(name);
  const spawn = rank(terrain, points).best;
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(name, terrain, [
    ...points.map((p: any) => (p.type === "controller" ? { ...p, owned: true, level: 2, progress: 1000 } : { ...p })),
    { type: "spawn", name: "Spawn1", x: spawn.x, y: spawn.y, energy: 300 },
    ...extra
  ]);
  return { sim, spawn };
}

function energyAvailable(sim: any): number {
  return objects(sim)
    .filter(o => o.type === "spawn" || o.type === "extension")
    .reduce((sum, o) => sum + (o.store?.energy ?? o.energy ?? 0), 0);
}

describe("OPEN-4: hand-feeding post vs filler/bank/sac interactions", function () {
  this.timeout(60000);
  const bot = opsBot("ops-open4-handfeed");

  it("Defect A (pile): filler draws a full pile on post (30,21) when bank (29,20) is empty (W43N24)", () => {
    // Mirrors W43N24 nocap t=7555: empty bank container (29,20), 5 empty extensions,
    // 2000e pile dropped by a 0-MOVE post miner at (30,21) (1 tile from Spawn1 & bank).
    const { sim } = setupRoom(bot.file, "W43N24", [
      { type: "extension", x: 25, y: 20, energy: 0 },
      { type: "extension", x: 26, y: 19, energy: 0 },
      { type: "extension", x: 26, y: 21, energy: 0 },
      { type: "extension", x: 27, y: 19, energy: 0 },
      { type: "extension", x: 28, y: 19, energy: 0 },
      { type: "container", x: 29, y: 20, energy: 0 },
      { type: "energy", x: 30, y: 21, energy: 2000 },
      {
        type: "creep",
        name: "fill_repro",
        x: 29,
        y: 21,
        body: body("5C5M"),
        energy: 0
      }
    ]);
    sim.memoryData.creeps = {
      fill_repro: { job: "fill:spawn:W43N24", opRoom: "W43N24", arrived: true, d: false }
    };
    const filled = runUntil(sim, 80, () => energyAvailable(sim) > 300);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const avail = energyAvailable(sim);
    const filler = objects(sim).find(o => o.type === "creep" && o.name === "fill_repro");
    assert.isTrue(
      filled,
      `extensions stayed empty (${avail}/550); filler stuck at (${filler?.x},${filler?.y}) e=${filler?.store?.energy ??
        0}`
    );
  });

  it("Defect A (store): filler draws a full post container (35,4) when bank (33,7) is empty (W12N42)", () => {
    // Mirrors W12N42 nocap t=6800..7300: empty bank container (33,7), 5 empty extensions,
    // 2000e sitting in src0's container on post (35,4).
    const { sim } = setupRoom(bot.file, "W12N42", [
      { type: "extension", x: 30, y: 6, energy: 0 },
      { type: "extension", x: 31, y: 6, energy: 0 },
      { type: "extension", x: 31, y: 8, energy: 0 },
      { type: "extension", x: 32, y: 6, energy: 0 },
      { type: "extension", x: 32, y: 8, energy: 0 },
      { type: "container", x: 33, y: 7, energy: 0 },
      { type: "container", x: 35, y: 4, energy: 2000 },
      {
        type: "creep",
        name: "fill_repro",
        x: 34,
        y: 7,
        body: body("5C5M"),
        energy: 0
      }
    ]);
    sim.memoryData.creeps = {
      fill_repro: { job: "fill:spawn:W12N42", opRoom: "W12N42", arrived: true, d: false }
    };
    const filled = runUntil(sim, 80, () => energyAvailable(sim) > 300);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const avail = energyAvailable(sim);
    const filler = objects(sim).find(o => o.type === "creep" && o.name === "fill_repro");
    assert.isTrue(
      filled,
      `extensions stayed empty (${avail}/550); filler stuck at (${filler?.x},${filler?.y}) e=${filler?.store?.energy ??
        0}`
    );
  });

  it("Defect B (sac path): filler on (30,22) routes around anchored 0-MOVE miner on post (30,21) (W43N24)", () => {
    // Mirrors W43N24 nocap-fp t=4618..6147: sacs[2].path starts at post (30,21),
    // so followPath bumps into the 0-MOVE miner forever while bank (29,20) holds 300e.
    const { sim } = setupRoom(bot.file, "W43N24", [
      { type: "extension", x: 25, y: 20, energy: 0 },
      { type: "extension", x: 26, y: 19, energy: 0 },
      { type: "extension", x: 26, y: 21, energy: 0 },
      { type: "extension", x: 27, y: 19, energy: 0 },
      { type: "extension", x: 28, y: 19, energy: 0 },
      { type: "container", x: 29, y: 20, energy: 1000 },
      {
        type: "creep",
        name: "mine_post",
        x: 30,
        y: 21,
        body: body("5W1C"),
        energy: 40
      },
      {
        type: "creep",
        name: "fill_repro",
        x: 30,
        y: 22,
        body: body("5C5M"),
        energy: 0
      }
    ]);
    const postSrc = objects(sim).find(
      o => o.type === "source" && Math.max(Math.abs(o.x - 30), Math.abs(o.y - 21)) <= 1
    );
    sim.memoryData.creeps = {
      mine_post: { job: `mine:src:${postSrc._id}`, opRoom: "W43N24", arrived: true },
      fill_repro: { job: "fill:spawn:W43N24", opRoom: "W43N24", arrived: true, d: false }
    };
    const filled = runUntil(sim, 30, () => energyAvailable(sim) > 300);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const avail = energyAvailable(sim);
    const filler = objects(sim).find(o => o.type === "creep" && o.name === "fill_repro");
    assert.isTrue(
      filled,
      `extensions stayed empty (${avail}/550); filler job=${sim.memoryData.creeps.fill_repro?.job} frozen at (${
        filler?.x
      },${filler?.y}) against 0-MOVE miner at (30,21)`
    );
  });

  it("Defect C (W43N24 ext>=5): alive 0-MOVE post miner with no filler spawns an affordable filler instead of deadlocking at 300/550", () => {
    const { sim } = setupRoom(bot.file, "W43N24", [
      { type: "extension", x: 25, y: 20, energy: 0 },
      { type: "extension", x: 26, y: 19, energy: 0 },
      { type: "extension", x: 26, y: 21, energy: 0 },
      { type: "extension", x: 27, y: 19, energy: 0 },
      { type: "extension", x: 28, y: 19, energy: 0 },
      { type: "container", x: 29, y: 20, energy: 0 },
      { type: "energy", x: 30, y: 21, energy: 2000 },
      {
        type: "creep",
        name: "mine_post",
        x: 30,
        y: 21,
        body: body("5W1C"),
        energy: 40
      }
    ]);
    const postSrc = objects(sim).find(
      o => o.type === "source" && Math.max(Math.abs(o.x - 30), Math.abs(o.y - 21)) <= 1
    );
    sim.memoryData.creeps = {
      mine_post: { job: `mine:src:${postSrc._id}`, opRoom: "W43N24", arrived: true }
    };
    const filled = runUntil(sim, 100, () => energyAvailable(sim) > 300);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const fillers = objects(sim).filter(
      o => o.type === "creep" && (sim.memoryData.creeps[o.name]?.job ?? "").startsWith("fill:")
    );
    assert.isNotEmpty(fillers, `never spawned a filler while stuck at ${energyAvailable(sim)}/550`);
    assert.isTrue(filled, `extensions stayed empty (${energyAvailable(sim)}/550) despite 2000e on post (30,21)`);
  });

  it("Defect C (W12N42 ext>=5): alive 0-MOVE post miner with full post container and no filler spawns an affordable filler", () => {
    const { sim } = setupRoom(bot.file, "W12N42", [
      { type: "extension", x: 30, y: 6, energy: 0 },
      { type: "extension", x: 31, y: 6, energy: 0 },
      { type: "extension", x: 31, y: 8, energy: 0 },
      { type: "extension", x: 32, y: 6, energy: 0 },
      { type: "extension", x: 32, y: 8, energy: 0 },
      { type: "container", x: 33, y: 7, energy: 0 },
      { type: "container", x: 35, y: 4, energy: 2000 },
      {
        type: "creep",
        name: "mine_post",
        x: 35,
        y: 4,
        body: body("5W1C"),
        energy: 40
      }
    ]);
    const postSrc = objects(sim).find(
      o => o.type === "source" && Math.max(Math.abs(o.x - 35), Math.abs(o.y - 4)) <= 1
    );
    sim.memoryData.creeps = {
      mine_post: { job: `mine:src:${postSrc._id}`, opRoom: "W12N42", arrived: true }
    };
    const filled = runUntil(sim, 100, () => energyAvailable(sim) > 300);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const fillers = objects(sim).filter(
      o => o.type === "creep" && (sim.memoryData.creeps[o.name]?.job ?? "").startsWith("fill:")
    );
    assert.isNotEmpty(fillers, `never spawned a filler while stuck at ${energyAvailable(sim)}/550`);
    assert.isTrue(filled, `extensions stayed empty (${energyAvailable(sim)}/550) despite 2000e in post container (35,4)`);
  });

  it("no-HAND_FEED_BELOW (W43N24 & W12N42 ext>=5): keeps 5W1C0M hand-feeding on the post without spawning a post hauler", () => {
    const cases = [
      {
        room: "W43N24",
        exts: [
          { type: "extension", x: 25, y: 20, energy: 50 },
          { type: "extension", x: 26, y: 19, energy: 50 },
          { type: "extension", x: 26, y: 21, energy: 50 },
          { type: "extension", x: 27, y: 19, energy: 50 },
          { type: "extension", x: 28, y: 19, energy: 50 }
        ],
        bank: { type: "container", x: 29, y: 20, energy: 1000 },
        post: { x: 30, y: 21 }
      },
      {
        room: "W12N42",
        exts: [
          { type: "extension", x: 30, y: 6, energy: 50 },
          { type: "extension", x: 31, y: 6, energy: 50 },
          { type: "extension", x: 31, y: 8, energy: 50 },
          { type: "extension", x: 32, y: 6, energy: 50 },
          { type: "extension", x: 32, y: 8, energy: 50 }
        ],
        bank: { type: "container", x: 33, y: 7, energy: 1000 },
        post: { x: 35, y: 4 }
      }
    ];
    for (const { room, exts, bank, post } of cases) {
      const { sim } = setupRoom(bot.file, room, [
        ...exts,
        bank,
        {
          type: "creep",
          name: "fill_live",
          x: bank.x,
          y: bank.y,
          body: body("5C5M"),
          energy: 0
        }
      ]);
      sim.memoryData.creeps = {
        fill_live: { job: `fill:spawn:${room}`, opRoom: room, arrived: true, d: false }
      };
      runFor(sim, 60);
      assert.equal(sim.errors.length, 0, sim.errors[0]);
      const postMiner = objects(sim).find(
        o =>
          o.type === "creep" &&
          (sim.memoryData.creeps[o.name]?.job ?? "").startsWith("mine:") &&
          o.body.filter((p: any) => p.type === "work").length === 5 &&
          o.body.filter((p: any) => p.type === "carry").length === 1 &&
          o.body.every((p: any) => p.type !== "move")
      );
      assert.isDefined(postMiner, `${room}: expected a 5W1C0M post miner at ext>=5`);
      const nearSrcJob = sim.memoryData.creeps[postMiner.name].job as string;
      const srcId = nearSrcJob.slice("mine:".length);
      const ops = plan(sim, room)?.ops ?? [];
      assert.isTrue(
        ops.some((o: any) => o.kind === "mine" && o.inputs?.sourceNodeId === srcId && o.inputs?.handTo),
        `${room}: expected mine op for ${srcId} to keep handTo at ext>=5`
      );
      assert.isFalse(
        ops.some((o: any) => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs?.supply?.at === srcId),
        `${room}: should not plan a hauler for hand-fed source ${srcId} at post (${post.x},${post.y})`
      );
    }
  });

  it("single-post renewal (W1N4 ext>=5): renews as 5W1C0M on the lone post instead of downgrading to 4W1C1M or stalling Spawn1", () => {
    const { sim } = setupRoom(bot.file, "W1N4", [
      { type: "extension", x: 18, y: 22, energy: 50 },
      { type: "extension", x: 18, y: 24, energy: 50 },
      { type: "extension", x: 19, y: 22, energy: 50 },
      { type: "extension", x: 19, y: 24, energy: 50 },
      { type: "extension", x: 19, y: 21, energy: 50 },
      { type: "container", x: 18, y: 23, energy: 1000 },
      { type: "creep", name: "old_post", x: 21, y: 24, body: body("5W1C"), energy: 20, ttl: 55 },
      { type: "creep", name: "fill_live", x: 18, y: 23, body: body("5C5M"), energy: 0 }
    ]);
    const postSrc = objects(sim).find(
      o => o.type === "source" && Math.max(Math.abs(o.x - 21), Math.abs(o.y - 24)) <= 1
    );
    const mineJob = `mine:src:${postSrc._id}`;
    sim.memoryData.creeps = {
      old_post: { job: mineJob, opRoom: "W1N4", arrived: true },
      fill_live: { job: "fill:spawn:W1N4", opRoom: "W1N4", arrived: true, d: false }
    };
    runFor(sim, 75);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const successor = objects(sim).find(
      o => o.type === "creep" && o.name !== "old_post" && sim.memoryData.creeps[o.name]?.job === mineJob
    );
    assert.isDefined(successor, "expected a successor miner to spawn for the single-post source");
    assert.equal(successor.body.filter((p: any) => p.type === "work").length, 5, "should renew as 5W, not 4W1C1M");
    assert.equal(successor.body.filter((p: any) => p.type === "move").length, 0, "should renew as 0-MOVE post miner");
  });

  it("storage handoff (W43N24 RCL4): switches post source off hand-feeding once storage stands", () => {
    const { terrain, points } = loadRoom("W43N24");
    const spawn = rank(terrain, points).best;
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom("W43N24", terrain, [
      ...points.map((p: any) => (p.type === "controller" ? { ...p, owned: true, level: 4, progress: 1000 } : { ...p })),
      { type: "spawn", name: "Spawn1", x: spawn.x, y: spawn.y, energy: 300 },
      { type: "extension", x: 25, y: 20, energy: 50 },
      { type: "extension", x: 26, y: 19, energy: 50 },
      { type: "extension", x: 26, y: 21, energy: 50 },
      { type: "extension", x: 27, y: 19, energy: 50 },
      { type: "extension", x: 28, y: 19, energy: 50 },
      { type: "storage", x: 29, y: 20, store: { energy: 5000 } },
      { type: "creep", name: "fill_live", x: 29, y: 21, body: body("5C5M"), energy: 0 }
    ]);
    sim.memoryData.creeps = {
      fill_live: { job: "fill:spawn:W43N24", opRoom: "W43N24", arrived: true, d: false }
    };
    runFor(sim, 10);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const postSrc = objects(sim).find(
      o => o.type === "source" && Math.max(Math.abs(o.x - 30), Math.abs(o.y - 21)) <= 1
    );
    const ops = plan(sim, "W43N24")?.ops ?? [];
    const mineOp = ops.find((o: any) => o.kind === "mine" && o.inputs?.sourceNodeId === `src:${postSrc._id}`);
    assert.isDefined(mineOp, "expected a mine op for the post source");
    assert.isUndefined(mineOp.inputs.handTo, "should stop hand-feeding once storage stands");
    assert.isTrue(
      ops.some((o: any) => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs?.supply?.at === `src:${postSrc._id}`),
      "should plan a hauler into storage once storage stands"
    );
  });
});
