# Empire track: every room to level 8

The score, how it is tested, and the prompts for a swarm that improves it. How a swarm works in
general (roles, worktrees, merging, the two-strike rule) is in `docs/SWARM.md`; this file replaces its scoring.

## The score

**Ticks until every room of the world is level 8.** Lower is better (owner 2026-12-28).
Claims are allowed from the start, and the bot begins with one spawn in a corner room.

| World | Rooms | Sources | Level-ups | Floor in ticks | Command |
|---|---:|---:|---:|---:|---|
| **2x2, used first** (owner 2026-12-28) | 4 | 7 | 28 | 936,012 | `npm run race:rcl8` |
| 3x3, later | 9 | 14 | 63 | 1,053,013 | `npm run race:rcl8 -- --world 3x3` |

The 2x2 is the south-east corner of the 3x3 map, sealed off: three rooms with two sources and one with a
single source, so one room is poor and has to be helped. That it ranks bots as the 3x3 does is expected, not shown.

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

## What to run when

| Step | Command | For |
|---|---|---|
| 1. Pure test | `npm run test:fast` | a formula, a price, a choice |
| 2. Gym | `npm run gym:expand`, `npm run gym:feed`, or a room of your own | one mechanism: claim, first spawn, feeding, terminals |
| 3. Sprint | `npm run race:sprint -- --compare records/sprint-2x2-<base>.json` | every change, before it merges |
| 4. Race | `npm run race:rcl8`, in the background | the score, for champions |
| 5. Old boards | `node scripts/audit-v2.js --board --rungs 5,6,7,8 --compare <base>` | one room on its own must not get worse |

The sprint starts from worlds saved along a champion's race (`test/fixtures/race/<world>`), measures points a
tick in each, and adds up points in the leg / rate. A leg that would last longer is measured for longer (1 tick
per 100, 3,000 to 20,000). Energy that finished rooms take from their banks is charged. It says **faster** or **slower** only when all draws
agree and the gain is larger than the spread between them; otherwise **tie**.

## Rules that keep the numbers honest

1. **The race is the score, everything else is a hint.** When sprint and race disagree, the race wins and
   the sprint has a fault to find.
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

Record a champion:

    node scripts/profit-graph.js record-race records/race-rcl8-2x2-<sha>.json "<short note>"

## Prompts

**Not in use yet.** They let the sprint and the race decide merges, and the noise of both is being measured again after two
fixes. Until then start a swarm with the prompt in `docs/SWARM.md` section 6.

### Orchestrator (paste to start a swarm)

> Read `CLAUDE.md`, `docs/EMPIRE.md`, `docs/SWARM.md`, `docs/EXPERIMENTS.md` and `## Active Track` in
> `test/backlog/README.md`. You run a swarm on `src/ops` and are the only one who writes to `master`.
>
> Goal: fewer ticks until every room of the 2x2 is level 8 (`npm run race:rcl8`).
>
> 1. If `docs/CHAMPIONS.md` has no `rcl8-2x2` row for the current `src`, have the evaluator run the
>    race with `--save-stages`, record it, and run the sprint as the base.
> 2. Read the race record: which leg takes the most ticks, and what limits it there (energy mined, spawn
>    time, hauling, the 15 a tick cap, a room without a spawn)? Name the largest one with its numbers.
> 3. Give each worker one claim: "change X makes leg Y faster because Z". Keep two or three workers on
>    different files, and one evaluator.
> 4. Merge when the claim's own test passes, `npm run test:fast` and `npm run test:world` pass, the
>    sprint says faster (or tie, for a change with a proven gain in its gym), and the one-room board
>    is not worse. One branch at a time. Log every attempt, merged or not, in `docs/EXPERIMENTS.md`.
> 5. After about five merges, or one large one, run the race. Record it if it is a new best. If the
>    sprint promised a gain the race does not show, stop merging and find out why.
> 6. Two failed tries at one claim: save the patch in `docs/attempts/`, write down what was measured, move on.
>
> Never run `push-*`. Ask the owner before changing the score, the world or the fast-forward.

### Evaluator (one, long-lived, changes nothing in `src`)

> Work in your own worktree, detached at the commit you are given. Run what is asked (sprint, race,
> `test:world`, one-room board) and answer in this form, with numbers from the output only:
>
> `EVAL <claim> | SHA <sha> | TESTS <pass/fail> | SPRINT <verdict, %, spread, slowest leg> | ONE ROOM <deltas> | RACE <ticks, times floor, or not run> | ERRORS <n> | FILES <paths>`
>
> Say "tie" when it is a tie. Do not run two heavy jobs at once on four cores. Report anything that
> looks wrong with the measurement itself before the result.

### Worker

> Claim: `<change X makes leg Y faster because Z>`. Files you may change: `<files>`.
>
> 1. Look in `docs/EXPERIMENTS.md` and `docs/attempts/` for earlier tries.
> 2. Show Z first, in the cheapest world that has it: a pure test, a two-room gym, or a stage world run
>    for 500-3,000 ticks. Write two explanations and one experiment that tells them apart.
> 3. Write the failing test (`.claude/skills/op-scenario/SKILL.md`), then the change. Fix the plan or the
>    price, not the creep's behaviour. No tuning against the sprint.
> 4. Report: the cause in one sentence, the test before and after, `test:fast`, and the sprint against the base.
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
