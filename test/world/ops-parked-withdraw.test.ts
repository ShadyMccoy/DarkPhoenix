import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, rangeTo, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const BANK = { x: 25, y: 23 };
const SOURCE = { x: 25, y: 40 };
const CTRL = { x: 25, y: 10 };
const CTRL_CONTAINER = { x: 25, y: 12 };
const UPGRADER_POS = { x: 26, y: 13 };
const FAR_PILE_POS = { x: 23, y: 11 };

const parts = (w: number, c: number, m: number): { type: string; hits: number }[] => [
  ...Array(w).fill({ type: "work", hits: 100 }),
  ...Array(c).fill({ type: "carry", hits: 100 }),
  ...Array(m).fill({ type: "move", hits: 100 })
];

function laneRoads() {
  const taken = new Set([`${BANK.x},${BANK.y}`, `${SOURCE.x},${SOURCE.y - 1}`]);
  const lane: Record<string, unknown>[] = [];
  for (let y = CTRL.y + 3; y < SOURCE.y; y++) {
    if (y !== SPAWN.y && !taken.has(`${SPAWN.x},${y}`)) lane.push({ type: "road", x: SPAWN.x, y });
  }
  return lane;
}

function world(botFile: string, pilePos: { x: number; y: number }, pileEnergy: number, extra: object[] = []) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { _id: "ctrl0", type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
    { _id: "src0", type: "source", ...SOURCE },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "storage", ...BANK, energy: 100000 },
    ...extensions(20, { level: 4, energy: 50 }),
    ...laneRoads(),
    { type: "container", x: SOURCE.x, y: SOURCE.y - 1, energy: 500, freezeDecay: true },
    { _id: "cc0", type: "container", ...CTRL_CONTAINER, energy: 2000, freezeDecay: true },
    { type: "energy", ...pilePos, energy: pileEnergy },
    ...extra,
    { type: "creep", name: "m0", body: parts(5, 1, 1), x: SOURCE.x, y: SOURCE.y - 1 },
    { type: "creep", name: "h0", body: parts(0, 8, 8), x: SPAWN.x, y: SPAWN.y + 3 },
    { type: "creep", name: "f0", body: parts(0, 8, 8), x: BANK.x - 1, y: BANK.y },
    { type: "creep", name: "bh0", body: parts(0, 16, 8), x: BANK.x + 1, y: BANK.y },
    {
      type: "creep",
      name: "upgrader0",
      body: parts(12, 1, 1),
      ...UPGRADER_POS,
      store: { energy: 0 }
    }
  ]);
  sim.memoryData.creeps = {
    m0: { job: "mine:src:src0", arrived: true },
    h0: { job: `haul:src:src0->spawn:${ROOM}`, arrived: true },
    f0: { job: `fill:${ROOM}`, arrived: true },
    bh0: { job: `roadHaul:spawn:${ROOM}->ctrl:ctrl0`, arrived: true },
    upgrader0: { job: "upgrade:ctrl:ctrl0", arrived: true }
  };
  const tick = sim.tick.bind(sim);
  sim.tick = () => {
    for (const [id, o] of Object.entries<any>(sim.roomObjects)) if (o.type === "constructionSite") delete sim.roomObjects[id];
    tick();
  };
  return sim;
}

const findCreep = (sim: any, name: string) => objects(sim).find(o => o.type === "creep" && o.name === name);

