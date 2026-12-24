# Scenario Investigation Framework

**Purpose**: Quick iteration on planner decisions across a grid of test conditions, accumulating results as regression tests.

## Quick Start

### Investigation Loop (1 second, 1-2 cores)

```bash
npm run investigate link-send -- --grid 1x10
```

**Output**: 10 scenarios in ~105ms per world
- 1 world, 10 isolated rooms
- Each room = one scenario with unique (distance, rcl) combo
- Results not saved (iteration mode)

### Confidence Run (5 seconds, 6 cores)

```bash
npm run investigate link-send -- --grid 1x10 --worlds 47 --save
```

**Output**: 470 scenarios tested, saved to `test/scenarios/link-send/*.yaml`
- 47 worlds × 10 rooms = 470 scenarios
- Results persisted for regression testing
- ~94 scenarios/second throughput

### Regression Suite (merge gate)

```bash
npm run test:scenarios
```

**Output**: Runs all accumulated scenarios from all investigations
- Loads `test/scenarios/**/*.yaml`
- Runs in parallel across 6 cores
- ~5 seconds for typical suite (200-300 scenarios)
- Exit code 1 if any scenario fails

## Usage Examples

### Quick test of link-send behavior

```bash
npm run investigate link-send -- \
  --distance 5,10,20,50 \
  --rcl 1-8
# 4 distances × 8 rcl levels = 32 scenarios
# ~300ms on 1 core, or 1.5s across 6 cores
```

### Hauling mechanics (various distances, container states)

```bash
npm run investigate hauling -- \
  --distance 5,15,25 \
  --rcl 2,3,4
# 3 × 3 = 9 scenarios
# Save for regression:
npm run investigate hauling -- \
  --distance 5,15,25 \
  --rcl 2,3,4 \
  --save
```

### Spawn priority at high RCL

```bash
npm run investigate spawn-priority -- \
  --grid 1x20 \
  --rcl 7,8 \
  --save
# 20 rooms/world, test at rcl 7-8 only
```

## Scenario Format

Scenarios are saved as YAML in `test/scenarios/{topic}/*.yaml`:

```yaml
# Investigation: link-send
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

- `distance`: Steps from spawn to storage (5-50)
- `rcl`: Room control level (1-8)
- `energy`: Initial energy in storage (0, 1000, 3000)
- `ticks`: Ticks to run per scenario (default 10)
- `crossRoom`: Set to `true` if scenario needs cross-room visibility (disables testMode optimization)

## Grid Specifications

Grid specifies rooms-per-world layout. Format: `WxH` (width × height).

**Common choices:**

| Grid | Rooms | Per-world Time | Throughput | Use |
|------|-------|----------------|-----------|-----|
| `1x5` | 5 | 85ms | 59 s/s | Tiny quick check |
| `1x10` | 10 | 105ms | **94 s/s** | **Standard (1-5s investigations)** |
| `1x20` | 20 | 225ms | 89 s/s | Medium investigation |
| `1x50` | 50 | 715ms | 70 s/s | Large investigation |

**Recommendation**: Use `1x10` for most work. It's the efficiency sweet spot.

- `--grid 1x10` (default): Quick iterations, standard investigations
- `--grid 1x5`: 300ms per world, faster feedback
- `--grid 1x20`: 225ms per world, more coverage
- `--grid 1x50`: 715ms per world, very broad sweep

## testMode Optimization

By default, scenarios run in `testMode=true`, which disables expensive cross-room operations:

- Skips `movement.init()` (pathfinding cross-room visibility)
- Skips audit collection overhead

**Result**: 94 scenarios/second throughput (vs ~20 without optimization).

For scenarios that **need cross-room mechanics** (inter-room transfers, multi-room visibility), add `crossRoom: true` to disable testMode:

```yaml
scenarios:
  - distance: 5
    rcl: 5
    energy: 0
    ticks: 10
    crossRoom: true  # ← disables testMode for this scenario
```

## Performance Targets

| Task | Cores | Time | Throughput |
|------|-------|------|-----------|
| Quick iteration | 1 | ~1s | 1 world (10-100 scenarios) |
| Investigation | 6 | ~5s | 470 scenarios |
| Merge gate (all tests) | 6 | ~15s | test-unit + test:scenarios + audit-all |

## Workflow

1. **Spike on a decision surface** (e.g., link-send timing):
   ```bash
   npm run investigate link-send -- --distance 5-50 --rcl 1-8
   ```

2. **Iterate on planner** (re-run in <1s):
   ```bash
   npm run investigate link-send -- --grid 1x10
   ```

3. **Validate** and save investigation:
   ```bash
   npm run investigate link-send -- --distance 5-50 --rcl 1-8 --save
   ```

4. **Before PR**: Regression check:
   ```bash
   npm run test:scenarios
   ```

5. **Merge gate**: Full validation:
   ```bash
   npm run test:scenarios && npm run audit-all --jobs 8
   ```

## Troubleshooting

**"Bot produces zero console output"**: Missing runtime.bundle.js. Run:
```bash
bash scripts/setup-test-env.sh
```

**Scenario file parse error**: Check YAML format. Each scenario must have `distance`, `rcl`, and optional `energy`, `ticks`, `crossRoom`.

**Slow investigation**: Use smaller grid:
```bash
npm run investigate foo -- --grid 1x5  # faster feedback
```

## References

- **Performance tuning**: See `test/sim/fastSim.js` for `testMode` optimization
- **GridCell assertions**: See `test/grid/GridCell.ts` for assertion patterns (eventually, always, atWindow)
- **Scenario builder**: See `scripts/investigate.js` for room setup
