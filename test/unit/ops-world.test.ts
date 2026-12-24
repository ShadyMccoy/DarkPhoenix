import { assert } from "chai";
import { offers } from "../../src/ops/offers";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import { worldOf } from "../../src/ops/world";

const at = (id: string, kind: WorldNode["kind"], room: string, x: number, more: Partial<WorldNode> = {}): WorldNode => ({
  id,
  kind,
  room,
  x,
  y: 25,
  spots: 3,
  edges: {},
  bufferedEnergy: 0,
  ...more
});

const join = (a: WorldNode, b: WorldNode, dist: number): void => {
  a.edges[b.id] = { to: b.id, dist, steps: dist };
  b.edges[a.id] = { to: a.id, dist, steps: dist };
};

/** One owned room, a neutral neighbour and a keeper's source, as plain data. */
function graph(linked: boolean): NodeGraph {
  const link = linked ? { link: {} as StructureLink } : {};
  const spawn = at("spawn", "spawn", "R0", 10, link);
  const ctrl = at("ctrl", "controller", "R0", 20, { owned: true });
  const far = at("far", "controller", "R1", 20, { owned: false });
  const home = at("home", "source", "R0", 40, { controllerNodeId: "ctrl", ...link });
  const remote = at("remote", "source", "R1", 30, { controllerNodeId: "far" });
  const kept = at("kept", "source", "R2", 30);
  const nodes = [spawn, ctrl, far, home, remote, kept];
  join(spawn, ctrl, 8);
  join(spawn, home, 28);
  join(ctrl, home, 18);
  for (const n of [far, remote, kept]) join(spawn, n, 60);
  return {
    roomName: "R0",
    rooms: { R0: { rcl: 5, energyCapacityAvailable: 1800, creeps: [] } },
    nodes: nodes.reduce((all, n) => ({ ...all, [n.id]: n }), {}),
    spawnNode: spawn,
    controllerNode: ctrl,
    sourceNodes: [home, remote, kept]
  } as unknown as NodeGraph;
}

describe("ops world", () => {
  it("reads a bot graph as plain data and leaves out sources kept by keepers", () => {
    const world = worldOf([graph(false)]);
    assert.deepEqual(JSON.parse(JSON.stringify(world)), world);
    assert.deepEqual(world.veins.map(v => [v.id, v.unowned]), [["home", false], ["remote", true]]);
    assert.deepEqual(world.legs.spawn.home, { dist: 28, steps: 28 });
  });

  it("wires a source to the spawn where links stand, with a miner that can carry", () => {
    const [room] = offers(worldOf([graph(true)]));
    const wired = room.choices[0].offers.filter(o => o.id.includes("link"));
    assert.isNotEmpty(wired);
    assert.equal(worldOf([graph(true)]).legs.home.spawn.wire, 30);
    const hauled = room.choices[0].offers.filter(o => o.id.includes("home->spawn") && !o.id.includes("link"));
    for (const o of hauled) assert.isBelow(wired[0].parts, o.parts, o.id);
  });
});
