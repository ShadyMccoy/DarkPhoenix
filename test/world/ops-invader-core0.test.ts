/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, find, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { INVADER } = require("../sim/raids");

const HOME = "W1N1";
const REMOTE = "W2N1";
const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));
const CORE_POS = { x: 27, y: 12 };

const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps?.[c.name]?.job ?? "");
const mine = (sim: any, kind: string): any[] =>
  objects(sim).filter(o => o.type === "creep" && o.user === "bot" && jobOf(sim, o).startsWith(`${kind}:`));

const stock = (sim: any): void => {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
};

function remoteColony(botFile: string) {
  const sim = new FastSim({ botFile, logConsole: false, fog: true, audit: true });
  sim.memoryData.claimRooms = false;
  sim.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "a", x: 15, y: 25 },
    { type: "source", _id: "b", x: 35, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 20000 },
    ...extensions(20, { energy: 50, level: 4 })
  ]);
  sim.addRoom(REMOTE, OPEN, [
    { type: "controller", _id: "rctrl", x: 25, y: 10 },
    { type: "source", _id: "ra", x: 38, y: 18 },
    { type: "source", _id: "rb", x: 38, y: 32 }
  ]);
  sim.addRoomObjects(REMOTE, [{ type: "creep", name: "eye", body: ["move"], x: 45, y: 45 }]);
  return sim;
}

