/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** Faults seen in the live rooms on 2026-12-27, each cut down to the smallest world that shows it. */
import { assert } from "chai";
import { BodyShape, bodyCost } from "../../src/primitives";
import { minerBody, upgraderBody } from "../../src/sizing";
import { scoreMine, scoreSpawn } from "../../src/ops/ops";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const named = (sim: any, name: string): any => objects(sim).find(o => o.type === "creep" && o.name === name);
const shape = (b: BodyShape): string => `${b.work}W${b.carry}C${b.move}M`;

describe("backlog: live rooms", function () {
  this.timeout(30000);
  const bot = opsBot("ops-live-backlog");

  describe("L01 a body is chosen for the walk it has to make", () => {
    const ttl = (body: BodyShape, walk: number): number => scoreSpawn(body, walk).arrivalTtl ?? 0;
    const kinds: Record<
      string,
      { pick: (budget: number, walk: number) => BodyShape; net: (b: BodyShape, walk: number) => number }
    > = {
      miner: {
        pick: (budget, walk) => (minerBody as any)(budget, undefined, walk),
        net: (b, walk) => scoreMine(b, ttl(b, walk)).value
      },
      upgrader: {
        pick: (budget, walk) => (upgraderBody as any)(budget, undefined, walk),
        net: (b, walk) => (b.work * ttl(b, walk)) / bodyCost(b)
      }
    };
    for (const [kind, budget, walk] of [
      ["miner", 800, 20],
      ["miner", 800, 150],
      ["miner", 800, 200],
      ["miner", 800, 250],
      ["upgrader", 5600, 30]
    ] as [string, number, number][]) {
      it(`${kind}, ${walk} tiles, budget ${budget}: no other number of MOVE scores over 1% better`, () => {
        const { pick, net } = kinds[kind];
        const picked = pick(budget, walk);
        const others = Array.from({ length: picked.work }, (_, i) => ({ ...picked, move: i + 1 }));
        const best = others.filter(b => bodyCost(b) <= budget).reduce((a, b) => (net(b, walk) > net(a, walk) ? b : a));
        assert.isAtLeast(
          net(picked, walk),
          0.99 * net(best, walk),
          `${shape(picked)} works ${ttl(picked, walk)} ticks of its life, ${shape(best)} ${ttl(best, walk)}`
        );
      });
    }
  });

  describe("L02 no creep walks through a source keeper room", () => {
    const [HOME, KEEPERS, COLONY, DETOUR] = ["W1N0", "W1N1", "W0N1", "W0N0"];
    const open = (...sides: string[]): string[] =>
      BORDERED_TERRAIN.map((row, y) =>
        [...row]
          .map((tile, x) => {
            const side = [x === 0 && "W", x === 49 && "E", y === 0 && "N", y === 49 && "S"].filter(Boolean) as string[];
            return side.length === 1 && sides.includes(side[0]) ? "." : tile;
          })
          .join("")
      );

    for (const [what, pile] of [
      ["without energy in sight", 0],
      ["with a pile in sight", 2000]
    ] as [string, number][]) {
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
            y: 10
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
        sim.memoryData.creeps = { builder: { job: `build:${COLONY}:14,25:spawn<src:far`, opRoom: HOME } };
        const route = [HOME];
        for (let t = 0; t < 150 && route[route.length - 1] !== COLONY; t++) {
          sim.tick();
          const { room } = named(sim, "builder");
          if (room !== route[route.length - 1]) route.push(room);
        }
        assert.deepEqual(route, [HOME, DETOUR, COLONY], "rooms walked through");
      });
    }
  });

  describe("L03 a full miner beside a source is not kept off it by a weaker one", () => {
    const ROOM = "W1N1";
    for (const [what, work, alive] of [
      ["a miner of equal size", 5, true],
      ["a miner with 3 WORK", 3, true],
      ["a miner whose WORK a raid destroyed", 5, false]
    ] as [string, number, boolean][]) {
      it(`the spot is held by ${what}: at least 9 energy a tick`, () => {
        const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
        const body = (n: number): string[] => [...Array(n).fill("work"), "move"];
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
      });
    }
  });
});
