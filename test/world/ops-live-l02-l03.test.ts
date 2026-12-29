/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const named = (sim: any, name: string): any => objects(sim).find(o => o.type === "creep" && o.name === name);

describe("ops live room guards (L02, L03)", function () {
  this.timeout(60000);
  const bot = opsBot("ops-live-l02-l03");

  describe("L02 builders route around source keeper rooms", () => {
    const [HOME, KEEPERS, COLONY, DETOUR] = ["W1N0", "W1N1", "W0N1", "W0N0"];
    const open = (...sides: string[]): string[] =>
      BORDERED_TERRAIN.map((row, y) =>
        [...row]
          .map((tile, x) => {
            const side = [x === 0 && "W", x === 49 && "E", y === 0 && "N", y === 49 && "S"].filter(
              Boolean
            ) as string[];
            return side.length === 1 && sides.includes(side[0]) ? "." : tile;
          })
          .join("")
      );

    for (const [what, pile, loaded] of [
      ["without energy in sight", 0, false],
      ["with a pile in sight", 2000, false],
      ["carrying energy to the colony site", 0, true]
    ] as [string, number, boolean][]) {
      it(`a builder on its way to a colony, ${what}`, () => {
        const sim = new FastSim({ botFile: bot.file, logConsole: false });
        sim.memoryData.claimRooms = false;
        sim.addRoom(HOME, open("N", "E"), [
          { type: "controller", x: 25, y: 40, owned: true, level: 3, progress: 0 },
          { type: "source", x: 15, y: 20 },
          { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
          ...extensions(10),
          {
            type: "creep",
            name: "builder",
            body: ["work", "work", "carry", "carry", "move", "move", "move", "move"],
            x: 25,
            y: 10,
            ...(loaded ? { store: { energy: 100 } } : {})
          }
        ]);
        sim.addRoom(KEEPERS, open("S", "E"), [{ type: "keeperLair", x: 12, y: 12 }]);
        sim.addRoom(DETOUR, open("N", "W"), []);
        sim.addRoom(COLONY, open("S", "W"), [
          { type: "controller", x: 40, y: 10, owned: true, level: 1, progress: 0 },
          { type: "source", _id: "far", x: 10, y: 25 },
          { type: "constructionSite", structureType: "spawn", name: "Spawn2", x: 14, y: 25 },
          ...(pile ? [{ type: "energy", x: 11, y: 25, energy: pile }] : [])
        ]);
        sim.memoryData.creeps = {
          builder: { job: `build:${COLONY}:14,25:spawn<src:far`, opRoom: HOME, ...(loaded ? { d: true } : {}) }
        };
        const route = [HOME];
        for (let t = 0; t < 150 && route[route.length - 1] !== COLONY; t++) {
          sim.tick();
          const { room } = named(sim, "builder");
          if (room !== route[route.length - 1]) route.push(room);
        }
        assert.deepEqual(route, [HOME, DETOUR, COLONY], "rooms walked through");
        assert.deepEqual(sim.errors, []);
      });
    }
  });

  describe("L03 weaker miners yield the container spot to a full miner beside them", () => {
    const ROOM = "W1N1";
    const body = (n: number): string[] => [...Array(n).fill("work"), "move"];

    for (const [what, work, alive, expectFreshOnSpot] of [
      ["a miner of equal size", 5, true, false],
      ["a miner with 3 WORK", 3, true, true],
      ["a miner whose WORK a raid destroyed", 5, false, true]
    ] as [string, number, boolean, boolean][]) {
      it(`the spot is held by ${what}: at least 9 energy a tick`, () => {
        const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
        sim.addRoom(ROOM, BORDERED_TERRAIN, [
          { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
          { type: "source", _id: "a", x: 35, y: 25 },
          { type: "container", x: 34, y: 25, energy: 0 },
          { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
          ...extensions(10),
          { type: "creep", name: "old", body: body(work), x: 34, y: 25 },
          { type: "creep", name: "fresh", body: body(5), x: 33, y: 26 }
        ]);
        const job = { job: "mine:src:a", opRoom: ROOM, spawnedAt: 1 };
        sim.memoryData.creeps = { old: { ...job, arrived: true }, fresh: { ...job } };
        if (!alive) {
          const old = named(sim, "old");
          for (const part of old.body) if (part.type === "work") part.hits = 0;
          old.hits = 100;
        }
        runFor(sim, 300);
        assert.isAtLeast(sim.getEnergyAudit(ROOM).harvested / 300, 9);
        const holder = expectFreshOnSpot ? named(sim, "fresh") : named(sim, "old");
        assert.equal(holder.x, 34, "expected spot holder x");
        assert.equal(holder.y, 25, "expected spot holder y");
        assert.deepEqual(sim.errors, []);
      });
    }

    it("a 3 WORK miner keeps harvesting when no stronger miner is waiting beside it", () => {
      const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
      sim.addRoom(ROOM, BORDERED_TERRAIN, [
        { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
        { type: "source", _id: "a", x: 35, y: 25 },
        { type: "container", x: 34, y: 25, energy: 0 },
        { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
        ...extensions(10),
        { type: "creep", name: "solo", body: body(3), x: 34, y: 25 }
      ]);
      sim.memoryData.creeps = { solo: { job: "mine:src:a", opRoom: ROOM, spawnedAt: 1, arrived: true } };
      runFor(sim, 100);
      assert.isAtLeast(sim.getEnergyAudit(ROOM).harvested / 100, 5.5);
      const solo = named(sim, "solo");
      assert.equal(solo.x, 34);
      assert.equal(solo.y, 25);
      assert.deepEqual(sim.errors, []);
    });
  });
});
