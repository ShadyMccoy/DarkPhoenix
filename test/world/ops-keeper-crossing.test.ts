/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { POCKET, addPocket } from "../sim/keeperWorld";
import { BORDERED_TERRAIN, extensions, findAll, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { setGcl } = require("../sim/gridWorld");
const { lair, keeperSource } = require("../sim/keeperGym");

const jobOf = (sim: any, name: string): string => String(sim.memoryData.creeps?.[name]?.job ?? "");
const mine = (sim: any): any[] => objects(sim).filter(o => o.type === "creep" && o.user === sim.user._id);
const LOOP_ERRORS = (sim: any): string[] => sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));

/** Keeps the home stocked: the claim is about the walk, not about the income that pays for it. */
const stock = (sim: any, home: string): void => {
  for (const o of objects(sim)) {
    if (o.room !== home) continue;
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
};

/** Every creep of ours that was hit, or gone before its time. A keeper can kill a small creep in one tick. */
function losses(sim: any): () => string[] {
  const lost = new Set<string>();
  let living = new Map<string, { dies: number; tale: string }>();
  return () => {
    const now = new Map<string, { dies: number; tale: string }>();
    for (const c of mine(sim)) {
      const tale = `${jobOf(sim, c.name)} in ${c.room} at ${c.x},${c.y}`;
      now.set(c.name, { dies: c.ageTime ?? Infinity, tale });
      if (c.hits < c.hitsMax) lost.add(tale);
    }
    for (const [name, { dies, tale }] of living) {
      if (!now.has(name) && dies > sim.gameTime + 1 && !tale.startsWith("claim:") && !jobOf(sim, name).startsWith("recycle:")) lost.add(`died: ${tale}`);
    }
    living = now;
    return [...lost];
  };
}

describe("ops crossing keeper rooms", function () {
  this.timeout(240000);
  const bot = opsBot("ops-keeper-crossing");

  it("the live pocket: W4S27 claims W3S27 through the keeper room and raises its spawn, and no keeper touches a creep", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    addPocket(sim);
    setGcl(sim, 2);
    const lost = losses(sim);
    const at = { seen: 0, claimed: 0, spawn: 0 };
    const settled = (): boolean => {
      stock(sim, POCKET.home);
      lost();
      if (!at.seen && sim.memoryData.opsRooms?.[POCKET.free]?.seen) at.seen = sim.gameTime;
      const beyond = objects(sim).filter(o => o.room === POCKET.free);
      if (!at.claimed && beyond.some(o => o.type === "controller" && o.user)) at.claimed = sim.gameTime;
      if (beyond.some(o => o.type === "spawn")) at.spawn = sim.gameTime;
      return at.spawn > 0;
    };
    const done = runUntil(sim, 5000, settled);
    const told = JSON.stringify({ ...at, lost: lost(), rooms: sim.memoryData.opsRooms });
    if (process.env.SHOW) console.log(told);
    assert.isAbove(at.seen, 0, `never saw the free room: ${told}`);
    assert.isAbove(at.claimed, 0, `never claimed it: ${told}`);
    assert.isTrue(done, `never built a spawn there: ${told}`);
    assert.deepEqual(lost(), []);
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("with no room left to claim, trade stays home: nothing is mined, hauled or paved past the keepers", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    addPocket(sim);
    setGcl(sim, 1);
    const beyond = objects(sim).filter(o => o.type === "source" && o.room !== POCKET.home);
    const planned = new Set<string>();
    const crossed = new Set<string>();
    runFor(sim, 1200, () => {
      stock(sim, POCKET.home);
      for (const op of plan(sim, POCKET.home)?.ops ?? []) {
        if (beyond.some(s => op.id.includes(s._id))) planned.add(op.id);
      }
      for (const c of mine(sim)) if (c.room !== POCKET.home) crossed.add(jobOf(sim, c.name).split(":")[0]);
    });
    assert.isAbove(sim.memoryData.opsRooms?.[POCKET.free]?.seen ?? 0, 0, "never saw the sources beyond");
    assert.deepEqual([...planned], []);
    assert.deepEqual([...crossed], ["scout"]);
  });

  it("a dead end nearer than the way round past the keepers does not hold a claimer", () => {
    // Swamp in spots, as in real rooms: every tile has to be looked at. Exits only in the middle of a side.
    const inMiddle = (i: number): boolean => i > 15 && i < 35;
    const open = (sides: string): string[] =>
      BORDERED_TERRAIN.map((row, y) =>
        [...row]
          .map((t, x) => {
            const side = y === 0 ? "up" : y === 49 ? "down" : x === 0 ? "left" : x === 49 ? "right" : "";
            if (side) return sides.includes(side) && inMiddle(side === "up" || side === "down" ? x : y) ? "." : "#";
            return (x * 7 + y * 11) % 5 < 2 ? "~" : t;
          })
          .join("")
      );
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    sim.addRoom("W1N1", open("left up"), [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", x: 35, y: 35 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(20, { energy: 50, level: 4 })
    ]);
    sim.addRoom("W2N1", open("right"), []);
    sim.addRoom("W1N2", open("down left"), [lair(42, 8), keeperSource(44, 10)]);
    sim.addRoom("W2N2", open("right left"), []);
    sim.addRoom("W3N2", open("right down"), []);
    sim.addRoom("W3N1", open("up"), [
      { type: "controller", x: 25, y: 25 },
      { type: "source", x: 35, y: 35 }
    ]);
    setGcl(sim, 2);
    const trod = new Set<string>();
    const claimed = (): boolean => {
      stock(sim, "W1N1");
      for (const c of mine(sim)) if (/^claim:/.test(jobOf(sim, c.name))) trod.add(c.room);
      return findAll(sim, "controller").some(o => o.room === "W3N1" && o.user);
    };
    const done = runUntil(sim, 2500, claimed);
    const told = JSON.stringify({ trod: [...trod], rooms: sim.memoryData.opsRooms });
    assert.isAbove(trod.size, 0, `no claimer was hired: ${told}`);
    assert.isTrue(done, `never claimed: ${told}`);
    assert.notInclude([...trod], "W2N1", "went into the dead end");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("no safe tile through the keeper room: nobody is sent to claim beyond it", () => {
    const hall = BORDERED_TERRAIN.map((row, y) =>
      Math.abs(y - 25) > 3 ? "#".repeat(50) : `.${row.slice(1, 49)}.`
    );
    const open = BORDERED_TERRAIN.map((row, y) => (Math.abs(y - 25) > 3 ? row : `.${row.slice(1, 49)}.`));
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    sim.addRoom("W1N1", open, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", x: 15, y: 35 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(20, { energy: 50, level: 4 })
    ]);
    sim.addRoom("W2N1", hall, [lair(25, 23), keeperSource(24, 26)]);
    sim.addRoom("W3N1", open, [
      { type: "controller", x: 25, y: 10 },
      { type: "source", x: 35, y: 35 }
    ]);
    setGcl(sim, 2);
    // As if a look from elsewhere had found it: the room beyond is known and worth having.
    const beyond = objects(sim).filter(o => o.room === "W3N1");
    const world = (sim.memoryData.opsWorld = {} as Record<string, object>);
    const ctrl = beyond.find(o => o.type === "controller")!;
    const src = beyond.find(o => o.type === "source")!;
    world[`ctrl:${ctrl._id}`] = { id: `ctrl:${ctrl._id}`, kind: "controller", room: "W3N1", x: 25, y: 10, spots: 8 };
    world[`src:${src._id}`] = {
      id: `src:${src._id}`,
      kind: "source",
      room: "W3N1",
      x: 35,
      y: 35,
      spots: 8,
      controllerNodeId: `ctrl:${ctrl._id}`
    };
    const jobs = new Set<string>();
    runFor(sim, 900, () => {
      stock(sim, "W1N1");
      const guards = sim.memoryData.opsRooms?.W2N1?.guards;
      if (guards) for (const c of mine(sim)) if (/^claim:/.test(jobOf(sim, c.name))) jobs.add(c.name);
    });
    assert.isAbove(sim.memoryData.opsRooms?.W2N1?.seen ?? 0, 0, "keeper room never seen");
    assert.lengthOf([...jobs], 0, "claimers sent to their death");
    assert.lengthOf(findAll(sim, "controller").filter(o => o.room === "W3N1" && o.user), 0);
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });
});
