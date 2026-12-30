/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { readFileSync } from "fs";
import * as path from "path";
import { objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { extensions } = require("../sim/gymStrip");
const { lair, keeperSource } = require("../sim/keeperGym");

const HOME = "W7S26";
const CONNECTOR = "W7S25";
const K_CENTRE = "W6S25";
const K_DEAD = "W6S26";
const CENTRE = "W5S25";

function loadFixture(room: string): { terrain: string[]; objects: any[] } {
  const file = path.resolve(__dirname, "../fixtures/real-rooms", `shard0-${room}.json`);
  return JSON.parse(readFileSync(file, "utf8"));
}

function stock(sim: any, home: string): void {
  for (const o of objects(sim)) {
    if (o.room !== home) continue;
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 100;
  }
}

function buildTwoKeeperWorld(botFile: string, opts: { strongholdCentre?: boolean } = {}): any {
  const sim = new FastSim({ botFile, logConsole: false, fog: true });
  const homeFix = loadFixture(HOME);
  const connFix = loadFixture(CONNECTOR);
  const kcFix = loadFixture(K_CENTRE);
  const kdFix = loadFixture(K_DEAD);
  const cFix = loadFixture(CENTRE);

  const openHome: any[] = [
    { _id: "ctrl", type: "controller", x: 39, y: 37, owned: true, level: 7, progress: 0 },
    { _id: "s0", type: "source", x: 29, y: 17 },
    { _id: "s1", type: "source", x: 16, y: 40 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25 },
    { type: "spawn", name: "Spawn2", x: 22, y: 25 },
    { type: "storage", x: 25, y: 23, energy: 20000 },
    ...extensions(50, 7)
  ];
  const openPlain = (fix: { objects: any[] }) =>
    fix.objects.map(o => {
      if (o.type === "keeperLair") return { ...lair(o.x, o.y), nextSpawnTime: 1000 };
      if (o.type === "source") return keeperSource(o.x, o.y);
      return o;
    });

  sim.addRoom(HOME, homeFix.terrain, openHome);
  sim.addRoom(CONNECTOR, connFix.terrain, connFix.objects.filter(o => o.type !== "mineral"));
  sim.addRoom(K_CENTRE, kcFix.terrain, openPlain(kcFix));
  sim.addRoom(K_DEAD, kdFix.terrain, openPlain(kdFix));
  sim.addRoom(
    CENTRE,
    cFix.terrain,
    opts.strongholdCentre
      ? [...cFix.objects, { type: "invaderCore", x: 25, y: 25, level: 2, user: "2" }]
      : cFix.objects
  );
  sim.memoryData.opsRooms = {
    [K_CENTRE]: {
      seen: 1,
      guards: kcFix.objects.filter(o => o.type === "keeperLair" || o.type === "source").map(o => ({ x: o.x, y: o.y }))
    },
    [K_DEAD]: {
      seen: 1,
      guards: kdFix.objects.filter(o => o.type === "keeperLair" || o.type === "source").map(o => ({ x: o.x, y: o.y }))
    },
    ...(opts.strongholdCentre ? { [CENTRE]: { seen: 1, closedUntil: 1e9 } } : {})
  };
  sim.memoryData.opsWorld = {};
  for (const r of [K_CENTRE, K_DEAD]) {
    for (const s of objects(sim).filter(o => o.type === "source" && o.room === r)) {
      sim.memoryData.opsWorld[`src:${s._id}`] = {
        id: `src:${s._id}`,
        kind: "source",
        room: r,
        x: s.x,
        y: s.y,
        spots: 8,
        energyCapacity: 4000
      };
    }
  }
  return sim;
}

const loopErrors = (sim: any): string[] => [
  ...sim.errors,
  ...sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"))
];

describe("ops keeper-centre: chooses the keeper room that opens the centre", function () {
  this.timeout(120000);
  const bot = opsBot("ops-keeper-centre");

  it("W7S26 hunts W6S25 (opens W5S25) instead of closer dead-end W6S26", () => {
    const sim = buildTwoKeeperWorld(bot.file);
    let sawHunt = false;
    const huntIds = new Set<string>();
    const settled = runUntil(sim, 120, () => {
      stock(sim, HOME);
      const ops = plan(sim, HOME)?.ops ?? [];
      for (const op of ops) if (op.kind === "hunt") huntIds.add(op.id);
      if (ops.some((o: any) => o.id === `hunt:${K_CENTRE}`)) {
        sawHunt = true;
        return true;
      }
      return false;
    });
    assert.isTrue(settled && sawHunt, `expected hunt:${K_CENTRE}, saw ${[...huntIds].join(",")}`);
    assert.notInclude([...huntIds], `hunt:${K_DEAD}`);

    runFor(sim, 60, () => {
      stock(sim, HOME);
      for (const op of plan(sim, HOME)?.ops ?? []) if (op.kind === "hunt") huntIds.add(op.id);
    });
    assert.notInclude([...huntIds], `hunt:${K_DEAD}`, "switched to dead-end keeper room after holding centre-connected one");
    assert.deepEqual(loopErrors(sim), []);
  });

  it("when W5S25 is closed by a stronghold, W7S26 hunts the closer W6S26", () => {
    const sim = buildTwoKeeperWorld(bot.file, { strongholdCentre: true });
    const huntIds = new Set<string>();
    const settled = runUntil(sim, 120, () => {
      stock(sim, HOME);
      const ops = plan(sim, HOME)?.ops ?? [];
      for (const op of ops) if (op.kind === "hunt") huntIds.add(op.id);
      return ops.some((o: any) => o.id === `hunt:${K_DEAD}`);
    });
    assert.isTrue(settled, `expected hunt:${K_DEAD} with closed centre, saw ${[...huntIds].join(",")}`);
    assert.deepEqual(loopErrors(sim), []);
  });
});
