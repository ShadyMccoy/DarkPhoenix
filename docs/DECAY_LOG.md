# Decay work log

The orchestrator's record. Prompts live in DECAY_PROMPTS.md. Score with
`node scripts/decay-board.js run <out.json> <bot.js>` then `diff` (~2 min, deterministic).

## Baseline (master b41187f)

Productive 948,849. Pile decay 1,019,327. No bot errors on any of the 11 worlds.

| world | productive | pile decay | unmined regen |
|---|---|---|---|
| grid-a | 127,804 | 357,181 | 28,438 |
| grid-b | 112,668 | 416,294 | 77,532 |
| grid-c | 182,283 | 191,401 | 152,966 |
| rcl2–5 (8 worlds) | 60–73k each | 4–11k each | 2–6k |

Gate: fast 52/52. Central 118 pass, 3 fail before any change
(`ops spawn throughput` rows 8, 9, 10).

## Gyms (targeted micro-behaviours)

| id | what | state |
|---|---|---|
| D1 | controller pile: deliveries exceed burn | agent, wave 1 |
| D2 | source and bank containers priced from decay | agent, wave 1 |
| D4 | haulers die of old age carrying | agent, wave 1 |
| D3 | spawn-side pile | queued |
| D5 | stall: mining goes on, productive flat | queued, needs a saved world |
| G1 | grid-c leaves 153k of source regen unmined | to triage |
| G2 | spawn throughput rows 8–10 fail on master | to triage |
| G3 | `drop:upgrade @ home:ctrl` 128k in grid-a: the label is "creep adjacent at birth", so it may be D1's pile | to triage |

## Backlog gyms (`test/backlog`, second orchestrator, one agent at a time)

| id | what | state |
|---|---|---|
| B01 | plan asks for a structure the level does not allow | agent |
| Q01–Q05 | spawn-queue picks (pure) | queued |
| O02 | no extension stands in the first 2000 ticks | queued |
