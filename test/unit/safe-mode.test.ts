/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { maybeActivateSafeMode, shouldActivateSafeMode } from "../../src/ops/upkeep";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const g = global as any;

const makeBody = (parts: Record<string, number>, boosts: Record<string, string> = {}): any[] => {
  const out: any[] = [];
  for (const [type, count] of Object.entries(parts)) {
    for (let i = 0; i < count; i++) out.push({ type, hits: 100, boost: boosts[type] });
  }
  return out;
};

const hostile = (
  owner: string,
  x: number,
  y: number,
  parts: Record<string, number> = { attack: 1 },
  boosts: Record<string, string> = {}
): any => {
  const body = makeBody(parts, boosts);
  return {
    owner: { username: owner },
    pos: { x, y },
    body,
    getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length
  };
};

const struct = (
  structureType: string,
  x: number,
  y: number,
  hits: number,
  hitsMax: number,
  opts: { my?: boolean; active?: boolean; energy?: number } = {}
): any => ({
  structureType,
  pos: { x, y },
  hits,
  hitsMax,
  my: opts.my ?? true,
  store: { energy: opts.energy ?? 0 },
  isActive: () => opts.active ?? true
});

interface RoomSpec {
  name?: string;
  controller?: Partial<{
    my: boolean;
    safeMode: number;
    safeModeCooldown: number;
    safeModeAvailable: number;
    upgradeBlocked: number;
  }> | null;
  spawns?: any[];
  storage?: any;
  terminal?: any;
  towers?: any[];
  hostiles?: any[];
  activateResult?: number;
}

const makeRoom = (spec: RoomSpec = {}): { room: any; calls: string[] } => {
  const calls: string[] = [];
  const name = spec.name ?? "W2S32";
  const ctrl =
    spec.controller === null
      ? undefined
      : {
          my: true,
          safeMode: undefined,
          safeModeCooldown: 0,
          safeModeAvailable: 2,
          upgradeBlocked: undefined,
          ...spec.controller,
          activateSafeMode: () => {
            calls.push(name);
            return spec.activateResult ?? C.OK;
          }
        };
  const spawns = spec.spawns ?? [struct(C.STRUCTURE_SPAWN, 25, 25, 5000, 5000)];
  const towers = spec.towers ?? [];
  const hostiles = spec.hostiles ?? [];
  const room: any = {
    name,
    controller: ctrl,
    storage: spec.storage,
    terminal: spec.terminal,
    find: (type: number, opts?: { filter?: (s: any) => boolean }) => {
      if (type === C.FIND_MY_SPAWNS) return spawns;
      if (type === C.FIND_HOSTILE_CREEPS) return hostiles;
      if (type === C.FIND_MY_STRUCTURES) {
        const all = [...spawns, ...towers, ...(spec.storage ? [spec.storage] : []), ...(spec.terminal ? [spec.terminal] : [])];
        return opts?.filter ? all.filter(opts.filter) : all;
      }
      return [];
    }
  };
  return { room, calls };
};

