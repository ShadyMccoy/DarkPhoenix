/** The stretches of a 3x3 run the claims are measured on, and what is measured. */
import * as path from "path";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { openRunLog } = require("../sim/runLog");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { add3x3, HOME } = require("../sim/world3x3");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { bankEnergyOf, bankCredit, profitScore } = require("../sim/profit");

export const WINDOWS = {
  opening: { snapshot: 0, lead: 0, ticks: 2000 },
  slump: { snapshot: 7601, lead: 200, ticks: 1000 },
  late: { snapshot: 13001, lead: 200, ticks: 2000 }
};
export type WindowName = keyof typeof WINDOWS;

export interface Measured {
  rows: any[];
  ticks: number;
  cp: number;
  built: number;
  bankStart: number;
  bankEnd: number;
  rcl: number;
  errors: number;
  firstExtension: number;
}

const cache: Record<string, Measured> = {};

export function measure(name: WindowName, botFile: string): Measured {
  if (cache[name]) return cache[name];
  const w = WINDOWS[name];
  const opts = { botFile, logConsole: false };
  let sim: any;
  if (w.snapshot === 0) {
    sim = new FastSim(opts);
    add3x3(sim);
  } else {
    sim = FastSim.loadSnapshot(path.join(__dirname, `../fixtures/3x3-t${w.snapshot}.json`), opts);
    sim.run(w.lead);
  }
  const log = openRunLog(sim, HOME);
  let built = 0;
  let firstExtension = Infinity;
  const record = sim.onCreepAction;
  sim.onCreepAction = (creep: unknown, action: string, delta: number) => {
    if (action === "build") built -= delta;
    record(creep, action, delta);
  };
  const cp = sim.roomSummary(HOME).totalCp;
  const bankStart = bankEnergyOf(sim.roomObjects, HOME);
  for (let i = 0; i < w.ticks; i++) {
    sim.tick();
    log.observe();
    if (firstExtension === Infinity && i % 10 === 0) {
      const standing = Object.values<any>(sim.roomObjects).some(o => o && o.type === "extension");
      if (standing) firstExtension = i + 1;
    }
  }
  const summary = sim.roomSummary(HOME);
  return (cache[name] = {
    rows: log.close(),
    ticks: w.ticks,
    cp: summary.totalCp - cp,
    built,
    bankStart,
    bankEnd: bankEnergyOf(sim.roomObjects, HOME),
    rcl: summary.rcl,
    errors: sim.errors.length,
    firstExtension
  });
}

const windowsOf = (m: Measured): any[] => m.rows.filter(r => r.type === "window");

/** Every op line in every 100-tick window, with its id. */
function opLines(m: Measured, kind: string): any[] {
  const out: any[] = [];
  for (const w of windowsOf(m)) {
    for (const id of Object.keys(w.ops)) {
      if (w.ops[id].kind === kind) out.push({ id, ...w.ops[id] });
    }
  }
  return out;
}

const total = (list: any[], of: (x: any) => number): number => list.reduce((s, x) => s + (of(x) || 0), 0);

export const cpbPerTick = (m: Measured): number => (m.cp + m.built) / m.ticks;

export const profitPerTick = (m: Measured): number =>
  profitScore({ cp: m.cp, built: m.built, bankStart: m.bankStart, bankEnd: m.bankEnd, rcl: m.rcl }) / m.ticks;

export function delivered(m: Measured, kind: string, good: string): number {
  const lines = opLines(m, kind)
    .reduce((all: any[], op) => all.concat([op], op.also || []), [])
    .filter(l => l.good === good);
  const promised = total(lines, l => l.planned);
  return promised > 0 ? total(lines, l => l.actual) / promised : 1;
}

export function staffed(m: Measured, kind: string): number {
  const ops = opLines(m, kind);
  const wanted = total(ops, o => o.wantedBodies);
  return wanted > 0 ? total(ops, o => o.bodies) / wanted : 1;
}

export function timeLost(m: Measured, kind: string): number {
  const ops = opLines(m, kind);
  const had = total(ops, o => o.bodies);
  return had > 0 ? total(ops, o => (o.idlePct / 100) * o.bodies) / had : 0;
}

/** Energy a tick decaying in piles whose place name passes `where`. */
export function rot(m: Measured, where: (place: string) => boolean = () => true): number {
  const windows = windowsOf(m);
  return (
    total(windows, w => total(Object.keys(w.piles).filter(where), p => w.piles[p].rot)) / Math.max(1, windows.length)
  );
}

export const spawnBusy = (m: Measured): number => total(windowsOf(m), w => w.spawnBusy) / windowsOf(m).length;

/** The worst 100 ticks of CP + construction, per tick. */
export function worstHundred(m: Measured): number {
  let before = -1;
  let worst = Infinity;
  for (const w of windowsOf(m)) {
    const build = total(Object.keys(w.ops), id => -((w.ops[id].by || {}).build || 0));
    if (before >= 0) worst = Math.min(worst, (w.cp - before + build) / 100);
    before = w.cp;
  }
  return worst;
}

/** The worst 100 ticks of bank-adjusted profit, per tick. */
export function worstHundredProfit(m: Measured): number {
  let beforeCp = -1;
  let beforeBank = m.bankStart;
  let worst = Infinity;
  for (const w of windowsOf(m)) {
    const build = total(Object.keys(w.ops), id => -((w.ops[id].by || {}).build || 0));
    const bankNow = w.bankEnergy || 0;
    if (beforeCp >= 0) {
      const cred = bankCredit(beforeBank, bankNow, w.rcl);
      worst = Math.min(worst, (w.cp - beforeCp + build + cred) / 100);
    }
    beforeCp = w.cp;
    beforeBank = bankNow;
  }
  return worst;
}
