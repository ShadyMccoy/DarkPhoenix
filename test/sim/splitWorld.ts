/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** A home whose only way to a good free room is a portal two rooms on, which a test can shut at any moment. */
import { BORDERED_TERRAIN, extensions, objects, runFor } from "./opsWorld";
const { FastSim } = require("./fastSim");
const { setGcl } = require("./gridWorld");

export const HOME = "W1N1";
export const BETWEEN = "W2N1";
export const FAR = "E30N30";
const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));

const portal = (room: string, closes?: number): object => ({
  type: "portal",
  x: 8,
  y: 25,
  destination: { room, x: 8, y: 25 },
  ...(closes ? { decayTime: closes } : {})
});

export function splitWorld(botFile: string, closes?: number): any {
  const sim = new FastSim({ botFile, logConsole: false, fog: true });
  sim.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "home", x: 15, y: 25 },
    { type: "source", _id: "home2", x: 35, y: 20 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(20, { energy: 50, level: 4 })
  ]);
  sim.addRoom(BETWEEN, OPEN, [{ type: "source", _id: "between", x: 35, y: 25 }, portal(FAR, closes)]);
  sim.addRoom(FAR, OPEN, [
    { type: "controller", x: 25, y: 10 },
    { type: "source", _id: "far", x: 35, y: 25 },
    { type: "source", _id: "far2", x: 15, y: 35 },
    portal(BETWEEN, closes)
  ]);
  setGcl(sim, 2);
  return sim;
}

/** Keeps the home spawn stocked. The far room gets nothing it did not earn. */
export function stockHome(sim: any): void {
  for (const o of objects(sim)) {
    if (o.room === HOME && o.type === "spawn") o.store.energy = 300;
    if (o.room === HOME && o.type === "extension") o.store.energy = 50;
  }
}

export const inFar = (sim: any, type: string): any[] => objects(sim).filter(o => o.room === FAR && o.type === type);
export const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps?.[c.name]?.job ?? "");
export const farClaimed = (sim: any): boolean => inFar(sim, "controller").some(c => c.user);

export function shutPortals(sim: any): void {
  for (const o of objects(sim)) if (o.type === "portal") delete sim.roomObjects[o._id];
}

export const runOn = (sim: any, ticks: number, watch: () => void = () => undefined): void =>
  runFor(sim, ticks, () => (stockHome(sim), watch()));
