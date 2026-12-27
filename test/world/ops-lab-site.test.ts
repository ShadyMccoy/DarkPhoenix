import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
/* eslint-disable @typescript-eslint/no-var-requires */
const { layout, loadPlacement, realRooms, range } = require("../../scripts/lab-layouts");
const { runLabStrip } = require("../sim/labWorld");

interface Tile {
  x: number;
  y: number;
}

const key = (t: Tile): string => `${t.x},${t.y}`;
const RCL8_EXTENSIONS = 60;

/** Tiles a creep can walk to from `from` with everything in `solid` built. */
function walkable(terrain: string[], solid: Set<string>, from: Tile): Set<string> {
  const seen = new Set([key(from)]);
  const queue = [from];
  for (const at of queue) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const next = { x: at.x + dx, y: at.y + dy };
        if (next.x < 0 || next.y < 0 || next.x > 49 || next.y > 49) continue;
        if (terrain[next.y][next.x] === "#" || solid.has(key(next)) || seen.has(key(next))) continue;
        seen.add(key(next));
        queue.push(next);
      }
    }
  }
  return seen;
}

function assertLayout(room: any, made: any): void {
  const { placement: p, spawn, sources, controller } = made;
  const where = `${room.shard}-${room.room} spawn ${key(spawn)}`;
  const { posts, access } = p.labSite;
  const solid: Tile[] = [
    spawn,
    p.storage,
    p.spawnLink,
    p.terminal,
    ...p.labs,
    ...p.extensions,
    ...p.spawns,
    p.controllerLink,
    ...Object.values(p.sourceLinks),
    ...sources,
    controller
  ].filter(Boolean) as Tile[];
  const built = new Set(solid.map(key));
  assert.equal(built.size, solid.length, `${where}: two structures on one tile`);
  for (const t of [...p.labs, p.terminal]) assert.notEqual(room.terrain[t.y][t.x], "#", `${where}: built in a wall`);
  for (const t of [...posts, ...access]) assert.isFalse(built.has(key(t)), `${where}: walkway built over`);
  for (const l of p.labs)
    assert.isTrue(
      posts.some((t: Tile) => range(t, l) <= 1),
      `${where}: lab out of reach`
    );
  assert.isAtMost(range(posts[0], p.terminal), 1, where);
  for (const l of p.labs.slice(2)) {
    for (const feeder of p.labs.slice(0, 2)) assert.isAtMost(range(l, feeder), 2, `${where}: lab cannot react`);
  }
  const reach = walkable(room.terrain, new Set([...built].filter(k => k !== key(p.storage))), p.storage);
  for (const t of posts) assert.isTrue(reach.has(key(t)), `${where}: tender cannot get in`);
  assert.isAtLeast(p.extensions.length, RCL8_EXTENSIONS, where);
}

describe("ops lab site: real rooms", function () {
  this.timeout(60000);
  const place = loadPlacement();
  const rooms: any[] = realRooms();
  const roomCalled = (name: string): any => rooms.find(r => r.room === name);

  it("every captured room fits ten labs with its terminal, 60 extensions and a way in", () => {
    assert.isAtLeast(rooms.length, 30);
    for (const room of rooms) {
      const made = layout(place, room);
      assert.lengthOf(made.placement.labs, 10, room.room);
      assertLayout(room, made);
    }
  });

  const CRAMPED = [
    { room: "W17N2", spawn: { x: 7, y: 43 } },
    { room: "W1N6", spawn: { x: 24, y: 11 } },
    { room: "W29N7", spawn: { x: 13, y: 23 } },
    { room: "W21N9", spawn: { x: 11, y: 34 } },
    { room: "W17N2", spawn: { x: 16, y: 26 } }
  ];
  for (const { room, spawn } of CRAMPED) {
    it(`${room}, spawn in a pocket at ${key(spawn)}: labs and terminal still fit`, () => {
      const made = layout(place, roomCalled(room), { spawn });
      assert.isNull(made.placement.tellerPost, "this spawn was meant to be cramped");
      assert.isAtLeast(made.placement.labs.length, 7);
      assertLayout(roomCalled(room), made);
    });
  }

  it("nothing moves when the plan is recomputed with everything standing", () => {
    for (const [name, spawn] of [["W2N6"], ["W3N5"], ["W1N6", { x: 24, y: 11 }]] as [string, Tile?][]) {
      const room = roomCalled(name);
      const { placement: first, spawn: at } = layout(place, room, { spawn });
      const pos = (t: Tile): any => ({ pos: { x: t.x, y: t.y } });
      const obstacles = [
        ...first.extensions.slice(0, 40),
        ...first.labs,
        first.terminal,
        first.storage,
        first.spawnLink
      ];
      const again = layout(place, room, {
        spawn: at,
        obstacles,
        stores: [{ structureType: "storage", ...pos(first.storage) }],
        link: pos(first.spawnLink),
        labs: first.labs,
        terminal: first.terminal
      }).placement;
      assert.sameMembers(again.labs.map(key), first.labs.map(key), name);
      assert.equal(key(again.terminal), key(first.terminal), name);
      assert.equal(key(again.storage), key(first.storage), name);
      assert.deepEqual(again.extensions.map(key), first.extensions.map(key), name);
    }
  });
});

describe("ops lab site: the planned labs run", function () {
  this.timeout(120000);
  const bot = opsBot("ops-lab-site", "test/sim/labBot.ts");
  const place = loadPlacement();
  const SITE_ROOMS = ["W8S26", "W2N6", "W8N2", "W3N4"];
  let strip: { errors: string[]; results: any[] } | null = null;
  const ensureStrip = () => {
    if (!strip) {
      const allRooms = realRooms();
      const specs = SITE_ROOMS.map(name => {
        const room = allRooms.find((r: any) => r.room === name);
        const { placement: p, spawn } = layout(place, room);
        return {
          stamp: p.labSite,
          target: "XLH2O",
          batch: 1000,
          ticks: 5000,
          warmup: 200,
          terrain: room.terrain,
          spawn,
          extensions: p.extensions.slice(0, RCL8_EXTENSIONS).map(({ x, y }: Tile) => ({ x, y }))
        };
      });
      strip = runLabStrip(bot.file, specs);
    }
    return strip!;
  };

  for (let i = 0; i < SITE_ROOMS.length; i++) {
    const name = SITE_ROOMS[i];
    it(`${name}: ten labs on its own terrain, among its extensions, react over 97% of the time`, () => {
      const ran = ensureStrip();
      const r = ran.results[i];
      assert.deepEqual(r.failures.slice(0, 3), []);
      assert.deepEqual(ran.errors.slice(0, 1), []);
      assert.isAbove(r.busy, 0.97);
    });
  }
});
