/**
 * Adapter that runs DarkPhoenix's real `runTowers` (`src/ops/defs/tower.ts`)
 * on enemy RCL 8 towers inside FastSim's `sim.strangerTowers` hook.
 */
import { runTowers } from "../../src/ops/defs/tower";

declare const require: (id: string) => Record<string, unknown>;
const C = require("@screeps/common/lib/constants");

for (const [k, v] of Object.entries(C)) {
  if ((global as unknown as Record<string, unknown>)[k] === undefined) {
    (global as unknown as Record<string, unknown>)[k] = v;
  }
}

interface RawPart {
  type: BodyPartConstant;
  hits: number;
  boost?: ResourceConstant;
}

interface RawObj {
  _id: string;
  type: string;
  user?: string;
  room: string;
  x: number;
  y: number;
  hits: number;
  hitsMax: number;
  store?: Record<string, number>;
  body?: RawPart[];
}

export function aimLiveTowers(
  rawTowers: RawObj[],
  roomObjects: Record<string, RawObj>,
  gameTime: number,
  enemyUserId = "enemy"
): Record<string, { attack?: { id: string }; repair?: { id: string } }> {
  (global as unknown as { Game: { time: number; cpu: { getUsed: () => number } } }).Game = {
    time: gameTime,
    cpu: { getUsed: () => 0 }
  };
  if (rawTowers.length === 0) return {};
  const roomName = rawTowers[0].room;
  const orders: Record<string, { attack?: { id: string }; repair?: { id: string } }> = {};

  const hostiles: Creep[] = [];
  for (const obj of Object.values(roomObjects)) {
    if (!obj || obj.type !== "creep" || obj.room !== roomName) continue;
    if (obj.user === enemyUserId) continue;
    const body = obj.body ?? [];
    hostiles.push({
      id: obj._id as Id<Creep>,
      pos: { x: obj.x, y: obj.y, roomName } as RoomPosition,
      hits: obj.hits,
      hitsMax: obj.hitsMax,
      body: body as BodyPartDefinition[],
      owner: { username: "DarkPhoenix" },
      getActiveBodyparts: (part: BodyPartConstant) => body.filter(p => p.type === part && p.hits > 0).length
    } as unknown as Creep);
  }

  const towers: StructureTower[] = rawTowers.map(
    t =>
      ({
        id: t._id as Id<StructureTower>,
        pos: { x: t.x, y: t.y, roomName } as RoomPosition,
        store: t.store ?? { energy: 0 },
        attack: (target: Creep) => {
          orders[t._id] = { attack: { id: target.id } };
          return 0;
        },
        repair: (target: Structure) => {
          orders[t._id] = { repair: { id: target.id } };
          return 0;
        }
      } as unknown as StructureTower)
  );

  runTowers(roomName, towers, hostiles, []);
  return orders;
}
