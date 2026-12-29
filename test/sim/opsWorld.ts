/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * test/sim/opsWorld.ts — the shared vocabulary for handcrafted ops scenarios.
 *
 * A handcrafted scenario stands up one exact situation, runs it, watches what the
 * bot does, and names a claim about it. These are the pieces every such test was
 * already rewriting by hand: the bot bundle, the empty room, running until
 * something happens, and finding what the bot built.
 *
 * Sweeps (scripts/scenario-kit/) are the other axis: bulk parameter grids whose
 * only claim is "nothing threw". Proof lives here; sweeps gather data.
 */
import * as fs from "fs";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

const rmSyncCompat = (fs as unknown as {
  rmSync?: (p: string, opts?: { recursive?: boolean; force?: boolean }) => void;
}).rmSync;

const cachedBots = new Map<string, { dir: string; file: string }>();
let exitCleanupRegistered = false;

function removeTempBot(dir: string, file: string): void {
  try {
    if (rmSyncCompat) {
      rmSyncCompat(dir, { recursive: true, force: true });
    } else {
      unlinkSync(file);
      rmdirSync(dir);
    }
  } catch {
    // Best-effort cleanup of temp bundle directory.
  }
}

function ensureExitCleanup(): void {
  if (exitCleanupRegistered) return;
  exitCleanupRegistered = true;
  process.once("exit", () => {
    for (const { dir, file } of cachedBots.values()) {
      removeTempBot(dir, file);
    }
    cachedBots.clear();
  });
}

/** 50x50, walled on the four edges, open inside. */
export const BORDERED_TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);

/**
 * Bundles src/ops/main.ts (or another `entry`) once per process per resolved
 * entry path and removes temp artifacts on process exit.
 * Call at describe scope, read `.file` inside the tests (it is empty until
 * mocha runs the before hook):
 *
 *   describe("...", function () {
 *     const bot = opsBot("ops-bank");
 *     it("...", () => { const sim = world(bot.file); });
 *   });
 */
const DEFAULT_OPS_ENTRY = path.resolve("src/ops/main.ts");

export function opsBot(label = "ops", entry = "src/ops/main.ts"): { readonly file: string } {
  const resolvedEntry = path.resolve(entry);
  let file = "";

  before(() => {
    const prebuilt = process.env.OPS_PREBUILT_BOT;
    if (prebuilt && resolvedEntry === DEFAULT_OPS_ENTRY && fs.existsSync(prebuilt)) {
      file = prebuilt;
      return;
    }
    const cached = cachedBots.get(resolvedEntry);
    if (cached) {
      file = cached.file;
      return;
    }
    ensureExitCleanup();
    const dir = mkdtempSync(path.join(tmpdir(), `${label}-`));
    const out = path.join(dir, "ops-main.js");
    try {
      buildSync({
        entryPoints: [resolvedEntry],
        bundle: true,
        platform: "node",
        format: "cjs",
        outfile: out
      });
    } catch (err) {
      removeTempBot(dir, out);
      throw err;
    }
    file = out;
    cachedBots.set(resolvedEntry, { dir, file });
  });

  return {
    get file() {
      return file;
    }
  };
}

export interface SimObject {
  type: string;
  structureType?: string;
  x: number;
  y: number;
  [key: string]: any;
}

export function objects(sim: any): SimObject[] {
  return Object.values(sim.roomObjects) as SimObject[];
}

/**
 * The first object of `type`. A constructionSite for that structure counts as
 * one: the bot's decision to *place* it is usually the thing under test, and
 * waiting for it to finish building only costs ticks.
 */
export function find(sim: any, type: string): SimObject | undefined {
  return objects(sim).find(
    o => o.type === type || (o.type === "constructionSite" && o.structureType === type)
  );
}

export function findAll(sim: any, type: string): SimObject[] {
  return objects(sim).filter(
    o => o.type === type || (o.type === "constructionSite" && o.structureType === type)
  );
}

/**
 * Tick up to `ticks` times, stopping the moment `done()` goes truthy; returns
 * whether it did. Prefer this over a fixed loop — a claim that can be proven in
 * 400 ticks should not spend 4000, since every scenario shares the unit suite.
 */
export function runUntil(sim: any, ticks: number, done: () => unknown): boolean {
  for (let i = 0; i < ticks; i++) {
    sim.tick();
    if (done()) return true;
  }
  return false;
}

/** Tick exactly `ticks` times, letting `watch` observe the world after each one. */
export function runFor(sim: any, ticks: number, watch?: (tick: number) => void): void {
  for (let i = 0; i < ticks; i++) {
    sim.tick();
    if (watch) watch(i);
  }
}

/** Chebyshev distance — how Screeps creeps actually walk. */
export const rangeTo = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** `n` extensions in the diagonal-grid shape the core layout puts them in. */
export const extensions = (
  n: number,
  opts: { energy?: number; level?: number } = {}
): Record<string, unknown>[] =>
  Array.from({ length: n }, (_, i) => ({
    type: "extension",
    x: 14 + (i % 10) * 2,
    y: 33 + Math.floor(i / 10) * 2,
    energy: opts.energy ?? 0,
    ...(opts.level === undefined ? {} : { level: opts.level })
  }));

/** Every tower the level allows, loaded: without them a grown room buys towers in the middle of a measurement. */
// eslint-disable-next-line @typescript-eslint/no-var-requires
export const towers: (level: number) => Record<string, unknown>[] = require("./gymStrip").towers;

/** The room's op plan as the bot last wrote it — for asserting on decisions, not just outcomes. */
export function plan(sim: any, room: string): any {
  return sim.memoryData.opsPlans?.[room];
}

/** A spawn site another player left behind. */
export const strangeSite = (_id: string, room: string): object => ({
  _id,
  type: "constructionSite",
  structureType: "spawn",
  name: "Spawn87",
  room,
  x: 6,
  y: 6,
  user: "foe",
  progress: 0,
  progressTotal: 15000
});
