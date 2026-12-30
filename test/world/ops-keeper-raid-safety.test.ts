/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
const { CENTRE_ROOM, HOME, KEEPER_ROOM, keeperGymWorld } = require("../sim/keeperGym");
const { sendRaid } = require("../sim/raids");

const LOOP_ERRORS = (sim: any): string[] => [
  ...sim.errors,
  ...sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"))
];

const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps?.[c.name]?.job ?? "");
const ours = (sim: any): any[] => objects(sim).filter(o => o.type === "creep" && o.user === "bot" && !o.spawning);
const hunters = (sim: any): any[] => ours(sim).filter(c => jobOf(sim, c) === `hunt:${KEEPER_ROOM}`);
const invaders = (sim: any, room = KEEPER_ROOM): any[] =>
  objects(sim).filter(o => o.type === "creep" && o.user === "2" && o.room === room);
const body = (w: number, c: number, m: number): string[] => [
  ...Array(w).fill("work"),
  ...Array(c).fill("carry"),
  ...Array(m).fill("move")
];
const hunterParts = (): string[] => [
  ...Array(25).fill("move"),
  ...Array(19).fill("attack"),
  ...Array(6).fill("heal")
];

const stock = (sim: any): void => {
  for (const o of objects(sim)) {
    if (o.room !== HOME) continue;
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
};

function setupWorld(botFile: string, nextSpawnTime = 1000): any {
  const sim = keeperGymWorld({ botFile }, { rcl: 7, layout: "live W6S25", centre: true });
  for (const o of objects(sim)) if (o.type === "keeperLair") o.nextSpawnTime = nextSpawnTime;
  return sim;
}

const centreHaulJob = (sim: any): string => {
  const centreSources = objects(sim)
    .filter(o => o.type === "source" && o.room === CENTRE_ROOM)
    .map(o => `src:${o._id}`);
  const op = (plan(sim, HOME)?.ops ?? []).find(
    (o: any) => o.kind === "haul" && centreSources.some(id => o.id.includes(`haul:${id}->`))
  );
  assert.isDefined(op, "no centre haul op planned");
  return op.id;
};

const openTile = (sim: any, room: string, nearX: number, nearY: number): { x: number; y: number } => {
  const t = sim.staticTerrainData[room];
  let best = { x: nearX, y: nearY };
  let bestDist = Infinity;
  for (let y = 1; y < 49; y++) {
    for (let x = 1; x < 49; x++) {
      if (t[y * 50 + x] & 1) continue;
      const d = Math.abs(x - nearX) + Math.abs(y - nearY);
      if (d < bestDist) {
        bestDist = d;
        best = { x, y };
      }
    }
  }
  return best;
};

const openExitNear = (sim: any, room: string, x: number): { x: number; y: number } => {
  const t = sim.staticTerrainData[room];
  const edge = x < 25 ? 0 : 49;
  const inside = x < 25 ? 3 : 46;
  for (let y = 1; y < 49; y++) {
    if (!(t[y * 50 + edge] & 1) && !(t[y * 50 + inside] & 1)) return { x: inside, y };
  }
  return openTile(sim, room, inside, 25);
};

describe("ops keeper & centre raid safety", function () {
  this.timeout(60000);
  const bot = opsBot("ops-keeper-raid-safety");

  it("hunter retreats out of a raided keeper room and stays out until the raid clears", () => {
    const sim = setupWorld(bot.file, 1000);
    sim.tick();
    assert.isTrue(
      (plan(sim, HOME)?.ops ?? []).some((o: any) => o.id === `hunt:${KEEPER_ROOM}`),
      "hunt op not planned"
    );
    const spot = openTile(sim, KEEPER_ROOM, 25, 25);
    sim.addRoomObjects(KEEPER_ROOM, [
      { type: "creep", name: "hunter_in", body: hunterParts(), x: spot.x, y: spot.y, user: "bot", ageTime: sim.gameTime + 1000 }
    ]);
    sim.memoryData.creeps.hunter_in = { job: `hunt:${KEEPER_ROOM}`, opRoom: HOME, arrived: true };
    runFor(sim, 3, () => stock(sim));
    assert.equal(jobOf(sim, objects(sim).find(c => c.name === "hunter_in")!), `hunt:${KEEPER_ROOM}`);
    assert.isTrue(hunters(sim).some(c => c.name === "hunter_in" && c.room === KEEPER_ROOM), "hunter did not stay before raid");

    sendRaid(
      sim,
      KEEPER_ROOM,
      [
        { kind: "smallRanged", boosted: true },
        { kind: "smallHealer", boosted: true }
      ],
      { at: { x: 1, y: 25 } }
    );

    runFor(sim, 60, () => stock(sim));
    assert.isEmpty(
      hunters(sim).filter(c => c.room === KEEPER_ROOM),
      "hunter remained in or re-entered raided keeper room"
    );
    assert.isDefined(objects(sim).find(c => c.name === "hunter_in"), "hunter died or disappeared");

    let reentered = false;
    runFor(sim, 50, () => {
      stock(sim);
      if (hunters(sim).some(c => c.room === KEEPER_ROOM)) reentered = true;
    });
    assert.isFalse(reentered, "hunter re-entered raided keeper room while waiting");

    for (const inv of invaders(sim)) delete sim.roomObjects[inv._id];
    if (sim.memoryData.opsRooms?.[KEEPER_ROOM]) delete sim.memoryData.opsRooms[KEEPER_ROOM].raid;

    assert.isTrue(
      runUntil(sim, 80, () => (stock(sim), hunters(sim).some(c => c.room === KEEPER_ROOM))),
      "hunter did not return after raid cleared"
    );
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("hunter outside a raided keeper room waits outside instead of walking in", () => {
    const sim = setupWorld(bot.file, 1000);
    sim.tick();
    assert.isTrue(
      (plan(sim, HOME)?.ops ?? []).some((o: any) => o.id === `hunt:${KEEPER_ROOM}`),
      "hunt op not planned"
    );
    sim.addRoomObjects(HOME, [
      { type: "creep", name: "hunter_out", body: hunterParts(), x: 40, y: 25, user: "bot", ageTime: sim.gameTime + 1000 }
    ]);
    sim.memoryData.creeps.hunter_out = { job: `hunt:${KEEPER_ROOM}`, opRoom: HOME, arrived: false };
    sendRaid(sim, KEEPER_ROOM, [{ kind: "smallRanged", boosted: true }], { at: { x: 10, y: 25 } });
    sim.tick();
    assert.equal(jobOf(sim, objects(sim).find(c => c.name === "hunter_out")!), `hunt:${KEEPER_ROOM}`);

    let entered = false;
    runFor(sim, 50, () => {
      stock(sim);
      if (hunters(sim).some(c => c.room === KEEPER_ROOM)) entered = true;
    });
    assert.isFalse(entered, "outside hunter walked into raided keeper room");
    assert.isDefined(objects(sim).find(c => c.name === "hunter_out"), "hunter missing");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("centre haulers do not enter or cross a raided keeper room from either side", () => {
    const sim = setupWorld(bot.file, 1000);
    // The centre is found once the plan holds the keeper room.
    runFor(sim, 60, () => stock(sim));
    const job = centreHaulJob(sim);
    const homePos = openExitNear(sim, HOME, 46);
    const centrePos = openExitNear(sim, CENTRE_ROOM, 3);

    sim.addRoomObjects(HOME, [
      { type: "creep", name: "centre_out", body: body(0, 4, 4), x: homePos.x, y: homePos.y, user: "bot", ageTime: sim.gameTime + 1000 }
    ]);
    sim.memoryData.creeps.centre_out = { job, opRoom: HOME, d: false, arrived: false };
    sim.addRoomObjects(CENTRE_ROOM, [
      { type: "creep", name: "centre_back", body: body(0, 4, 4), x: centrePos.x, y: centrePos.y, user: "bot", ageTime: sim.gameTime + 1000 }
    ]);
    sim.memoryData.creeps.centre_back = { job, opRoom: HOME, d: true, arrived: false };
    const back = objects(sim).find(c => c.name === "centre_back");
    if (back) back.store = { energy: 200 };

    sendRaid(
      sim,
      KEEPER_ROOM,
      [
        { kind: "smallRanged", boosted: true },
        { kind: "smallHealer", boosted: true }
      ],
      { at: { x: 25, y: 25 } }
    );
    sim.tick();
    assert.equal(jobOf(sim, objects(sim).find(c => c.name === "centre_out")!), job);
    assert.equal(jobOf(sim, objects(sim).find(c => c.name === "centre_back")!), job);

    const entered = new Set<string>();
    runFor(sim, 50, () => {
      stock(sim);
      for (const name of ["centre_out", "centre_back"]) {
        const c = objects(sim).find(o => o.name === name);
        if (c && c.room === KEEPER_ROOM) entered.add(name);
      }
    });
    assert.deepEqual([...entered], [], "centre haulers entered raided keeper room");
    assert.isAtMost(objects(sim).find(o => o.name === "centre_out")!.x, 45, "outbound hauler stayed on border");
    assert.isAtLeast(objects(sim).find(o => o.name === "centre_back")!.x, 4, "return hauler stayed on border");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("keepers and neutral armed players do not trigger hunter raid retreat", () => {
    const sim = setupWorld(bot.file, 1);
    sim.users.foe = { _id: "foe", username: "foe" };
    sim.tick();
    assert.isTrue(
      (plan(sim, HOME)?.ops ?? []).some((o: any) => o.id === `hunt:${KEEPER_ROOM}`),
      "hunt op not planned"
    );
    const spot = openTile(sim, KEEPER_ROOM, 25, 25);
    const foeSpot = openTile(sim, KEEPER_ROOM, 25, 40);
    sim.addRoomObjects(KEEPER_ROOM, [
      { type: "creep", name: "hunter_stay", body: hunterParts(), x: spot.x, y: spot.y, user: "bot", ageTime: sim.gameTime + 1000 },
      { type: "creep", name: "neutral_visitor", body: ["attack", "move"], x: foeSpot.x, y: foeSpot.y, user: "foe" }
    ]);
    sim.memoryData.creeps.hunter_stay = { job: `hunt:${KEEPER_ROOM}`, opRoom: HOME, arrived: true };

    let left = false;
    runFor(sim, 40, () => {
      stock(sim);
      const h = objects(sim).find(o => o.name === "hunter_stay");
      if (!h || h.room !== KEEPER_ROOM) left = true;
    });
    assert.isFalse(left, "hunter fled from keeper or neutral player");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });
});
