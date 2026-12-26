/**
 * Remote route economics for one source, from the game's rules alone (no bot code).
 *
 *   node scripts/route-table.js            the whole grid as markdown
 *   node scripts/route-table.js --brief    the summary cuts
 */
const BUILD_HORIZON = 50000;
const LENGTHS = [25, 50, 75, 100];
const GROUND = {
  plain: { swamp: 0, road: false },
  "20% swamp": { swamp: 0.2, road: false },
  swamp: { swamp: 1, road: false },
  road: { swamp: 0, road: true },
  "swamp road": { swamp: 1, road: true }
};
const RESERVER = { none: { rate: 5, share: 0 }, "1 source": { rate: 10, share: 1 }, "2 sources": { rate: 10, share: 0.5 } };
const STRATEGY = { drop: 1000, burst: 1000, carry: 400, container: 1000 };

const steps = (weight, move, fatigue) => Math.max(1, Math.ceil((weight * fatigue) / (2 * move)));
const pace = (weight, move, g) =>
  g.road ? steps(weight, move, 1) : (1 - g.swamp) * steps(weight, move, 2) + g.swamp * steps(weight, move, 10);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

function miner(rate, load, d, g, strategy) {
  const floor = Math.ceil(rate / 2);
  const works = strategy === "burst" ? range(floor, 15) : strategy === "container" ? [floor + 1] : [floor];
  const carry = strategy === "carry" ? Math.ceil(load / 50) : strategy === "container" ? 1 : 0;
  let best = null;
  for (const work of works) {
    for (const move of range(1, 10)) {
      const life = 1500 - d * pace(work, move, g);
      if (life <= 0) continue;
      const body = (100 * work + 50 * carry + 50 * move) / life;
      const decay = strategy === "drop" ? 1 : strategy === "burst" ? rate / (2 * work) : 0;
      const parts = work + carry + move;
      if (!best || body + decay < best.body + best.decay)
        best = { work, carry, move, body, decay, spawn: parts / life, cpu: (0.2 * rate) / (2 * work) };
    }
  }
  return best;
}

function route(d, ground, reserver, strategy) {
  const g = GROUND[ground];
  const { rate, share } = RESERVER[reserver];
  const cycle = Math.round(d * (1 + pace(1, g.road ? 0.5 : 1, g))) + 2;
  const trips = Math.floor(1500 / cycle);
  if (trips < 1) return null;
  const fewest = Math.ceil((rate * cycle) / STRATEGY[strategy]);
  const fleets = [fewest, fewest + 1].map(count => {
    const need = Math.ceil((rate * cycle) / count / 50);
    const carry = g.road ? need + (need % 2) : need;
    return { count, load: (rate * cycle) / count, carry, move: g.road ? carry / 2 : carry };
  });
  const { count, load, carry, move } = fleets.reduce((a, b) => (b.count * b.carry < a.count * a.carry - 2 ? b : a));
  const life = trips * cycle;
  const m = miner(rate, load, d, g, strategy);
  const tile = 0.001 * (g.road && g.swamp ? 5 : 1);
  const upkeep = g.road ? tile * (d + count * (carry + move)) : 0;
  const fixers = g.road ? Math.ceil(upkeep / 0.5) : 0;
  const claimMove = g.road ? 1 : 2;
  const claimLife = 600 - d * pace(2, claimMove, g);
  const cost = {
    decay: m.decay,
    miner: m.body,
    haulers: (count * 50 * (carry + move)) / life,
    reserver: share ? (share * (1200 + 50 * claimMove)) / (2 * claimLife) : 0,
    road: upkeep + (150 * fixers) / life,
    container: strategy === "container" ? 0.5 : 0
  };
  const net = Object.values(cost).reduce((left, c) => left - c, rate);
  const parts =
    m.spawn + (count * (carry + move) + 2 * fixers) / life + (share ? (share * (2 + claimMove)) / (2 * claimLife) : 0);
  return {
    d, ground, reserver, strategy, rate, cost, net, count,
    hauler: `${carry}C${move}M`,
    miner: `${m.work}W${m.carry ? `${m.carry}C` : ""}${m.move}M`,
    spawn: 3 * parts,
    cpu: m.cpu + 0.2 * count,
    build: (g.road ? d * (g.swamp ? 1500 : 300) : 0) + (strategy === "container" ? 5000 : 0)
  };
}

const n = v => (v ? v.toFixed(2) : "–");
const HEAD = ["Tiles", "Ground", "Reserver", "Strategy", "Miner", "Haulers", "Mined", "Decay", "Miner cost", "Hauler cost", "Reserver cost", "Road", "Container", "**Net**", "Spawn", "Net per spawn", "CPU", "Build", "**Net after build**"];
const row = r => [r.d, r.ground, r.reserver, r.strategy, r.miner, `${r.count} × ${r.hauler}`, r.rate, n(r.cost.decay), n(r.cost.miner), n(r.cost.haulers), n(r.cost.reserver), n(r.cost.road), n(r.cost.container), `**${r.net.toFixed(2)}**`, `${(100 * r.spawn).toFixed(1)}%`, Math.round(r.net / r.spawn), r.cpu.toFixed(2), r.build || "–", `**${(r.net - r.build / BUILD_HORIZON).toFixed(2)}**`];
const table = rows => [HEAD, HEAD.map(() => "---"), ...rows.map(row)].map(c => `| ${c.join(" | ")} |`).join("\n");
const cut = (ds, gs, rs, ss) => ds.flatMap(d => gs.flatMap(g => rs.flatMap(r => ss.map(s => route(d, g, r, s))))).filter(Boolean);
const all = { d: LENGTHS, g: Object.keys(GROUND), r: Object.keys(RESERVER), s: Object.keys(STRATEGY) };

if (process.argv.includes("--brief")) {
  console.log(table(cut(all.d, all.g, ["2 sources"], ["carry"])), "\n");
  console.log(table(cut([50, 100], ["plain", "road"], ["2 sources"], all.s)), "\n");
  console.log(table(cut(all.d, ["plain", "road"], all.r, ["carry"])));
} else {
  console.log(table(cut(all.d, all.g, all.r, all.s)));
}
