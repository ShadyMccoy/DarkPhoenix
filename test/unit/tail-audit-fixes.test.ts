/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as path from "path";
import { sponsorColonies } from "../../src/ops/colonies";
import { evaluateOrder } from "../../src/ops/empire";
import { planSacs } from "../../src/ops/sacs";

describe("tail static audit fixes (sacs, empire, colonies, outposts)", () => {
  describe("sacs.ts mouth tile swamp cost", () => {
    it("does not double-count swamp cost on the sac mouth tile (i === 0)", () => {
      const WALL = 1;
      const SWAMP = 2;
      const terrain = {
        get: (x: number, y: number): number => {
          if (x === 24 && (y === 25 || y === 26)) return 0;
          if ((x === 25 || x === 26) && y === 25) return 0;
          if ((x === 27 || x === 28) && y >= 24 && y <= 26) return SWAMP;
          if ((x === 23 || x === 22 || x === 21 || x === 19) && y === 25) return 0;
          if (x === 20 && y === 25) return SWAMP;
          if ((x === 18 || x === 19) && y >= 24 && y <= 26) return 0;
          return WALL;
        }
      };

      const sacs = planSacs({
        terrain,
        spawn: { x: 24, y: 26 },
        bank: { x: 24, y: 25 },
        controller: { x: 24, y: 40 },
        sources: [{ x: 24, y: 10 }],
        obstacles: [],
        taken: [],
        count: 5
      });

      assert.isAbove(sacs.length, 0);
      const mouth = sacs[0].path[sacs[0].mouth];
      assert.deepEqual(mouth, { x: 27, y: 25 }, "swamp mouth (d=7) must beat west plain mouth (d=9)");
    });
  });

  describe("empire.ts lean shedding left[to] clamp", () => {
    const g = global as any;
    let saved: Record<string, any> = {};

    beforeEach(() => {
      saved = {
        CONTROLLER_STRUCTURES: g.CONTROLLER_STRUCTURES,
        CONTROLLER_LEVELS: g.CONTROLLER_LEVELS,
        SPAWN_ENERGY_CAPACITY: g.SPAWN_ENERGY_CAPACITY,
        EXTENSION_ENERGY_CAPACITY: g.EXTENSION_ENERGY_CAPACITY,
        CONSTRUCTION_COST: g.CONSTRUCTION_COST,
        STRUCTURE_TERMINAL: g.STRUCTURE_TERMINAL
      };
      g.CONTROLLER_STRUCTURES = { spawn: { 8: 3 }, extension: { 8: 60 } };
      g.CONTROLLER_LEVELS = {};
      g.SPAWN_ENERGY_CAPACITY = 300;
      g.EXTENSION_ENERGY_CAPACITY = { 8: 200 };
      g.CONSTRUCTION_COST = { terminal: 100000 };
      g.STRUCTURE_TERMINAL = "terminal";
    });

    afterEach(() => {
      Object.assign(g, saved);
    });

    it("never produces negative RCL8 sink value when shedding reduces left[to] past zero", () => {
      const problem = {
        rooms: [
          {
            name: "W1N1",
            level: 8,
            spare: 1,
            at: 0,
            terminal: true,
            sheds: [{ gain: 5, parts: 3 }]
          },
          {
            name: "W2N1",
            level: 8,
            spare: 20,
            at: 1,
            terminal: true
          }
        ],
        ops: [{ id: "op1", room: "W1N1", cost: 1000, gain: 0, level: 8 }],
        horizon: 10,
        transfers: true,
        sinkWeight: 1
      };

      const { earned } = evaluateOrder(problem, [
        { id: "op1", alone: false, lean: true },
        { id: "maxed:W1N1", alone: false }
      ]);
      assert.isAtLeast(earned, 0);
    });
  });

  describe("colonies.ts sponsorColonies tie-breaker", () => {
    it("compares land.room and home separately instead of concatenating without a separator", () => {
      const sponsored = sponsorColonies(
        [
          { room: "0W9N1", budget: 650 },
          { room: "W2N1", budget: 650 }
        ],
        [
          { room: "W1N10", controllerNodeId: "c1", sources: 2, owned: false },
          { room: "W1N1", controllerNodeId: "c2", sources: 2, owned: false }
        ],
        1,
        (home, land) => {
          if (home === "0W9N1" && land.room === "W1N1") return 10;
          if (home === "W2N1" && land.room === "W1N10") return 10;
          return null;
        }
      );

      assert.deepEqual(Object.keys(sponsored), ["0W9N1"]);
      assert.equal(sponsored["0W9N1"].room, "W1N1");
    });
  });

  describe("outposts.ts sourceFor zero-spot comparator", () => {
    const srcDir = path.resolve(__dirname, "../../src/ops");
    const outpostsPath = require.resolve(path.join(srcDir, "outposts"));
    const nodesPath = require.resolve(path.join(srcDir, "nodes"));
    const opsPath = require.resolve(path.join(srcDir, "ops"));
    const placementPath = require.resolve(path.join(srcDir, "placement"));
    const shardsPath = require.resolve(path.join(srcDir, "shards"));
    const sitesPath = require.resolve(path.join(srcDir, "sites"));

    let savedGlobals: Record<string, any> = {};
    let savedModules: Map<string, NodeModule | undefined>;
    const g = global as any;

    beforeEach(() => {
      savedGlobals = { Game: g.Game, WORK: g.WORK, MOVE: g.MOVE, CLAIM: g.CLAIM };
      g.WORK = "work";
      g.MOVE = "move";
      g.CLAIM = "claim";

      const paths = [outpostsPath, nodesPath, opsPath, placementPath, shardsPath, sitesPath];
      savedModules = new Map(paths.map(p => [p, require.cache[p]]));
      delete require.cache[outpostsPath];
    });

    afterEach(() => {
      for (const [p, mod] of savedModules.entries()) {
        if (mod) require.cache[p] = mod;
        else delete require.cache[p];
      }
      Object.assign(g, savedGlobals);
    });

    it("avoids NaN sorting when multiple sources have spots === 0 and picks the open source", () => {
      const stub = (id: string, exports: any) => {
        require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
      };
      const zeroA = { id: "src:A", kind: "source", room: "W2N1", x: 10, y: 10, spots: 0 };
      const zeroB = { id: "src:B", kind: "source", room: "W2N1", x: 15, y: 15, spots: 0 };
      const open = { id: "src:C", kind: "source", room: "W2N1", x: 20, y: 20, spots: 1 };
      const picked: string[] = [];

      stub(nodesPath, {
        bestLand: () => null,
        newsOf: () => ({}),
        readBase: () => ({
          controller: { id: "ctrl:W2", kind: "controller", room: "W2N1", x: 25, y: 25, spots: 1 },
          sources: [zeroA, zeroB, open],
          site: undefined,
          standing: true,
          rooms: 1
        }),
        lostRooms: () => [],
        readOutposts: () => []
      });
      stub(opsPath, {
        runClaim: () => {},
        runPioneer: (src: any) => picked.push(src.id),
        runScout: () => {}
      });
      stub(placementPath, { planSpawnSpot: () => null });
      stub(shardsPath, { NEWS_EVERY: 50, splitCpu: () => {}, tellNews: () => {} });
      stub(sitesPath, { markFirstSpawn: () => {} });

      const creep = {
        name: "pio",
        memory: {},
        body: [{ type: "work" }],
        room: { name: "W2N1" },
        getActiveBodyparts: (part: string) => (part === "work" ? 1 : 0)
      };
      g.Game = { time: 1, spawns: {}, creeps: { pio: creep } };

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { runOutposts } = require(outpostsPath);
      runOutposts();
      assert.deepEqual(picked, ["src:C"]);
      assert.equal((creep.memory as any).job, "work:src:C");
    });
  });
});
