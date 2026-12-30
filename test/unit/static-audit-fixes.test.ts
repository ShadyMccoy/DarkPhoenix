/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { assignRoles, LabView, LabWorld } from "../../src/ops/labs";
import { offeredSites } from "../../src/ops/sites";
import { beginTraffic, installTraffic, resolveTraffic } from "../../src/ops/traffic";

function mkLab(id: string, x: number, y: number, cooldown = 0, mineral: string | null = null, amount = 0): LabView {
  return { id, x, y, cooldown, mineral, amount };
}

function mkWorld(labs: LabView[], posts: { x: number; y: number }[]): LabWorld {
  return {
    labs,
    terminal: { id: "term", x: 19, y: 19, store: {} },
    tenders: [],
    posts
  };
}

describe("static audit fixes (labs, traffic, sites)", () => {
  describe("labs.ts assignRoles", () => {
    it("does not wrap negative ring indices when computing needs for a 5-lab ring with crowd firing on turn 4", () => {
      const labs = [
        mkLab("l0", 20, 20, 0),
        mkLab("l1", 21, 20, 1),
        mkLab("l2", 22, 20, 2),
        mkLab("l3", 20, 21, 3),
        mkLab("l4", 21, 21, 10),
        mkLab("c0", 22, 21, 5)
      ];
      const roles = assignRoles(mkWorld(labs, [{ x: 20, y: 19 }]), ["H", "O"], 5);
      assert.lengthOf(roles.ring, 5);
      assert.lengthOf(roles.crowd, 1);
      assert.equal(roles.needs[0], 0);
      assert.equal(roles.needs[1], 5);
      assert.equal(roles.needs[2], 10);
      assert.equal(roles.needs[3], 10);
      assert.equal(roles.needs[4], 10);
    });

    it("returns empty roles without throwing when posts is empty or fewer than 3 labs are in range without boost", () => {
      const three = [mkLab("a", 20, 20), mkLab("b", 21, 20), mkLab("c", 22, 20)];
      assert.deepEqual(assignRoles(mkWorld(three, []), ["H", "O"], 5), {
        ring: [],
        crowd: [],
        holds: [],
        needs: []
      });
      const sparse = [mkLab("a", 10, 10), mkLab("b", 20, 20), mkLab("c", 30, 30)];
      assert.deepEqual(assignRoles(mkWorld(sparse, [{ x: 10, y: 11 }]), ["H", "O"], 5), {
        ring: [],
        crowd: [],
        holds: [],
        needs: []
      });
    });
  });

  describe("traffic.ts", () => {
    const g = global as any;
    let saved: Record<string, any> = {};

    beforeEach(() => {
      saved = {
        Creep: g.Creep,
        Game: g.Game,
        OK: g.OK,
        WORK: g.WORK,
        MOVE: g.MOVE,
        RESOURCE_ENERGY: g.RESOURCE_ENERGY,
        TOP: g.TOP,
        RIGHT: g.RIGHT,
        BOTTOM: g.BOTTOM,
        LEFT: g.LEFT
      };
      g.OK = 0;
      g.WORK = "work";
      g.MOVE = "move";
      g.RESOURCE_ENERGY = "energy";
      g.TOP = 1;
      g.RIGHT = 3;
      g.BOTTOM = 5;
      g.LEFT = 7;
      g.Creep = class {
        public move(): number {
          return 0;
        }
        public moveTo(): number {
          return 0;
        }
      };
      for (const verb of ["harvest", "upgradeController", "build", "repair", "withdraw", "pickup", "transfer"]) {
        g.Creep.prototype[verb] = () => 0;
      }
      installTraffic();
    });

    afterEach(() => {
      Object.assign(g, saved);
    });

    function mkCreep(
      name: string,
      roomName: string,
      x: number,
      y: number,
      opts: { job?: string; d?: boolean; energy?: number; mineral?: number; work?: number; move?: number } = {}
    ): any {
      const energy = opts.energy ?? 0;
      const mineral = opts.mineral ?? 0;
      const work = opts.work ?? 0;
      const move = opts.move ?? 1;
      const moves: number[] = [];
      const c = Object.create(g.Creep.prototype);
      Object.assign(c, {
        id: name,
        name,
        my: true,
        spawning: false,
        fatigue: 0,
        pos: { roomName, x, y },
        memory: { job: opts.job ?? "haul:s1->spawn:W1N1", d: opts.d ?? false },
        store: {
          energy,
          getUsedCapacity: () => energy + mineral
        },
        getActiveBodyparts: (part: string) => (part === "work" ? work : part === "move" ? move : 0),
        moves
      });
      const protoMove = g.Creep.prototype.move;
      c.move = function (dir: number) {
        moves.push(dir);
        return protoMove.call(this, dir);
      };
      return c;
    }

    it("does not push back a mineral-loaded hauler with 0 energy as if it were empty", () => {
      const mover = mkCreep("mover", "W1N1", 10, 10, { d: true, energy: 100 });
      const blocker = mkCreep("blocker", "W1N1", 11, 10, { job: "haulMineral:W1N1", d: false, energy: 0, mineral: 200 });
      g.Game = { creeps: { mover, blocker } };

      for (let t = 0; t < 4; t++) {
        blocker.moves.length = 0;
        beginTraffic();
        mover.move(3);
        blocker.move(5);
        resolveTraffic();
      }
      assert.deepEqual(blocker.moves, [5], "mineral-loaded blocker must not be displaced as empty");

      const empty = mkCreep("empty", "W1N1", 11, 10, { job: "haulMineral:W1N1", d: false, energy: 0, mineral: 0 });
      g.Game = { creeps: { mover, empty } };
      beginTraffic();
      mover.move(3);
      empty.move(5);
      resolveTraffic();
      assert.deepEqual(empty.moves, [5, 7], "truly empty blocker is still pushed back");
    });

    it("resets stuck counter when a creep moves to the same (x, y) in a different room", () => {
      const mover = mkCreep("mover", "W1N1", 10, 10, { d: true, energy: 100 });
      const emptyW1 = mkCreep("empty", "W1N1", 11, 10, { d: false, energy: 0 });
      g.Game = { creeps: { mover, empty: emptyW1 } };

      for (let t = 0; t < 4; t++) {
        beginTraffic();
        mover.move(3);
        emptyW1.move(5);
        resolveTraffic();
      }

      const emptyW2 = mkCreep("empty", "W2N1", 11, 10, { d: false, energy: 0 });
      mover.pos = { roomName: "W2N1", x: 10, y: 10 };
      g.Game = { creeps: { mover, empty: emptyW2 } };
      beginTraffic();
      mover.move(3);
      emptyW2.move(5);
      resolveTraffic();
      assert.deepEqual(emptyW2.moves, [5], "room change must reset stuck count so held stays false");
    });
  });

  describe("sites.ts levelAllows", () => {
    const g = global as any;
    let saved: Record<string, any> = {};

    beforeEach(() => {
      saved = {
        CONTROLLER_STRUCTURES: g.CONTROLLER_STRUCTURES,
        STRUCTURE_TOWER: g.STRUCTURE_TOWER,
        STRUCTURE_EXTENSION: g.STRUCTURE_EXTENSION,
        STRUCTURE_STORAGE: g.STRUCTURE_STORAGE,
        STRUCTURE_CONTAINER: g.STRUCTURE_CONTAINER,
        STRUCTURE_LINK: g.STRUCTURE_LINK,
        STRUCTURE_SPAWN: g.STRUCTURE_SPAWN,
        STRUCTURE_TERMINAL: g.STRUCTURE_TERMINAL,
        STRUCTURE_LAB: g.STRUCTURE_LAB,
        STRUCTURE_ROAD: g.STRUCTURE_ROAD,
        EXTENSION_ENERGY_CAPACITY: g.EXTENSION_ENERGY_CAPACITY,
        INVADERS_ENERGY_GOAL: g.INVADERS_ENERGY_GOAL,
        CREEP_LIFE_TIME: g.CREEP_LIFE_TIME,
        Game: g.Game
      };
      g.STRUCTURE_TOWER = "tower";
      g.STRUCTURE_EXTENSION = "extension";
      g.STRUCTURE_STORAGE = "storage";
      g.STRUCTURE_CONTAINER = "container";
      g.STRUCTURE_LINK = "link";
      g.STRUCTURE_SPAWN = "spawn";
      g.STRUCTURE_TERMINAL = "terminal";
      g.STRUCTURE_LAB = "lab";
      g.STRUCTURE_ROAD = "road";
      g.EXTENSION_ENERGY_CAPACITY = { 0: 50 };
      g.INVADERS_ENERGY_GOAL = 100000;
      g.CREEP_LIFE_TIME = 1500;
      g.CONTROLLER_STRUCTURES = {
        tower: { 3: 1 },
        extension: { 3: 10 },
        storage: { 3: 0 },
        terminal: { 3: 0 },
        lab: { 3: 0 },
        spawn: { 3: 1 }
      };
      g.Game = { rooms: {} };
    });

    afterEach(() => {
      Object.assign(g, saved);
    });

    it("counts openSites using s.pos.roomName even when s.room is undefined", () => {
      const graph: any = {
        roomName: "W1N1",
        rooms: { W1N1: { rcl: 3, energyCapacityAvailable: 800 } },
        built: { extension: 10, tower: 0 },
        openSites: [{ structureType: "tower", pos: { roomName: "W1N1", x: 25, y: 20 } }],
        sourceNodes: [],
        occupiedPositions: new Set(),
        containerPositions: new Set(),
        roadPositions: new Set(),
        hasStorage: false,
        raids: {},
        spawnNode: { id: "spawn:W1N1", room: "W1N1", x: 25, y: 25, spawns: [{}] },
        controllerNode: null,
        mineralNode: null,
        terminalNode: null
      };
      const placement: any = {
        extensions: [],
        sourceContainers: {},
        sourceLinks: {},
        towers: [{ structureType: "tower", x: 26, y: 20, forNodeId: "spawn:W1N1" }],
        spawns: []
      };
      const offers = offeredSites({ graph, placement, ops: [], budget: 800 });
      assert.isFalse(
        offers.some(s => s.structureType === "tower"),
        "existing tower site without s.room must block placing a second tower at RCL3"
      );
    });
  });
});
