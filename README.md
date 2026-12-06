# Vector Vanguard

A polished cyberpunk/synthwave browser tower defense game engineered with
**Data-Oriented Design**. Runs 100% offline — zero dependencies, zero external
APIs, one `<canvas>`.

```
npm run smoke      # headless assertion suite + static hot-path scans
npm run smoke -- --bench   # + per-mode Node JS-level frame-time table
```

Open `index.html` via any static server (or the module script directly in a
modern browser) to play.

---

## Architecture — SoA DOD & Fixed Timestep

### Fixed timestep
`GameLoop` runs a **1/60 s accumulator** with a max of 8 substeps (spiral-of-
death guard) and a 0.25 s clamp on long rAF gaps (tab switches). Simulation
logic is therefore refresh-rate independent: a 144 Hz display and a 60 Hz
display run identical physics. Speed controls (`1×/2×/3×`) add substeps, never
stretch `dt`. A 240-slot `Float32Array` frame-time ring feeds live Avg FPS,
% frames > 33 ms and p95 frame time (partial selection — no sorting).

### Structure of Arrays
Hot entity data lives in pre-allocated typed-array columns, not JS objects:

| Pool | Columns (examples) | Backing |
|---|---|---|
| enemy (7,000) | `x, y, dist, speed, hp, maxHp, slowTimer, slowMul, radius, heading` | `Float32Array` |
| | `type, flags` / `reward, score` | `Uint8/16Array` |
| tower (256) | `x, y, angle, range, damage, fireRate, cooldown, splash, level, invested` | `Float32/8/16Array` |
| projectile (2,500) | `x, y, vx, vy, damage, life, targetSlot` | `Float32/Int32Array` |
| particle (8,000) | `x, y, vx, vy, life, size, kind, color` | `Float32/Uint8Array` |

`EntityStore` shares one integer slot space across two interchangeable
backings (`'soa'` vs `'object'`) so the Optimization Mode Selector can A/B the
layouts live, migrating every entity one-time on switch. A dense active list +
`slotToActive` swap-remove gives O(1) iteration and O(1) removal; a free-list
recycles slots so the steady-state game loop performs **zero allocations**.
Kills are deferred through a `requestKill → flushKills()` queue once per step,
so mid-frame spawns/kills can never corrupt iteration.

### Simulation order (per fixed step)
`Movement → SpatialGrid rebuild → Combat → Particles → flushKills`

---

## Rendering Approach — batched Canvas 2D + culling + offscreen grid cache

1. **Offscreen background cache.** The void, two-scale tactical grid,
   3-stroke neon lane and waypoint nodes are prerendered to an offscreen
   canvas and re-rasterized **only on resize** — the grid costs 0 draw calls
   per frame. Animated directional flow pulses are a single dashed stroke with
   an animated `lineDashOffset`.
2. **One collection pass per pool.** Viewport culling (±60 world-unit margin)
   rejects off-screen entities immediately and counts them for telemetry;
   survivors are bucketed by archetype into pre-allocated `Int32Array`
   buckets (particles use a 24-bucket counting sort: kind × color).
3. **Single-path batched geometry.** Per archetype the renderer calls
   `beginPath()` once, accumulates every entity's silhouette, then issues one
   glow-stroke + one fill + one outline on the *same path*. Geometry is built
   once per batch; tower glow sprites come from a cached radial-gradient
   `ImageBitmap`-style canvas map.
4. **HP bars** batch into 3 band fills (green/amber/red) plus one background
   pass; above 600 live enemies they render for elites only.
5. Modes 0–2 intentionally take an **unbatched** per-entity branch
   (save/restore, individual calls) so the A/B ladder is honest.

Culling, bucketing and batch building are all allocation-free: buffers are
allocated once at construction.

---

## Major Bottlenecks (identified, then fixed)

1. **O(N²) targeting** — every tower scanning every enemy per frame
   (100 towers × 5,000 enemies = 500,000 distance tests/frame).
2. **GC churn from per-spawn object allocation** — naive mode allocates a
   fresh object per entity; under 5k enemies that's thousands of allocs/sec
   → major-GC pauses and a sawtooth frame-time curve.
