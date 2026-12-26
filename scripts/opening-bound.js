/**
 * The best opening the rules allow, by search. A tick model of one spawn, its sources and one controller:
 * 300e to start, +1 e/t while the spawn is under 300, 3 ticks a part, real walks, 300e bodies at most.
 * It looks for the purchase order that burns the most energy in upgraders by `horizon`.
 * No jams, no decay, no extensions: a ceiling, not a forecast.
 *
 *   node scripts/opening-bound.js [--rooms W37N29,...] [--spots mid,src,ctrl] [--horizon 1000]
 */
const { execFile } = require("child_process");
const os = require("os");

const COST = { work: 100, carry: 50, move: 50 };
const cost = b => b.w * COST.work + b.c * COST.carry + b.m * COST.move;
const parts = b => b.w + b.c + b.m;

/** What can be bought. `still` bodies are born on their post beside the spawn. */
function catalogue(room) {
  const items = [];
  room.sources.forEach((s, k) => {
    if (s.still > 0) items.push({ kind: "mine", k, b: { w: 2, c: 1, m: 0 }, still: true });
    items.push({ kind: "mine", k, b: { w: 2, c: 0, m: 1 } }, { kind: "mine", k, b: { w: 1, c: 0, m: 1 } });
    for (const n of [1, 2, 3]) items.push({ kind: "haul", k, b: { w: 0, c: n, m: n } });
  });
  if (room.stillUp > 0) items.push({ kind: "up", b: { w: 2, c: 1, m: 0 }, still: true });
  items.push({ kind: "up", b: { w: 2, c: 1, m: 1 } });
  return items;
}

function play(room, items, order, horizon) {
  let stored = 300;
  let bank = 0;
  let busyUntil = 0;
  let next = 0;
  let cp = 0;
  let mined = 0;
  let spent = 0;
  let t2 = null;
  const piles = room.sources.map(() => 0);
  const dig = room.sources.map(() => 0);
  const feed = room.sources.map(() => 0);
  const posts = room.sources.map(s => s.still);
  const spots = room.sources.map(s => s.spots);
  let upPosts = room.stillUp;
  let burn = 0;
  const events = Array.from({ length: horizon + 1 }, () => []);
  const at = (t, f) => t <= horizon && events[t].push(f);
  const samples = {};
  const haulers = [];

  for (let t = 1; t <= horizon; t++) {
    for (const f of events[t]) f(t);
    for (let k = 0; k < piles.length; k++) {
      const total = Math.min(10, dig[k] + feed[k]);
      const direct = Math.min(total, feed[k]);
      mined += total;
      piles[k] += total - direct;
      bank += direct;
    }
    for (const h of haulers) {
      if (h.back > t) continue;
      if (piles[h.k] < h.cap) continue;
      piles[h.k] -= h.cap;
      const d = room.sources[h.k].d;
      h.back = t + 2 * d + 2;
      at(t + d + 1, () => { bank += h.cap; });
    }
    if (stored < 300) stored += 1;
    const top = Math.min(300 - stored, bank);
    stored += top;
    bank -= top;
    while (next < order.length) {
      const it = items[order[next]];
      if ((it.kind === "mine" && (spots[it.k] <= 0 || (it.still && posts[it.k] <= 0))) || (it.kind === "up" && it.still && upPosts <= 0)) {
        next++;
        continue;
      }
      if (busyUntil > t || stored < cost(it.b)) break;
      next++;
      stored -= cost(it.b);
      spent += cost(it.b);
      busyUntil = t + 3 * parts(it.b);
      const pace = it.b.m === 0 ? 0 : Math.max(1, it.b.w / it.b.m);
      if (it.kind === "mine") {
        spots[it.k]--;
        if (it.still) posts[it.k]--;
        const rate = 2 * it.b.w;
        const go = it.still ? busyUntil : busyUntil + Math.ceil(room.sources[it.k].d * pace);
        at(go, () => { if (it.still) feed[it.k] += rate; else dig[it.k] += rate; });
      } else if (it.kind === "haul") {
        const h = { k: it.k, cap: it.b.c * 50, back: 0 };
        at(busyUntil + room.sources[it.k].d, () => haulers.push(h));
      } else {
        if (it.still) upPosts--;
        at(busyUntil + (it.still ? 0 : Math.ceil(room.dUp * pace)), () => { burn += it.b.w; });
      }
    }
    // Upgraders may drink the bank, and the spawn's own store once nothing is left to buy.
    let drink = Math.min(burn, bank);
    bank -= drink;
    if (next >= order.length && drink < burn) {
      const more = Math.min(burn - drink, stored);
      stored -= more;
      drink += more;
    }
    cp += drink;
    if (t2 === null && cp >= 200) t2 = t;
    if ([100, 200, 300, 500, 1000, 2000].includes(t)) samples[t] = { mined: Math.round(mined), useful: Math.round(cp), bodies: spent };
  }
  return { cp: cp + bank * 0.01, t2, mined, spent, samples };
}

