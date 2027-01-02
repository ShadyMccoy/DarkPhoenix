import { assert } from "chai";
import type { Gate } from "../../src/ops/ambient";
import {
  NEWS_EVERY,
  News,
  addressOf,
  crossId,
  gateTo,
  liveShards,
  newsFrom,
  roomsElsewhere,
  shareCpu,
  splitCpu,
  tellNews,
  worthLooking
} from "../../src/ops/shards";

const g = global as Record<string, unknown>;

interface SavedGlobal {
  existed: boolean;
  descriptor?: PropertyDescriptor;
}

const savedGlobals = new Map<string, SavedGlobal>();

function saveGlobal(name: string): void {
  if (!savedGlobals.has(name)) {
    const existed = Object.prototype.hasOwnProperty.call(g, name);
    savedGlobals.set(name, { existed, descriptor: existed ? Object.getOwnPropertyDescriptor(g, name) : undefined });
  }
}

function setGlobal(name: string, value: unknown): void {
  saveGlobal(name);
  g[name] = value;
}

function deleteGlobal(name: string): void {
  saveGlobal(name);
  delete g[name];
}

function restoreGlobals(): void {
  for (const [name, saved] of savedGlobals.entries()) {
    if (saved.existed && saved.descriptor) {
      Object.defineProperty(g, name, saved.descriptor);
    } else {
      delete g[name];
    }
  }
  savedGlobals.clear();
}

let shardSeq = 0;
const nextShard = (): string => `shardTest${shardSeq++}`;

const makeNews = (room: string, unseen: number, rooms?: number): News => ({
  room,
  unseen,
  lands: [],
  ...(rooms !== undefined ? { base: { room, standing: true, rooms, walk: 10, spots: [2] } } : {})
});

const makeGate = (shard: string, room: string, x = 25, y = 25): Gate => ({
  x,
  y,
  to: { shard, room }
});

