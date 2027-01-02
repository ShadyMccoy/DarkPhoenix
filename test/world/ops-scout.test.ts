/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, runUntil, strangeSite } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { setGcl } = require("../sim/gridWorld");

const HOME = "W1N1";
const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));

const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps?.[c.name]?.job ?? "");
const crew = (sim: any, kind: string): any[] =>
  objects(sim).filter(o => o.type === "creep" && jobOf(sim, o).startsWith(`${kind}:`));

/** A row of rooms under fog, home in the second from the left. */
function row(botFile: string, others: Record<string, object[]>, level = 4) {
  const sim = new FastSim({ botFile, logConsole: false, fog: true });
  sim.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", _id: "home", x: 15, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(level >= 4 ? 20 : 5, { energy: 50, level })
  ]);
  for (const [name, things] of Object.entries(others)) sim.addRoom(name, OPEN, things);
  return sim;
}

const wild = (id: string): object[] => [
  { type: "controller", x: 25, y: 10 },
  { type: "source", _id: id, x: 35, y: 25 }
];

const LOOP_ERRORS = (sim: any): string[] => sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));

/** Keeps the spawn stocked: the only limit on hiring is what the bot wants. */
const stock = (sim: any): void => {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
};

describe("ops scout", function () {
  this.timeout(120000);
  const bot = opsBot("ops-scout");

  it("one MOVE-only scout sees every room its trails lead to, then no more are hired", () => {
    const sim = row(bot.file, { W2N1: wild("a"), W0N1: wild("b"), W3N1: wild("c"), W4N1: wild("d") });
    const hired = new Set<string>();
    const bodies = new Set<string>();
    const watch = (): void => {
      stock(sim);
      for (const c of crew(sim, "scout")) {
        hired.add(c.name);
        bodies.add(c.body.map((p: any) => p.type).join());
      }
    };
    const seen = (): boolean => ["W2N1", "W0N1", "W3N1", "W4N1"].every(r => sim.memoryData.opsRooms?.[r]?.seen > 0);
    assert.isTrue(
      runUntil(sim, 900, () => (watch(), seen())),
      `seen: ${JSON.stringify(sim.memoryData.opsRooms)}`
    );
    runFor(sim, 200, watch);
    assert.deepEqual([...bodies], ["move"]);
    assert.equal(hired.size, 1, "scouts hired");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("a free room three rooms away is found and claimed", () => {
    const sim = row(bot.file, { W2N1: [], W3N1: [], W4N1: wild("a") });
    setGcl(sim, 2);
    const claimed = (): boolean => objects(sim).some(o => o.type === "controller" && o.room === "W4N1" && o.user);
    assert.isTrue(runUntil(sim, 1500, () => (stock(sim), claimed())), "never claimed");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("a room in reach of two homes is looked at by one of them", () => {
    const OTHER = "W4N1";
    const sim = row(bot.file, { W2N1: wild("a"), W3N1: wild("b"), W0N1: wild("c"), W5N1: wild("d") });
    sim.addRoom(OTHER, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "other", x: 15, y: 25 },
      { type: "spawn", name: "Spawn2", x: 25, y: 25, energy: 300 },
      ...extensions(20, { energy: 50, level: 4 })
    ]);
    const looks = (): string[] => crew(sim, "scout").flatMap((c: any) => sim.memoryData.creeps[c.name].look ?? []);
    const seen = (): boolean => ["W2N1", "W3N1", "W0N1", "W5N1"].every(r => sim.memoryData.opsRooms?.[r]?.seen > 0);
    const doubled = new Set<string>();
    assert.isTrue(
      runUntil(sim, 900, () => {
        stock(sim);
        looks().forEach((r, i, all) => all.indexOf(r) !== i && doubled.add(r));
        return seen();
      }),
      `seen: ${JSON.stringify(sim.memoryData.opsRooms)}`
    );
    assert.deepEqual([...doubled], [], "rooms two scouts went to at once");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("a room nobody could see is mined once the scout has found its source", () => {
    const sim = row(bot.file, { W2N1: wild("remote") });
    assert.isTrue(
      runUntil(sim, 900, () => (stock(sim), crew(sim, "mine").some(c => jobOf(sim, c) === "mine:src:remote"))),
      "remote source never mined"
    );
  });

  it("a scout writes down each portal it sees, where it leads and when it closes, and gates to other shards apart", () => {
    const CLOSES = 30000;
    const portals = [
      { type: "portal", x: 5, y: 5, destination: { room: "W5N5", x: 20, y: 30 } },
      { type: "portal", x: 6, y: 5, destination: { room: "E5N5", x: 21, y: 31 }, decayTime: CLOSES },
      { type: "portal", x: 7, y: 5, destination: { shard: "shard1", room: "W0N0" } }
    ];
    const sim = row(bot.file, { W2N1: [...wild("a"), ...portals], W0N1: wild("b") });
    const looked = (room: string): any => sim.memoryData.opsRooms?.[room];
    assert.isTrue(runUntil(sim, 900, () => (stock(sim), looked("W2N1")?.seen > 0 && looked("W0N1")?.seen > 0)), "never seen");
    assert.deepEqual(looked("W2N1").portals, [
      { x: 5, y: 5, to: { room: "W5N5", x: 20, y: 30 } },
      { x: 6, y: 5, to: { room: "E5N5", x: 21, y: 31 }, closes: CLOSES }
    ]);
    assert.deepEqual(looked("W2N1").gates, [{ x: 7, y: 5, to: { shard: "shard1", room: "W0N0" } }]);
    assert.notProperty(looked("W0N1"), "portals");
    assert.notProperty(looked("W0N1"), "gates");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  const FAR = "E30N30";
  const twins = (): object[][] => [
    [{ type: "portal", x: 8, y: 25, destination: { room: FAR, x: 8, y: 25 } }],
    [{ type: "portal", x: 8, y: 25, destination: { room: "W2N1", x: 8, y: 25 } }]
  ];
  const throughPortal = (gcl: number): any => {
    const [here, there] = twins();
    const sim = row(bot.file, { W2N1: [{ type: "source", _id: "a", x: 35, y: 25 }, ...here], [FAR]: [...wild("far"), ...there] });
    setGcl(sim, gcl);
    return sim;
  };

  it("a scout walks through a portal as through any exit, and sees the room beyond", () => {
    const sim = throughPortal(1);
    const hired = new Set<string>();
    const watch = (): void => {
      stock(sim);
      for (const c of crew(sim, "scout")) hired.add(c.name);
    };
    assert.isTrue(runUntil(sim, 900, () => (watch(), sim.memoryData.opsRooms?.[FAR]?.seen > 0)), "never went through");
    assert.equal(hired.size, 1, "scouts hired");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("with nothing left to see, a scout leaves the portal instead of going back and forth", () => {
    const sim = throughPortal(1);
    assert.isTrue(runUntil(sim, 900, () => (stock(sim), sim.memoryData.opsRooms?.[FAR]?.seen > 0)), "never went through");
    runFor(sim, 100, () => stock(sim));
    const rooms = new Set<string>();
    runFor(sim, 50, () => {
      stock(sim);
      for (const c of crew(sim, "scout")) rooms.add(c.room);
    });
    assert.isAtMost(rooms.size, 1, `still moving: ${[...rooms].join()}`);
  });

  it("once the portal is gone, the room beyond is no longer in reach and nobody is sent there", () => {
    const sim = throughPortal(1);
    assert.isTrue(runUntil(sim, 900, () => (stock(sim), sim.memoryData.opsRooms?.W2N1?.portals)), "portal never seen");
    for (const o of objects(sim)) if (o.type === "portal") delete sim.roomObjects[o._id];
    runFor(sim, 600, () => stock(sim));
    assert.isUndefined(sim.memoryData.opsRooms?.W2N1?.portals);
    assert.isUndefined(sim.memoryData.opsRooms?.[FAR]?.seen);
    assert.isEmpty(crew(sim, "scout").filter(c => sim.memoryData.creeps[c.name].look === FAR));
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("a good room beyond a portal is claimed like a neighbour", () => {
    const sim = throughPortal(2);
    const claimed = (): boolean => objects(sim).some(o => o.type === "controller" && o.room === FAR && o.user);
    assert.isTrue(runUntil(sim, 1500, () => (stock(sim), claimed())), "never claimed");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("a scout that dies on the way is not rehired for the same room at once", () => {
    const sim = row(bot.file, { W2N1: wild("a") });
    const hired = new Set<string>();
    runFor(sim, 600, () => {
      stock(sim);
      for (const c of crew(sim, "scout")) {
        hired.add(c.name);
        if (c.x < 10) delete sim.roomObjects[c._id];
      }
    });
    assert.isAtLeast(hired.size, 1);
    assert.isAtMost(hired.size, 2, "scouts thrown away");
  });

  it("nothing is mined, reserved or claimed in a keeper room, another player's room, or one they reserved", () => {
    const keepers = [
      { type: "source", _id: "keeper", x: 35, y: 25 },
      { type: "keeperLair", x: 38, y: 25, user: "3", hits: 1, hitsMax: 1 }
    ];
    const theirs = [
      { type: "controller", x: 25, y: 10, user: "foe", level: 3 },
      { type: "source", _id: "theirs", x: 10, y: 25 }
    ];
    const sim = row(bot.file, { W2N1: keepers, W0N1: theirs });
    sim.users.foe = { _id: "foe", username: "foe" };
    setGcl(sim, 3);
    const jobs = new Set<string>();
    runFor(sim, 900, () => {
      stock(sim);
      for (const op of plan(sim, HOME)?.ops ?? []) if (/keeper|theirs|ctrl:/.test(op.id) && !/upgrade|spawn:/.test(op.id)) jobs.add(op.id);
    });
    assert.isAbove(sim.memoryData.opsRooms?.W2N1?.seen ?? 0, 0, "keeper room never scouted");
    assert.isAbove(sim.memoryData.opsRooms?.W0N1?.seen ?? 0, 0, "their room never scouted");
    const strayed = [...jobs].filter(j => !j.includes("->ctrl:") && !j.startsWith("haul:src:home"));
    assert.deepEqual(strayed, []);
  });

  it("a stranger's spawn site left in a room we claim does not keep ours out", () => {
    const sim = row(bot.file, { W2N1: wild("a") });
    setGcl(sim, 2);
    sim.users.foe = { _id: "foe", username: "foe" };
    sim.roomObjects.left = strangeSite("left", "W2N1");
    const marked = (): boolean => objects(sim).some(o => o.type === "constructionSite" && o.room === "W2N1" && o.user !== "foe");
    assert.isTrue(runUntil(sim, 1500, () => (stock(sim), marked())), "never marked its own");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("a room whose controller is walled in is passed over for a poorer one", () => {
    const walls = [-1, 0, 1].flatMap(dx =>
      [-1, 0, 1].filter(dy => dx !== 0 || dy !== 0).map(dy => ({ type: "constructedWall", x: 25 + dx, y: 10 + dy, hits: 1e6, hitsMax: 3e8 }))
    );
    const sim = row(bot.file, { W0N1: [...wild("a"), { type: "source", _id: "a2", x: 10, y: 25 }, ...walls], W2N1: wild("b") });
    setGcl(sim, 2);
    const claimed = (): any => objects(sim).find(o => o.type === "controller" && o.room !== HOME && o.user);
    const targets = new Set<string>();
    const watch = (): void => {
      stock(sim);
      for (const c of crew(sim, "claim")) targets.add(jobOf(sim, c));
    };
    assert.isTrue(runUntil(sim, 1500, () => (watch(), claimed())), `never claimed: ${[...targets].join()}`);
    assert.equal(claimed().room, "W2N1");
    assert.equal(targets.size, 1);
  });

  it("with GCL to spare, a neighbour is scouted and then claimed without any switch", () => {
    const sim = row(bot.file, { W2N1: wild("a") });
    setGcl(sim, 2);
    assert.isTrue(
      runUntil(sim, 1500, () => (stock(sim), objects(sim).some(o => o.type === "controller" && o.room === "W2N1" && o.user))),
      "never claimed"
    );
  });

  it("a scout from W8S26 reaches W10S26 through guarded W6S25 without getting stuck on the western wall", () => {
    const fs = require("fs");
    const path = require("path");
    const { lair, keeperSource } = require("../sim/keeperGym");
    const load = (room: string): { terrain: string[]; objects: any[] } =>
      JSON.parse(fs.readFileSync(path.resolve(__dirname, "../fixtures/real-rooms", `shard0-${room}.json`), "utf8"));
    const corridor = (sides: { n?: [number, number]; e?: [number, number]; s?: [number, number]; w?: [number, number] }): string[] =>
      Array.from({ length: 50 }, (_, y) =>
        Array.from({ length: 50 }, (_, x) => {
          if (y === 0) return sides.n && x >= sides.n[0] && x <= sides.n[1] ? "." : "#";
          if (y === 49) return sides.s && x >= sides.s[0] && x <= sides.s[1] ? "." : "#";
          if (x === 0) return sides.w && y >= sides.w[0] && y <= sides.w[1] ? "." : "#";
          if (x === 49) return sides.e && y >= sides.e[0] && y <= sides.e[1] ? "." : "#";
          return ".";
        }).join("")
      );
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    const w8s26 = load("W8S26");
    const w8s25 = load("W8S25");
    const w7s25 = load("W7S25");
    const w6s25 = load("W6S25");
    const w7s25NoSouth = w7s25.terrain.map((r, y) => (y === 49 ? "#".repeat(50) : r));
    const w6s25NoSouth = w6s25.terrain.map((r, y) => (y === 49 ? "#".repeat(50) : r));
    const w6Guards = w6s25.objects
      .filter(o => o.type === "keeperLair" || o.type === "source" || o.type === "mineral")
      .map(o => ({ x: o.x, y: o.y }));
    const place = ({ attributes, ...o }: any): any => ({ ...o, ...attributes });

    sim.addRoom("W8S26", w8s26.terrain, [
      ...w8s26.objects.map(place),
      { type: "creep", name: "scout_w8s26", body: [{ type: "move", hits: 100 }], x: 25, y: 28 }
    ]);
    sim.addRoom("W8S25", w8s25.terrain, w8s25.objects.map(place));
    sim.addRoom("W7S25", w7s25NoSouth, [
      ...w7s25.objects.map(o => {
        const p = place(o);
        return p.type === "controller" ? { ...p, owned: true, level: 4, progress: 0 } : p;
      }),
      { type: "spawn", name: "Spawn1", x: 13, y: 34, energy: 300 }
    ]);
    sim.addRoom(
      "W6S25",
      w6s25NoSouth,
      w6s25.objects.map(o => {
        const p = place(o);
        if (p.type === "keeperLair") return lair(p.x, p.y);
        if (p.type === "source") return keeperSource(p.x, p.y);
        return p;
      })
    );
    sim.addRoom("W6S24", corridor({ s: [3, 5], w: [20, 30] }), []);
    sim.addRoom("W7S24", corridor({ e: [20, 30], w: [20, 30] }), []);
    sim.addRoom("W8S24", corridor({ e: [20, 30], w: [20, 30] }), []);
    sim.addRoom("W9S24", corridor({ e: [20, 30], w: [20, 30] }), []);
    sim.addRoom("W10S24", corridor({ e: [20, 30], s: [20, 30] }), []);
    sim.addRoom("W10S25", corridor({ n: [20, 30], s: [20, 30] }), []);
    sim.addRoom("W10S26", corridor({ n: [20, 30] }), wild("target10"));

    sim.memoryData.creeps = {
      scout_w8s26: { job: "scout:W7S25", opRoom: "W7S25", look: "W10S26" }
    };
    sim.memoryData.opsRooms = {
      W8S26: { seen: 1 },
      W8S25: { seen: 1 },
      W7S25: { seen: 1 },
      W6S25: { seen: 1, guards: w6Guards },
      W6S24: { seen: 1 },
      W7S24: { seen: 1 },
      W8S24: { seen: 1 },
      W9S24: { seen: 1 },
      W10S24: { seen: 1 },
      W10S25: { seen: 1 }
    };

    let stuckTicks = 0;
    const hitScouts = new Set<string>();
    const done = runUntil(sim, 700, () => {
      stock(sim);
      for (const c of crew(sim, "scout")) {
        if (c.hits < c.hitsMax) hitScouts.add(c.name);
        if (c.room === "W8S26" && c.x <= 2) {
          stuckTicks++;
        }
      }
      return (sim.memoryData.opsRooms?.W10S26?.seen ?? 0) > 0;
    });
    assert.equal(stuckTicks, 0, `scout pinned on western wall of W8S26 for ${stuckTicks} ticks`);
    assert.isTrue(done, `never saw W10S26; opsRooms=${JSON.stringify(Object.keys(sim.memoryData.opsRooms ?? {}))}`);
    assert.deepEqual([...hitScouts], [], "scout took keeper hits");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });
});
