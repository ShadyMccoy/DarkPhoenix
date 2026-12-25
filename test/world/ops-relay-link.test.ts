import { assert } from "chai";
import { extensions, objects, opsBot, rangeTo, runFor, runUntil, towers } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../../test/sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 24 };
const CTRL = { x: 25, y: 8 };
const SOURCES = [
  { x: 20, y: 29 },
  { x: 9, y: 19 },
  { x: 43, y: 36 }
];

const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => {
    if (x % 49 === 0 || y % 49 === 0) return "#";
    if (x === 33 && y >= 24 && y <= 41) return "#";
    if (x >= 13 && x <= 18 && y >= 18 && y <= 22) return "~";
    return ".";
  }).join("")
);

/** Extensions on the checkerboard rings around the spawn, clear of every reserved tile. */
function ringExtensions(): object[] {
  const reserved = new Set<string>();
  const reserve = (x: number, y: number) => reserved.add(`${x},${y}`);
  reserve(SPAWN.x, SPAWN.y);
  reserve(SPAWN.x, SPAWN.y + 2);
  reserve(SPAWN.x, SPAWN.y - 2);
  reserve(CTRL.x, CTRL.y);
  reserve(CTRL.x, CTRL.y + 2);
  reserve(CTRL.x + 1, CTRL.y + 2);
  for (const s of SOURCES) for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) reserve(s.x + dx, s.y + dy);
  const out: object[] = [];
  for (let r = 1; r <= 14 && out.length < 50; r++) {
    for (let x = SPAWN.x - r; x <= SPAWN.x + r && out.length < 50; x++) {
      for (let y = SPAWN.y - r; y <= SPAWN.y + r && out.length < 50; y++) {
        if (Math.max(Math.abs(x - SPAWN.x), Math.abs(y - SPAWN.y)) !== r) continue;
        if ((x + y) % 2 !== 0 || reserved.has(`${x},${y}`) || TERRAIN[y][x] !== ".") continue;
        out.push({ type: "extension", x, y, level: 7, energy: 100 });
      }
    }
  }
  return out;
}

/** The audit's rcl7:3src-haul room: three hauled sources with containers, a far one behind a wall, no links yet. */
function world(botFile: string) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(ROOM, TERRAIN, [
    { type: "controller", ...CTRL, owned: true, level: 7, progress: 0 },
    ...SOURCES.map(s => ({ type: "source", ...s })),
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "storage", x: SPAWN.x, y: SPAWN.y + 2, energy: 5000 },
    ...ringExtensions(),
    ...towers(7),
    ...SOURCES.map(s => ({ type: "container", x: s.x + (s.x < SPAWN.x ? 1 : -1), y: s.y })),
    { type: "container", x: CTRL.x, y: CTRL.y + 2 }
  ]);
  return sim;
}

describe("ops relay link beside a linked source", function () {
  this.timeout(120000);
  const bot = opsBot("ops-relay-link");

  it("a source with its own link gets no second one, and every source stays mined", () => {
    const sim = world(bot.file);
    let most = 0;
    let crowded = "";
    const watch = () => {
      const links = objects(sim).filter(
        o => o.type === "link" || (o.type === "constructionSite" && o.structureType === "link")
      );
      for (const s of SOURCES) {
        const near = links.filter(l => rangeTo(l, s) <= 2);
        if (near.length > most) {
          most = near.length;
          crowded = `${s.x},${s.y}: ${near.map(l => `${l.x},${l.y}`).join(" ")}`;
        }
      }
    };
    runFor(sim, 2000, watch);
    sim.resetAudit(ROOM);
    runFor(sim, 1000, watch);
    const audit = sim.getEnergyAudit(ROOM);
    assert.isAtMost(most, 1, `links crowd one source (${crowded})`);
    assert.isBelow(audit.unminedGap / audit.potential, 0.05, "a source sat unmined");
    assert.isAtLeast(audit.upgraded / audit.potential, 0.6, "steady-state CP efficiency regressed");
    assert.equal(sim.errors.length, 0);
  });

  it("walks around a range-1 source link onto the open adjacent mining spot", () => {
    const terrain = Array.from({ length: 50 }, (_, y) =>
      Array.from({ length: 50 }, (_, x) => {
        if (x % 49 === 0 || y % 49 === 0) return "#";
        if (x === 24 && y === 34) return "#";
        return ".";
      }).join("")
    );
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, terrain, [
      { type: "controller", x: 25, y: 8, owned: true, level: 5, progress: 0 },
      { type: "link", x: 25, y: 10 },
      { type: "spawn", name: "Spawn1", x: 25, y: 20, energy: 300 },
      { type: "storage", x: 25, y: 22, energy: 5000 },
      { type: "source", x: 25, y: 35 },
      { type: "link", x: 25, y: 34 },
      ...extensions(20, { level: 5, energy: 50 })
    ]);
    const fed = runUntil(sim, 250, () =>
      objects(sim).some(o => o.type === "link" && (o.store?.energy ?? 0) > 0)
    );
    assert.isTrue(fed, "miner never fed the range-1 source link");
    assert.equal(sim.errors.length, 0);
  });
});
