/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";
import { Survey, bestSite, paybackTicks, propose, spawnGainEt } from "../../src/ops/sites";
import { SPAWN_RATE } from "../../src/primitives";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CONTROLLER_STRUCTURES, EXTENSION_ENERGY_CAPACITY } = require("@screeps/common/lib/constants");

interface Tile {
  x: number;
  y: number;
}

const range = (a: Tile, b: Tile): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const key = (t: Tile): string => `${t.x},${t.y}`;
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 8 };
const SOURCE = { x: 40, y: 25 };

let rooms = 0;

function place(walls: string[] = [], standing: Tile[] = []): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  const name = `W${rooms++}N7`;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (walls.includes(`${x},${y}`) ? 1 : 0) }) }
  };
  const node = (id: string, t: Tile) => ({ id, ...t, room: name });
  try {
    return computeRoomPlacement({
      roomName: name,
      spawnNode: {
        ...node("spawn", SPAWN),
        stores: [],
        spawns: [SPAWN, ...standing].map(pos => ({ pos }))
      },
      controllerNode: node("ctrl", CTRL),
      sourceNodes: [node("src", SOURCE)],
      occupiedPositions: new Set(standing.map(t => t.x * 50 + t.y)),
      obstaclePositions: new Set([SPAWN, ...standing].map(t => t.x * 50 + t.y)),
      containerPositions: new Set<number>(),
      openSites: []
    } as any);
  } finally {
    g.Game = saved;
  }
}

function solidTiles(p: RoomPlacement): Set<string> {
  const solid = new Set<string>([key(SPAWN), key(CTRL), key(SOURCE)]);
  for (const t of [p.storage, p.spawnLink, p.terminal, p.tellerPost, p.controllerLink, ...Object.values(p.sourceLinks)]) {
    if (t) solid.add(key(t));
  }
  for (const t of p.extensions) solid.add(key(t));
  for (const t of p.towers) solid.add(key(t));
  return solid;
}

describe("spawn sites: placement", () => {
  it("reserves two spawn tiles clear of the core, the sacs, links and containers", () => {
    const p = place();
    assert.lengthOf(p.spawns, 2);
    const taken = solidTiles(p);
    for (const t of [p.controllerContainer, ...Object.values(p.sourceContainers)]) if (t) taken.add(key(t));
    for (const sac of p.sacs) for (const t of sac.path) taken.add(key(t));
    for (const s of p.spawns) {
      assert.equal(s.structureType, "spawn");
      assert.isFalse(taken.has(key(s)), `spawn on a planned tile ${key(s)}`);
      assert.isAbove(range(s, SPAWN), 1, "beside the first spawn");
      assert.isAbove(range(s, CTRL), 3, "inside the upgraders' ring");
      assert.isAbove(range(s, SOURCE), 2, "inside the miners' ring");
    }
    assert.isAbove(range(p.spawns[0], p.spawns[1]), 1, "the two new spawns touch");
  });

  it("leaves a newborn at least three open tiles to step onto", () => {
    const p = place();
    const solid = solidTiles(p);
    for (const s of p.spawns) solid.add(key(s));
    for (const s of p.spawns) {
      let open = 0;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if ((dx || dy) && !solid.has(`${s.x + dx},${s.y + dy}`)) open++;
        }
      }
      assert.isAtLeast(open, 3, `spawn at ${key(s)} boxed in`);
    }
  });

  it("keeps the planned towers off the new spawns and the tiles their creeps are born onto", () => {
    const p = place();
    assert.isAtLeast(p.towers.length, 6);
    for (const t of p.towers) for (const s of p.spawns) assert.isAbove(range(t, s), 1, `tower ${key(t)} at ${key(s)}`);
  });

  it("sits near the bank, not across the room", () => {
    const p = place();
    for (const s of p.spawns) assert.isAtMost(range(s, p.storage!), 10, `spawn at ${key(s)} far from the bank`);
  });

  it("keeps a standing second spawn and the rest of the layout on recompute", () => {
    const first = place();
    const again = place([], [first.spawns[0]]);
    assert.deepEqual(key(again.spawns[0]), key(first.spawns[0]));
    assert.deepEqual(again.extensions.map(key), first.extensions.map(key));
    assert.deepEqual([again.storage, again.spawnLink, again.terminal].map(t => key(t!)), [first.storage, first.spawnLink, first.terminal].map(t => key(t!)));
    assert.notEqual(key(again.spawns[1]), key(again.spawns[0]));
  });
});

const op = (kind: string, score: { parts?: number; energy?: number; mined?: number; control?: number }, src = "") =>
  ({
    kind,
    id: `${kind}:${src}`,
    inputs: { sourceNodeId: src },
    score: {
      gives: [
        score.control !== undefined
          ? { good: "control", at: "c", rate: score.control }
          : { good: "energy", at: src, rate: score.mined ?? 0 }
      ],
      energyEt: score.energy ?? 0,
      spawnPartsEt: score.parts ?? 0,
      cpuPerBody: 0
    }
  } as any);

