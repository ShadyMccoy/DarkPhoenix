import { assert } from "chai";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";
import { fillerBody } from "../../src/sizing";
import { BORDERED_TERRAIN, objects, opsBot, rangeTo } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 10 };
const SOURCES = [
  { x: 15, y: 20 },
  { x: 38, y: 35 }
];
const SRC0_CONT = { x: 16, y: 20 };

interface Tile {
  x: number;
  y: number;
}

const bodyOf = (parts: Record<string, number>): string[] => {
  const out: string[] = [];
  for (const [k, n] of Object.entries(parts)) for (let i = 0; i < n; i++) out.push(k);
  return out;
};

function lineTo(from: Tile, to: Tile): Tile[] {
  const tiles: Tile[] = [];
  let { x, y } = from;
  for (;;) {
    x += Math.sign(to.x - x);
    y += Math.sign(to.y - y);
    if (x === to.x && y === to.y) return tiles;
    tiles.push({ x, y });
  }
}

function layout(): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (BORDERED_TERRAIN[y][x] === "#" ? 1 : 0) }) }
  };
  try {
    return computeRoomPlacement({
      roomName: "core-filler-trunk-layout",
      spawnNode: { id: "spawn", ...SPAWN, stores: [] },
      controllerNode: { id: "ctrl", ...CTRL },
      sourceNodes: SOURCES.map((s, i) => ({ id: `s${i}`, room: "core-filler-trunk-layout", ...s })),
      occupiedPositions: new Set<number>(),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

describe("ops core filler trunk clearance", function () {
  this.timeout(120000);
  const bot = opsBot("ops-core-filler-trunk");

  it("keeps idle full fillers off the paved roadHaul trunk so roadHaul delivers without blocking or overflowing", () => {
    const pl = layout();
    const sac0 = pl.sacs[0];
    const bank = pl.storage!;
    const mouth = sac0.path[sac0.mouth];
    const p0 = sac0.path[0];
    const exts = pl.extensions.slice(0, 60);
    const extraSpawns = pl.spawns.filter(s => s.x !== SPAWN.x || s.y !== SPAWN.y).slice(0, 2);
    const fBody = fillerBody(12900, 12900)!;
    const fParts = bodyOf({ carry: fBody.carry, move: fBody.move });
    const fullE = fBody.carry * 50;

    // Pave src0 container -> mouth -> p0 -> bank so sacs[0] mouth/entry lie on the roadHaul trunk.
    const trunkRoads = [...lineTo(SRC0_CONT, mouth), mouth, ...lineTo(mouth, bank)];
    const occ = new Set<string>([
      `${SPAWN.x},${SPAWN.y}`,
      `${bank.x},${bank.y}`,
      `${SRC0_CONT.x},${SRC0_CONT.y}`,
      ...extraSpawns.map(s => `${s.x},${s.y}`),
      ...exts.map(e => `${e.x},${e.y}`)
    ]);
    const roads = trunkRoads.filter(
      (r, i, arr) => !occ.has(`${r.x},${r.y}`) && arr.findIndex(q => q.x === r.x && q.y === r.y) === i
    );
    const roadSet = new Set(roads.map(r => `${r.x},${r.y}`));
    assert.isTrue(roadSet.has(`${mouth.x},${mouth.y}`), "expected sacs[0].mouth on the paved trunk");
    assert.isTrue(roadSet.has(`${p0.x},${p0.y}`), "expected sacs[0].path[0] on the paved trunk");

    // Funnel the roadHaul corridor through mouth & p0 with flanking walls (preserving clean non-road core park tiles).
    const trunkSet = new Set([`${mouth.x},${mouth.y}`, `${p0.x},${p0.y}`]);
    const flankWallTiles: Tile[] = [];
    for (const [wx, wy] of [
      [mouth.x, mouth.y - 1],
      [mouth.x + 1, mouth.y],
      [p0.x + 1, p0.y]
    ]) {
      const k = `${wx},${wy}`;
      if (!occ.has(k) && !roadSet.has(k) && !trunkSet.has(k) && rangeTo({ x: wx, y: wy }, bank) > 1) {
        flankWallTiles.push({ x: wx, y: wy });
      }
    }
    const wallSet = new Set(flankWallTiles.map(w => `${w.x},${w.y}`));
    const terrain = BORDERED_TERRAIN.map((row, y) =>
      row
        .split("")
        .map((ch, x) => (wallSet.has(`${x},${y}`) ? "#" : ch))
        .join("")
    );

    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, terrain, [
      { type: "controller", ...CTRL, owned: true, level: 8, progress: 0 },
      { _id: "s0", type: "source", ...SOURCES[0] },
      { _id: "s1", type: "source", ...SOURCES[1] },
      { type: "container", ...SRC0_CONT, energy: 1900, freezeDecay: true },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      ...extraSpawns.map((s, i) => ({ type: "spawn", name: `Spawn${i + 2}`, x: s.x, y: s.y, energy: 300 })),
      { type: "storage", x: bank.x, y: bank.y, energy: 50000 },
      ...exts.map(t => ({ type: "extension", x: t.x, y: t.y, level: 8, energy: 200 })),
      ...roads.map(r => ({ type: "road", x: r.x, y: r.y })),
      { type: "creep", name: "mine0", x: SRC0_CONT.x, y: SRC0_CONT.y, body: bodyOf({ work: 5, move: 1 }), energy: 0 },
      { type: "creep", name: "rh0", x: SRC0_CONT.x + 1, y: SRC0_CONT.y, body: bodyOf({ carry: 6, move: 3 }), energy: 0 },
      // Seed 3 full idle fillers right on the trunk / bank edge as seen at RCL7-8.
      { type: "creep", name: "f0", x: mouth.x, y: mouth.y, body: fParts, energy: fullE },
      { type: "creep", name: "f1", x: p0.x, y: p0.y, body: fParts, energy: fullE },
      { type: "creep", name: "f2", x: bank.x, y: bank.y - 1, body: fParts, energy: fullE }
    ]);
    for (const sp of objects(sim).filter(o => o.type === "spawn")) {
      sp.spawning = { name: `busy_${sp.name}`, needTime: 300, remainingTime: 300 };
    }
    sim.memoryData.creeps = {
      mine0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      rh0: { job: `roadHaul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false },
      f1: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false },
      f2: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false }
    };

    let blockedOnTrunk = 0;
    let fillerOnRoadAfterSettle = 0;
    let maxPileEnergy = 0;
    const origProcess = sim._processRooms.bind(sim);
    let tickIdx = 0;
    sim._processRooms = function (intentList: Record<string, any>) {
      tickIdx++;
      const rh = objects(sim).find(o => o.type === "creep" && o.name === "rh0");
      const prePos = rh ? { x: rh.x, y: rh.y, fat: rh.fatigue || 0 } : null;
      const moveIntent = rh && intentList[rh._id]?.move;
      origProcess(intentList);
      if (prePos && moveIntent && prePos.fat === 0) {
        const after = objects(sim).find(o => o.type === "creep" && o.name === "rh0");
        if (after && after.x === prePos.x && after.y === prePos.y && rangeTo(after, bank) <= 4) {
          blockedOnTrunk++;
        }
      }
      if (tickIdx > 5) {
        for (const f of objects(sim).filter(o => o.type === "creep" && o.name.startsWith("f"))) {
          if (roadSet.has(`${f.x},${f.y}`)) fillerOnRoadAfterSettle++;
        }
      }
      const pileAtCont = objects(sim)
        .filter(o => o.type === "energy" && o.x === SRC0_CONT.x && o.y === SRC0_CONT.y)
        .reduce((s, p) => s + (p.energy ?? 0), 0);
      if (pileAtCont > maxPileEnergy) maxPileEnergy = pileAtCont;
    };

    for (let t = 0; t < 250; t++) sim.tick();

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAtMost(
      blockedOnTrunk,
      2,
      `roadHaul blocked on core trunk ${blockedOnTrunk}/250 ticks (fillerOnRoadAfterSettle=${fillerOnRoadAfterSettle}, maxPile=${maxPileEnergy})`
    );
    assert.equal(
      fillerOnRoadAfterSettle,
      0,
      `idle fillers stayed on paved road tiles ${fillerOnRoadAfterSettle} creep-ticks after settle`
    );
    assert.isAtMost(
      maxPileEnergy,
      200,
      `src0 container overflowed to ${maxPileEnergy}e ground pile due to trunk congestion`
    );
  });
});
