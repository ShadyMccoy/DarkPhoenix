/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { haulRun } from "../../src/ops/defs/haul";
const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";
const at = (x: number, y: number): any => ({
  x,
  y,
  roomName: ROOM,
  getRangeTo: (a: any, b?: number) => {
    const p = typeof a === "number" ? { x: a, y: b! } : a.pos ?? a;
    return Math.max(Math.abs(x - p.x), Math.abs(y - p.y));
  },
  isNearTo: (a: any) => Math.max(Math.abs(x - (a.pos ?? a).x), Math.abs(y - (a.pos ?? a).y)) <= 1,
  inRangeTo: (a: any, r: number) => Math.max(Math.abs(x - (a.pos ?? a).x), Math.abs(y - (a.pos ?? a).y)) <= r
});
const store = (energy: number, cap: number): any => ({
  energy,
  getCapacity: () => cap,
  getFreeCapacity: () => cap - energy,
  getUsedCapacity: () => energy
});

describe("a source hauler bound for the controller, passing a bank that saves up", () => {
  const scope = global as any;
  const saved: Record<string, any> = {};
  const given: Record<string, any> = { ...C, Game: { time: 1, cpu: { getUsed: () => 0 } }, RoomPosition: class { constructor(x: number, y: number) { return at(x, y); } } };
  before(() => {
    for (const k of Object.keys(given)) {
      saved[k] = scope[k];
      scope[k] = given[k];
    }
  });
  after(() => {
    for (const k of Object.keys(given)) {
      if (saved[k] === undefined) delete scope[k];
      else scope[k] = saved[k];
    }
  });

  const paid = (saving: boolean, broke: boolean): string[] => {
    const bank = { id: "bank", structureType: "storage", pos: at(25, 25), store: store(0, 1e6) };
    const box = { id: "box", structureType: "container", pos: at(25, 5), store: store(0, 2000) };
    const nodes: any = {
      src: { id: "src", kind: "source", room: ROOM, x: 45, y: 45, edges: {}, bufferedEnergy: 0, stores: [], piles: [] },
      ctrl: { id: "ctrl", kind: "controller", room: ROOM, x: 25, y: 4, edges: {}, bufferedEnergy: 0, stores: [box], piles: [] },
      hub: { id: "hub", kind: "spawn", room: ROOM, x: 25, y: 24, edges: {}, bufferedEnergy: 0, stores: [bank], piles: [], filler: true, saving, broke }
    };
    const body = [...Array(10).fill("carry"), ...Array(10).fill("move")].map(type => ({ type, hits: 100 }));
    const out: string[] = [];
    const creep: any = {
      id: "c",
      name: "c",
      body,
      ticksToLive: 1000,
      fatigue: 0,
      memory: { d: true },
      pos: at(26, 25),
      room: { name: ROOM, lookForAt: () => [], lookForAtArea: () => [], find: () => [], getTerrain: () => ({ get: () => 0 }) },
      store: store(500, 500),
      getActiveBodyparts: (part: string) => body.filter(p => p.type === part).length,
      transfer: (t: any) => (out.push(t.id), 0),
      withdraw: () => 0,
      pickup: () => 0,
      drop: () => 0,
      move: () => 0,
      moveTo: () => 0
    };
    haulRun(
      { roomName: ROOM, rooms: { [ROOM]: {} }, nodes, spawnNode: nodes.hub, controllerNode: nodes.ctrl } as any,
      { supply: { at: "src" }, toNodeId: "ctrl", dist: 40 },
      creep,
      false,
      0
    );
    return out;
  };

  it("fills the bank first, and goes on to the controller once the labs' goods are paid for", () => {
    assert.deepEqual(paid(true, true), ["bank"]);
    assert.deepEqual(paid(false, true), []);
    assert.deepEqual(paid(true, false), [], "the labs are not waiting for money");
  });
});
