/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, find, findAll, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const REMOTE = "W2N1";
const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));

/** The bodies the server's own raids are made of (backend cronjobs, small). */
const MELEE = ["tough", "tough", "move", "move", "move", "move", "ranged_attack", "work", "attack", "move"];
const RANGED = ["tough", "tough", "move", "move", "move", "move", "ranged_attack", "ranged_attack", "ranged_attack", "move"];

const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps?.[c.name]?.job ?? "");
const mine = (sim: any, kind: string): any[] =>
  objects(sim).filter(o => o.type === "creep" && o.user === "bot" && jobOf(sim, o).startsWith(`${kind}:`));
const invaders = (sim: any): any[] => objects(sim).filter(o => o.type === "creep" && o.user === "2");

function home(botFile: string, level: number, exts: number, extra: object[] = [], remote: object[] | null = null) {
  const sim = new FastSim({ botFile, logConsole: false, fog: true });
  sim.addRoom(HOME, remote ? OPEN : BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", _id: "a", x: 15, y: 25 },
    { type: "source", _id: "b", x: 35, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(exts, { energy: 50, level }),
    ...extra
  ]);
  if (remote) sim.addRoom(REMOTE, OPEN, remote);
  return sim;
}

const stock = (sim: any): void => {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
};

const raid = (sim: any, room: string, body: string[], x = 5, y = 25): any => {
  const type = "creep";
  const [added] = sim.addRoomObjects(room, [{ type, name: `invader_${x}_${y}`, body, x, y, user: "2" }]);
  return added;
};

const LOOP_ERRORS = (sim: any): string[] => sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));

describe("ops defence", function () {
  this.timeout(120000);
  const bot = opsBot("ops-defense");

  it("RCL3 with its extensions built gets a tower, off every haul lane, and fills it", () => {
    const sim = home(bot.file, 3, 10);
    assert.isTrue(runUntil(sim, 1500, () => find(sim, "tower")), "no tower placed");
    const site = find(sim, "tower")!;
    assert.isFalse(
      findAll(sim, "road").some(r => r.x === site.x && r.y === site.y),
      "tower on a road"
    );
    assert.isTrue(
      runUntil(sim, 2500, () => objects(sim).some(o => o.type === "tower" && o.store.energy >= 500)),
      "tower never filled"
    );
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("no tower is placed while the level still allows more extensions", () => {
    const sim = home(bot.file, 3, 5);
    let early = false;
    runFor(sim, 500, () => {
      if (findAll(sim, "extension").length < 10 && find(sim, "tower")) early = true;
    });
    assert.isFalse(early);
  });

  for (const [name, body] of [
    ["melee", MELEE],
    ["ranged", RANGED]
  ] as [string, string[]][]) {
    it(`a loaded tower kills a small ${name} invader before it kills anyone`, () => {
      const sim = home(bot.file, 3, 10, [{ type: "tower", x: 27, y: 27, energy: 1000 }]);
      runFor(sim, 200, () => stock(sim));
      const crew = mine(sim, "").length;
      raid(sim, HOME, body, 5, 25);
      const before = objects(sim).filter(o => o.type === "creep" && o.user === "bot").map(o => o._id);
      assert.isTrue(runUntil(sim, 40, () => invaders(sim).length === 0), "invader survives");
      const lost = before.filter(id => !sim.roomObjects[id] && true);
      assert.isAtMost(lost.length, 0, `lost ${lost.length} of ${crew}`);
      assert.isBelow(find(sim, "tower")!.store.energy, 1000);
    });

    it(`a small ${name} invader in a mined room is hunted down by a guard, and mining goes on`, () => {
      const remote = [
        { type: "controller", x: 25, y: 10 },
        { type: "source", _id: "far", x: 40, y: 25 }
      ];
      const sim = home(bot.file, 4, 20, [], remote);
      const mining = (): boolean => mine(sim, "mine").some(c => jobOf(sim, c) === "mine:src:far" && c.room === REMOTE);
      assert.isTrue(runUntil(sim, 1500, () => (stock(sim), mining())), "remote never mined");
      raid(sim, REMOTE, body, 5, 25);
      const sent = new Set<string>();
      const killed = runUntil(sim, 700, () => {
        stock(sim);
        for (const c of mine(sim, "guard")) if (c.body.some((p: any) => p.type === "ranged_attack")) sent.add(c.name);
        return invaders(sim).length === 0;
      });
      assert.isTrue(killed, `invader survives ${sent.size} guards`);
      assert.isAtMost(sent.size, 2, "guards spent");
      assert.isTrue(runUntil(sim, 500, () => (stock(sim), mining())), "mining never resumed");
      assert.deepEqual(LOOP_ERRORS(sim), []);
    });
  }

  it("home raided before its first tower: small guards in turn wear the invader down", () => {
    const sim = home(bot.file, 3, 5);
    runFor(sim, 300, () => stock(sim));
    raid(sim, HOME, RANGED);
    assert.isTrue(
      runUntil(sim, 700, () => (stock(sim), !invaders(sim).some(o => o.body?.some((p: any) => p.type === "ranged_attack" && p.hits > 0)))),
      "invader still shooting"
    );
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("a passing creep of another player is no raid, and stops nothing", () => {
    const sim = home(bot.file, 3, 5);
    sim.users.foe = { _id: "foe", username: "foe" };
    runFor(sim, 100, () => stock(sim));
    sim.addRoomObjects(HOME, [{ type: "creep", name: "visitor", body: ["move"], x: 25, y: 20, user: "foe" }]);
    runFor(sim, 100, () => stock(sim));
    assert.deepEqual(LOOP_ERRORS(sim), []);
    assert.isEmpty(mine(sim, "guard"));
  });

  it("no miner or hauler is hired into a raid", () => {
    const remote = [
      { type: "controller", x: 25, y: 10 },
      { type: "source", _id: "far", x: 40, y: 25 }
    ];
    const sim = home(bot.file, 4, 20, [], remote);
    runUntil(sim, 1500, () => (stock(sim), mine(sim, "mine").some(c => jobOf(sim, c) === "mine:src:far" && c.room === REMOTE)));
    runFor(sim, 3, () => stock(sim));
    raid(sim, REMOTE, MELEE, 38, 25);
    runFor(sim, 3, () => stock(sim));
    const known = new Set(mine(sim, "").concat(objects(sim)).filter(o => o.type === "creep").map(o => o.name));
    const hired: string[] = [];
    for (let t = 0; t < 300 && invaders(sim).length > 0; t++) {
      stock(sim);
      sim.tick();
      for (const c of objects(sim)) {
        if (c.type !== "creep" || known.has(c.name)) continue;
        known.add(c.name);
        if (jobOf(sim, c).includes("src:far")) hired.push(jobOf(sim, c));
      }
    }
    assert.deepEqual(hired, []);
    assert.isTrue(plan(sim, HOME).ops.some((o: any) => o.kind === "guard"));
  });
});