function survey(rcl: number, live: number, n: number, idle: number, parts: number, control?: number): Survey {
  const g = global as any;
  g.CONTROLLER_STRUCTURES = CONTROLLER_STRUCTURES;
  g.EXTENSION_ENERGY_CAPACITY = EXTENSION_ENERGY_CAPACITY;
  const sources = Array.from({ length: n + idle }, (_, i) => ({ id: `s${i}`, room: "W0N0", x: 10 + i, y: 40, sourceCapEt: 10 }));
  const ops: any[] = [];
  for (const s of sources.slice(0, n)) ops.push(op("spawn", { parts, energy: 1.5 }, s.id), op("mine", { mined: 10 }, s.id));
  const net = n * (10 - 1.5);
  ops.push(op("upgrade", { control: control ?? (rcl === 8 ? Math.min(15, net) : net) }));
  const owners: Record<string, string> = {};
  for (const s of sources) owners[s.id] = "W0N0";
  return {
    graph: {
      roomName: "W0N0",
      raids: {},
      rooms: { W0N0: { rcl, energyCapacityAvailable: rcl >= 8 ? 12300 : rcl >= 7 ? 5600 : 2300 } },
      built: { spawn: live, extension: CONTROLLER_STRUCTURES.extension[rcl] - 1 },
      openSites: [],
      sourceNodes: sources,
      miningRoomOf: owners,
      controllerNode: { id: "c", x: 25, y: 8 },
      spawnNode: { id: "spawn", x: 25, y: 25, spawns: Array.from({ length: live }, () => ({})) },
      hasStorage: true,
      containerPositions: new Set(),
      occupiedPositions: new Set()
    },
    placement: {
      towers: [],
      extensions: [{ structureType: "extension", x: 30, y: 30, score: 0, forNodeId: "spawn" }],
      sourceContainers: {},
      sourceLinks: {},
      controllerContainer: null,
      controllerLink: null,
      spawnLink: null,
      storage: null,
      spawns: [
        { structureType: "spawn", x: 20, y: 28, score: 0, forNodeId: "spawn" },
        { structureType: "spawn", x: 20, y: 22, score: 0, forNodeId: "spawn" }
      ]
    },
    ops,
    budget: 300
  } as unknown as Survey;
}

const capOf = (live: number) => live * SPAWN_RATE;