3. **Cache-miss scatter** — object-graph entities stride heap memory; random
   access during movement/combat misses L1/L2 constantly.
4. **Canvas call overhead** — one `fill()/stroke()` per entity (5,000+
   draw calls/frame) dwarfs geometry cost; the browser's per-call overhead
   dominates long before the GPU does.
5. **Unbounded render work** — drawing entities outside the viewport.

---

## Optimizations Used

| Optimization | What it kills |
|---|---|
| **SpatialGrid** — flat `Int32Array` head-per-cell + intrusive `next[]` linked list; `clear()` is a `fill(-1)`; `query()` writes into a caller-owned buffer | targeting → O(1) cell query instead of O(N²) |
| **Pooling** — free-list pools for enemies/towers/projectiles/particles + deferred kill queue | all steady-state allocation; GC spikes |
| **SoA typed arrays** — hot columns in `Float32/Uint8/Uint16/Int32Array` | cache-miss scatter; object header overhead |
| **Squared distance** — `dx*dx + dy*dy <= rangeSq` everywhere in targeting/impact/placement | `Math.sqrt` in hot loops (kept only in spawn/aim/homing) |
| **Batched rendering** — one path per archetype, cull-first collection, offscreen background cache, glow-sprite cache, particle counting sort | per-entity canvas call overhead (5,000+ → dozens of draw calls) |
| **Zero per-entity timers** — all timed effects (banner, HUD flashes, cooldowns, debuffs) are timestamp/`dt`-driven and polled from the loop | `setTimeout`/`setInterval` per unit (banned & linted by the smoke suite) |

The Optimization Mode Selector (`0→3`) applies these cumulatively so each
delta is measurable live in the Performance drawer (`B`).

---

## How Performance Was Measured

- **`tools/smoke.mjs` (npm run smoke):** headless run of the *real* game
  modules under a strict DOM/Canvas shim. It statically scans `src/` for
  per-entity timers and for typed-array/object allocations inside
  `update()/render()`, then drives synthetic rAF frames through boot, combat,
  defeat/restart, all 4 optimization modes, the 5k/100/1k stress scenario
  (with NaN sweeps) and the victory path. The shim's ctx proxy **throws on
  unknown Canvas2D APIs**, so render-path typos cannot hide.
- **Node JS-level bench (`npm run smoke -- --bench`):** measures pure logic
  cost (targeting, movement, batching geometry — no rasterization) at
  5,000 enemies / 100 towers / 1,000 projectiles per mode.
- **In-browser telemetry (Performance drawer, hotkey `B`):** live FPS, avg
  frame time, **p95 frame time**, % frames > 33 ms, JS heap (when
  `performance.memory` is exposed), draw/batch counts, live entity counts and
  viewport-culled counts — captured per mode for [`NUMBERS.md`](./NUMBERS.md).
- **Method:** each mode is warmed up (pools filled, caches settled), then
  sampled over ≥90 frames under the identical stress population; browser
  numbers additionally include real GPU rasterization, where modes 0–2 diverge
  much harder than the JS-only figures.

### Target telemetry (stress scenario: 5,000 enemies · 100 towers · 1,000 projectiles)
- ≥ 45 FPS for 95% of frames (60 FPS target)
- < 5% of frames exceeding 33 ms
- Zero GC spikes / flat memory over a full 50-wave run
- Viewport culling active, fixed 1/60 s timestep, zero per-entity timers

---

## Gameplay (Phases 3–5)

- **3 towers:** Pulse Turret (rapid), Nova Mortar (AoE artillery), Cryo
  Prism (slow debuff) — click a placed tower to inspect, **Upgrade** to tier
  3 (damage ×1.6, range ×1.14, fire rate ×0.86 per tier) or **Sell** for a
  70% refund. `Esc` / empty click deselects.
- **4 enemies:** Swarm Drone, Volt Striker, Aegis Bastion, Apex Dreadnought
  (boss on waves 10/20/30/40 and a 3-boss Wave 50 climax).
- **50-wave director** with progressive count/HP scaling, early-call bonus
  credits, Victory at Wave 50 clear, Game Over at 0 hull.
- Pause, `1×/2×/3×` speed, stress-test spawner and the 4-mode benchmark
  ladder are all live from the Performance drawer.
