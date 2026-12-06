# NUMBERS — Optimization Mode Benchmark

**Stress scenario (identical for every mode):** 5,000 active enemies ·
100 towers · 1,000 active projectiles
(60% Swarm / 25% Volt / 13% Aegis / 2% Apex mix, 25% staged off-screen for
real viewport culling).

Each mode is cumulative — every step keeps all optimizations from the
previous one:

| Mode | Adds |
|---|---|
| **0 · Naive Baseline** | O(N²) targeting loops, one canvas call per entity, fresh object allocation on every spawn |
| **1 · + Spatial Grid** | flat typed-array hash grid → O(1) range queries instead of O(N²) |
| **2 · + SoA Pooling** | Structure-of-Arrays typed buffers + free-list pooling → no GC churn, no cache scatter |
| **3 · Full Batched DOD** | single-path batched canvas rendering on top of grid + SoA — production default |

## Results

### Node — JS logic only (no rasterization) — `npm run smoke -- --bench`

| Mode | avg ms/frame | vs baseline | 5,000e / 100t / 1,000p |
|---|---:|---:|---|
| 0 · Naive Baseline | **18.20 ms** | 1.0× | ✅ measured |
| 1 · + Spatial Grid | **10.35 ms** | 1.76× faster | ✅ measured |
| 2 · + SoA Pooling | **6.28 ms** | 2.90× faster | ✅ measured |
| 3 · Full Batched DOD | **3.46 ms** | **5.26× faster** | ✅ measured |

> Logic-only cost: targeting, movement, combat resolution and batching
> geometry building. The shim does not rasterize, so modes 0–2 diverge much
> harder in a real browser where per-entity canvas calls hit the GPU/raster
> path.

### Browser — full frame incl. rasterization (live capture via Performance drawer, `B`)

Warm-up 30 frames, then sample ≥90 frames per mode under the identical stress
population. Fill in from the drawer's FPS / P95 / >33 ms tiles:

| Mode | Avg FPS | p95 frame (ms) | % frames > 33 ms | Heap curve | Status |
|---|---:|---:|---:|---|---|
| 0 · Naive Baseline | _TBD_ | _TBD_ | _TBD_ | _TBD — expect sawtooth GC_ | ready for capture |
| 1 · + Spatial Grid | _TBD_ | _TBD_ | _TBD_ | _TBD_ | ready for capture |
| 2 · + SoA Pooling | _TBD_ | _TBD_ | _TBD_ | _TBD — expect flat_ | ready for capture |
| 3 · Full Batched DOD | _TBD_ | _TBD_ | _TBD_ | _TBD — expect flat_ | ready for capture |

### Targets (must hold in Mode 3)

| Metric | Target |
|---|---|
| FPS ≥ 45 for 95% of frames | ✅ target 60 FPS |
| Frames > 33 ms | < 5% |
| GC spikes over a full 50-wave run | zero / flat memory curve |
| Viewport culling | active (see `CULLED` tile) |
| Per-entity timers | zero (statically enforced by `npm run smoke`) |

### Capture procedure

1. `npm run smoke -- --bench` → paste Node ms/frame column above.
2. Open the game in Chrome/Firefox, press `B`, click mode `0`, then
   **5K STRESS TEST**, wait for the population to settle, read
   `FPS / P95 / >33MS / HEAP`, repeat for modes `1`, `2`, `3`.
3. Optional: record the frame-time sparkline + heap curve over a full
   50-wave run to verify the flat-memory claim.
