import { SPAWN_RATE } from "../../src/primitives";
import { scoreReserve } from "../../src/ops/ops";
import { Problem, RoomStart, VirtualOp, levelOps, sourceCrew } from "./horizon";

const BUDGET = 2300;
const RESERVER = { work: 0, carry: 0, move: 2, claim: 2 };
const CONTAINER = 5000;
const TERMINAL_COST = 100000;
const OVERHEAD_PARTS = 0.05;
const REACH = 150;
const TOP_LEVEL = 8;

export type Node = { id: string; x: number; y: number } & (
  | { kind: "controller"; level: number; terminal?: boolean; progress?: number }
  | { kind: "source"; minedBy?: string; reservedAt?: string }
);

type Controller = Extract<Node, { kind: "controller" }>;

const walk = (a: Node, b: Node): number => Math.max(1, Math.abs(a.x - b.x), Math.abs(a.y - b.y));

export function sourceOp(node: Node, by: Controller, beside: number): VirtualOp | null {
  const dist = walk(node, by);
  const crew = sourceCrew(BUDGET, dist);
  if (!crew) return null;
  const reserve = beside > 0 ? scoreReserve(RESERVER, dist, beside).consumes : null;
  const share = reserve ? 1 / beside : 0;
  const gain = crew.hub - share * (reserve?.energyEt ?? 0);
  if (gain <= 0) return null;
  return {
    id: `${node.id}@${by.id}`,
    room: by.id,
    takes: node.id,
    level: by.level,
    cost: CONTAINER,
    gain,
    parts: crew.parts + share * (reserve?.spawnPartsEt ?? 0),
    cpu: crew.cpu + share * (reserve?.cpuPerTick ?? 0)
  };
}

export function propose(nodes: Node[], horizon: number): Problem {
  const beside = (node: Node): number =>
    node.kind === "source" && node.reservedAt
      ? nodes.filter(n => n.kind === "source" && n.reservedAt === node.reservedAt).length
      : 0;
  const controllers = nodes.filter((n): n is Controller => n.kind === "controller");
  const rooms: RoomStart[] = [];
  const ops: VirtualOp[] = [];
  for (const by of controllers) {
    const running = nodes
      .filter(n => n.kind === "source" && n.minedBy === by.id)
      .map(n => sourceOp(n, by, beside(n)))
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
      if (node.kind === "source" && !node.minedBy) {
        const op = sourceOp(node, by, beside(node));
        if (op && (op.parts as number) < SPAWN_RATE) ops.push(op);
      }
    }
  }
  return { rooms, ops, horizon };
}
