import { BORDERED_TERRAIN, SimObject, extensions, objects, opsBot, plan, runFor, runUntil, towers } from "../sim/opsWorld";
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const NEXT = "W2N1";
const SPOT = { x: 40, y: 20 };
const open = (sides: string): string[] =>
  BORDERED_TERRAIN.map((row, y) => {
    const door = y > 20 && y < 29;
    return `${door && sides.includes("w") ? "." : "#"}${row.slice(1, 49)}${door && sides.includes("e") ? "." : "#"}`;
  });

const RESERVED = { user: "them", endTime: 100000 };
const container = { type: "container", ...SPOT, energy: 2000, freezeDecay: true };
const source = { type: "source", x: 41, y: 20 };
const pile = (amount: number): object => ({ type: "energy", resourceType: "energy", ...SPOT, energy: amount });

function world(botFile: string, there: object[], reservation: object | null = RESERVED): any {
  const sim = new FastSim({ botFile, logConsole: false, fog: true });
  sim.users.them = { _id: "them", username: "them" };
  sim.addRoom(HOME, open("w"), [
    { type: "controller", x: 25, y: 8, owned: true, level: 4 },
    { type: "source", x: 30, y: 30 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 27, energy: 50000 },
    ...towers(4),
    ...extensions(20, { energy: 50 })
  ]);
  sim.addRoom(NEXT, open("e"), [
    { type: "controller", x: 10, y: 8, ...(reservation ? { reservation } : {}) },
    ...there
  ]);
  return sim;
}

const op = (sim: any): any => plan(sim, HOME)?.ops.find((o: any) => o.kind === "scavenge");
const crew = (sim: any): SimObject[] =>
  objects(sim).filter(o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job === `scavenge:${NEXT}`);
/** A look at the room, which a scout gives sooner or later. */
const look = (sim: any): void => {
  sim.addRoomObjects(NEXT, [
    { type: "creep", name: "eye", body: ["move"], x: 30, y: 25, memory: {} }
  ]);
  sim.memoryData.creeps = { ...sim.memoryData.creeps, eye: { job: `scout:${HOME}`, opRoom: HOME } };
};

/** Energy that left the room in our creeps' hands. */
function carriedHome(sim: any, ticks: number, watch?: () => void): number {
  const held = new Map<string, number>();
  let home = 0;
  runFor(sim, ticks, () => {
    if (watch) watch();
    for (const c of crew(sim)) {
      const now = c.store?.energy ?? 0;
      if (c.room === HOME) home += Math.max(0, (held.get(c.name) ?? 0) - now);
      held.set(c.name, now);
    }
  });
  return home;
}

