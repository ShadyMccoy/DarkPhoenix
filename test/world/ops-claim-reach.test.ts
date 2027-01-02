/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { setGcl } = require("../sim/gridWorld");

const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));
const LOOP_ERRORS = (sim: any): string[] => sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));
const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps?.[c.name]?.job ?? "");

function stock(sim: any): void {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
}

describe("ops claim reach (CLAIM-REACH)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-claim-reach");

  it("claims an open room 4 rooms away from the RCL3+ home when the nearer home is only RCL2", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    const farHome = "W4N1";
    const nearHome = "W2N1";
    const target = "W0N1";

    sim.addRoom(farHome, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
      { type: "source", _id: "far1", x: 15, y: 25 },
      { type: "spawn", name: "FarSpawn", x: 25, y: 25, energy: 300 },
      ...extensions(10, { energy: 50, level: 3 })
    ]);
    sim.addRoom("W3N1", OPEN, []);
    sim.addRoom(nearHome, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
      { type: "source", _id: "near1", x: 15, y: 25 },
      { type: "spawn", name: "NearSpawn", x: 25, y: 25, energy: 300 },
      ...extensions(5, { energy: 50, level: 2 })
    ]);
    sim.addRoom("W1N1", OPEN, []);
    sim.addRoom(target, OPEN, [
      { type: "controller", x: 25, y: 10 },
      { type: "source", _id: "t1", x: 15, y: 25 },
      { type: "source", _id: "t2", x: 35, y: 25 }
    ]);
    setGcl(sim, 3);

    const claimersFrom = new Map<string, string>();
    const watch = (): void => {
      stock(sim);
      for (const c of objects(sim)) {
        if (c.type !== "creep") continue;
        if (!jobOf(sim, c).startsWith("claim:")) continue;
        if (!claimersFrom.has(c.name)) {
          claimersFrom.set(c.name, String(sim.memoryData.creeps?.[c.name]?.opRoom ?? ""));
        }
      }
    };

    const claimed = (): boolean => objects(sim).some(o => o.type === "controller" && o.room === target && o.user);
    assert.isTrue(runUntil(sim, 1500, () => (watch(), claimed())), `never claimed ${target}`);

    const senders = [...new Set(claimersFrom.values())];
    assert.deepEqual(senders, [farHome], `expected only ${farHome} to spawn claimers, saw ${JSON.stringify(senders)}`);
    assert.equal(claimersFrom.size, 1, `expected a single claimer, saw ${claimersFrom.size}`);
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("passes over a 2-source room across keeper rooms whose real non-keeper detour exceeds 600t, claiming the reachable room instead", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    const home = "W4N1";
    const sk1 = "W3N1";
    const sk2 = "W2N1";
    const trap = "W1N1";
    const good = "W4N0";
    const midExits = BORDERED_TERRAIN.map((row, y) => {
      if (y === 0 || y === 49) {
        return [...row].map((_, x) => (x >= 20 && x <= 30 ? "." : "#")).join("");
      }
      const openEdge = y >= 20 && y <= 30 ? "." : "#";
      return `${openEdge}${row.slice(1, 49)}${openEdge}`;
    });
    const swampMidExits = midExits.map((row, y) =>
      y === 0 || y === 49
        ? row
        : [...row].map((ch, x) => (x === 0 || x === 49 || ch === "#" ? ch : "~")).join("")
    );

    sim.addRoom(home, midExits, [
      { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
      { type: "source", _id: "h1", x: 15, y: 25 },
      { type: "spawn", name: "HomeSpawn", x: 25, y: 25, energy: 300 },
      ...extensions(10, { energy: 50, level: 3 })
    ]);
    sim.addRoom(sk1, midExits, [
      { type: "source", _id: "sk1", x: 25, y: 40, energy: 4000, energyCapacity: 4000 },
      { type: "keeperLair", x: 28, y: 40, user: "3", hits: 1, hitsMax: 1 }
    ]);
    sim.addRoom(sk2, midExits, [
      { type: "source", _id: "sk2", x: 25, y: 40, energy: 4000, energyCapacity: 4000 },
      { type: "keeperLair", x: 28, y: 40, user: "3", hits: 1, hitsMax: 1 }
    ]);
    sim.addRoom(trap, midExits, [
      { type: "controller", _id: "trapCtrl", x: 25, y: 25 },
      { type: "source", _id: "tr1", x: 15, y: 25 },
      { type: "source", _id: "tr2", x: 35, y: 25 }
    ]);
    sim.addRoom("W4N2", swampMidExits, []);
    sim.addRoom("W3N2", swampMidExits, []);
    sim.addRoom("W2N2", swampMidExits, []);
    sim.addRoom("W1N2", swampMidExits, []);
    sim.addRoom(good, midExits, [
      { type: "controller", _id: "goodCtrl", x: 25, y: 25 },
      { type: "source", _id: "gd1", x: 15, y: 25 }
    ]);
    setGcl(sim, 2);
    sim.memoryData.opsRooms = {
      [sk1]: { seen: 1, guards: [{ x: 28, y: 40 }, { x: 25, y: 40 }] },
      [sk2]: { seen: 1, guards: [{ x: 28, y: 40 }, { x: 25, y: 40 }] },
      [trap]: { seen: 1 },
      [good]: { seen: 1 },
      W4N2: { seen: 1 },
      W3N2: { seen: 1 },
      W2N2: { seen: 1 },
      W1N2: { seen: 1 }
    };
    sim.memoryData.opsWorld = {
      "ctrl:trapCtrl": { kind: "controller", room: trap, x: 25, y: 25, spots: 8, owned: false, taken: false },
      "src:tr1": { kind: "source", room: trap, x: 15, y: 25, spots: 8, energyCapacity: 3000 },
      "src:tr2": { kind: "source", room: trap, x: 35, y: 25, spots: 8, energyCapacity: 3000 },
      "ctrl:goodCtrl": { kind: "controller", room: good, x: 25, y: 25, spots: 8, owned: false, taken: false },
      "src:gd1": { kind: "source", room: good, x: 15, y: 25, spots: 8, energyCapacity: 3000 }
    };

    const claimJobs = new Set<string>();
    const claimedGood = (): boolean => {
      stock(sim);
      for (const c of objects(sim)) {
        if (c.type === "creep" && jobOf(sim, c).startsWith("claim:")) claimJobs.add(jobOf(sim, c));
      }
      return objects(sim).some(o => o.type === "controller" && o.room === good && o.user);
    };

    assert.isTrue(runUntil(sim, 900, claimedGood), `never claimed ${good}; jobs=${[...claimJobs].join(",")}`);
    assert.deepEqual([...claimJobs], ["claim:ctrl:goodCtrl"]);
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("re-scouts a deploying stronghold room after 20,000 ticks and claims it once cleared", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    const home = "W1N1";
    const neighbor = "W2N1";

    sim.addRoom(home, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "h1", x: 15, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(20, { energy: 50, level: 4 })
    ]);
    sim.addRoom(neighbor, OPEN, [
      { type: "controller", _id: "nCtrl", x: 25, y: 10, user: "2", level: 0 },
      { type: "source", _id: "n1", x: 35, y: 25 },
      { type: "invaderCore", _id: "shCore", x: 20, y: 20, level: 2, user: "2", hits: 100000, hitsMax: 100000 }
    ]);
    setGcl(sim, 2);

    assert.isTrue(
      runUntil(sim, 400, () => (stock(sim), Boolean(sim.memoryData.opsRooms?.[neighbor]?.closedUntil))),
      "stronghold neighbor was never scouted and closed"
    );
    const closedUntil = sim.memoryData.opsRooms[neighbor].closedUntil;
    assert.isAtMost(closedUntil - sim.gameTime, 20050, "closure must be capped around 20,000 ticks");

    delete sim.roomObjects.shCore;
    const ctrl = objects(sim).find(o => o.type === "controller" && o.room === neighbor)!;
    ctrl.user = null;

    sim.gameTime = closedUntil;
    const claimed = (): boolean =>
      (stock(sim), objects(sim).some(o => o.type === "controller" && o.room === neighbor && o.user === sim.user._id));
    assert.isTrue(runUntil(sim, 900, claimed), `never re-scouted and claimed ${neighbor} after closedUntil`);
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });
});
