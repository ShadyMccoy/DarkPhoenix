import { assert } from "chai";
import { offers } from "../../src/ops/offers";
import { solve } from "../../src/ops/search";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import { RCL8_CP_WEIGHT, worldOf } from "../../src/ops/world";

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
function graph(linked: boolean, name = "R0", rcl = 5): NodeGraph {
  const link = linked ? { link: {} as StructureLink } : {};
  const spawn = at(`spawn:${name}`, "spawn", name, 10, link);
  const ctrl = at(`ctrl:${name}`, "controller", name, 20, { owned: true });
  const far = at(`far:${name}`, "controller", `${name}_rem`, 20, { owned: false });
  const home = at(`home:${name}`, "source", name, 40, { controllerNodeId: ctrl.id, ...link });
  const remote = at(`remote:${name}`, "source", `${name}_rem`, 30, { controllerNodeId: far.id });
  const kept = at(`kept:${name}`, "source", `${name}_keep`, 30);
  const nodes = [spawn, ctrl, far, home, remote, kept];
  join(spawn, ctrl, 8);
  join(spawn, home, 28);
  join(ctrl, home, 18);
  for (const n of [far, remote, kept]) join(spawn, n, 60);
  return {
    roomName: name,
    rooms: { [name]: { rcl, energyCapacityAvailable: rcl === 8 ? 12900 : 1800, creeps: [] } },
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
    assert.deepEqual(
      world.veins.map(v => [v.id, v.unowned]),
      [
        ["home:R0", false],
        ["remote:R0", true]
      ]
    );
    assert.deepEqual(world.legs["spawn:R0"]["home:R0"], { dist: 28, steps: 28 });
  });

  it("wires a source to the spawn where links stand, with a miner that can carry", () => {
    const [room] = offers(worldOf([graph(true)]));
    const wired = room.choices[0].offers.filter(o => o.id.includes("link"));
    assert.isNotEmpty(wired);
    assert.equal(worldOf([graph(true)]).legs["home:R0"]["spawn:R0"].wire, 30);
    const hauled = room.choices[0].offers.filter(o => o.id.includes("home:R0->spawn:R0") && !o.id.includes("link"));
    for (const o of hauled) assert.isBelow(wired[0].parts, o.parts, o.id);
  });

  it("discounts RCL8 CP at 0.5x so shared CPU funds a growing <RCL8 room ahead of an RCL8 room", () => {
    const world = worldOf([graph(true, "R8", 8), graph(true, "R5", 5)]);
    assert.equal(world.homes[0].cpWeight, RCL8_CP_WEIGHT);
    assert.isUndefined(world.homes[1].cpWeight);
    // Budget enough CPU for one room's home chain + upgrader (~0.8 CPU), not both (~1.6 CPU):
    const plan = solve(offers(world), 1.0);
    assert.isDefined(plan.picks.R5, "growing RCL5 room wins the scarce CPU");
    assert.isUndefined(plan.picks.R8, "capped RCL8 room yields scarce CPU to RCL5");
  });
});
