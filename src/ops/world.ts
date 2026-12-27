import type { Home, Leg, Vein, World } from "./offers";
import type { NodeGraph, WorldNode } from "./types";

const RCL8_UPGRADE_CAP = 15;
export const RCL8_CP_WEIGHT = 0.5;

function legOf(from: WorldNode, to: WorldNode): Leg | null {
  const edge = from.edges[to.id];
  if (!edge) return null;
  const { dist, steps, roaded } = edge;
  const wired = from.link && to.link && from.room === to.room;
  return {
    dist,
    steps,
    ...(roaded ? { roaded } : {}),
    ...(wired ? { wire: Math.max(1, Math.abs(from.x - to.x), Math.abs(from.y - to.y)) } : {})
  };
}

/** The rooms' graphs as one world of plain data. Sources no controller governs belong to keepers and are left out. */
export function worldOf(graphs: NodeGraph[], rcl8CpWeight = RCL8_CP_WEIGHT): World {
  const homes: Home[] = [];
  const veins = new Map<string, Vein>();
  const legs: World["legs"] = {};
  for (const { roomName, rooms, spawnNode, controllerNode, nodes, sourceNodes } of graphs) {
    if (!spawnNode || !controllerNode) continue;
    const { rcl, energyCapacityAvailable } = rooms[roomName];
    homes.push({
      name: roomName,
      hub: spawnNode.id,
      controller: controllerNode.id,
      budget: energyCapacityAvailable,
      spawns: spawnNode.spawns?.length ?? 1,
      ...(rcl === 8 ? { upgradeCap: RCL8_UPGRADE_CAP, cpWeight: rcl8CpWeight } : {})
    });
    for (const { id, room, spots, controllerNodeId } of sourceNodes) {
      if (!controllerNodeId) continue;
      veins.set(id, { id, room, spots, controller: controllerNodeId, unowned: !nodes[controllerNodeId]?.owned });
    }
    for (const from of Object.values(nodes)) {
      for (const to of Object.keys(from.edges)) {
        const leg = nodes[to] && to !== from.id ? legOf(from, nodes[to]) : null;
        if (leg) (legs[from.id] = legs[from.id] ?? {})[to] = leg;
      }
    }
  }
  return { homes, veins: [...veins.values()], legs };
}