describe("ops/shards", () => {
  let origConsoleLog: typeof console.log;

  beforeEach(() => {
    origConsoleLog = console.log;
    setGlobal("OK", 0);
    setGlobal("Memory", {});
    setGlobal("Game", {
      time: 100,
      shard: { name: "shard0" },
      cpu: {
        shardLimits: {},
        setShardLimits: () => 0
      }
    });
    setGlobal("InterShardMemory", {
      getRemote: () => "",
      setLocal: () => undefined
    });
  });

  afterEach(() => {
    console.log = origConsoleLog;
    restoreGlobals();
  });

  describe("addressOf and crossId", () => {
    it("formats gate address and crossing job id", () => {
      assert.equal(addressOf(makeGate("shard2", "E1N1")), "shard2/E1N1");
      assert.equal(crossId("claim", "shard2/E1N1"), "cross:claim:shard2/E1N1");
    });
  });

  describe("gateTo", () => {
    it("returns undefined when address has no slash", () => {
      Memory.opsRooms = { W1N1: { gates: [makeGate("shard1", "E1N1")] } };
      assert.isUndefined(gateTo("E1N1"));
    });

    it("returns matching gate with its host room", () => {
      const target = makeGate("shard1", "E2N3", 12, 34);
      Memory.opsRooms = {
        W1N1: { gates: [makeGate("shard2", "W5S5")] },
        W2N2: { gates: [target] }
      };
      assert.deepEqual(gateTo("shard1/E2N3"), { ...target, room: "W2N2" });
    });

    it("returns undefined when gate or Memory.opsRooms is missing", () => {
      delete Memory.opsRooms;
      assert.isUndefined(gateTo("shard1/E2N3"));

      Memory.opsRooms = {
        W1N1: {},
        W2N2: { gates: [makeGate("shard1", "E9N9")] }
      };
      assert.isUndefined(gateTo("shard1/E2N3"));
    });
  });

  describe("newsFrom", () => {
    it("parses a valid news array", () => {
      const shard = nextShard();
      const expected = [makeNews("E1N1", 2, 3)];
      setGlobal("InterShardMemory", {
        getRemote: (s: string) => (s === shard ? JSON.stringify(expected) : ""),
        setLocal: () => undefined
      });
      assert.deepEqual(newsFrom(shard), expected);
    });

    it("returns [] for empty string or null remote payload", () => {
      const shardEmpty = nextShard();
      const shardNull = nextShard();
      setGlobal("InterShardMemory", {
        getRemote: (s: string) => (s === shardEmpty ? "" : (null as unknown as string)),
        setLocal: () => undefined
      });
      assert.deepEqual(newsFrom(shardEmpty), []);
      assert.deepEqual(newsFrom(shardNull), []);
    });

    it("falls back to last news or [] on invalid JSON", () => {
      const cold = nextShard();
      setGlobal("InterShardMemory", { getRemote: () => "{bad json", setLocal: () => undefined });
      assert.deepEqual(newsFrom(cold), []);

      const warm = nextShard();
      const cached = [makeNews("W1N1", 1)];
      setGlobal("InterShardMemory", { getRemote: () => JSON.stringify(cached), setLocal: () => undefined });
      assert.deepEqual(newsFrom(warm), cached);

      Game.time += NEWS_EVERY;
      setGlobal("InterShardMemory", { getRemote: () => "{bad json", setLocal: () => undefined });
      assert.deepEqual(newsFrom(warm), cached);
    });

    for (const payload of ["null", "{}", "123"]) {
      it(`rejects non-array JSON ${payload} without poisoning the cache (cold and warm)`, () => {
        const cold = nextShard();
        let coldReads = 0;
        setGlobal("InterShardMemory", {
          getRemote: () => {
            coldReads++;
            return payload;
          },
          setLocal: () => undefined
        });
        assert.deepEqual(newsFrom(cold), []);
        assert.deepEqual(newsFrom(cold), []);
        assert.equal(coldReads, 1);

        const warm = nextShard();
        const cached = [makeNews("E3N3", 4, 2)];
        setGlobal("InterShardMemory", { getRemote: () => JSON.stringify(cached), setLocal: () => undefined });
        assert.deepEqual(newsFrom(warm), cached);

        Game.time += NEWS_EVERY;
        let warmReads = 0;
        setGlobal("InterShardMemory", {
          getRemote: () => {
            warmReads++;
            return payload;
          },
          setLocal: () => undefined
        });
        assert.deepEqual(newsFrom(warm), cached);
        assert.deepEqual(newsFrom(warm), cached);
        assert.equal(warmReads, 1);
      });
    }

    it("caches for NEWS_EVERY ticks and refreshes on expiry", () => {
      const shard = nextShard();
      const first = [makeNews("E1N1", 3)];
      const second = [makeNews("E1N1", 0)];
      let reads = 0;
      let current = first;
      setGlobal("InterShardMemory", {
        getRemote: () => {
          reads++;
          return JSON.stringify(current);
        },
        setLocal: () => undefined
      });

      Game.time = 200;
      assert.deepEqual(newsFrom(shard), first);
      assert.equal(reads, 1);

      current = second;
      Game.time = 200 + NEWS_EVERY - 1;
      assert.deepEqual(newsFrom(shard), first);
      assert.equal(reads, 1);

      Game.time = 200 + NEWS_EVERY;
      assert.deepEqual(newsFrom(shard), second);
      assert.equal(reads, 2);
    });

    it("refreshes immediately when Game.time resets below last cached tick", () => {
      const shard = nextShard();
      const stale = [makeNews("E1N1", 5)];
      const fresh = [makeNews("E1N1", 0, 1)];
      let reads = 0;
      let current = stale;
      setGlobal("InterShardMemory", {
        getRemote: () => {
          reads++;
          return JSON.stringify(current);
        },
        setLocal: () => undefined
      });

      Game.time = 500;
      assert.deepEqual(newsFrom(shard), stale);
      assert.equal(reads, 1);

      current = fresh;
      Game.time = 10;
      assert.deepEqual(newsFrom(shard), fresh);
      assert.equal(reads, 2);

      Game.time = 10 + NEWS_EVERY - 1;
      current = stale;
      assert.deepEqual(newsFrom(shard), fresh);
      assert.equal(reads, 2);

      Game.time = 10 + NEWS_EVERY;
      assert.deepEqual(newsFrom(shard), stale);
      assert.equal(reads, 3);
    });

    it("handles undefined InterShardMemory without throwing", () => {
      const cold = nextShard();
      deleteGlobal("InterShardMemory");
      assert.deepEqual(newsFrom(cold), []);

      const warm = nextShard();
      const cached = [makeNews("W4N4", 1)];
      setGlobal("InterShardMemory", { getRemote: () => JSON.stringify(cached), setLocal: () => undefined });
      assert.deepEqual(newsFrom(warm), cached);

      Game.time += NEWS_EVERY;
      deleteGlobal("InterShardMemory");
      assert.deepEqual(newsFrom(warm), cached);
    });
  });

  describe("tellNews", () => {
    it("writes JSON when InterShardMemory is defined", () => {
      const payload = [makeNews("E1N1", 1, 2)];
      let written: string | undefined;
      setGlobal("InterShardMemory", {
        getRemote: () => "",
        setLocal: (data: string) => {
          written = data;
        }
      });
      tellNews(payload);
      assert.equal(written, JSON.stringify(payload));
    });

    it("is a no-op when InterShardMemory is undefined", () => {
      deleteGlobal("InterShardMemory");
      assert.doesNotThrow(() => tellNews([makeNews("E1N1", 1)]));
    });
  });

  describe("liveShards", () => {
    it("returns [] when InterShardMemory is undefined", () => {
      Game.cpu.shardLimits = { shard0: 100, shard1: 20 };
      deleteGlobal("InterShardMemory");
      assert.deepEqual(liveShards(), []);
    });

    it("excludes current shard and zero-cpu shards", () => {
      Game.shard.name = "shard1";
      Game.cpu.shardLimits = { shard0: 50, shard1: 100, shard2: 0, shard3: 20 };
      assert.deepEqual(liveShards(), ["shard0", "shard3"]);
    });

    it("returns [] when shardLimits is undefined", () => {
      setGlobal("Game", {
        time: 100,
        shard: { name: "shard0" },
        cpu: { setShardLimits: () => 0 }
      });
      assert.deepEqual(liveShards(), []);
    });
  });

  describe("worthLooking", () => {
    it("checks shard liveness and whether the arrival room still has unseen neighbors", () => {
      const seenShard = nextShard();
      const unseenShard = nextShard();
      const absentShard = nextShard();
      const deadShard = nextShard();
      const remote: Record<string, string> = {
        [seenShard]: JSON.stringify([makeNews("E1N1", 0)]),
        [unseenShard]: JSON.stringify([makeNews("E1N1", 2)]),
        [absentShard]: JSON.stringify([makeNews("W9S9", 0)])
      };
      Game.cpu.shardLimits = { shard0: 100, [seenShard]: 20, [unseenShard]: 20, [absentShard]: 20, [deadShard]: 0 };
      setGlobal("InterShardMemory", { getRemote: (s: string) => remote[s] ?? "", setLocal: () => undefined });

      setGlobal("Memory", {
        opsRooms: { W0N0: { gates: [seenShard, unseenShard, absentShard, deadShard].map(s => makeGate(s, "E1N1")) } }
      });
      Game.spawns = { Spawn1: {} as StructureSpawn };

      assert.isFalse(worthLooking(makeGate(seenShard, "E1N1")));
      assert.isTrue(worthLooking(makeGate(unseenShard, "E1N1")));
      assert.isTrue(worthLooking(makeGate(absentShard, "E1N1")));
      assert.isFalse(worthLooking(makeGate(deadShard, "E1N1")));
    });
  });

  describe("from shard to shard", () => {
    const told = (room: string, to: string[], unseen = 0, beyond = 0): News => ({ ...makeNews(room, unseen), to, beyond });

    /** home - middle - last, and home - side: seen from `here`. */
    function look(here: "home" | "middle" | "side" | "last", last = told("E1N1", [], 1)): (shard: string) => boolean {
      const id = { home: nextShard(), middle: nextShard(), side: nextShard(), last: nextShard() };
      const links: Record<string, string[]> = {
        home: [id.middle, id.side],
        middle: [id.home, id.side, id.last],
        side: [id.home, id.middle],
        last: [id.middle]
      };
      const news: Record<string, News[]> = {
        [id.home]: [{ ...makeNews("E1N1", 0, 3), to: links.home }],
        [id.middle]: [told("E1N1", links.middle, 0, last.unseen)],
        [id.side]: [told("E1N1", links.side, 1)],
        [id.last]: [{ ...last, to: links.last }]
      };
      Game.shard.name = id[here];
      Game.spawns = here === "home" ? { Spawn1: {} as StructureSpawn } : {};
      Game.cpu.shardLimits = { [id.home]: 291, [id.middle]: 3, [id.side]: 3, [id.last]: 3 };
      Memory.opsRooms = { E1N1: { gates: links[here].map(s => makeGate(s, "E1N1")) } };
      setGlobal("InterShardMemory", { getRemote: (s: string) => JSON.stringify(news[s]), setLocal: () => undefined });
      return shard => worthLooking(makeGate(id[shard as keyof typeof id], "E1N1"));
    }

    it("a shard where all is seen is still gone through for what lies behind it", () => {
      assert.isTrue(look("home")("middle"));
      assert.isFalse(look("home", told("E1N1", [], 0))("middle"));
    });

    it("a room not seen yet is worth it on any shard, also on one come from", () => {
      look("middle");
      const home = Memory.opsRooms!.E1N1.gates![0].to.shard;
      assert.isFalse(worthLooking(makeGate(home, "E1N1")));
      assert.isTrue(worthLooking(makeGate(home, "W9N9")));
    });

    it("a known room with unseen neighbors is worth it on any shard, also back home or sideways", () => {
      const fromMiddle = look("middle");
      const home = Memory.opsRooms!.E1N1.gates![0].to.shard;
      const side = Memory.opsRooms!.E1N1.gates![1].to.shard;
      const remote: Record<string, string> = {
        [home]: JSON.stringify([makeNews("E1N1", 0, 3), told("W20S30", [Game.shard.name], 2)]),
        [side]: JSON.stringify([told("E1N1", [home, Game.shard.name], 1)])
      };
      setGlobal("InterShardMemory", {
        getRemote: (s: string) => (remote[s] !== undefined ? remote[s] : "[]"),
        setLocal: () => undefined
      });
      Game.time += 50;
      assert.isFalse(worthLooking(makeGate(home, "E1N1")));
      assert.isTrue(worthLooking(makeGate(home, "W20S30")));
      assert.isTrue(fromMiddle("side"));
    });

    it("to rooms already swept, scouts only go further out: not home, not back from last", () => {
      const fromMiddle = look("middle");
      assert.isTrue(fromMiddle("last"));
      assert.isFalse(fromMiddle("home"));
      assert.isFalse(look("last")("middle"));
    });

    it("every shard that news tells of gets 3 CPU in one split", () => {
      const [near, far, farther] = [nextShard(), nextShard(), nextShard()];
      Game.cpu.shardLimits = { shard0: 297, [near]: 3 };
      Memory.opsRooms = { W0N0: { gates: [makeGate(near, "E1N1")] } };
      setGlobal("InterShardMemory", {
        getRemote: () => JSON.stringify([told("E1N1", ["shard0", far, farther])]),
        setLocal: () => undefined
      });
      const splits: unknown[] = [];
      Game.cpu.setShardLimits = limits => (splits.push(limits), 0);
      console.log = () => undefined;
      splitCpu(5);
      assert.deepEqual(splits, [{ shard0: 291, [near]: 3, [far]: 3, [farther]: 3 }]);
    });
  });

  describe("roomsElsewhere", () => {
    it("sums base room counts across live shards and treats missing base as 0", () => {
      const shardA = nextShard();
      const shardB = nextShard();
      const shardC = nextShard();
      const dead = nextShard();
      const remote: Record<string, string> = {
        [shardA]: JSON.stringify([makeNews("E1N1", 0), makeNews("E2N2", 1, 4)]),
        [shardB]: JSON.stringify([makeNews("W1N1", 3)]),
        [shardC]: JSON.stringify([makeNews("S1W1", 0, 2)]),
        [dead]: JSON.stringify([makeNews("N1E1", 0, 9)])
      };
      Game.cpu.shardLimits = { shard0: 100, [shardA]: 30, [shardB]: 20, [shardC]: 25, [dead]: 0 };
      setGlobal("InterShardMemory", { getRemote: (s: string) => remote[s] ?? "", setLocal: () => undefined });

      assert.equal(roomsElsewhere(), 6);
    });
  });

  describe("shareCpu", () => {
    it("returns null when fewer than two shards are active", () => {
      assert.isNull(shareCpu({ shard0: 100 }, { shard0: 5 }));
      assert.isNull(shareCpu({ shard0: 100, shard1: 20 }, { shard0: 5, shard1: 0 }));
      assert.isNull(shareCpu({ shard0: 100, shard1: 0 }, { shard0: 5, shard1: 5 }));
    });

    it("splits proportionally and preserves integer sum", () => {
      assert.deepEqual(shareCpu({ shard0: 280, shard1: 20 }, { shard0: 18, shard1: 6 }), { shard0: 225, shard1: 75 });
      const odd = shareCpu({ shard0: 280, shard1: 20 }, { shard0: 18, shard1: 5 });
      assert.isNotNull(odd);
      assert.equal(odd!.shard0 + odd!.shard1, 300);
      assert.isTrue(Number.isInteger(odd!.shard0) && Number.isInteger(odd!.shard1));
    });

    it("enforces CPU_FLOOR = 20 and returns null when total CPU cannot cover it", () => {
      assert.deepEqual(shareCpu({ shard0: 295, shard1: 5 }, { shard0: 30, shard1: 1 }), { shard0: 280, shard1: 20 });
      assert.isNull(shareCpu({ shard0: 25, shard1: 10 }, { shard0: 1, shard1: 1 }));
    });

    it("respects SHORT_OF_SHARE = 0.75 threshold", () => {
      assert.isNull(shareCpu({ shard0: 225, shard1: 75 }, { shard0: 18, shard1: 6 }));
      assert.isNull(shareCpu({ shard0: 240, shard1: 60 }, { shard0: 18, shard1: 6 }));
      assert.deepEqual(shareCpu({ shard0: 245, shard1: 55 }, { shard0: 18, shard1: 6 }), { shard0: 225, shard1: 75 });
    });

    it("preserves roomless shards and zero-CPU shards", () => {
      assert.deepEqual(
        shareCpu({ shard0: 250, shard1: 20, shard2: 30, shardX: 0 }, { shard0: 10, shard1: 5, shard2: 0, shardX: 0 }),
        { shard0: 180, shard1: 90, shard2: 30, shardX: 0 }
      );
    });
  });

  describe("splitCpu", () => {
    it("skips when Memory.shareCpu is false or no other live shards exist", () => {
      let called = false;
      const other = nextShard();
      Game.cpu.shardLimits = { shard0: 280, [other]: 20 };
      Game.cpu.setShardLimits = () => {
        called = true;
        return 0;
      };
      Memory.shareCpu = false;
      setGlobal("InterShardMemory", {
        getRemote: () => JSON.stringify([makeNews("E1N1", 0, 10)]),
        setLocal: () => undefined
      });
      splitCpu(10);
      assert.isFalse(called);

      Memory.shareCpu = true;
      Game.cpu.shardLimits = { shard0: 300 };
      splitCpu(10);
      assert.isFalse(called);
    });

    it("defers when another shard has more rooms or wins lexicographic tie-break", () => {
      let called = false;
      const bigger = nextShard();
      Game.shard.name = "shardMid";
      Game.cpu.shardLimits = { shardMid: 280, [bigger]: 20 };
      Game.cpu.setShardLimits = () => {
        called = true;
        return 0;
      };
      setGlobal("InterShardMemory", {
        getRemote: () => JSON.stringify([makeNews("E1N1", 0, 6)]),
        setLocal: () => undefined
      });
      splitCpu(5);
      assert.isFalse(called);

      const lower = "aShardTie";
      Game.shard.name = "bShardTie";
      Game.cpu.shardLimits = { bShardTie: 280, [lower]: 20 };
      setGlobal("InterShardMemory", {
        getRemote: () => JSON.stringify([makeNews("E1N1", 0, 5)]),
        setLocal: () => undefined
      });
      splitCpu(5);
      assert.isFalse(called);
    });

    it("leads on tie when shard name is lower and logs only when setShardLimits returns OK", () => {
      const calls: Record<string, number>[] = [];
      const logs: string[] = [];
      const higher = "zShardLead";
      let result = 0;

      console.log = (...args: unknown[]) => {
        logs.push(args.map(String).join(" "));
      };
      Game.shard.name = "aShardLead";
      Game.cpu.shardLimits = { aShardLead: 280, [higher]: 20 };
      Game.cpu.setShardLimits = (limits: Record<string, number>) => {
        calls.push(limits);
        return result as ScreepsReturnCode;
      };
      setGlobal("InterShardMemory", {
        getRemote: () => JSON.stringify([makeNews("E1N1", 0, 5)]),
        setLocal: () => undefined
      });

      splitCpu(5);
      assert.deepEqual(calls, [{ aShardLead: 150, [higher]: 150 }]);
      assert.deepEqual(logs, [`[ops] cpu by rooms: ${JSON.stringify({ aShardLead: 150, [higher]: 150 })}`]);

      calls.length = 0;
      logs.length = 0;
      result = -1;
      splitCpu(5);
      assert.deepEqual(calls, [{ aShardLead: 150, [higher]: 150 }]);
      assert.deepEqual(logs, []);
    });

    it("leads when owning strictly more rooms and skips setShardLimits when already balanced", () => {
      const calls: Record<string, number>[] = [];
      const other = nextShard();
      Game.shard.name = "zShardMost";
      Game.cpu.shardLimits = { zShardMost: 225, [other]: 75 };
      Game.cpu.setShardLimits = (limits: Record<string, number>) => {
        calls.push(limits);
        return 0;
      };
      setGlobal("InterShardMemory", {
        getRemote: () => JSON.stringify([makeNews("E1N1", 0, 6)]),
        setLocal: () => undefined
      });

      splitCpu(18);
      assert.deepEqual(calls, []);

      Game.cpu.shardLimits = { zShardMost: 280, [other]: 20 };
      splitCpu(18);
      assert.deepEqual(calls, [{ zShardMost: 225, [other]: 75 }]);
    });

    describe("shards without rooms", () => {
      let calls: Record<string, number>[];

      beforeEach(() => {
        calls = [];
        console.log = () => undefined;
        Game.cpu.setShardLimits = (limits: Record<string, number>) => {
          calls.push(limits);
          return 0;
        };
        Memory.opsRooms = { W0S30: { gates: [makeGate("shardNear", "W0S30"), makeGate("shardX", "W0S30")] } };
      });

      it("takes a shard that says it has no rooms down to 3 CPU, and gives 3 to one beyond a gate that has none", () => {
        const told = nextShard();
        setGlobal("InterShardMemory", {
          getRemote: (s: string) => (s === told ? JSON.stringify([makeNews("W0S30", 4)]) : ""),
          setLocal: () => undefined
        });
        Memory.opsRooms = { W0S30: { gates: [makeGate(told, "W0S30"), makeGate("shardX", "W0S30")] } };
        Game.cpu.shardLimits = { shard0: 272, [told]: 28, shardFar: 0 };
        splitCpu(33);
        assert.deepEqual(calls, [{ shard0: 294, [told]: 3, shardFar: 0, shardX: 3 }]);
      });

      it("does not cut a shard that has told nothing: it may have rooms", () => {
        const silent = nextShard();
        Memory.opsRooms = {};
        Game.cpu.shardLimits = { shard0: 272, [silent]: 28 };
        splitCpu(33);
        assert.deepEqual(calls, []);
      });

      it("shares what a roomless shard gives up by rooms", () => {
        const [ours, told] = [nextShard(), nextShard()];
        setGlobal("InterShardMemory", {
          getRemote: (s: string) => JSON.stringify([makeNews("W0S30", 0, s === ours ? 5 : undefined)]),
          setLocal: () => undefined
        });
        Memory.opsRooms = {};
        Game.cpu.shardLimits = { shard0: 230, [ours]: 20, [told]: 50 };
        splitCpu(10);
        assert.deepEqual(calls, [{ shard0: 198, [ours]: 99, [told]: 3 }]);
      });

      it("works when all the CPU is on one shard", () => {
        Game.cpu.shardLimits = { shard0: 300 };
        splitCpu(33);
        assert.deepEqual(calls, [{ shard0: 294, shardNear: 3, shardX: 3 }]);
      });

      it("does nothing on a server without shards", () => {
        deleteGlobal("InterShardMemory");
        setGlobal("Game", { time: 100, cpu: {} });
        assert.doesNotThrow(() => splitCpu(1));
      });

      it("asks for nothing once each has some", () => {
        Game.cpu.shardLimits = { shard0: 294, shardNear: 3, shardX: 3 };
        splitCpu(33);
        assert.deepEqual(calls, []);
      });

      it("does not go below the floor of the shard that pays, nor against Memory.shareCpu", () => {
        Game.cpu.shardLimits = { shard0: 25 };
        splitCpu(1);
        Memory.shareCpu = false;
        Game.cpu.shardLimits = { shard0: 300 };
        splitCpu(1);
        assert.deepEqual(calls, []);
      });
    });
  });
});
