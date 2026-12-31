/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runUntil } from "../sim/opsWorld";
import { claimerFor } from "../../src/sizing";
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const AWAY = "W0N1";
const CTRL = "ctrl:actrl";
const HELD = 3000;
const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));
const OPEN_ALL = Array.from({ length: 50 }, () => ".".repeat(50));
const LOOP_ERRORS = (sim: any): string[] => sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));
const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps?.[c.name]?.job ?? "");
const byId = (sim: any, id: string): any => objects(sim).find((o: any) => o._id === id);

function heldRemote(botFile: string, exts: number, extra: object[] = []): any {
  const sim = new FastSim({ botFile, logConsole: false, fog: true });
  sim.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "ha", x: 15, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 20000 },
    ...extensions(exts, { energy: 50, level: 4 })
  ]);
  sim.addRoom(AWAY, OPEN, [
    { type: "controller", _id: "actrl", x: 25, y: 25 },
    { type: "source", _id: "aa", x: 12, y: 20 },
    ...extra
  ]);
  const until = sim.gameTime + HELD;
  const ctrl = byId(sim, "actrl");
  ctrl.reservation = { user: "2", endTime: until };
  sim.memoryData.opsWorld = {
    [CTRL]: {
      id: CTRL,
      kind: "controller",
      room: AWAY,
      x: ctrl.x,
      y: ctrl.y,
      spots: 3,
      owned: false,
      taken: true,
      invaders: true,
      takenUntil: until
    },
    "src:aa": {
      id: "src:aa",
      kind: "source",
      room: AWAY,
      x: 12,
      y: 20,
      spots: 8,
      controllerNodeId: CTRL,
      energyCapacity: 3000
    }
  };
  const core: any = extra.find((o: any) => o.type === "invaderCore");
  sim.memoryData.opsRooms = {
    [AWAY]: { seen: sim.gameTime, ...(core ? { core: { x: core.x, y: core.y, hits: 100000 } } : {}) }
  };
  return sim;
}

function stock(sim: any): void {
  for (const o of objects(sim) as any[]) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
}

const claimersIn = (sim: any): any[] =>
  (objects(sim) as any[]).filter(o => o.type === "creep" && o.body.some((p: any) => p.type === "claim"));

