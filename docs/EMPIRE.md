# Empire track: every room to level 8

The score, how it is tested, what counts as a champion, and the prompts for a swarm's workers. How a swarm works in
general, and the prompt that starts one, is in `docs/SWARM.md`.

## The score

**Ticks until every room of the world is level 8.** Lower is better (owner 2026-12-28).
Claims are allowed from the start, and the bot begins with one spawn in a corner room.

| World | Rooms | Sources | Level-ups | Floor in ticks | Command |
|---|---:|---:|---:|---:|---|
| **2x2, used first** (owner 2026-12-28) | 4 | 7 | 28 | 936,012 | `npm run race:rcl8` |
| 3x3, later | 9 | 14 | 63 | 1,053,013 | `npm run race:rcl8 -- --world 3x3` |
| grid (owner 2026-12-28) | 4 of 9 | 14 | 12 | see below | `npm run race:rcl8 -- --world grid` |
| 2x2 with a market | 4 | 7 | 28 | 936,012 (no boosts) | `npm run race:rcl8 -- --market 1`, `docs/BOOSTS.md` |

The 2x2 is the south-east corner of the 3x3 map, sealed off: three rooms with two sources and one with a
single source, so one room is poor and has to be helped. That it ranks bots as the 3x3 does is expected, not shown.

The grid is the 3x3 with only every other room ours, so there are remotes to mine: the four edge rooms are ours
(7 sources), the corners and the centre can only be reserved and mined (7 sources). Our rooms start at level 5,
built and staffed, from `test/fixtures/race/grid/start.json` (`scripts/grow-grid-start.js` grows it again), and
`Memory.claimRooms = false` keeps the bot at four rooms. It is done when those four are level 8. The floor the race
prints counts from level 1, so it is a little too high here.

Why this number:

- One room needs 16.4M control points, four need 65.5M. Seven sources give 70 energy a tick at most, so no
  bot can finish before the floor. A score is read as "times the floor".
- A level 8 room can upgrade only 15 a tick and those points count for nothing here. Whatever else it
  mines helps only if it reaches a room that is still climbing. So the score pays for moving energy
  and lending spawns between rooms without any rule saying so.
- The last room decides the finish. All rooms equally or one at a time is for the bot to find out.

### Fast-forward

Most of a race is waiting. After each level-up or new spawn the world runs until it has settled
(2,000 ticks, longer while over 10% of the energy goes into building), the rates of all rooms are
measured over 3,000 ticks, and the wait is skipped by arithmetic: points and banks move by rate x ticks.
A skip ends just before the first room levels or the first bank runs dry or full, because the
rates stop being true there. A bank that is nearly empty and falling by d a tick is not waited for: the
room spends d more than it earns, so it goes on at d points fewer. No skip while a room still lacks a spawn (up to 15,000 quiet ticks).

A skip is at most 50 times as long as the ticks just measured, so a long wait is several measured pieces. One
3,000-tick reading of a room making 6 to 7 points a tick wobbles by 5% to 12%.

Not carried through a skip: roads and containers do not wear, minerals do not grow, creeps do not age.

### Controllers sit in rock (2026-12-29)

Until this date every controller in our worlds stood in the open: 8 free tiles beside it, 48 within range 3. In 41
captured real rooms it is always in a wall, with a median of 3 and 28. All worlds now do the same, saved ones too
(`test/sim/controllerRock.js`). **Scores from before are not comparable**, and neither `--compare` nor the sprint
notices: measure the base again. The stage worlds were grown in open rooms and get their rock when they load.

## What to run when

| Step | Command | When |
|---|---|---|
| 1. Pure test | `npm run test:fast` | **Every change**: a formula, a price, a choice (~2–5s) |
| 2. Targeted gym | `npm run gym:links`, `npm run gym:orphans`, `npm run gym:expand`, `npm run gym:feed`, `npm run gym:keeper`, or a small world test | **Every change**: verify the specific mechanism directly (seconds to ~1 min) |
| 3. Periodic boards / sprint | `npm run board:gcl`, `npm run board:v2`, `npm run race:sprint` | **Periodic checkpoint** (after a batch of merges, not per change): check that accumulated improvements trend upward |
| 4. Full race | `npm run race:rcl8` (in the background) | **Occasional milestone data point**: track long-horizon progress over time |