describe("safe-mode activation", () => {
  const saved: Record<string, unknown> = {};
  before(() => {
    for (const k of Object.keys(C)) {
      saved[k] = g[k];
      g[k] = C[k];
    }
  });
  after(() => Object.assign(global, saved));

  it("activates when a player attacker is within range 3 of spawn, storage, or terminal", () => {
    assert.isTrue(
      shouldActivateSafeMode(makeRoom({ hostiles: [hostile("foe", 28, 25, { attack: 1 })] }).room),
      "range 3 of spawn"
    );
    assert.isTrue(
      shouldActivateSafeMode(makeRoom({ hostiles: [hostile("foe", 22, 22, { ranged_attack: 1 })] }).room),
      "range 3 diagonal of spawn"
    );
    assert.isTrue(
      shouldActivateSafeMode(makeRoom({ hostiles: [hostile("foe", 25, 28, { work: 1 })] }).room),
      "WORK dismantler within range 3 of spawn"
    );
    assert.isTrue(
      shouldActivateSafeMode(
        makeRoom({
          storage: struct(C.STRUCTURE_STORAGE, 10, 10, 10000, 10000),
          hostiles: [hostile("foe", 13, 10, { attack: 1 })]
        }).room
      ),
      "range 3 of storage"
    );
    assert.isTrue(
      shouldActivateSafeMode(
        makeRoom({
          terminal: struct(C.STRUCTURE_TERMINAL, 40, 40, 3000, 3000),
          hostiles: [hostile("foe", 37, 43, { ranged_attack: 1 })]
        }).room
      ),
      "range 3 of terminal"
    );
    assert.isFalse(
      shouldActivateSafeMode(
        makeRoom({
          storage: struct(C.STRUCTURE_STORAGE, 10, 10, 10000, 10000, { my: false }),
          hostiles: [hostile("foe", 12, 10, { attack: 1 })]
        }).room
      ),
      "ignores non-owned storage"
    );
    assert.isFalse(
      shouldActivateSafeMode(makeRoom({ hostiles: [hostile("foe", 29, 25, { attack: 1 })] }).room),
      "range 4 at full HP does not trigger"
    );
  });

  it("activates when a player attacker damages a critical structure and towers are absent, unloaded, or out-healed", () => {
    const farAttacker = hostile("foe", 10, 10, { attack: 1 });
    assert.isTrue(
      shouldActivateSafeMode(
        makeRoom({
          spawns: [struct(C.STRUCTURE_SPAWN, 25, 25, 4900, 5000)],
          hostiles: [farAttacker]
        }).room
      ),
      "no towers"
    );
    assert.isTrue(
      shouldActivateSafeMode(
        makeRoom({
          storage: struct(C.STRUCTURE_STORAGE, 30, 30, 9900, 10000),
          towers: [struct(C.STRUCTURE_TOWER, 25, 26, 3000, 3000, { energy: C.TOWER_ENERGY_COST - 1 })],
          hostiles: [farAttacker]
        }).room
      ),
      "unloaded tower"
    );
    assert.isFalse(
      shouldActivateSafeMode(
        makeRoom({
          spawns: [struct(C.STRUCTURE_SPAWN, 25, 25, 4900, 5000)],
          towers: [struct(C.STRUCTURE_TOWER, 12, 10, 3000, 3000, { energy: 1000 })],
          hostiles: [farAttacker]
        }).room
      ),
      "loaded tower out-damages unhealed attacker"
    );
    assert.isTrue(
      shouldActivateSafeMode(
        makeRoom({
          terminal: struct(C.STRUCTURE_TERMINAL, 30, 30, 2900, 3000),
          towers: [struct(C.STRUCTURE_TOWER, 35, 35, 3000, 3000, { energy: 1000 })],
          hostiles: [
            hostile("foe", 10, 10, { attack: 5, move: 5 }),
            hostile("foe", 9, 10, { heal: 15, move: 15 })
          ]
        }).room
      ),
      "remote tower out-healed by healer"
    );
    assert.isTrue(
      shouldActivateSafeMode(
        makeRoom({
          spawns: [struct(C.STRUCTURE_SPAWN, 25, 25, 4900, 5000)],
          towers: [struct(C.STRUCTURE_TOWER, 15, 10, 3000, 3000, { energy: 1000 })],
          hostiles: [
            hostile("foe", 10, 10, { tough: 10, attack: 5, move: 15 }, { tough: "XGHO2" }),
            hostile("foe", 9, 10, { heal: 10, move: 10 }, { heal: "XLHO2" })
          ]
        }).room
      ),
      "tower out-healed via boosted tough and heal"
    );
    assert.isFalse(
      shouldActivateSafeMode(
        makeRoom({
          spawns: [struct(C.STRUCTURE_SPAWN, 25, 25, 4900, 5000)],
          towers: [struct(C.STRUCTURE_TOWER, 15, 10, 3000, 3000, { energy: 1000 })],
          hostiles: [
            hostile("foe", 10, 10, { attack: 1 }),
            hostile("foe", 9, 10, { heal: 10, move: 10 })
          ]
        }).room
      ),
      "small 1-part attacker is not falsely marked out-healed when tower deals 600 > 120"
    );
    assert.isFalse(
      shouldActivateSafeMode(
        makeRoom({
          spawns: [struct(C.STRUCTURE_SPAWN, 25, 25, 4900, 5000)],
          hostiles: [hostile("foe", 10, 10, { move: 1 })]
        }).room
      ),
      "damaged spawn with only a harmless scout does not activate"
    );
  });

  it("does not activate on routine NPC raids at full or >=50% spawn HP", () => {
    assert.isFalse(
      shouldActivateSafeMode(makeRoom({ hostiles: [hostile("Invader", 26, 25, { attack: 5 })] }).room),
      "Invader adjacent to full-HP spawn"
    );
    assert.isFalse(
      shouldActivateSafeMode(makeRoom({ hostiles: [hostile("Source Keeper", 26, 25, { attack: 5 })] }).room),
      "Source Keeper adjacent to full-HP spawn"
    );
    assert.isFalse(
      shouldActivateSafeMode(
        makeRoom({
          spawns: [struct(C.STRUCTURE_SPAWN, 25, 25, 2500, 5000)],
          hostiles: [hostile("Invader", 26, 25, { attack: 5 })]
        }).room
      ),
      "Invader at exactly 50% spawn HP"
    );
  });

  it("activates as last resort when spawn is below 50% HP and any attacker is within range 3", () => {
    assert.isTrue(
      shouldActivateSafeMode(
        makeRoom({
          spawns: [struct(C.STRUCTURE_SPAWN, 25, 25, 2499, 5000)],
          hostiles: [hostile("Invader", 28, 25, { ranged_attack: 2 })]
        }).room
      ),
      "Invader within range 3 of spawn below 50%"
    );
    assert.isFalse(
      shouldActivateSafeMode(
        makeRoom({
          spawns: [struct(C.STRUCTURE_SPAWN, 25, 25, 2499, 5000)],
          hostiles: [hostile("Invader", 29, 25, { ranged_attack: 2 })]
        }).room
      ),
      "Invader at range 4 does not trigger last resort"
    );
    assert.isFalse(
      shouldActivateSafeMode(
        makeRoom({
          spawns: [struct(C.STRUCTURE_SPAWN, 25, 25, 2499, 5000)],
          hostiles: [hostile("Invader", 26, 25, { move: 1, heal: 1 })]
        }).room
      ),
      "non-attacker within range 3 of low spawn does not trigger"
    );
  });

  it("never activates on harmless scouts (no ATTACK, RANGED_ATTACK, or WORK)", () => {
    assert.isFalse(
      shouldActivateSafeMode(makeRoom({ hostiles: [hostile("foe", 25, 26, { move: 1, carry: 1, heal: 2, claim: 1 })] }).room)
    );
  });

  it("respects controller preconditions and standing spawn requirement", () => {
    const threat = [hostile("foe", 26, 25, { attack: 5 })];
    assert.isFalse(shouldActivateSafeMode(makeRoom({ controller: null, hostiles: threat }).room), "no controller");
    assert.isFalse(shouldActivateSafeMode(makeRoom({ controller: { my: false }, hostiles: threat }).room), "not mine");
    assert.isFalse(shouldActivateSafeMode(makeRoom({ controller: { safeMode: 100 }, hostiles: threat }).room), "active");
    assert.isFalse(
      shouldActivateSafeMode(makeRoom({ controller: { safeModeCooldown: 500 }, hostiles: threat }).room),
      "cooldown"
    );
    assert.isFalse(
      shouldActivateSafeMode(makeRoom({ controller: { safeModeAvailable: 0 }, hostiles: threat }).room),
      "0 charges"
    );
    assert.isFalse(
      shouldActivateSafeMode(makeRoom({ controller: { upgradeBlocked: 20 }, hostiles: threat }).room),
      "upgradeBlocked"
    );
    assert.isFalse(shouldActivateSafeMode(makeRoom({ spawns: [], hostiles: threat }).room), "no spawn");
    assert.isFalse(
      shouldActivateSafeMode(
        makeRoom({ spawns: [struct(C.STRUCTURE_SPAWN, 25, 25, 5000, 5000, { active: false })], hostiles: threat }).room
      ),
      "inactive spawn"
    );
  });

  it("enforces one room in safe mode at a time across owned rooms", () => {
    const threat = [hostile("foe", 26, 25, { attack: 5 })];
    const alreadySafe = makeRoom({ name: "W1S1", controller: { safeMode: 1000 }, spawns: [] });
    const threatened = makeRoom({ name: "W2S32", hostiles: threat });
    assert.isUndefined(maybeActivateSafeMode([alreadySafe.room, threatened.room]));
    assert.deepEqual(threatened.calls, []);

    const r1 = makeRoom({ name: "W2S32", hostiles: threat });
    const r2 = makeRoom({ name: "W3S32", hostiles: threat });
    assert.equal(maybeActivateSafeMode([r1.room, r2.room]), "W2S32");
    assert.deepEqual(r1.calls, ["W2S32"]);
    assert.deepEqual(r2.calls, []);

    const fail = makeRoom({ name: "W1S32", hostiles: threat, activateResult: C.ERR_TIRED });
    const fallback = makeRoom({ name: "W4S32", hostiles: threat });
    assert.equal(maybeActivateSafeMode([fail.room, fallback.room]), "W4S32");
    assert.deepEqual(fail.calls, ["W1S32"]);
    assert.deepEqual(fallback.calls, ["W4S32"]);
  });
});