describe("ops parked withdraw guard", function () {
  this.timeout(60000);
  const bot = opsBot("ops-parked-withdraw");

  it("12W1C1M parked upgrader beside a full controller container withdraws from it instead of walking to a larger overflow pile 2-3 tiles away", () => {
    const sim = world(bot.file, FAR_PILE_POS, 500);
    let maxFatigue = 0;
    let movedOff = false;
    let stayedUpgrader = true;

    const cc0 = () => objects(sim).find(o => o._id === "cc0");
    const pile0 = () => objects(sim).find(o => o.type === "energy" && o.x === FAR_PILE_POS.x && o.y === FAR_PILE_POS.y);
    const containerBefore = cc0()!.store.energy;
    const pileBefore = pile0()!.energy;

    runFor(sim, 20, () => {
      if (sim.memoryData.creeps?.upgrader0?.job !== "upgrade:ctrl:ctrl0") stayedUpgrader = false;
      const c = findCreep(sim, "upgrader0");
      if (!c) return;
      if ((c.fatigue ?? 0) > maxFatigue) maxFatigue = c.fatigue;
      if (rangeTo(c, CTRL_CONTAINER) > 1) movedOff = true;
    });

    const containerAfter = cc0()!.store.energy;
    const pileAfter = pile0()?.energy ?? 0;

    assert.deepEqual(sim.errors, []);
    assert.isTrue(stayedUpgrader, `upgrader0 changed job to ${sim.memoryData.creeps?.upgrader0?.job}`);
    assert.isFalse(movedOff, "parked upgrader walked away from the full controller container");
    assert.equal(maxFatigue, 0, `parked upgrader generated fatigue=${maxFatigue}`);
    assert.isBelow(
      containerAfter,
      containerBefore,
      `expected container energy to drop from ${containerBefore}, stayed ${containerAfter} (pile ${pileBefore}->${pileAfter})`
    );
  });

  it("12W1C1M parked upgrader still picks up an adjacent >=20e pile before withdrawing from the container", () => {
    const adjPile = { x: 25, y: 13 };
    const sim = world(bot.file, adjPile, 300);
    const pile0 = () => objects(sim).find(o => o.type === "energy" && o.x === adjPile.x && o.y === adjPile.y);
    const pileBefore = pile0()!.energy;
    let maxFatigue = 0;
    let movedOff = false;
    let stayedUpgrader = true;

    runFor(sim, 10, () => {
      if (sim.memoryData.creeps?.upgrader0?.job !== "upgrade:ctrl:ctrl0") stayedUpgrader = false;
      const c = findCreep(sim, "upgrader0");
      if (!c) return;
      if ((c.fatigue ?? 0) > maxFatigue) maxFatigue = c.fatigue;
      if (rangeTo(c, CTRL_CONTAINER) > 1) movedOff = true;
    });

    const pileAfter = pile0()?.energy ?? 0;
    assert.deepEqual(sim.errors, []);
    assert.isTrue(stayedUpgrader, `upgrader0 changed job to ${sim.memoryData.creeps?.upgrader0?.job}`);
    assert.isFalse(movedOff, "parked upgrader walked away from adjacent pile + container");
    assert.equal(maxFatigue, 0, `parked upgrader generated fatigue=${maxFatigue}`);
    assert.isBelow(pileAfter, pileBefore - 20, `expected adjacent pile to be picked up (${pileBefore}->${pileAfter})`);
  });

  it("12W1C1M parked upgrader picks up an adjacent 25e pile instead of walking to a 500e overflow pile farther away", () => {
    const adjPile = { x: 25, y: 13 };
    const sim = world(bot.file, adjPile, 25, [{ type: "energy", ...FAR_PILE_POS, energy: 500 }]);
    let maxFatigue = 0;
    let movedOff = false;
    let stayedUpgrader = true;

    runFor(sim, 10, () => {
      if (sim.memoryData.creeps?.upgrader0?.job !== "upgrade:ctrl:ctrl0") stayedUpgrader = false;
      const c = findCreep(sim, "upgrader0");
      if (!c) return;
      if ((c.fatigue ?? 0) > maxFatigue) maxFatigue = c.fatigue;
      if (rangeTo(c, CTRL_CONTAINER) > 1) movedOff = true;
    });

    assert.deepEqual(sim.errors, []);
    assert.isTrue(stayedUpgrader, `upgrader0 changed job to ${sim.memoryData.creeps?.upgrader0?.job}`);
    assert.isFalse(movedOff, "parked upgrader walked away from adjacent 25e pile toward far 500e pile");
    assert.equal(maxFatigue, 0, `parked upgrader generated fatigue=${maxFatigue}`);
  });

  it("arriving bridge hauler drops overflow within range 3 of controller when all 8 tiles around the controller container are occupied", () => {
    const ringOffsets = [
      [-1, -1],
      [0, -1],
      [1, -1],
      [-1, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1]
    ];
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const ringCreeps = ringOffsets.map(([dx, dy], i) => ({
      type: "creep",
      name: `upgrader${i}`,
      body: parts(12, 1, 1),
      x: CTRL_CONTAINER.x + dx,
      y: CTRL_CONTAINER.y + dy,
      energy: 50
    }));
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { _id: "ctrl0", type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      { _id: "src0", type: "source", ...SOURCE },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", ...BANK, energy: 100000 },
      ...extensions(20, { level: 4, energy: 50 }),
      ...laneRoads(),
      { type: "container", x: SOURCE.x, y: SOURCE.y - 1, energy: 500, freezeDecay: true },
      { _id: "cc0", type: "container", ...CTRL_CONTAINER, energy: 1850, freezeDecay: true },
      { type: "creep", name: "m0", body: parts(5, 1, 1), x: SOURCE.x, y: SOURCE.y - 1 },
      { type: "creep", name: "h0", body: parts(0, 8, 8), x: SPAWN.x, y: SPAWN.y + 3 },
      { type: "creep", name: "f0", body: parts(0, 8, 8), x: BANK.x - 1, y: BANK.y },
      { type: "creep", name: "bh0", body: parts(0, 16, 8), x: CTRL_CONTAINER.x + 2, y: CTRL_CONTAINER.y, energy: 800 },
      ...ringCreeps
    ]);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:src0", arrived: true },
      h0: { job: `haul:src:src0->spawn:${ROOM}`, arrived: true },
      f0: { job: `fill:${ROOM}`, arrived: true },
      bh0: { job: `roadHaul:spawn:${ROOM}->ctrl:ctrl0`, arrived: true, d: true }
    };
    for (const c of ringCreeps) sim.memoryData.creeps[c.name] = { job: "upgrade:ctrl:ctrl0", arrived: true };
    const tick = sim.tick.bind(sim);
    sim.tick = () => {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) if (o.type === "constructionSite") delete sim.roomObjects[id];
      tick();
    };

    let droppedNearCtrl = false;
    runFor(sim, 3, () => {
      const piles = objects(sim).filter(o => o.type === "energy" && rangeTo(o, CTRL) <= 3 && o.energy >= 400);
      if (piles.length > 0) droppedNearCtrl = true;
    });

    assert.deepEqual(sim.errors, []);
    assert.isTrue(droppedNearCtrl, "hauler stayed blocked outside a full controller container ring instead of dropping overflow");
  });
});
