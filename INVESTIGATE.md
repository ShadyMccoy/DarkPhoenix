# Scenario Investigation Framework

**Purpose**: Quick iteration on planner decisions across a grid of test conditions, accumulating results as regression tests.

## Quick Start

### Investigation Loop (single world, 1-2 cores)

```bash
npm run investigate -- --topic generic --grid 1x10
```

**Output**: 10 scenarios in 1 world (10 isolated rooms)
- Each room = one scenario with unique parameter combination
- Results not saved (iteration mode)
- Default `--ticks 10` keeps single-world checks quick; multi-room cost depends on `testMode` and tick count

### Confidence Run (parallel, `--save`)

```bash
npm run investigate -- --topic generic --grid 1x10 --worlds 47 --save
```

**Output**: Up to 470 scenarios tested, saved to `test/scenarios/generic/*.yaml`
- 47 worlds × 10 rooms = 470 scenario slots
- Results persisted for regression testing
- Baseline throughput on `9224c64` (4-vCPU VM): `npm run test:scenarios` runs **516 scenarios in 28.0s** (4.9s build + 23.0s run, ~22 scenarios/s)

### Regression Suite (merge gate)

```bash
npm run test:scenarios
```

**Output**: Runs all accumulated scenarios from all investigations
- Loads `test/scenarios/**/*.yaml` (topics registered in `scripts/scenario-kit/topics.js`: currently `generic` and `traffic`)
- Runs in parallel across available cores (`defaultJobs()`)
- Baseline on `9224c64` (4-vCPU VM): **28.0s** for 516 scenarios (4.9s build + 23.0s run)
- Exit code 1 if any topic falls below its `minPassRate`

## Usage Examples

### Quick test of `generic` economic rooms

```bash
npm run investigate -- --topic generic \
  --distance 5,10,20,50 \
  --rcl 1-8
# 4 distances × 8 rcl levels = 32 scenarios
```

### Hauling / distance sweep (`generic`, saved)

```bash
npm run investigate -- --topic generic \
  --distance 5,15,25 \
  --rcl 2,3,4 \
  --save
```

### Traffic corridor sweep (`traffic`)

```bash
npm run investigate -- --topic traffic \
  --workers 1-5 \
  --corridor-width 1-3 \
  --grid 1x10 \
  --save
# Runs with testMode disabled (cross-room/movement mechanics active)
```

## Scenario Format

Scenarios are saved as YAML in `test/scenarios/{topic}/*.yaml` (only topics registered in `scripts/scenario-kit/topics.js` are accepted):

```yaml
# Investigation: generic
# Generated: 2026-12-23T...

scenarios:
  - distance: 5
    rcl: 1
    energy: 0
    ticks: 10
  - distance: 5
    rcl: 2
    energy: 0
    ticks: 10
  - distance: 10
    rcl: 1
    energy: 0
    ticks: 10
```

### Scenario Parameters

Registered `generic` parameters (see `scripts/scenario-kit/topics.js` for `traffic` too):

- `distance`: Steps from spawn to storage (`--distance`, default `10,20,50`)
- `rcl`: Room control level (`--rcl`, default `1,3,5,7`)
- `energy`: Initial energy in storage (`--energy`, default `0`)
- `ticks`: Ticks to run per scenario (`--ticks`, default `10`)
- `crossRoom`: Set to `true` if scenario needs cross-room visibility (disables `testMode` optimization)

## Grid Specifications

Grid specifies rooms-per-world layout. Format: `WxH` (width × height).

**Common choices:**

| Grid | Rooms | Use |
|------|-------|-----|
| `1x5` | 5 | Tiny quick check |
| `1x10` | 10 | Standard batch size |
| `1x20` | 20 | Medium investigation |
| `1x50` | 50 | Large investigation |

**Note on multi-room scaling (`9224c64` baseline):** Without `testMode`, a 200-tick upgrade strip scaled super-linearly before graph/placement caching: 1 room = 1.91s, 5 rooms = 10.59s (5.6×), 10 rooms = 29.37s (15.4×). Keep `--grid 1x5` or `1x10` and short `--ticks` for fast iteration.

- `--grid 1x10` (default): Standard investigations
- `--grid 1x5`: Fewer rooms per world, faster feedback
- `--grid 1x20`: More rooms per world, broader coverage
- `--grid 1x50`: Large sweep (use sparingly when `testMode` is off)

## testMode Optimization

By default, `generic` scenarios run in `testMode=true`, which disables expensive cross-room operations:

- Skips `movement.init()` (pathfinding cross-room visibility)
- Skips audit collection overhead

Topics like `traffic` set `testMode: false` in `scripts/scenario-kit/topics.js`. For individual `generic` scenarios that **need cross-room mechanics** (inter-room transfers, multi-room visibility), add `crossRoom: true` to disable `testMode`:

```yaml
scenarios:
  - distance: 5
    rcl: 5
    energy: 0
    ticks: 10
    crossRoom: true  # ← disables testMode for this scenario
```

## Measured Baselines (`9224c64`, 4-vCPU VM)

| Task | Cores | Time | Notes |
|------|-------|------|-------|
| `npm run investigate` (single world) | 1 | quick | Default `--ticks 10`; scales with rooms and `testMode` |
| `npm run test:scenarios` (516 scenarios) | 4 | **28.0s** | 4.9s build + 23.0s run (~22 scenarios/s) |
| `npm run test:world` (56 files, LPT runner) | 4 | **530.2s** | Baseline before Wave 1 perf fixes; use `npm run test:world:fast` for quick checks |
| Full Stage 1 gate | 4 | — | `npm run typecheck && npm run lint && npm run test:fast && npm run test:scenarios && npm run test:world` |

## Workflow

1. **Spike on a decision surface** (e.g., `generic` distance/RCL sweep):
   ```bash
   npm run investigate -- --topic generic --distance 5-50 --rcl 1-8
   ```

2. **Iterate quickly** (use `npm run build:ops:fast` for ~25ms inner-loop rebuilds when running `node scripts/investigate.js` directly):
   ```bash
   npm run build:ops:fast && node scripts/investigate.js --topic generic --grid 1x10
   ```

3. **Validate** and save investigation:
   ```bash
   npm run investigate -- --topic generic --distance 5-50 --rcl 1-8 --save
   ```

4. **Before PR**: Regression check:
   ```bash
   npm run test:scenarios
   ```

5. **Merge gate**: Full validation (on a 4-vCPU VM, run `npm run test:world` via `evaluator` rather than concurrently across workers):
   ```bash
   npm run typecheck && npm run lint && npm run test:fast && npm run test:scenarios && npm run test:world
   ```

## Troubleshooting

**"Bot produces zero console output"**: Missing `runtime.bundle.js`. Run:
```bash
bash scripts/setup-test-env.sh
```

**Scenario file parse error**: Check YAML format. Each scenario must match its topic's fields in `scripts/scenario-kit/topics.js` (for `generic`: `distance`, `rcl`, and optional `energy`, `ticks`, `crossRoom`).

**Slow investigation**: Use a smaller grid (`--grid 1x5`) or fewer `--ticks`.

## References

- **Performance tuning**: See `test/sim/fastSim.js` for `testMode` optimization
- **Topic & room definitions**: See `scripts/scenario-kit/topics.js` and `scripts/scenario-kit/rooms.js`
- **Scenario runners**: See `scripts/investigate.js` and `scripts/test-scenarios.js`