describe("spawn sites: payback", () => {
  it("a spawn is priced at its build cost", () => {
    const site = propose("W0N0", { structureType: "spawn" as BuildableStructureConstant, x: 1, y: 1, forNodeId: "s", gainEt: 10, why: "" });
    assert.equal(site.cost, 15000);
    assert.equal(paybackTicks(site), 1500);
  });

  it("RCL6: no second spawn however busy the first, the level allows one", () => {
    const s = survey(6, 1, 10, 4, capOf(1) / 10);
    assert.isAbove(spawnGainEt(s.graph, s.ops), 0, "the room is saturated");
    assert.notEqual(bestSite(s)?.structureType, "spawn");
  });

  it("RCL7 unsaturated: below 55% spawn load a second spawn earns nothing and the extension wins", () => {
    const s = survey(7, 1, 4, 4, (0.54 * capOf(1)) / 4);
    assert.equal(spawnGainEt(s.graph, s.ops), 0);
    assert.equal(bestSite(s)?.structureType, "extension");
  });

  it("RCL7 temporary bank burn on a 2-source colony does not count as steady-state spawn saturation", () => {
    const s = survey(7, 1, 2, 0, (0.12 * capOf(1)) / 2, 150);
    s.ops.push({
      kind: "spawn",
      id: "spawn:upgrade:",
      inputs: {},
      score: { gives: [], energyEt: 8, spawnPartsEt: 0.75 * capOf(1), cpuPerBody: 0 }
    } as any);
    assert.equal(spawnGainEt(s.graph, s.ops), 0);
    assert.equal(bestSite(s)?.structureType, "extension");
  });

  it("RCL7 barely saturated with every source mined and burned: extension still wins first", () => {
    const s = survey(7, 1, 6, 0, (0.60 * capOf(1)) / 6);
    assert.isAbove(spawnGainEt(s.graph, s.ops), 0);
    assert.equal(bestSite(s)?.structureType, "extension");
  });

  it("RCL7 saturated with unburned mined surplus: unlocks spawn-throttled CP even with zero idle sources", () => {
    const s = survey(7, 1, 8, 0, (0.85 * capOf(1)) / 8, 34);
    const net = 8 * 8.5;
    const expected = Math.min((SPAWN_RATE * net) / (0.85 * capOf(1)), net - 34 + (0.85 - 0.55) * net);
    assert.closeTo(spawnGainEt(s.graph, s.ops), expected, 1e-9);
    const site = bestSite(s)!;
    assert.equal(site.structureType, "spawn");
    assert.deepEqual([site.x, site.y], [20, 28]);
  });

  it("RCL7 saturated with sources idle: the second spawn pays back fastest, on the first reserved tile", () => {
    const s = survey(7, 1, 10, 4, capOf(1) / 10);
    const gain = spawnGainEt(s.graph, s.ops);
    const mined = 100;
    const net = mined - 10 * 1.5;
    assert.closeTo(gain, Math.min((SPAWN_RATE * net) / capOf(1), (40 * net) / mined + (1 - 0.55) * net), 1e-9);
    const site = bestSite(s)!;
    assert.equal(site.structureType, "spawn");
    assert.deepEqual([site.x, site.y], [20, 28]);
    assert.isBelow(paybackTicks(site), 15000 / 0.3);
  });

  it("the gain ramps from zero below 55% of spawn capacity to full at 85%", () => {
    const at = (share: number) => {
      const s = survey(7, 1, 10, 8, (share * capOf(1)) / 10);
      return spawnGainEt(s.graph, s.ops);
    };
    assert.equal(at(0.54), 0);
    assert.isAbove(at(0.60), 0);
    assert.isBelow(at(0.60), at(0.75));
    assert.isBelow(at(0.75), at(0.85));
  });

  it("the gain scales up when more idle sources wait behind a saturated spawn", () => {
    const one = survey(7, 1, 10, 1, (0.85 * capOf(1)) / 10);
    const many = survey(7, 1, 10, 8, (0.85 * capOf(1)) / 10);
    assert.isBelow(spawnGainEt(one.graph, one.ops), spawnGainEt(many.graph, many.ops));
  });

  it("RCL8 unsaturated with two spawns and all sources mined: no third spawn is offered", () => {
    const s = survey(8, 2, 12, 0, (0.50 * capOf(2)) / 12);
    assert.equal(spawnGainEt(s.graph, s.ops, s.budget), 0);
    assert.notEqual(bestSite(s)?.structureType, "spawn");
  });

  it("RCL8 with unmined sources held back by the planner's RCL8 reservation offers the next spawn", () => {
    const s = survey(8, 1, 8, 4, (0.43 * capOf(1)) / 8);
    s.budget = 12300;
    assert.equal(spawnGainEt(s.graph, s.ops), 0);
    assert.isAbove(spawnGainEt(s.graph, s.ops, s.budget), 0);
    assert.equal(bestSite(s)?.structureType, "spawn");
  });

  it("RCL8 saturated with two busy spawns: the third goes on the next reserved tile", () => {
    const s = survey(8, 2, 12, 4, (0.85 * capOf(2)) / 12);
    (s.graph.occupiedPositions as Set<number>).add(20 * 50 + 28);
    const site = bestSite(s)!;
    assert.equal(site.structureType, "spawn");
    assert.deepEqual([site.x, site.y], [20, 22]);
  });

  it("RCL7 with two spawns standing: the level is full", () => {
    const s = survey(7, 2, 20, 4, capOf(2) / 20);
    assert.notEqual(bestSite(s)?.structureType, "spawn");
  });

  it("RCL7 donor-fed 1-source room counts spawnNode.inflowEt toward steady-state saturation", () => {
    const s = survey(7, 1, 1, 0, (0.04 * capOf(1)), 120);
    (s.graph.spawnNode as any).inflowEt = 120;
    s.ops.push({
      kind: "spawn",
      id: "spawn:upgrade:",
      inputs: {},
      score: { gives: [], energyEt: 12, spawnPartsEt: 0.76 * capOf(1), cpuPerBody: 0 }
    } as any);
    const gain = spawnGainEt(s.graph, s.ops);
    const grossNet = 10 + 120 - 1.5;
    const sinkScale = 1;
    const net = grossNet - 12 * sinkScale;
    const busy = 0.04 + 0.76 * sinkScale;
    const ramp = Math.min(1, (busy - 0.55) / 0.3);
    const expected = ramp * Math.min((SPAWN_RATE * net) / (busy * capOf(1)), (busy - 0.55) * net);
    assert.closeTo(gain, expected, 1e-9);
    assert.isAbove(gain, 0);
  });

  it("RCL7 donor-fed 1-source room below 55% busy stays at 1 spawn even with high inflowEt", () => {
    const s = survey(7, 1, 1, 0, 0.04 * capOf(1), 56);
    (s.graph.spawnNode as any).inflowEt = 55;
    s.ops.push({
      kind: "spawn",
      id: "spawn:upgrade:",
      inputs: {},
      score: { gives: [], energyEt: 6, spawnPartsEt: 0.27 * capOf(1), cpuPerBody: 0 }
    } as any);
    assert.equal(spawnGainEt(s.graph, s.ops), 0);
    assert.equal(bestSite(s)?.structureType, "extension");
  });

  it("RCL7 donor inflow does not multiply idle local source demand", () => {
    const plain = survey(7, 1, 1, 1, 0.65 * capOf(1), 8.5);
    const fed = survey(7, 1, 1, 1, 0.65 * capOf(1), 8.5);
    (fed.graph.spawnNode as any).inflowEt = 100;
    const plainGain = spawnGainEt(plain.graph, plain.ops);
    const fedGain = spawnGainEt(fed.graph, fed.ops);
    const ramp = (0.65 - 0.55) / 0.3;
    assert.isAbove(fedGain, plainGain);
    assert.closeTo(fedGain, ramp * (8.5 + (108.5 - 8.5) + (0.65 - 0.55) * 108.5), 1e-9);
  });
});
