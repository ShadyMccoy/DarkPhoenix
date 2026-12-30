/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { imagine } from "../sim/imagine";

/** How a level 6 room with links at the spawn and the controller feeds its upgraders, with a worn road to repair. */
function feeds(walk: number, roadAt: number): string[] {
  const before = (global as any).Game;
  const room = (): any => {
    const graph: any = imagine({ rcl: 6, sources: [6, 9] });
    const { spawnNode, controllerNode, roomName } = graph;
    const link = (id: string, x: number, y: number): any => ({
      id,
      structureType: "link",
      cooldown: 0,
      pos: { x, y, roomName, getRangeTo: (o: any) => Math.max(Math.abs(o.x - x), Math.abs(o.y - y)) },
      store: { energy: 0, getFreeCapacity: () => 800, getUsedCapacity: () => 0 }
    });
    spawnNode.link = link("hub", 25, 20);
    controllerNode.link = link("up", 26, controllerNode.y);
    spawnNode.edges[controllerNode.id] = { to: controllerNode.id, dist: walk, steps: walk };
    controllerNode.edges[spawnNode.id] = { to: spawnNode.id, dist: walk, steps: walk };
    spawnNode.walks.S0[controllerNode.id] = walk;
    graph.damagedRoads = [{ structureType: "road", hits: 500, hitsMax: 5000, pos: { x: 25, y: 25 + roadAt, roomName } }];
    return graph;
  };
  const plan = planRoom(room(), planRoom(room()));
  (global as any).Game = before;
  assert.isTrue(plan.ops.some(o => o.kind === "repair"), "nobody repairs the road");
  return plan.ops.map(o => o.id).filter(id => /^(link|haul|roadHaul):spawn:.*->ctrl:/.test(id));
}

describe("feeding the controller from the spawn", () => {
  it("stays with the link when a repairer takes a little of the energy", () => {
    const hauled: string[] = [];
    for (let walk = 4; walk <= 12; walk++) {
      for (let roadAt = 1; roadAt <= 20; roadAt++) {
        const ids = feeds(walk, roadAt);
        if (ids.length !== 1 || !ids[0].startsWith("link:")) {
          hauled.push(`controller at ${walk}, road at ${roadAt}: ${ids.join(" ") || "nothing"}`);
        }
      }
    }
    assert.deepEqual(hauled, []);
  });
});