describe("ops scavenge: energy nobody carries home is ours to fetch", function () {
  this.timeout(300000);
  const bot = opsBot("ops-scavenge");

  const FINDS: [string, object[], object | null, number][] = [
    ["a container in a room another player reserves", [source, container], RESERVED, 1500],
    ["a pile", [{ ...pile(4000) }], RESERVED, 1500],
    ["a storage left behind", [{ type: "storage", ...SPOT, user: "them", energy: 20000 }], null, 3000],
    ["a terminal left behind", [{ type: "terminal", ...SPOT, user: "them", energy: 20000 }], null, 3000]
  ];
  for (const [what, there, reservation, least] of FINDS) {
    it(`${what} is emptied into the home storage`, () => {
      const sim = world(bot.file, there, reservation);
      look(sim);
      assert.isAtLeast(carriedHome(sim, 1200), least);
      assert.equal(sim.errors.length, 0, sim.errors[0]);
    });
  }

  const LEFT: [string, object[], object | null][] = [
    ["a container with less in it than a hauler costs", [source, { ...container, energy: 300 }], RESERVED],
    ["a storage under another player's rampart", [
      { type: "storage", ...SPOT, user: "them", energy: 20000 },
      { type: "rampart", ...SPOT, user: "them", hits: 1e6 }
    ], null]
  ];
  for (const [what, there, reservation] of LEFT) {
    it(`${what} is left alone`, () => {
      const sim = world(bot.file, there, reservation);
      look(sim);
      assert.isFalse(runUntil(sim, 300, () => op(sim)));
      assert.isDefined(sim.memoryData.opsRooms?.[NEXT]?.seen, "never saw the room");
    });
  }

  it("a pile on a full container promises more than what lies there: the source behind it", () => {
    const rateOf = (there: object[]): number => {
      const sim = world(bot.file, there);
      look(sim);
      assert.isTrue(runUntil(sim, 300, () => op(sim)), "no op");
      return op(sim).inputs.supply.rate;
    };
    const full = rateOf([source, container]);
    const over = rateOf([source, container, pile(500)]);
    assert.isAbove(over, full + 5);
  });

  it("once the room is dry its hauler takes another job", () => {
    const sim = world(bot.file, [source, container]);
    look(sim);
    const names = new Set<string>();
    assert.isTrue(
      runUntil(sim, 1200, () => {
        for (const c of crew(sim)) names.add(c.name);
        return names.size > 0 && crew(sim).length === 0;
      }),
      "still scavenging"
    );
    const old = objects(sim).filter(o => o.type === "creep" && names.has(o.name));
    assert.isNotEmpty(old, "died on the job");
    for (const c of old) assert.match(sim.memoryData.creeps[c.name].job, /^(haul|roadHaul|fill)/);
  });

  for (const [when, left] of [
    ["while there is more to fetch", 20000],
    ["when hardly anything is left", 400]
  ] as [string, number][]) {
    it(`a hauler too old for another trip is recycled, ${when}`, () => {
      const sim = world(bot.file, [{ type: "storage", _id: "find", ...SPOT, user: "them", energy: 20000 }], null);
      look(sim);
      let came: SimObject | undefined;
      const unloaded = (): SimObject | undefined => {
        came = came ?? crew(sim).find(c => c.room === HOME && c.store.energy > 0 && sim.memoryData.creeps[c.name].d);
        return came && !sim.roomObjects[came._id].store.energy ? came : undefined;
      };
      assert.isTrue(runUntil(sim, 900, unloaded), "nothing came home");
      sim.roomObjects.find.store.energy = left;
      const old = sim.roomObjects[came!._id];
      old.ageTime = sim.gameTime + 90;
      const grave = (): SimObject | undefined =>
        objects(sim).find(o => o.type === "tombstone" && o.creepName === old.name);
      assert.isTrue(runUntil(sim, 85, grave), "it stood about until it died");
      assert.isAtMost(Math.max(Math.abs(grave()!.x - 25), Math.abs(grave()!.y - 25)), 1);
    });
  }

  it("a player who shoots our hauler is a foe, and nobody goes back while the shooter is about", () => {
    const sim = world(bot.file, [source, container, pile(3000)]);
    look(sim);
    assert.isTrue(runUntil(sim, 900, () => crew(sim).some(c => c.room === NEXT && c.x < 45)), "nobody came");
    assert.isUndefined(sim.memoryData.opsFoes?.them, "a foe before the first shot");
    const victim = crew(sim).find(c => c.room === NEXT)!;
    sim.addRoomObjects(NEXT, [
      { type: "creep", name: "g", body: ["ranged_attack", "move"], x: victim.x - 2, y: victim.y, user: "them" }
    ]);
    sim.strangers = () => ({ rangedAttack: { id: victim._id } });
    runFor(sim, 2);
    sim.strangers = null;
    assert.isDefined(sim.memoryData.opsFoes?.them, "not a foe");
    runFor(sim, 80);
    assert.isEmpty(crew(sim).filter(c => c.room === NEXT), "still in the room");
    let back = 0;
    runFor(sim, 300, () => (back += crew(sim).filter(c => c.room === NEXT).length));
    assert.equal(back, 0, "went back");
  });
});