function rng(seed) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

function search(room, horizon, rounds = 6000, restarts = 3) {
  const items = catalogue(room);
  const rand = rng(7);
  const pick = n => Math.floor(rand() * n);
  let best = null;
  for (let r = 0; r < restarts; r++) {
    let order = Array.from({ length: 24 }, () => pick(items.length));
    let score = play(room, items, order, horizon).cp;
    for (let i = 0; i < rounds; i++) {
      const trial = order.slice();
      const move = rand();
      if (move < 0.4) trial[pick(trial.length)] = pick(items.length);
      else if (move < 0.6) trial.splice(pick(trial.length + 1), 0, pick(items.length));
      else if (move < 0.8 && trial.length > 3) trial.splice(pick(trial.length), 1);
      else {
        const [a, b] = [pick(trial.length), pick(trial.length)];
        [trial[a], trial[b]] = [trial[b], trial[a]];
      }
      const got = play(room, items, trial, horizon).cp;
      if (got >= score - 30 * (1 - i / rounds) * rand()) { order = trial; score = got; }
      if (!best || score > best.score) best = { score, order: order.slice() };
    }
  }
  const run = play(room, items, best.order, Math.max(horizon, 2000));
  const tag = i => {
    const { kind, k, b, still } = items[i];
    return `${kind}${k === undefined ? "" : k}:${"W".repeat(b.w)}${"C".repeat(b.c)}${"M".repeat(b.m)}${still ? "!" : ""}`;
  };
  return { ...run, order: best.order.map(tag) };
}

module.exports = { search, play, catalogue };

if (require.main === module) {
  const arg = (n, f) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : f);
  const { rank, loadRoom } = require("./spawn-spots");
  const horizon = +arg("horizon", 1000);
  if (arg("one")) {
    const { room, spot } = JSON.parse(arg("one"));
    const { terrain, points } = loadRoom(room);
    const at = rank(terrain, points)[spot];
    if (!at) console.log("null");
    else {
      const model = {
        sources: at.perSource.map((d, i) => ({ d: Math.max(1, d), still: at.mineTiles[i], spots: at.sourceSpots[i] })),
        dUp: at.bridge,
        stillUp: at.upTiles
      };
      const { samples, t2, order } = search(model, horizon);
      console.log(JSON.stringify({ room, spot, walks: at.perSource.join("/"), bridge: at.bridge, still: at.mineTiles.join("/"), up: at.upTiles, t2, samples, order }));
    }
  } else {
    const rooms = arg("rooms", "W37N29,W43N24,W13N8,W6N12,W4N7,W12N42").split(",");
    const jobs = rooms.flatMap(room => arg("spots", "mid,src,ctrl").split(",").map(spot => ({ room, spot })));
    const rows = [];
    const lane = async () => {
      while (jobs.length) {
        const job = jobs.shift();
        await new Promise(ok =>
          execFile("node", [__filename, "--horizon", String(horizon), "--one", JSON.stringify(job)], (err, out) => {
            if (err) throw err;
            const row = JSON.parse(out);
            if (row) rows.push(row);
            ok();
          })
        );
      }
    };
    Promise.all(os.cpus().map(lane)).then(() => {
      rows.sort((a, b) => a.room.localeCompare(b.room) || a.spot.localeCompare(b.spot));
      console.table(rows.map(({ samples, order, ...r }) => ({ ...r, ...Object.fromEntries([300, 1000, 2000].flatMap(t => [[`mined@${t}`, samples[t].mined], [`use@${t}`, samples[t].useful]])) })));
      if (process.argv.includes("--orders")) for (const r of rows) console.log(r.room, r.spot, r.order.join(" "));
    });
  }
}
