# Champion Profit History (CP + Construction)

Sparse history of champion `CP + B` across commits, showing the overall thrust of the bot at a glance.
Updated via `node scripts/profit-graph.js record records/3x3-<version>.jsonl "<short note>"`.

## 3x3-20k

```mermaid
xychart-beta
    title "3x3-20k Champion Profit (CP + Construction, thousands)"
    x-axis ["e4780c6", "eccaffc", "5be3560", "b8c2574", "a9871e9", "dff443a", "299f46b", "1df1ecf", "42dec26", "fb37f1b", "bf554e9", "d1b1637", "8b6427e", "787e3f4", "0516904", "0191083", "647a554", "df5d13b"]
    y-axis "CP + B (k)" 0 --> 1025
    bar [521, 658, 658, 668, 668, 668, 705, 705, 710, 788, 817, 816, 819, 889, 883, 883, 890, 883]
    line [521, 658, 658, 668, 668, 668, 705, 705, 710, 788, 817, 816, 819, 889, 883, 883, 890, 883]
```

| Commit | Date | CP + B | CP+B / tick | Rot / tick | Note |
|---|---|---:|---:|---:|---|
| `e4780c6` | 2026-12-24 | 520,510 | 26.0 | — | backlog baseline (test/backlog/README.md) |
| `eccaffc` | 2026-12-25 | 658,164 | 32.9 | 18.9 | Wave 1 baseline (stock gyms merged) |
| `5be3560` | 2026-12-25 | 658,164 | 32.9 | 18.9 | Merge K02/K03 + M0 telemetry |
| `b8c2574` | 2026-12-25 | 668,253 | 33.4 | 18.3 | Merge filler-idle (multi-filler + blocksVital) |
| `a9871e9` | 2026-12-25 | 668,253 | 33.4 | 18.3 | Merge B09 (no home relay links + skip obstacles) |
| `dff443a` | 2026-12-25 | 668,253 | 33.4 | 18.3 | Merge MS-3 (filter inactive spawns/structures) |
| `299f46b` | 2026-12-25 | 704,751 | 35.2 | 18.1 | Merge K01 (bridge migration + joint bridgeNet) |
| `1df1ecf` | 2026-12-25 | 704,751 | 35.2 | 18.1 | Merge swamp-walks (terrain-weighted spawnNode.walks) |
| `42dec26` | 2026-12-25 | 710,209 | 35.5 | 14.7 | Merge planner-ms12-fillers (MS-W3-1/MS-1/MS-2) |
| `fb37f1b` | 2026-12-25 | 787,511 | 39.4 | 15.0 | Merge roadhaul-offroad v3 (shared storage corridor + roadMov |
| `bf554e9` | 2026-12-25 | 817,257 | 40.9 | 15.3 | Merge traffic-alcove (heavy-worker detour + doorway push) |
| `d1b1637` | 2026-12-25 | 815,959 | 40.8 | 15.8 | Merge filler-pingpong (eliminate sac-exit livelock) |
| `8b6427e` | 2026-12-25 | 819,386 | 41.0 | 14.8 | Merge parked-take-energy (adjacent withdraw + storeRingFull) |
| `787e3f4` | 2026-12-25 | 888,989 | 44.5 | 13.0 | Merge cross-room-exit (optimal exit scoring) |
| `0516904` | 2026-12-25 | 883,042 | 44.1 | 13.5 | Merge road-build-overkill v2 (road buildersFirst fix) |
| `0191083` | 2026-12-25 | 883,042 | 44.1 | 13.5 | Merge replan-site-chain (fix failed-site replan storm) |
| `647a554` | 2026-12-25 | 890,464 | 44.5 | 13.4 | Merge obstacle-site-clear (step creeps off obstacle sites) |
| `df5d13b` | 2026-12-25 | 883,185 | 44.2 | 13.0 | Merge planner-w5 (alcove spot cap + vital-early) |

## decay-11w-12k

```mermaid
xychart-beta
    title "decay-11w-12k Champion Profit (CP + Construction, thousands)"
    x-axis ["b41187f", "5072882", "64d794d", "4487549", "26116a6", "e3623ea", "0516904"]
    y-axis "CP + B (k)" 0 --> 2074
    bar [949, 1405, 1579, 1588, 1595, 1617, 1803]
    line [949, 1405, 1579, 1588, 1595, 1617, 1803]
```

| Commit | Date | CP + B | CP+B / tick | Rot / tick | Note |
|---|---|---:|---:|---:|---|
| `b41187f` | 2026-12-24 | 948,849 | — | — | pre-remote-source baseline (DECAY_LOG.md) |
| `5072882` | 2026-12-24 | 1,404,873 | — | — | remote-source + structure-limit |
| `64d794d` | 2026-12-24 | 1,579,295 | — | — | D1 controller pile capped by staffed burn |
| `4487549` | 2026-12-24 | 1,588,185 | — | — | backlog fixes (live bot cut) |
| `26116a6` | 2026-12-25 | 1,595,328 | — | — | G1 reserver-without-miner gate |
| `e3623ea` | 2026-12-25 | 1,616,640 | — | — | chain hiring baseline (DECAY_LOG.md) |
| `0516904` | 2026-12-25 | 1,802,632 | 21.5 | 5.6 | Wave 2-4 champion (road-build v2) |
