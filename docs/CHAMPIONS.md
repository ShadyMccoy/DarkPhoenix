# Champion Profit History (CP + Construction + Bank)

Sparse history of champion `Profit` (`CP + B + BankCredit`, falling back to `CP + B` for legacy entries), sustainable high-RCL throughput (`3x3-rcl5-8`), and combined `0->RCL8` projected totals (`3x3-200k`: measured `0->20k` + prorated RCL 5-7 climb + RCL 8 surplus through tick `200k`).
Updated via `node scripts/profit-graph.js record records/3x3-<version>.jsonl "<short note>"` and `node scripts/profit-graph.js record-rungs records/rungs-<version>.json "<short note>"`.

## 3x3-200k

```mermaid
xychart-beta
    title "3x3-200k Projected Total @ 200k (0->20k + RCL5-8, millions)"
    x-axis ["690889e", "52b5f34", "eccaffc", "fb37f1b", "787e3f4", "b50083b", "73bafed", "7b661b2", "fbeac9e", "33e3496", "44a7be9", "bccca6d", "9fcb11f", "9224c64", "f55aa32", "0498601", "a66e31e", "7b07d2d", "efff8da", "f76625c", "7769f52", "0b55106", "9849701", "964eaec", "622e204", "cdf4543", "ff71bd7", "cc631b5", "5e09fbe", "f3e7792", "3caef05a"]
    y-axis "Projected Total (M)" 0 --> 24
    bar [4.4, 8.28, 6.86, 9.3, 10.07, 10.24, 10.93, 13.49, 12.87, 14.58, 15.14, 14.94, 14.94, 15.06, 14.73, 16.69, 16.27, 18.28, 18.55, 18.62, 18.62, 18.62, 17.12, 19.88, 19.92, 19.97, 19.93, 20.54, 20.63, 20.46, 20.42]
    line [4.4, 8.28, 6.86, 9.3, 10.07, 10.24, 10.93, 13.49, 12.87, 14.58, 15.14, 14.94, 14.94, 15.06, 14.73, 16.69, 16.27, 18.28, 18.55, 18.62, 18.62, 18.62, 17.12, 19.88, 19.92, 19.97, 19.93, 20.54, 20.63, 20.46, 20.42]
```

