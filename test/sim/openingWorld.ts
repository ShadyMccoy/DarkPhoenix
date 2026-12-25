/* eslint-disable @typescript-eslint/no-explicit-any */
/** The opening's rooms, each starting at the moment a scenario tests. */
import { BORDERED_TERRAIN, objects } from "./opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("./fastSim");

export const ROOM = "W0N0";
const MINER = ["work", "work", "move"];
const HAULER = ["carry", "carry", "carry", "move", "move", "move"];
export const BUILDER = ["work", "carry", "carry", "move", "move"];

/** The opening's room: two home sources, one spawn, nothing built. */
export function room(botFile: string, level: number, energy: number, extra: object[] = []) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", _id: "s1", x: 10, y: 25 },
    { type: "source", _id: "s2", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy },
    ...extra
  ]);
  return sim;
}

/** RCL2 just reached with the first source's chain alive and the spawn spent. */
export function firstChain(botFile: string, extra: object[] = [], jobs: Record<string, object> = {}) {
  const crew = [
    ...[0, 1, 2].map(i => ({ type: "creep", name: `m${i}`, body: MINER, x: 11, y: 24 + i })),
    ...[0, 1].map(i => ({ type: "creep", name: `h${i}`, body: HAULER, x: 14, y: 25 + i }))
  ];
  const sim = room(botFile, 2, 0, [...crew, ...extra]);
  const memory: Record<string, object> = { ...jobs };
  for (const c of crew) {
    memory[c.name] = { job: c.name.startsWith("m") ? "mine:src:s1" : "haul:src:s1->spawn:W0N0", arrived: true };
  }
  sim.memoryData.creeps = memory;
  return sim;
}

export const jobOf = (sim: any, name: string): string => sim.memoryData.creeps?.[name]?.job ?? "";
export const crewOf = (sim: any, id: string): number =>
  objects(sim).filter(o => o.type === "creep" && jobOf(sim, o.name) === id).length;
export const progressRate = (op: any): number => op.score.gives.find((g: any) => g.good === "progress").rate;