The sprint starts from worlds saved along a champion's race (`test/fixtures/race/<world>`), measures points a
tick in each, and adds up points in the leg / rate. A leg that would last longer is measured for longer (1 tick
per 100, 3,000 to 20,000). Energy that finished rooms take from their banks is charged. It says **faster** or **slower** only when all draws
agree and the gain is larger than the spread between them; otherwise **tie**.

## Rules that keep the numbers honest

1. **Small gyms drive individual changes; long sims are trend data points (owner, 2026-12-28).** Do not use a 25-minute race or multi-minute board to score individual changes — small, deterministic gyms give far cleaner, actionable signal. Run long sims periodically over batches of changes to watch how the bot evolves over time. If a batch of gym-verified improvements makes a long sim worse, treat it as a signal to re-evaluate, isolate the interaction, or clean something up (or update the scoring method itself).
2. **An unfinished race has no score.** `record-race` refuses it.
3. **A gym must be able to fail.** Before trusting a new one, show a bot it calls worse and one it calls better.
4. **Rooms that raise points by emptying a bank gain nothing.** Boards charge for energy taken out of banks.
5. **Draws must differ.** Identical draws are one measurement, not three.
6. **New champion, new stage worlds:** run the race with `--save-stages`, then measure the base again.
   Sprints from different stage worlds are not comparable, and the script refuses.
   Stages are saved from settled worlds, and a sprint's rate leaves out energy taken from banks: right after
   a level-up the bot spends its savings, and that burst read 89 points a tick where the lasting rate was 51.
7. **Fast-forward is an assumption.** After a change to it, compare with `--no-skip --until <tick>`.

### What the first 2x2 races showed (2026-12-28)

- **Skipping agrees with simulating.** Up to tick 200,000 the same bot was run both ways. Of the 8 level-ups
  after the first skip, 7 came within 1.5% of the same tick and one came 7% late. Past that only the rate was
  checked: over 24,000 ticks from three later worlds (22%, 64%, 80% of the points) it settled at 50 to 52 a tick.
- **Noise:** two draws of master are 0.8% apart (2,630,992 and 2,653,248), but two draws of the hauling bot
  `c487ab8` are 10% apart (2,320,546 and 2,549,961). Treat a gain under 10% as unproven.
- **Two faults found and fixed after these races:** the race skipped about a million ticks on one measurement, and the
  sprint did not charge what finished rooms take from their banks. The numbers above are from before the fix.
- **Cost:** a race simulates 130,000 to 165,000 ticks, 19 to 24 minutes with four running at once.
- **Where the time goes:** three rooms are level 8 by tick 1.28M; the last half of the race waits for the
  one-source room, which gets about 6 points a tick while each finished room burns up to 15 that do not count.

### Raced again after the two fixes (2026-12-28)

| Bot | Draws, in thousand ticks | Mean |
|---|---|---:|
| `9d036aa`, the first champion | 2,591 | 2,591 |
| `baf469a`, shares energy between rooms | 2,493 / 2,496 / 2,389 | 2,460 |

- **Better, but no champion:** all three draws beat the champion's one, by 5% on average. The bar is 10%.
  `6a40531` cleared it the same day with 1,404 (one draw).
- **Noise:** the three draws lie within 4.5% of each other. The 10% apart above was measured before the fixes.
- **Where the time went:** the same place. Three rooms are level 8 at tick 1.27M (draw 0); the last one takes 1.22M more, at under
  9 points a tick.
- **Cost:** 206,000 to 252,000 simulated ticks, 26 to 34 minutes with four running at once.

### A skip can invent energy (2026-12-28; owner 2026-12-30: keep current behavior)

A skip multiplies a bank's measured growth by up to 150,000 ticks. A finished room's bank then holds a pile
no real run builds up, and a bot that ships energy between rooms spends it on the last room.

