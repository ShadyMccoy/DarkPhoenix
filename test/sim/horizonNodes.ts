import { CREEP_LIFE, SPAWN_RATE } from "../../src/primitives";
import { haulerFleetFor, minerBody } from "../../src/sizing";
import { Problem, RoomStart, VirtualOp, keeperOp, levelOps } from "./horizon";

const BUDGET = 2300;
const SOURCE_RATE = 10;
const RESERVER = { parts: 4, cost: 1300, life: 600, sources: 2, claims: 2 };
const CONTAINER = 5000;
const ROAD_PER_TILE = 300;
const TERMINAL_COST = 100000;
const OVERHEAD_PARTS = 0.05;
const REACH = 150;
const TOP_LEVEL = 8;

export type Node = { id: string; x: number; y: number } & (
  | { kind: "controller"; level: number; terminal?: boolean; progress?: number }
  | { kind: "source"; minedBy?: string }
  | { kind: "keeper" }
);

type Controller = Extract<Node, { kind: "controller" }>;

const walk = (a: Node, b: Node): number => Math.max(1, Math.abs(a.x - b.x), Math.abs(a.y - b.y));

export function sourceOp(node: Node, by: Controller, home: boolean): VirtualOp | null {
  const dist = walk(node, by);
  const miner = minerBody(BUDGET, SOURCE_RATE);
  const haul = haulerFleetFor(SOURCE_RATE, dist, BUDGET);
  if (!miner || !haul) return null;
  const life = CREEP_LIFE - dist;
  const haulParts = haul.count * (haul.body.carry + haul.body.move);
  const share = home ? 0 : 1 / RESERVER.sources / RESERVER.claims;
  const reserveLife = Math.max(1, RESERVER.life - dist);
  const energy = (miner.work * 100 + miner.move * 50 + haulParts * 50) / life + (share * RESERVER.cost) / reserveLife;
  const gain = SOURCE_RATE - energy;
  if (gain <= 0) return null;
  return {
    id: `${node.id}@${by.id}`,
    room: by.id,
    takes: node.id,
    level: by.level,
    cost: CONTAINER + (home ? 0 : dist * ROAD_PER_TILE),
    gain,
    parts: (miner.work + miner.move + haulParts) / life + (share * RESERVER.parts) / reserveLife,
    cpu: 0.25 + haul.count * 0.4
  };
}

export function propose(nodes: Node[], horizon: number): Problem {
  const controllers = nodes.filter((n): n is Controller => n.kind === "controller");
  const rooms: RoomStart[] = [];
  const ops: VirtualOp[] = [];
  for (const by of controllers) {
    const running = nodes
      .filter(n => n.kind === "source" && n.minedBy === by.id)
      .map(n => sourceOp(n, by, true))
      .filter((o): o is VirtualOp => o !== null);
    const start: RoomStart = {
      name: by.id,
      level: by.level,
      terminal: by.terminal,
      progress: by.progress,
      at: by.x / 50,
      y: by.y / 50,
      spare: running.reduce((n, o) => n + o.gain, 0),
      baseParts: running.reduce((n, o) => n + (o.parts as number), OVERHEAD_PARTS)
    };
    rooms.push(start);
    ops.push(...levelOps(start, TOP_LEVEL));
    if (!by.terminal) {
      ops.push({
        id: `terminal@${by.id}`,
        room: by.id,
        level: 6,
        cost: TERMINAL_COST,
        gain: 0,
        grants: "terminal"
      });
    }
    for (const node of nodes) {
      if (walk(node, by) > REACH) continue;
      if (node.kind === "keeper") ops.push(keeperOp(by.id, node.id, walk(node, by)));
      if (node.kind === "source" && !node.minedBy) {
        const op = sourceOp(node, by, false);
        if (op && (op.parts as number) < SPAWN_RATE) ops.push(op);
      }
    }
  }
  return { rooms, ops, horizon };
}