describe("ops unreserve remote", function () {
  this.timeout(120000);
  const bot = opsBot("ops-unreserve-remote");

  it("wears down the Invaders' reservation of a room worth mining, then reserves and mines it", () => {
    const sim = heldRemote(bot.file, 20);
    const start = sim.gameTime;
    const bodies = new Map<string, number>();
    let openedAt = 0;
    const mined = runUntil(sim, HELD, () => {
      stock(sim);
      for (const c of claimersIn(sim)) {
        assert.equal(jobOf(sim, c), `reserve:${CTRL}`);
        bodies.set(c.name, c.body.filter((p: any) => p.type === "claim").length);
      }
      const { reservation } = byId(sim, "actrl");
      if (!openedAt && reservation?.user !== "2") openedAt = sim.gameTime;
      return openedAt > 0 && reservation?.user === "bot" && byId(sim, "aa").energy < 3000;
    });
    const trail = `opened after ${openedAt - start}, mined after ${sim.gameTime - start}, CLAIM parts ${JSON.stringify([
      ...bodies.values()
    ])}`;
    const planned = claimerFor(1300, { held: HELD, walk: 50, gainEt: 7 })!;
    assert.isTrue(mined, `never mined: ${trail}`);
    assert.isAtMost(openedAt - start, planned.opensIn * 1.2, `planned ${planned.opensIn}, ${trail}`);
    assert.isAtMost(sim.gameTime - openedAt, 250, `slow to start mining: ${trail}`);
    assert.isTrue(
      [...bodies.values()].every(n => n <= planned.body.claim),
      trail
    );
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("sends nobody while a core still holds the room, for it adds more than a claimer takes off", () => {
    const sim = heldRemote(bot.file, 20, [{ type: "invaderCore", level: 0, x: 27, y: 12 }]);
    const sent = runUntil(sim, 400, () => {
      stock(sim);
      return claimersIn(sim).length > 0;
    });
    assert.isFalse(sent, "hired a claimer against a standing core");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("sends nobody from a room that cannot buy a claimer", () => {
    const sim = heldRemote(bot.file, 5);
    const sent = runUntil(sim, 300, () => {
      stock(sim);
      const plan = sim.memoryData.opsPlans?.[HOME];
      return claimersIn(sim).length > 0 || (plan?.ops ?? []).some((o: any) => o.id === `reserve:${CTRL}`);
    });
    assert.isFalse(sent, "planned a claimer at 550 energy");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("opens held rooms nearer than the sources that already fill the spawn", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.memoryData.claimRooms = false;
    sim.addRoom("W1N2", OPEN_ALL, [
      { type: "controller", _id: "bctrl", x: 25, y: 25 },
      { type: "source", _id: "ba", x: 25, y: 12 }
    ]);
    sim.addRoom(HOME, OPEN_ALL, [
      { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
      { type: "source", _id: "ha", x: 30, y: 32 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(8, { energy: 50, level: 3 })
    ]);
    sim.addRoom("W2N1", OPEN_ALL, []);
    sim.addRoom("W3N1", OPEN_ALL, [
      { type: "controller", _id: "fctrl", x: 25, y: 10 },
      { type: "source", _id: "fa", x: 3, y: 20 },
      { type: "source", _id: "fb", x: 3, y: 32 },
      { type: "source", _id: "fc", x: 12, y: 26 }
    ]);
    sim.addRoom(AWAY, OPEN_ALL, [
      { type: "controller", _id: "actrl", x: 25, y: 25 },
      { type: "source", _id: "aa", x: 5, y: 20 }
    ]);
    const chains = (): string[] => sim.memoryData.opsPlans?.[HOME]?.chains ?? [];
    let full = 0;
    let near = 0;
    runUntil(sim, 900, () => {
      stock(sim);
      for (const id of ["actrl", "bctrl"]) byId(sim, id).reservation = { user: "2", endTime: sim.gameTime + HELD };
      if (chains().filter(c => /^src\d+@W3N1/.test(c)).length >= 2) {
        full++;
        if ([AWAY, "W1N2"].every(r => chains().some(c => c.startsWith(`unreserve(${r})`)))) near++;
      }
      return false;
    });
    assert.isAbove(full, 300, "the far sources were hardly ever both mined");
    assert.isAtLeast(near / full, 0.95, `${near} of ${full} ticks: ${JSON.stringify(chains())}`);
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("clears a standing level-0 core in an unmined adjacent remote, then wears down the reservation and mines it", () => {
    const sim = heldRemote(bot.file, 20, [{ type: "invaderCore", level: 0, x: 27, y: 12 }]);
    sim.memoryData.claimRooms = false;
    const start = sim.gameTime;
    let busterAt = 0;
    let coreDeadAt = 0;
    let openedAt = 0;
    let claimerBeforeKill = false;
    const done = runUntil(sim, 3500, () => {
      stock(sim);
      const core = objects(sim).find((o: any) => o.type === "invaderCore");
      const busters = (objects(sim) as any[]).filter(o => o.type === "creep" && jobOf(sim, o) === `clearCore:${AWAY}`);
      if (!busterAt && busters.length > 0) busterAt = sim.gameTime;
      if (core && claimersIn(sim).length > 0) claimerBeforeKill = true;
      if (!coreDeadAt && !core) coreDeadAt = sim.gameTime;
      const { reservation } = byId(sim, "actrl");
      if (!openedAt && coreDeadAt > 0 && reservation?.user !== "2") openedAt = sim.gameTime;
      return openedAt > 0 && reservation?.user === "bot" && byId(sim, "aa").energy < 3000;
    });
    const trail = `buster ${busterAt - start}, coreDead ${coreDeadAt - start}, opened ${openedAt - start}, mined ${
      sim.gameTime - start
    }`;
    assert.isAbove(busterAt, 0, `never sent coreBuster: ${trail}`);
    assert.isFalse(claimerBeforeKill, `sent claimer while core stood: ${trail}`);
    assert.isAbove(coreDeadAt, 0, `core never died: ${trail}`);
    assert.isTrue(done, `never mined after clearing core: ${trail}`);
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });
});
