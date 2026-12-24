import { assert } from "chai";
import { Home, offers, Vein, World } from "../../src/ops/offers";
import { Plan, RoomProblem, solve } from "../../src/ops/search";

function dice(seed: number): () => number {
  let s = seed * 7919;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** Rooms in a row, each with two sources of its own and one or two next door. Numbers only, no game. */
function randomWorld(seed: number, rooms: number, remotes = 2): World {
  const d = dice(seed);
  const homes: Home[] = [];
  const veins: Vein[] = [];
  const legs: World["legs"] = {};
  const way = (a: string, b: string, near: number, far: number): void => {
    const dist = Math.round(near + (far - near) * d());
    (legs[a] = legs[a] ?? {})[b] = { dist, steps: dist };
    (legs[b] = legs[b] ?? {})[a] = { dist, steps: dist };
  };
  for (let r = 0; r < rooms; r++) {
    const home = { name: `R${r}`, hub: `hub${r}`, controller: `ctrl${r}`, budget: 1300, spawns: 1 };
    homes.push(home);
    way(home.hub, home.controller, 5, 30);
    for (let s = 0; s < 2 + remotes; s++) {
      const remote = s >= 2;
      const controller = remote ? `far${r}` : home.controller;
      const id = `s${r}.${s}`;
      veins.push({ id, room: remote ? `far${r}` : home.name, spots: 3, controller, unowned: remote });
      way(home.hub, id, remote ? 40 : 5, remote ? 90 : 35);
      way(home.controller, id, remote ? 40 : 5, remote ? 90 : 35);
    }
    if (remotes > 0) way(home.hub, `far${r}`, 40, 90);
  }
  return { homes, veins, legs };
}

/** Every mix of offers with every sink, no grid and no shortcuts: worth against CPU. */
function everyFinish(room: RoomProblem): { worth: number; cpu: number }[] {
  const out = [{ worth: 0, cpu: 0 }];
  const go = (k: number, hub: number, ctrl: number, parts: number, cpu: number): void => {
    if (parts > room.parts) return;
    if (k === room.choices.length) {
      for (const s of room.sinks(Math.floor(ctrl * 2) / 2)) {
        if (s.hub <= hub && parts + s.parts <= room.parts) out.push({ worth: s.worth, cpu: cpu + s.cpu });
      }
      return;
    }
    go(k + 1, hub, ctrl, parts, cpu);
    for (const o of room.choices[k].offers) go(k + 1, hub + o.hub, ctrl + o.ctrl, parts + o.parts, cpu + o.cpu);
  };
  go(0, 0, 0, 0, 0);
  return out;
}

function bruteForce(rooms: RoomProblem[], cpu: number): number {
  const fronts = rooms.map(room => {
    let top = -1;
    return everyFinish(room)
      .sort((a, b) => a.cpu - b.cpu || b.worth - a.worth)
      .filter(f => f.worth > top && ((top = f.worth), true));
  });
  const go = (r: number, left: number): number =>
    r === fronts.length
      ? 0
      : fronts[r].reduce((best, f) => (f.cpu <= left + 1e-9 ? Math.max(best, f.worth + go(r + 1, left - f.cpu)) : best), 0);
  return go(0, cpu);
}

/** The plan's picks added up again from scratch, against every limit. */
function audit(rooms: RoomProblem[], cpu: number, plan: Plan): void {
  let worth = 0;
  let spent = 0;
  for (const room of rooms) {
    const took = room.choices.map(c => c.offers.find(o => o.id === plan.picks[c.id])).filter(o => o !== undefined);
    const total = (k: "hub" | "ctrl" | "parts" | "cpu"): number => took.reduce((n, o) => n + (o ? o[k] : 0), 0);
    const sink = room.sinks(Math.floor(total("ctrl") * 2) / 2).find(s => s.id === plan.picks[room.id]);
    assert.isAtMost(total("parts") + (sink?.parts ?? 0), room.parts + 1e-6, `${room.id} spawn time`);
    assert.isAtLeast(total("hub") - (sink?.hub ?? 0), -1e-6, `${room.id} pays its own bodies`);
    worth += sink?.worth ?? 0;
    spent += total("cpu") + (sink?.cpu ?? 0);
  }
  assert.isAtMost(spent, cpu + 1e-6, "CPU cap");
  assert.closeTo(worth, plan.worth, 1e-6, "claimed worth is the worth of the picks");
}

describe("ops search", function () {
  this.timeout(20000);

  it("comes within 5% of brute force, and 1.5% on average, on worlds small enough to list", () => {
    let total = 0;
    let runs = 0;
    for (let seed = 1; seed <= 12; seed++) {
      for (const cpu of [3, 6, 10]) {
        const rooms = offers(randomWorld(seed, 2));
        const plan = solve(rooms, cpu);
        audit(rooms, cpu, plan);
        const best = bruteForce(rooms, cpu);
        assert.isAtLeast(plan.worth, best * 0.95, `seed ${seed} cpu ${cpu}`);
        total += plan.worth / best;
        runs++;
      }
    }
    assert.isAtLeast(total / runs, 0.985);
  });

  it("keeps every limit across many rooms", () => {
    for (let seed = 1; seed <= 5; seed++) {
      const rooms = offers(randomWorld(seed, 6));
      audit(rooms, 18, solve(rooms, 18));
    }
  });

  it("is never worse off with more CPU", () => {
    const rooms = offers(randomWorld(3, 3));
    let last = 0;
    for (let cpu = 1; cpu <= 20; cpu++) {
      const { worth } = solve(rooms, cpu);
      assert.isAtLeast(worth, last - 1e-9, `cpu ${cpu}`);
      last = worth;
    }
  });

  it("reserves a room for two sources that would not each pay for their own reserver", () => {
    const rooms = offers(randomWorld(1, 1));
    const { picks } = solve(rooms, 20);
    const remote = picks["R0/far0"] ?? "";
    assert.include(remote, "reserve2");
    assert.include(remote, "s0.2");
    assert.include(remote, "s0.3");
    assert.equal(remote.split("reserve").length - 1, 1);
  });

  it("gives a remote source to the spawn with the shorter walk, and an owned room its own", () => {
    const world = randomWorld(2, 2);
    for (const id of ["s0.0", "s0.2"]) {
      world.legs.hub1[id] = { dist: 1, steps: 1 };
      world.legs[id].hub1 = { dist: 1, steps: 1 };
    }
    const names = offers(world).map(r => r.choices.map(c => c.offers.map(o => o.id).join()).join());
    assert.include(names[0], "s0.0");
    assert.notInclude(names[1], "s0.0");
    assert.include(names[1], "s0.2");
    assert.notInclude(names[0], "s0.2");
  });
});