describe("V05 lesser invader core (level 0) in a remote", function () {
  this.timeout(120000);
  const bot = opsBot("ops-invader-core0");

  it("detects level-0 core without closedUntil/raid, sends a coreBuster, destroys it, and resumes mining", () => {
    const sim = remoteColony(bot.file);
    const mining = (): boolean =>
      mine(sim, "mine").some(c => jobOf(sim, c).startsWith("mine:src:r") && c.room === REMOTE);
    const reserverPosted = (): boolean => mine(sim, "reserve").some(c => c.room === REMOTE);
    assert.isTrue(
      runUntil(sim, 1000, () => (stock(sim), mining() && reserverPosted())),
      "remote never mined with a reserver posted"
    );
    const ctrl = () => objects(sim).find(o => o._id === "rctrl");
    const eye = objects(sim).find(o => o.name === "eye");
    if (eye) delete sim.roomObjects[eye._id];

    if (ctrl().reservation) ctrl().reservation = undefined;
    sim.addRoomObjects(REMOTE, [{ type: "invaderCore", level: 0, ...CORE_POS }]);
    const core = () => objects(sim).find(o => o.type === "invaderCore");
    assert.equal(core().level, 0);
    assert.equal(core().hits, 100000);

    const roomFact = () => sim.memoryData.opsRooms?.[REMOTE];
    const ctrlFact = () => sim.memoryData.opsWorld?.["ctrl:rctrl"];
    runUntil(sim, 10, () => (stock(sim), Boolean(ctrlFact()?.taken)));
    assert.equal(ctrl().reservation?.user, INVADER, "core should reserve controller as Invader");
    assert.isUndefined(roomFact()?.closedUntil, "level-0 core does not close the room");
    assert.isUndefined(roomFact()?.raid, "level-0 core has no creeps so no raid");
    assert.deepEqual(
      { x: roomFact()?.core?.x, y: roomFact()?.core?.y },
      CORE_POS,
      "level-0 core position is recorded on opsRooms"
    );
    assert.isTrue(ctrlFact()?.taken, "Invader reservation marks controller taken");
    assert.isUndefined(ctrlFact()?.reservedUntil, "Invader reservation does not set reservedUntil");
    assert.isDefined(ctrlFact()?.takenUntil, "Invader reservation records takenUntil");

    const spawnedBuster = runUntil(sim, 150, () => (stock(sim), mine(sim, "clearCore").length > 0));
    assert.isTrue(spawnedBuster, "bot spawns a clearCore creep");
    assert.isTrue(
      plan(sim, HOME).ops.some((o: any) => o.id === `clearCore:${REMOTE}` && o.target === 1),
      "plan emits clearCore op"
    );

    const destroyed = runUntil(sim, 600, () => (stock(sim), !core()));
    assert.isTrue(destroyed, "coreBuster destroys the level-0 core");
    const { reservation } = ctrl();
    const heldFor = reservation?.user === INVADER ? reservation.endTime - sim.gameTime : 0;
    assert.isBelow(heldFor, 50, "the reserver on its post kept the core from building up a reservation");
    runFor(sim, 2, () => stock(sim));
    assert.isUndefined(roomFact()?.core, "core fact clears once destroyed");

    const harvestedAtKill = sim.getEnergyAudit(REMOTE).harvested;
    const resumed = runUntil(sim, 900, () => {
      stock(sim);
      return sim.getEnergyAudit(REMOTE).harvested > harvestedAtKill;
    });
    assert.isTrue(resumed, "remote mining resumes once Invader reservation expires");
    assert.isEmpty(
      sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")),
      "no loop errors"
    );
  });

  it("repro: with our own reservation standing, a lesser core drains it at 3 ticks/tick before taking over", () => {
    const sim = new FastSim({ botCode: "module.exports.loop = () => {};" });
    sim.addRoom(REMOTE, OPEN, [
      { type: "controller", _id: "rctrl", x: 25, y: 10, reservation: { user: "bot", endTime: 1000 } },
      { type: "invaderCore", level: 0, ...CORE_POS }
    ]);
    const startLeft = find(sim, "controller")!.reservation.endTime - sim.gameTime;
    runFor(sim, 100);
    const ctrl = find(sim, "controller")!;
    assert.equal(startLeft - (ctrl.reservation.endTime - sim.gameTime), 300, "natural decay 1/t + attackController 2/t");
    assert.deepEqual(sim.errors, []);
  });

  it("physics: measures core-clearing time and damage for candidate ATTACK/RANGED bodies", () => {
    const bodies: { label: string; parts: string[]; mode: "attack" | "ranged" }[] = [
      { label: "1A1M", parts: ["attack", "move"], mode: "attack" },
      { label: "5A5M", parts: [...Array(5).fill("attack"), ...Array(5).fill("move")], mode: "attack" },
      { label: "8A8M", parts: [...Array(8).fill("attack"), ...Array(8).fill("move")], mode: "attack" },
      { label: "10A10M", parts: [...Array(10).fill("attack"), ...Array(10).fill("move")], mode: "attack" },
      { label: "13A5M", parts: [...Array(13).fill("attack"), ...Array(5).fill("move")], mode: "attack" },
      { label: "2R2M", parts: ["ranged_attack", "ranged_attack", "move", "move"], mode: "ranged" }
    ];
    for (const b of bodies) {
      const code = `module.exports.loop = () => {
        const core = Game.rooms.${REMOTE}.find(FIND_HOSTILE_STRUCTURES)[0];
        if (!core) return;
        for (const c of Object.values(Game.creeps)) {
          if (${JSON.stringify(b.mode)} === "attack") c.attack(core);
          else c.rangedAttack(core);
        }
      };`;
      const sim = new FastSim({ botCode: code });
      sim.addRoom(REMOTE, OPEN, [
        { type: "controller", _id: "rctrl", x: 25, y: 10 },
        { type: "invaderCore", level: 0, ...CORE_POS },
        { type: "creep", name: "a", body: b.parts, x: CORE_POS.x + 1, y: CORE_POS.y }
      ]);
      const killed = runUntil(sim, 1500, () => !find(sim, "invaderCore"));
      const left = find(sim, "invaderCore")?.hits ?? 0;
      const dmg = 100000 - left;
      const creep = find(sim, "creep");
      assert.isTrue(!creep || creep.hits === creep.hitsMax, `${b.label} took no hit-back damage`);
      const perTick =
        b.mode === "attack"
          ? b.parts.filter(p => p === "attack").length * 30
          : b.parts.filter(p => p === "ranged_attack").length * 10;
      const ticksNeeded = Math.ceil(100000 / perTick);
      assert.equal(killed, ticksNeeded <= 1500, `${b.label} kill expectation`);
      assert.equal(dmg, Math.min(100000, perTick * Math.min(ticksNeeded, 1500)), `${b.label} exact damage`);
      assert.deepEqual(sim.errors, []);
    }
  });
});