Checked from a world with three finished rooms. Points a tick in the last room, two draws each:

| | `9d036aa` | `c487ab8`, ships energy |
|---|---|---|
| Every tick simulated, 100,000 ticks | 6.62, 6.40 | 6.49, 6.42 |
| With skips, 500,000 ticks | 6.53, 6.54 | 6.96, 7.25 |
| With skips that drain banks but never fill them | 6.46, 6.53 | 6.46, 6.53 |

- **So** the race of `c487ab8` (2,096k and 2,252k, against 2,591k and 2,836k for two draws of `9d036aa`) does not show a real 20% gain.
- **Not checked:** the stretch before three rooms are finished, and any later bot. `6a40531` also ships energy, so its
  1,404k needs the same check. Its lead is far larger than the error seen here.
- **Possible rule:** the last row of the table. Its price: hauling never started in that test, so gains from energy
  saved up over a long time would go unseen.
- **Noise:** those two draws of `9d036aa` are 9% apart, so the 10% bar should not come down.
- **Stage worlds:** keep one with three finished rooms (now `stage-86.39`). A rerun with `--save-stages` left it out,
  and its sprint then called every bot a tie.

## What counts as a champion

A race on a `master` commit with the full world suite green, no errors, and either:
- a smoothed `race:rcl8` plus unanimous `race:sprint --draws 3` (or 2+ smoothed `race:rcl8` draws) faster by more than the spread (with a `>= 2%` floor), or
- at least `10%` fewer ticks than the last champion as the single-unsmoothed-draw fallback.

If the race itself has changed since the last champion, race that one again first.

    node scripts/profit-graph.js record-race records/race-rcl8-2x2-<sha>.json "<short note>"

## Prompts

The orchestrator's prompt is in `docs/SWARM.md` section 6. These are for the workers it starts.

### Evaluator (one, long-lived, changes nothing in `src`)

> Work in your own worktree, detached at the commit you are given. Run what is asked (sprint, race,
> `test:world`, one-room board) and answer in this form, with numbers from the output only:
>
> `EVAL <claim> | SHA <sha> | TESTS <pass/fail> | SPRINT <verdict, %, spread, slowest leg> | ONE ROOM <deltas> | RACE <ticks, times floor, or not run> | ERRORS <n> | FILES <paths>`
>
> Say "tie" when it is a tie. Do not run two heavy jobs at once on four cores. Report anything that
> looks wrong with the measurement itself before the result.

### Worker

> Claim: `<change X improves mechanism Y because Z>`. Files you may change: `<files>`.
>
> 1. Look in `docs/EXPERIMENTS.md` and `docs/attempts/` for earlier tries.
> 2. Show Z first, in the cheapest world that has it: a pure test, a targeted gym (`gym:links`, `gym:orphans`, `gym:feed`, `gym:expand`, `gym:keeper`), or a short snapshot window (300–1,500 ticks). Write two explanations and one experiment that tells them apart.
> 3. Write the failing test (`.claude/skills/op-scenario/SKILL.md`), then the change. Fix the plan or the
>    price, not the creep's behaviour. No tuning against long sims or sprints.
> 4. Report: the cause in one sentence, the targeted test/gym before and after, `test:fast`, and any relevant targeted `test/world/` files.
>
> If Z turns out false, say so and stop. That is a result.

### Scout (one pass, when fewer than three good claims are left)

> Change no bot code. Take the slowest leg of the latest race and ask what an ideal bot would do there:
> the floor for that leg from sources, spawn time and distance. Then remove one limit at a time in a
> stage world (free spawns, instant hauling, energy put in the bank of the lowest room) and measure how
> much faster it gets. Hand back up to three claims with their largest possible gain, and what is not worth trying.

## Later variations (owner, not started)

0. **The 3x3:** built, no champion yet.
1. **Start at level 8:** the corner room is already level 8, the other eight are empty. Tests how a
   strong room raises weak ones.
2. **Keeper side:** the three rooms on one side are source keeper rooms, which rooms must work together to mine.