| Commit | Date | @20k | @40k | @80k | @120k | @160k | @200k | Proj 0->R8 | Eff 0->8 | RCL5/6/7/8 sust | Note |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `690889e` | 2026-12-22 | 327k | 0.76M | 1.63M | 2.55M | 3.47M | **4.40M** | 706.4k | 23.2 | 21.8 / 23.1 / 23.7 / 14.9 | Rung 3a: brute-force 50x50 placement + build op (backfill) |
| `52b5f34` | 2026-12-22 | 591k | 1.49M | 3.27M | 5.03M | 6.67M | **8.28M** | 402.2k | 40.7 | 45.4 / 44.3 / 40.1 / 15.3 | Rung 4i: nearest fed supply + unblock >=75% (backfill) |
| `eccaffc` | 2026-12-25 | 518k | 1.12M | 2.47M | 3.98M | 5.49M | **6.86M** | 478.0k | 34.3 | 30.3 / 37.9 / 34.2 / 12.4 | Wave 1 baseline (stock gyms merged, backfill) |
| `fb37f1b` | 2026-12-25 | 636k | 1.65M | 3.71M | 5.73M | 7.51M | **9.30M** | 358.8k | 45.6 | 50.9 / 51.8 / 44.7 / 15.4 | Merge roadhaul-offroad v3 (backfill) |
| `787e3f4` | 2026-12-25 | 723k | 1.87M | 4.17M | 6.29M | 8.18M | **10.07M** | 333.5k | 49.1 | 57.5 / 57.7 / 47.4 / 14.9 | Merge cross-room-exit (optimal exit scoring, backfill) |
| `b50083b` | 2026-12-25 | 718k | 1.85M | 4.21M | 6.36M | 8.30M | **10.24M** | 326.5k | 50.2 | 57.0 / 58.9 / 48.6 / 17.5 | Baseline RCL5-8 rung-warp (df5d13b) |
| `73bafed` | 2026-12-25 | 741k | 1.86M | 4.14M | 6.41M | 8.67M | **10.93M** | 296.2k | 55.3 | 56.7 / 57.1 / 56.8 / 17.8 | Merge w6-spawn-sites (Spawn2/Spawn3) |
| `7b661b2` | 2026-12-25 | 746k | 1.93M | 4.34M | 7.17M | 10.33M | **13.49M** | 236.5k | 69.3 | 60.0 / 60.7 / 79.7 / 137.3 | Merge w7-rcl78-planner (RCL7-8 routing/banking/relay cap) |
| `fbeac9e` | 2026-12-25 | 746k | 1.94M | 4.32M | 6.99M | 9.93M | **12.87M** | 247.8k | 66.1 | 60.4 / 59.9 / 74.0 / 136.5 | Baseline bounded-bank profit + 0.001 road wear |
| `33e3496` | 2026-12-26 | 746k | 1.93M | 4.31M | 7.33M | 10.96M | **14.58M** | 219.9k | 74.5 | 60.4 / 59.9 / 91.5 / 135.4 | Merge MS-LINK-3a (core spawnLink payback) |
| `44a7be9` | 2026-12-26 | 754k | 1.95M | 4.38M | 7.57M | 11.35M | **15.14M** | 213.1k | 76.9 | 60.7 / 61.3 / 95.9 / 135.4 | Merge W6-8/W6-11/W6-6p2/W6-16 (repair/offroad/slim/roads) |
| `bccca6d` | 2026-12-26 | 760k | 1.95M | 4.30M | 7.37M | 11.16M | **14.94M** | 215.2k | 76.1 | 61.1 / 59.1 / 95.8 / 136.7 | Merge W6-9/MS-STORE-DIST (remote repair + container dist) |
| `9fcb11f` | 2026-12-26 | 760k | 1.95M | 4.30M | 7.37M | 11.16M | **14.94M** | 215.2k | 76.1 | 61.1 / 59.1 / 95.8 / 136.7 | Merge W6-10+13 (per-corridor road upkeep + 5x swamp rate) |
| `9224c64` | 2026-12-26 | 756k | 1.96M | 4.38M | 7.55M | 11.31M | **15.06M** | 214.1k | 76.5 | 61.1 / 61.2 / 94.9 / 137.1 | Baseline HEAD (OPENING + labSite + offers + labs) |
| `f55aa32` | 2026-12-26 | 777k | 1.97M | 4.33M | 7.38M | 11.05M | **14.73M** | 218.0k | 75.1 | 60.9 / 59.5 / 92.8 / 136.8 | Merge OPEN-1/2 + EB-1 + W6-17-R7 + MS-RCL8-2-RUNLINK |
| `0498601` | 2026-12-26 | 816k | 2.19M | 4.97M | 8.71M | 12.65M | **16.69M** | 197.9k | 82.8 | 69.8 / 70.4 / 99.8 / 147.5 | Baseline W6-18 + PERF-1..5 |
| `a66e31e` | 2026-12-26 | 869k | 2.22M | 4.94M | 8.57M | 12.42M | **16.27M** | 201.2k | 81.4 | 69.6 / 68.6 / 97.5 / 148.8 | EB-3 + SIZING-R7 + CTRL-SPOT-1 (stale t20k fixture) |
| `7b07d2d` | 2026-12-26 | 873k | 2.22M | 4.93M | 9.01M | 13.40M | **18.28M** | 187.1k | 87.5 | 69.6 / 68.6 / 111.6 / 148.0 | Merge MS-LINK-PLANNER (R7 111.62, 0->RCL8 189.4k) |
| `efff8da` | 2026-12-26 | 868k | 2.19M | 4.86M | 8.99M | 13.51M | **18.55M** | 185.4k | 88.4 | 67.5 / 67.6 / 114.9 / 148.4 | Merge CTRL-SPOT-2 + RELAY-RESIZE |
| `f76625c` | 2026-12-26 | 900k | 2.22M | 4.90M | 9.04M | 13.57M | **18.62M** | 184.9k | 88.6 | 67.5 / 67.6 / 114.9 / 148.4 | Merge LINK-WASTE-V3 (exact match eff=94.26) |
| `7769f52` | 2026-12-26 | 900k | 2.22M | 4.90M | 9.04M | 13.57M | **18.62M** | 184.9k | 88.6 | 67.5 / 67.6 / 114.9 / 148.4 | Merge OPEN4-PLANNER (exact match eff=94.26) |
| `0b55106` | 2026-12-26 | 885k | 2.21M | 4.88M | 9.02M | 13.54M | **18.62M** | 185.1k | 88.5 | 67.5 / 67.6 / 114.9 / 150.3 | Merge OPEN6-HAUL (eff 94.26, R8 150.3 +1.9) |
| `9849701` | 2026-12-26 | 944k | 2.23M | 4.74M | 8.47M | 12.69M | **17.12M** | 195.0k | 84.0 | 66.8 / 63.3 / 106.7 / 149.2 | Merge DEAD-MINER-PRIO (eff 88.53 -5.73: needDeadMine stalled |
| `964eaec` | 2026-12-26 | 968k | 2.36M | 5.07M | 9.57M | 14.35M | **19.88M** | 177.0k | 92.6 | 72.7 / 68.5 / 121.2 / 152.2 | Merge RELAY-ADMIT (eff 98.47!!, R7 121.17, 0->RCL8 180.4k) |
| `622e204` | 2026-12-26 | 968k | 2.36M | 5.07M | 9.57M | 14.35M | **19.92M** | 177.0k | 92.6 | 72.7 / 68.5 / 121.2 / 153.5 | Merge origin/master (R8 cp_ss 13.44->14.74, R8 sust 153.51) |
| `cdf4543` | 2026-12-26 | 968k | 2.36M | 5.10M | 9.64M | 14.44M | **19.97M** | 176.2k | 93.0 | 72.7 / 69.2 / 121.6 / 150.5 | Merge RELAY-CTRL-DRAIN (eff 98.97!!, 0->RCL8 179.6k, rot 17. |
| `ff71bd7` | 2026-12-27 | 983k | 2.42M | 5.31M | 9.88M | 14.53M | **19.93M** | 175.9k | 93.1 | 73.8 / 73.0 / 117.9 / 147.5 | OPEN-7 + B_H1H2_F1 (H1+H2 haul, F1 fill, rot 16.0/t low) |
| `cc631b5` | 2026-12-27 | 983k | 2.44M | 5.31M | 10.13M | 15.04M | **20.54M** | 170.9k | 95.8 | 75.6 / 72.6 / 124.5 / 143.1 | MS#2: eff=102.27!! (+3.24 vs ecbda4d, BROKE 100!), 0->R8 174 |
| `5e09fbe` | 2026-12-27 | 983k | 2.46M | 5.47M | 10.46M | 15.45M | **20.63M** | 167.5k | 97.8 | 75.1 / 75.7 / 126.6 / 130.6 | MS#3: eff=104.60!! (+2.33 vs cc631b5), 0->R8 171.0k (-3.4kt! |
| `f3e7792` | 2026-12-27 | 983k | 2.44M | 5.37M | 10.26M | 15.22M | **20.46M** | 169.4k | 96.7 | 74.8 / 74.0 / 125.6 / 133.4 | MS#4: eff=103.27 (R8 133.4 +2.8 vs 5e09fbe, 981k cap), 0->R8 |
| `3caef05a` | 2026-12-29 | 1013k | 2.46M | 5.32M | 10.19M | 15.15M | **20.42M** | 169.9k | 96.4 | 74.5 / 72.4 / 125.6 / 134.2 | master checkpoint; one draw |

## rcl8-2x2

Ticks until every room is level 8. **Lower is better.** Floor: every source mined in full from tick 0 and all of it upgraded.

| Commit | Date | All rooms level 8 | Times the floor | First room level 8 | Spawn in every room | Intent CPU/t | Errors | Note |
|---|---|---:|---:|---:|---:|---:|---:|---|
| `9d036aa` | 2026-12-28 | **2591k** | 2.77 | 1124k | 9k | 4.5 | 0 | champion, raced again after two race fixes; one draw |
| `baf469a` | 2026-12-28 | **2493k** | 2.66 | 1126k | 9k | 4.5 | 0 | shares energy; mean of 3 draws 2460k; no champion (5%) |
| `6a40531` | 2026-12-28 | **1404k** | 1.50 | 1119k | 9k | 4.8 | 0 | LAST-ROOM + TERMINAL-USE + YOUNG-COLONY + UPGRADER-WALK-GATE |
| `e2f4a2e` | 2026-12-29 | **1334k** | 1.42 | 1114k | 9k | 4.3 | 0 | NEW CHAMP: d0 1,333,774 / d1 1,327,916 (mean 1,330,845, 0.44 |
| `3caef05a` | 2026-12-29 | **1341k** | 1.43 | 1120k | 8k | 4.3 | 0 | no champion: d0 1341k / d1 1333k, e2f4a2e 1334k / 1328k |
| `7a56b3d` | 2026-12-29 | **1262k** | 1.35 | 1068k | 8k | 4.1 | 0 | NEW CHAMP (pre-eacff1c): d0 1,261,569 / d1 1,263,900 (mean 1 |
| `106ea3a` | 2026-12-31 | **1212k** | 1.29 | 1025k | 8k | 4.2 | 0 | NEW CHAMP (post-eacff1c): 1,211,657, 0 err, term=4 |

## 3x3-gcl-open

```mermaid
xychart-beta
    title "3x3-gcl-open CPU-Net Global ΔGCL (millions)"
    x-axis ["9a1bc21", "884a8f7", "3caef05a"]
    y-axis "Net Global ΔGCL (M)" 0 --> 5
    bar [3.55, 3.56, 3.78]
    line [3.55, 3.56, 3.78]
```

| Commit | Date | Ticks | Net ΔGCL | Raw ΔGCL | ΔGCL/t | iCPU/t | ΔGCL/iCPU | Rooms/Sp | Harv% | Rot/t | Note |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| `9a1bc21` | 2026-12-28 | 60k | **3.55M** | 4.13M | 68.8 | 11.09 | 6.2 | 9/9 | 93.1% | 3.66 | first empire champion; one draw |
| `884a8f7` | 2026-12-28 | 60k | **3.56M** | 4.14M | 69.0 | 11.13 | 6.2 | 9/9 | 93.1% | 3.68 | empire champion on master; one draw |
| `3caef05a` | 2026-12-29 | 60k | **3.78M** | 4.26M | 71.0 | 10.66 | 6.7 | 9/9 | 94.6% | 3.20 | master checkpoint; one draw |

## 3x3-gcl-rcl8

```mermaid
xychart-beta
    title "3x3-gcl-rcl8 CPU-Net Global ΔGCL (millions)"
    x-axis ["9a1bc21", "884a8f7", "3caef05a"]
    y-axis "Net Global ΔGCL (M)" 0 --> 3
    bar [2.53, 2.42, 2.32]
    line [2.53, 2.42, 2.32]
```

| Commit | Date | Ticks | Net ΔGCL | Raw ΔGCL | ΔGCL/t | iCPU/t | ΔGCL/iCPU | Rooms/Sp | Harv% | Rot/t | Note |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| `9a1bc21` | 2026-12-28 | 40k | **2.53M** | 2.96M | 74.1 | 11.42 | 6.5 | 9/11 | 99.8% | 8.87 | first empire champion; one draw |
| `884a8f7` | 2026-12-28 | 40k | **2.42M** | 2.95M | 73.8 | 11.30 | 6.5 | 9/11 | 99.9% | 9.21 | rerun 2026-12-29 under the current net scoring; one draw |
| `3caef05a` | 2026-12-29 | 40k | **2.32M** | 2.80M | 70.1 | 11.33 | 6.2 | 9/11 | 99.9% | 7.62 | master checkpoint, 4% under 884a8f7; one draw |

## 3x3-v2

```mermaid
xychart-beta
    title "3x3-v2 CPU-Net Projected Total @ 200k (14-src realistic 3x3, millions)"
    x-axis ["d6f3a3f", "31fd931", "479a8a7", "cc631b5", "5e09fbe", "a89b174", "f3e7792", "b348dcd", "80ccd36", "3caef05a"]
    y-axis "Net Total @ 200k (M)" 0 --> 9
    bar [5.13, 5.57, 5.79, 6.32, 6.79, 6.6, 7.01, 7.11, 7.26, 7.31]
    line [5.13, 5.57, 5.79, 6.32, 6.79, 6.6, 7.01, 7.11, 7.26, 7.31]
```

| Commit | Date | Net @ 200k | Raw @ 200k | Proj 0->R8 | R5-7 NetVal/t | iCPU/t | RCL5/6/7/8 sust | Rot/t | Note |
|---|---|---:|---:|---:|---:|---:|---|---:|---|
| `d6f3a3f` | 2026-12-27 | **5.13M** | 9.12M | 343.2k | 27.3 | 7.44 | 42.3 / 47.8 / 51.0 / 71.9 | 14.84 | 3x3-v2 14-source baseline (P_cpu=3.0) |
| `31fd931` | 2026-12-27 | **5.57M** | 9.78M | 305.4k | 33.0 | 8.04 | 45.5 / 43.2 / 63.0 / 76.8 | 12.54 | RCL5-8 track baseline (OPEN-7 + B_H1H2_F1 + bridge link fix) |
| `479a8a7` | 2026-12-27 | **5.79M** | 9.77M | 306.1k | 33.8 | 7.70 | 46.0 / 43.1 / 62.7 / 81.0 | 9.48 | Milestone: HUB-TELLER + SINK-HIRE + FILLER-CAP + RES-EARLY + |
| `cc631b5` | 2026-12-27 | **6.32M** | 10.49M | 285.5k | 38.0 | 8.03 | 47.1 / 44.4 / 69.6 / 85.7 | 9.86 | MS#2: 10.49M raw / 6.32M net (+530k vs 479a8a7!), 0->R8 285. |
| `5e09fbe` | 2026-12-27 | **6.79M** | 11.03M | 277.7k | 39.5 | 7.86 | 45.4 / 49.9 / 69.4 / 84.3 | 10.29 | MS#3: 11.03M raw / 6.79M net (+470k vs cc631b5, BROKE 11M RA |
| `a89b174` | 2026-12-27 | **6.60M** | 10.72M | 284.9k | 44.0 | 7.68 | 46.9 / 48.5 / 67.1 / 84.3 | 9.56 | Session baseline (post-origin/master merge + built credit) |
| `f3e7792` | 2026-12-27 | **7.01M** | 11.19M | 273.2k | 46.5 | 7.70 | 45.5 / 49.9 / 71.5 / 90.0 | 8.84 | MS#4: 7.01M net (+410k, BROKE 7M!), 11.19M raw, 0->R8 273.2k |
| `b348dcd` | 2026-12-28 | **7.11M** | 11.32M | 269.8k | 46.9 | 7.79 | 45.5 / 49.9 / 73.1 / 89.8 | 8.09 | Master: 7.11M net (+0.10M vs f3e7792), 11.32M raw, 0->R8 269 |
| `80ccd36` | 2026-12-28 | **7.26M** | 11.36M | 271.6k | 46.5 | 7.51 | 47.6 / 51.7 / 70.8 / 92.7 | 7.98 | HUB-AWARE-RELAY-R20 + stack (7.26M net, +0.15M vs b348dcd, R |
| `3caef05a` | 2026-12-29 | **7.31M** | 11.39M | 269.2k | 47.0 | 7.54 | 47.3 / 50.3 / 72.9 / 92.7 | 7.84 | master checkpoint; one draw |

## 3x3-20k

```mermaid
xychart-beta
    title "3x3-20k Champion Profit (CP + Construction + Bank, thousands)"
    x-axis ["b40bb00", "690889e", "52b5f34", "e2dd2e1", "76b38af", "84bf930", "135d198", "c72a6b4", "7aa0ed5", "6efab73", "e4780c6", "eccaffc", "5be3560", "b8c2574", "a9871e9", "dff443a", "299f46b", "1df1ecf", "42dec26", "fb37f1b", "bf554e9", "d1b1637", "8b6427e", "787e3f4", "0516904", "0191083", "647a554", "df5d13b", "6ce849c", "73bafed", "9b99e98", "3aa9d66", "0d30313", "7b661b2", "fbeac9e", "33e3496", "44a7be9", "bccca6d", "9fcb11f", "9224c64", "81ead9d", "f55aa32", "6535af8", "0498601", "82194cd", "9037041", "4a46514", "8e3759d", "17d30f3", "a66e31e", "7b07d2d", "e8dde74", "efff8da", "f76625c", "7769f52", "0b55106", "62c7ffd", "9849701", "964eaec", "622e204", "cdf4543", "ff71bd7", "8776e5f", "3f10cac", "3caef05a"]
    y-axis "Profit (k)" 0 --> 1384
    bar [218, 374, 679, 728, 724, 697, 248, 300, 116, 430, 521, 658, 658, 668, 668, 668, 705, 705, 710, 788, 817, 816, 819, 889, 883, 883, 890, 883, 894, 894, 894, 905, 908, 922, 922, 922, 935, 936, 936, 930, 950, 957, 997, 997, 997, 996, 996, 996, 1026, 1051, 1055, 1048, 1048, 1080, 1080, 1066, 1066, 1125, 1149, 1149, 1149, 1164, 1181, 1191, 1203]
    line [218, 374, 679, 728, 724, 697, 248, 300, 116, 430, 521, 658, 658, 668, 668, 668, 705, 705, 710, 788, 817, 816, 819, 889, 883, 883, 890, 883, 894, 894, 894, 905, 908, 922, 922, 922, 935, 936, 936, 930, 950, 957, 997, 997, 997, 996, 996, 996, 1026, 1051, 1055, 1048, 1048, 1080, 1080, 1066, 1066, 1125, 1149, 1149, 1149, 1164, 1181, 1191, 1203]
```

| Commit | Date | Profit | Profit / tick | CP + B | Bank credit | Rot / tick | Note |
|---|---|---:|---:|---:|---:|---:|---|
| `b40bb00` | 2026-12-22 | 218,336 | 10.9 | 218,336 | — | 16.6 | Rung 1: Nodes & Ops (score/run/reconcile) + FastSim in-proce |
| `690889e` | 2026-12-22 | 374,068 | 18.7 | 374,068 | — | 11.4 | Rung 3a: brute-force 50x50 placement + build op (RCL3, 9 str |
| `52b5f34` | 2026-12-22 | 679,390 | 34.0 | 679,390 | — | 14.7 | Rung 4i: nearest fed supply node for build + unblock >=75%-f |
| `e2dd2e1` | 2026-12-22 | 727,923 | 36.4 | 727,923 | — | 15.1 | Rung 5g: cross-room road coverage check for remote roadHaul  |
| `76b38af` | 2026-12-24 | 723,524 | 36.2 | 723,524 | — | 14.7 | Score upgrader count and size together |
| `84bf930` | 2026-12-24 | 696,890 | 34.8 | 696,890 | — | 15.9 | ops: lay extensions as diagonal sacs off the core bank |
| `135d198` | 2026-12-24 | 247,673 | 12.4 | 247,673 | — | 8.0 | docs: site placement is an accepted exception to the op cont |
| `c72a6b4` | 2026-12-24 | 299,597 | 15.0 | 299,597 | — | 9.6 | test: tier-1 scenarios for upgrader staffing (existence, bod |
| `7aa0ed5` | 2026-12-24 | 115,956 | 5.8 | 115,956 | — | 40.6 | ops: builder bodies move into sizing; a spawning hauler is i |
| `6efab73` | 2026-12-24 | 429,548 | 21.5 | 429,548 | — | 20.8 | audit: fix the variance section's missing comma |
| `e4780c6` | 2026-12-24 | 520,510 | 26.0 | 520,510 | — | — | backlog baseline (test/backlog/README.md) |
| `eccaffc` | 2026-12-25 | 658,164 | 32.9 | 658,164 | — | 18.9 | Wave 1 baseline (stock gyms merged) |
| `5be3560` | 2026-12-25 | 658,164 | 32.9 | 658,164 | — | 18.9 | Merge K02/K03 + M0 telemetry |
| `b8c2574` | 2026-12-25 | 668,253 | 33.4 | 668,253 | — | 18.3 | Merge filler-idle (multi-filler + blocksVital) |
| `a9871e9` | 2026-12-25 | 668,253 | 33.4 | 668,253 | — | 18.3 | Merge B09 (no home relay links + skip obstacles) |
| `dff443a` | 2026-12-25 | 668,253 | 33.4 | 668,253 | — | 18.3 | Merge MS-3 (filter inactive spawns/structures) |
| `299f46b` | 2026-12-25 | 704,751 | 35.2 | 704,751 | — | 18.1 | Merge K01 (bridge migration + joint bridgeNet) |
| `1df1ecf` | 2026-12-25 | 704,751 | 35.2 | 704,751 | — | 18.1 | Merge swamp-walks (terrain-weighted spawnNode.walks) |
| `42dec26` | 2026-12-25 | 710,209 | 35.5 | 710,209 | — | 14.7 | Merge planner-ms12-fillers (MS-W3-1/MS-1/MS-2) |
| `fb37f1b` | 2026-12-25 | 787,511 | 39.4 | 787,511 | — | 15.0 | Merge roadhaul-offroad v3 (shared storage corridor + roadMov |
| `bf554e9` | 2026-12-25 | 817,257 | 40.9 | 817,257 | — | 15.3 | Merge traffic-alcove (heavy-worker detour + doorway push) |
| `d1b1637` | 2026-12-25 | 815,959 | 40.8 | 815,959 | — | 15.8 | Merge filler-pingpong (eliminate sac-exit livelock) |
| `8b6427e` | 2026-12-25 | 819,386 | 41.0 | 819,386 | — | 14.8 | Merge parked-take-energy (adjacent withdraw + storeRingFull) |
| `787e3f4` | 2026-12-25 | 888,989 | 44.5 | 888,989 | — | 13.0 | Merge cross-room-exit (optimal exit scoring) |
| `0516904` | 2026-12-25 | 883,042 | 44.1 | 883,042 | — | 13.5 | Merge road-build-overkill v2 (road buildersFirst fix) |
| `0191083` | 2026-12-25 | 883,042 | 44.1 | 883,042 | — | 13.5 | Merge replan-site-chain (fix failed-site replan storm) |
| `647a554` | 2026-12-25 | 890,464 | 44.5 | 890,464 | — | 13.4 | Merge obstacle-site-clear (step creeps off obstacle sites) |
| `df5d13b` | 2026-12-25 | 883,185 | 44.2 | 883,185 | — | 13.0 | Merge planner-w5 (alcove spot cap + vital-early) |
| `6ce849c` | 2026-12-25 | 894,240 | 44.7 | 894,240 | — | 12.4 | Merge w6-bare-bank v2 (raid/scrap/wait) |
| `73bafed` | 2026-12-25 | 894,240 | 44.7 | 894,240 | — | 12.4 | Merge w6-spawn-sites (Spawn2/Spawn3 payback) |
| `9b99e98` | 2026-12-25 | 894,240 | 44.7 | 894,240 | — | 12.4 | Merge w6-hybrid-link v3 (core wire + haul) |
| `3aa9d66` | 2026-12-25 | 905,444 | 45.3 | 905,444 | — | 11.8 | Merge w6-hauler-ttl v2 (EOL retire at source) |
| `0d30313` | 2026-12-25 | 907,702 | 45.4 | 907,702 | — | 11.6 | Merge w7-source-stock (MS-ROADHAUL-4 +1 turn) |
| `7b661b2` | 2026-12-25 | 922,273 | 46.1 | 922,273 | — | 11.0 | Merge w7-rcl78-planner (RCL7-8 routing/banking/relay cap) |
| `fbeac9e` | 2026-12-25 | 921,584 | 46.1 | 921,584 | +0 | 11.1 | Baseline bounded-bank profit + 0.001 road wear |
| `33e3496` | 2026-12-26 | 921,584 | 46.1 | 921,584 | +0 | 11.1 | Merge MS-LINK-3a (core spawnLink payback) |
| `44a7be9` | 2026-12-26 | 935,086 | 46.8 | 934,964 | +122 | 10.9 | Merge W6-8/W6-11/W6-6p2/W6-16 (repair/offroad/slim/roads) |
| `bccca6d` | 2026-12-26 | 935,689 | 46.8 | 934,273 | +1,416 | 10.9 | Merge W6-9/MS-STORE-DIST (remote repair + container dist) |
| `9fcb11f` | 2026-12-26 | 935,689 | 46.8 | 934,273 | +1,416 | 10.9 | Merge W6-10+13 (per-corridor road upkeep + 5x swamp rate) |
| `9224c64` | 2026-12-26 | 929,810 | 46.5 | 929,610 | +200 | 11.0 | Baseline HEAD (OPENING + labSite + offers + labs) |
| `81ead9d` | 2026-12-26 | 949,521 | 47.5 | 949,521 | +0 | 11.0 | Merge OPEN-2+OPEN-1a (1-filler RCL2-3 + bank off src ring) |
| `f55aa32` | 2026-12-26 | 957,126 | 47.9 | 957,126 | +0 | 11.4 | Merge OPEN-1/2 + EB-1 + W6-17-R7 + MS-RCL8-2-RUNLINK |
| `6535af8` | 2026-12-26 | 996,974 | 49.9 | 996,974 | +0 | 13.1 | Merge W6-18 (SPAWN_HEADROOM=0.98 + RCL6 oscillator fix) |
| `0498601` | 2026-12-26 | 996,974 | 49.9 | 996,974 | +0 | 13.1 | Baseline W6-18 + PERF-1..5 |
| `82194cd` | 2026-12-26 | 996,974 | 49.9 | 996,974 | +0 | 13.1 | Merge L2-MEASURE (walked cross-room measureRoad) |
| `9037041` | 2026-12-26 | 996,341 | 49.8 | 995,941 | +400 | 14.3 | Merge OPEN4-OPS (fillerSupply fallback + anchored guard) |
| `4a46514` | 2026-12-26 | 996,341 | 49.8 | 995,941 | +400 | 14.3 | Merge SACS-POST (sacs off home-source post tiles) |
| `8e3759d` | 2026-12-26 | 996,341 | 49.8 | 995,941 | +400 | 14.3 | Merge LINK-WASTE (drop 0.4 srcLink floor + multi-hop relays) |
| `17d30f3` | 2026-12-26 | 1,025,773 | 51.3 | 1,025,773 | +0 | 12.8 | Merge CTRL-SPOT-1 (r=2 ctrlCont + cheb=2 ctrlLink) |
| `a66e31e` | 2026-12-26 | 1,050,510 | 52.5 | 1,049,810 | +700 | 11.3 | Merge EB-3 (sink hysteresis + ramp-up builder cap) |
| `7b07d2d` | 2026-12-26 | 1,054,771 | 52.7 | 1,054,049 | +722 | 11.5 | Merge MS-LINK-PLANNER (ctrlLink cap + drop phantom tender) |
| `e8dde74` | 2026-12-26 | 1,047,918 | 52.4 | 1,047,618 | +300 | 12.5 | Merge CTRL-SPOT-2 (home cont repair + ctrl overflow drop) |
| `efff8da` | 2026-12-26 | 1,047,918 | 52.4 | 1,047,618 | +300 | 12.5 | Merge RELAY-RESIZE (resize relayed haulers + spawn/tax credi |
| `f76625c` | 2026-12-26 | 1,080,195 | 54.0 | 1,080,195 | +0 | 11.5 | Merge LINK-WASTE-V3 (drop 0.4 srcLink floor, bankless spawnL |
| `7769f52` | 2026-12-26 | 1,080,195 | 54.0 | 1,080,195 | +0 | 11.5 | Merge OPEN4-PLANNER (drop HAND_FEED_BELOW, 12/12 post rooms  |
| `0b55106` | 2026-12-26 | 1,065,750 | 53.3 | 1,065,750 | +0 | 9.8 | Merge OPEN6-HAUL (rot 9.8/t low!, R8 150.3, -14.4k RCL4 phas |
| `62c7ffd` | 2026-12-26 | 1,065,750 | 53.3 | 1,065,750 | +0 | 9.8 | Merge ROAD-CTRL-LINK (keep ctrlLink/sourceLinks clear of roa |
| `9849701` | 2026-12-26 | 1,124,612 | 56.2 | 1,124,493 | +119 | 11.1 | Merge DEAD-MINER-PRIO (3x3 1,124,612 +58.9k!!, RCL5<14k) |
| `964eaec` | 2026-12-26 | 1,148,539 | 57.4 | 1,148,539 | +0 | 11.3 | Merge RELAY-ADMIT (3x3 1,148,539!!, +151.6k vs baseline) |
| `622e204` | 2026-12-26 | 1,148,539 | 57.4 | 1,148,539 | +0 | 11.3 | Merge origin/master (fa97c3c RCL8 4% reserve: +0 on 3x3) |
| `cdf4543` | 2026-12-26 | 1,148,539 | 57.4 | 1,148,539 | +0 | 11.3 | Merge RELAY-CTRL-DRAIN (scale linkUnderstaffed to linkInflow |
| `ff71bd7` | 2026-12-27 | 1,163,857 | 58.2 | 1,163,857 | +0 | 10.4 | OPEN-7 + B_H1H2_F1 (H1+H2 haul, F1 fill, roadMoveOpts expect |
| `8776e5f` | 2026-12-27 | 1,181,412 | 59.1 | 1,181,412 | +0 | 11.0 | Master after towers raid scan (3x3 1,181,412, +17.6k vs ff71 |
| `3f10cac` | 2026-12-28 | 1,191,190 | 59.6 | 1,191,190 | +0 | 11.2 | R5-FILLER-CAP-6C + stack (1,191,190, +9.8k vs 8776e5f, BROKE |
| `3caef05a` | 2026-12-29 | 1,203,451 | 60.2 | 1,202,001 | +1,450 | 10.8 | master checkpoint; one draw |

## 3x3-rcl5-8

```mermaid
xychart-beta
    title "3x3-rcl5-8 Effective RCL5->8 CP/t"
    x-axis ["690889e", "52b5f34", "eccaffc", "fb37f1b", "787e3f4", "b50083b", "73bafed", "7b661b2", "fbeac9e", "33e3496", "44a7be9", "bccca6d", "9fcb11f", "9224c64", "f55aa32", "0498601", "a66e31e", "7b07d2d", "efff8da", "f76625c", "7769f52", "0b55106", "9849701", "964eaec", "622e204", "cdf4543", "ff71bd7", "cc631b5", "5e09fbe", "f3e7792", "3caef05a"]
    y-axis "Eff CP/t" 0 --> 121
    bar [23.6, 41.6, 35, 46.8, 50.4, 51.5, 57.1, 72.8, 69.2, 78.8, 81.6, 80.7, 80.7, 81.1, 79.4, 88.1, 86.2, 93.3, 94.3, 94.3, 94.3, 94.3, 88.5, 98.5, 98.5, 99, 99, 102.3, 104.6, 103.3, 102.6]
    line [23.6, 41.6, 35, 46.8, 50.4, 51.5, 57.1, 72.8, 69.2, 78.8, 81.6, 80.7, 80.7, 81.1, 79.4, 88.1, 86.2, 93.3, 94.3, 94.3, 94.3, 94.3, 88.5, 98.5, 98.5, 99, 99, 102.3, 104.6, 103.3, 102.6]
```

| Commit | Date | Eff RCL5->8 CP/t | Proj 0->RCL8 (k ticks) | RCL5/6/7/8 sust | Rot/t | Note |
|---|---|---:|---:|---|---:|---|
| `690889e` | 2026-12-22 | 23.6 | 688.5 | 21.8 / 23.1 / 23.7 / 14.9 | 7.86 | Rung 3a: brute-force 50x50 placement + build op (backfill) |
| `52b5f34` | 2026-12-22 | 41.6 | 399.4 | 45.4 / 44.3 / 40.1 / 15.3 | 28.44 | Rung 4i: nearest fed supply + unblock >=75% (backfill) |
| `eccaffc` | 2026-12-25 | 35.0 | 471.0 | 30.3 / 37.9 / 34.2 / 12.4 | 41.91 | Wave 1 baseline (stock gyms merged, backfill) |
| `fb37f1b` | 2026-12-25 | 46.8 | 357.2 | 50.9 / 51.8 / 44.7 / 15.4 | 26.44 | Merge roadhaul-offroad v3 (backfill) |
| `787e3f4` | 2026-12-25 | 50.4 | 333.6 | 57.5 / 57.7 / 47.4 / 14.9 | 23.59 | Merge cross-room-exit (optimal exit scoring, backfill) |
| `b50083b` | 2026-12-25 | 51.5 | 326.5 | 57.0 / 58.9 / 48.6 / 17.5 | 20.96 | Baseline RCL5-8 rung-warp (df5d13b) |
| `73bafed` | 2026-12-25 | 57.1 | 296.6 | 56.7 / 57.1 / 56.8 / 17.8 | 39.00 | Merge w6-spawn-sites (Spawn2/Spawn3) |
| `7b661b2` | 2026-12-25 | 72.8 | 237.0 | 60.0 / 60.7 / 79.7 / 137.3 | 14.39 | Merge w7-rcl78-planner (RCL7-8 routing/banking/relay cap) |
| `fbeac9e` | 2026-12-25 | 69.2 | 248.3 | 60.4 / 59.9 / 74.0 / 136.5 | 15.11 | Baseline bounded-bank profit + 0.001 road wear |
| `33e3496` | 2026-12-26 | 78.8 | 220.4 | 60.4 / 59.9 / 91.5 / 135.4 | 12.63 | Merge MS-LINK-3a (core spawnLink payback) |
| `44a7be9` | 2026-12-26 | 81.6 | 213.7 | 60.7 / 61.3 / 95.9 / 135.4 | 12.57 | Merge W6-8/W6-11/W6-6p2/W6-16 (repair/offroad/slim/roads) |
| `bccca6d` | 2026-12-26 | 80.7 | 215.8 | 61.1 / 59.1 / 95.8 / 136.7 | 12.49 | Merge W6-9/MS-STORE-DIST (remote repair + container dist) |
| `9fcb11f` | 2026-12-26 | 80.7 | 215.8 | 61.1 / 59.1 / 95.8 / 136.7 | 12.49 | Merge W6-10+13 (per-corridor road upkeep + 5x swamp rate) |
| `9224c64` | 2026-12-26 | 81.1 | 214.7 | 61.1 / 61.2 / 94.9 / 137.1 | 12.03 | Baseline HEAD (OPENING + labSite + offers + labs) |
| `f55aa32` | 2026-12-26 | 79.4 | 219.0 | 60.9 / 59.5 / 92.8 / 136.8 | 11.59 | Merge OPEN-1/2 + EB-1 + W6-17-R7 + MS-RCL8-2-RUNLINK |
| `0498601` | 2026-12-26 | 88.1 | 199.3 | 69.8 / 70.4 / 99.8 / 147.5 | 15.86 | Baseline W6-18 + PERF-1..5 |
| `a66e31e` | 2026-12-26 | 86.2 | 203.3 | 69.6 / 68.6 / 97.5 / 148.8 | 15.89 | EB-3 + SIZING-R7 + CTRL-SPOT-1 (stale t20k fixture) |
| `7b07d2d` | 2026-12-26 | 93.3 | 189.4 | 69.6 / 68.6 / 111.6 / 148.0 | 15.75 | Merge MS-LINK-PLANNER (R7 111.62, 0->RCL8 189.4k) |
| `efff8da` | 2026-12-26 | 94.3 | 187.6 | 67.5 / 67.6 / 114.9 / 148.4 | 14.53 | Merge CTRL-SPOT-2 + RELAY-RESIZE |
| `f76625c` | 2026-12-26 | 94.3 | 187.6 | 67.5 / 67.6 / 114.9 / 148.4 | 14.53 | Merge LINK-WASTE-V3 (exact match eff=94.26) |
| `7769f52` | 2026-12-26 | 94.3 | 187.6 | 67.5 / 67.6 / 114.9 / 148.4 | 14.53 | Merge OPEN4-PLANNER (exact match eff=94.26) |
| `0b55106` | 2026-12-26 | 94.3 | 187.6 | 67.5 / 67.6 / 114.9 / 150.3 | 14.47 | Merge OPEN6-HAUL (eff 94.26, R8 150.3 +1.9) |
| `9849701` | 2026-12-26 | 88.5 | 198.4 | 66.8 / 63.3 / 106.7 / 149.2 | 16.78 | Merge DEAD-MINER-PRIO (eff 88.53 -5.73: needDeadMine stalled |
| `964eaec` | 2026-12-26 | 98.5 | 180.4 | 72.7 / 68.5 / 121.2 / 152.2 | 18.16 | Merge RELAY-ADMIT (eff 98.47!!, R7 121.17, 0->RCL8 180.4k) |
| `622e204` | 2026-12-26 | 98.5 | 180.4 | 72.7 / 68.5 / 121.2 / 153.5 | 19.18 | Merge origin/master (R8 cp_ss 13.44->14.74, R8 sust 153.51) |
| `cdf4543` | 2026-12-26 | 99.0 | 179.6 | 72.7 / 69.2 / 121.6 / 150.5 | 17.89 | Merge RELAY-CTRL-DRAIN (eff 98.97!!, 0->RCL8 179.6k, rot 17. |
| `ff71bd7` | 2026-12-27 | 99.0 | 179.5 | 73.8 / 73.0 / 117.9 / 147.5 | 16.00 | OPEN-7 + B_H1H2_F1 (H1+H2 haul, F1 fill, rot 16.0/t low) |
| `cc631b5` | 2026-12-27 | 102.3 | 174.4 | 75.6 / 72.6 / 124.5 / 143.1 | 23.28 | MS#2: eff=102.27!! (+3.24 vs ecbda4d, BROKE 100!), 0->R8 174 |
| `5e09fbe` | 2026-12-27 | 104.6 | 171.0 | 75.1 / 75.7 / 126.6 / 130.6 | 13.76 | MS#3: eff=104.60!! (+2.33 vs cc631b5), 0->R8 171.0k (-3.4kt! |
| `f3e7792` | 2026-12-27 | 103.3 | 173.0 | 74.8 / 74.0 / 125.6 / 133.4 | 13.54 | MS#4: eff=103.27 (R8 133.4 +2.8 vs 5e09fbe, 981k cap), 0->R8 |
| `3caef05a` | 2026-12-29 | 102.6 | 173.9 | 74.5 / 72.4 / 125.6 / 134.2 | 12.26 | master checkpoint; one draw |

## decay-11w-12k

```mermaid
xychart-beta
    title "decay-11w-12k Champion Profit (CP + Construction + Bank, thousands)"
    x-axis ["b41187f", "5072882", "64d794d", "4487549", "26116a6", "e3623ea", "0516904", "3caef05a"]
    y-axis "Profit (k)" 0 --> 2781
    bar [949, 1405, 1579, 1588, 1595, 1617, 1803, 2418]
    line [949, 1405, 1579, 1588, 1595, 1617, 1803, 2418]
```

| Commit | Date | Profit | Profit / tick | CP + B | Bank credit | Rot / tick | Note |
|---|---|---:|---:|---:|---:|---:|---|
| `b41187f` | 2026-12-24 | 948,849 | — | 948,849 | — | — | pre-remote-source baseline (DECAY_LOG.md) |
| `5072882` | 2026-12-24 | 1,404,873 | — | 1,404,873 | — | — | remote-source + structure-limit |
| `64d794d` | 2026-12-24 | 1,579,295 | — | 1,579,295 | — | — | D1 controller pile capped by staffed burn |
| `4487549` | 2026-12-24 | 1,588,185 | — | 1,588,185 | — | — | backlog fixes (live bot cut) |
| `26116a6` | 2026-12-25 | 1,595,328 | — | 1,595,328 | — | — | G1 reserver-without-miner gate |
| `e3623ea` | 2026-12-25 | 1,616,640 | — | 1,616,640 | — | — | chain hiring baseline (DECAY_LOG.md) |
| `0516904` | 2026-12-25 | 1,802,632 | 21.5 | 1,802,632 | — | 5.6 | Wave 2-4 champion (road-build v2) |
| `3caef05a` | 2026-12-29 | 2,418,182 | 28.8 | 2,411,566 | +6,616 | 5.5 | master checkpoint; 32 of 33 draws beat 0516904 |
