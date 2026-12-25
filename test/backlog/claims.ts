/**
 * One narrow claim each, from the 3x3 audit report. Goals are proposals.
 * A worker takes an id, makes it pass, and leaves the others no worse.
 */
import {
  Measured,
  WindowName,
  delivered,
  profitPerTick,
  rot,
  spawnBusy,
  staffed,
  timeLost,
  worstHundredProfit
} from "./windows";

export interface Claim {
  id: string;
  window: WindowName;
  says: string;
  value: (m: Measured) => number;
  atLeast?: number;
  atMost?: number;
}

const controller = (place: string): boolean => place === "W1N1 controller";
const spawn = (place: string): boolean => place === "W1N1 spawn";
const source = (place: string): boolean => / source /.test(place);
const remote = (place: string): boolean => !place.startsWith("W1N1 ");

type Spec = [string, (m: Measured) => number, "atLeast" | "atMost", number];

/** Asked of every busy stretch. */
const EACH: Spec[] = [
  ["CP + construction + bank a tick", profitPerTick, "atLeast", 25],
  ["CP + construction + bank a tick in the worst 100 ticks", worstHundredProfit, "atLeast", 10],
  ["energy rotting a tick, everywhere", m => rot(m), "atMost", 10],
  ["energy rotting a tick at the home controller", m => rot(m, controller), "atMost", 2],
  ["energy rotting a tick by the spawn", m => rot(m, spawn), "atMost", 1],
  ["energy rotting a tick at sources", m => rot(m, source), "atMost", 5],
  ["energy rotting a tick in remote rooms", m => rot(m, remote), "atMost", 3],
  ["share of promised mining delivered", m => delivered(m, "mine", "energy"), "atLeast", 0.85],
  ["share of wanted miners alive", m => staffed(m, "mine"), "atLeast", 0.95],
  ["share of miner time lost", m => timeLost(m, "mine"), "atMost", 0.1],
  ["share of promised hauling delivered", m => delivered(m, "haul", "energy"), "atLeast", 0.8],
  ["share of wanted haulers alive", m => staffed(m, "haul"), "atLeast", 0.95],
  ["share of hauler time lost", m => timeLost(m, "haul"), "atMost", 0.2],
  ["share of promised upgrading delivered", m => delivered(m, "upgrade", "control"), "atLeast", 0.8],
  ["share of wanted upgraders alive", m => staffed(m, "upgrade"), "atLeast", 0.8],
  ["share of upgrader time lost", m => timeLost(m, "upgrade"), "atMost", 0.15],
  ["share of promised building delivered", m => delivered(m, "build", "progress"), "atLeast", 0.5],
  ["share of wanted builders alive", m => staffed(m, "build"), "atLeast", 0.8],
  ["share of builder time lost", m => timeLost(m, "build"), "atMost", 0.25],
  ["share of filler time lost", m => timeLost(m, "fill"), "atMost", 0.2],
  ["share of promised spawning delivered", m => delivered(m, "spawn", "crew"), "atLeast", 0.8],
  ["share of promised reserving delivered", m => delivered(m, "reserve", "claim"), "atLeast", 0.7],
  ["share of wanted reservers alive", m => staffed(m, "reserve"), "atLeast", 0.8],
  ["share of time the spawn is busy", spawnBusy, "atMost", 0.9]
];

const OPENING: Spec[] = [
  ["CP + construction + bank a tick over the first 2000", profitPerTick, "atLeast", 10],
  ["tick the first extension stands", m => m.firstExtension, "atMost", 1500],
  ["energy rotting a tick while starting up", m => rot(m), "atMost", 3],
  ["share of promised mining delivered", m => delivered(m, "mine", "energy"), "atLeast", 0.7],
  ["share of promised hauling delivered", m => delivered(m, "haul", "energy"), "atLeast", 0.6],
  ["share of promised upgrading delivered", m => delivered(m, "upgrade", "control"), "atLeast", 0.5],
  ["share of promised building delivered", m => delivered(m, "build", "progress"), "atLeast", 0.5],
  ["share of builder time lost", m => timeLost(m, "build"), "atMost", 0.25],
  ["share of hauler time lost", m => timeLost(m, "haul"), "atMost", 0.2]
];

const claims = (window: WindowName, prefix: string, specs: Spec[]): Claim[] =>
  specs.map(([says, value, bound, goal], i) => ({
    id: `${prefix}${String(i + 1).padStart(2, "0")}`,
    window,
    says,
    value,
    [bound]: goal
  }));

export const CLAIMS: Claim[] = [
  ...claims("opening", "O", OPENING),
  ...claims("slump", "S", EACH),
  ...claims("late", "L", EACH)
];
