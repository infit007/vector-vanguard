# Vector Vanguard

A polished cyberpunk/synthwave tower-defense engineered with **Data-Oriented Design** to
survive a 5,000-enemy / 100-tower / 1,000-projectile stress scenario at 45–60 FPS.

Zero external runtime dependencies — plain ES modules, Canvas 2D, CSS.

## Run

ES modules require an HTTP origin (browsers block `file://` module loads):

```bash
npm start              # npx serve on http://localhost:5173
# or
python -m http.server 5173
```

Then open <http://localhost:5173>.

## Smoke test & JS benchmark

```bash
npm run smoke          # 85-assertion headless verification (no dependencies)
node tools/smoke.mjs --bench   # + per-optimization-mode frame-time table
```

The harness runs the real game modules under a strict DOM/Canvas shim (unknown
Canvas2D API access throws), drives synthetic `requestAnimationFrame` frames and
asserts boot, loop cadence, the mode ladder, stress counts, leak/defeat/restart,
migration integrity and NaN-freedom.

## Controls

| Key | Action |
| --- | --- |
| `Space` | Pause / resume |
| `1` `2` `3` | Select Pulse Turret / Nova Mortar / Cryo Prism |
| `[` `]` | Game speed down / up (1×–3×) |
| `Enter` | Call next wave |
| `B` | Toggle Performance & Benchmark drawer |
| `S` | Launch the 5K stress test |
| `Esc` / right-click | Cancel selection |

## Optimization Mode Selector

The benchmark drawer (hotkey `B`) switches the whole pipeline live:

| Mode | Configuration |
| --- | --- |
| `0` | Naive baseline — O(N²) targeting, unbatched per-entity canvas calls, object allocation per spawn |
| `1` | `+ Spatial Grid` — flat typed-array hash → O(1) range queries |
| `2` | `+ SoA Pooling` — Structure-of-Arrays typed buffers + free-list pools (no GC churn) |
| `3` | `Full Batched DOD` — single-path batched canvas rendering *(production default)* |

## Project status

- [x] **Phase 1** — project setup, design system, HUD shells (top bar, build bar, wave controls, modals, benchmark drawer)
- [x] **Phase 2** — `GameLoop` (fixed 1/60 s + p95 telemetry), `EntityStore` (SoA), `SpatialGrid`, `RenderSystem`, stress test & mode selector
- [ ] **Phase 3** — full gameplay (towers/enemies/upgrades/economy balance pass)
- [ ] **Phase 4** — 50-wave director, game states, polish & FX
- [ ] **Phase 5** — in-browser benchmarking, `NUMBERS.md`, full architecture write-up

> Architecture details, bottleneck analysis and measured numbers are added in
> Phase 5 alongside `NUMBERS.md`.
