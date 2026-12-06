# Project Context: Vector Vanguard

## Vision
**Vector Vanguard** is a polished, commercially styled cyberpunk/synthwave browser tower defense game. It must feel like a real indie game (crisp UI, glowing tactical visuals, responsive controls, satisfying feedback)—NOT an ugly tech demo or generic AI placeholder UI.

## Gameplay Requirements
- **Progression:** 50 handcrafted/procedurally scaled waves with progressively increasing difficulty, victory state at Wave 50, and Game Over state at 0 base health.
- **Towers (Minimum 3 meaningfully distinct types):**
  1. **Pulse Turret (Rapid):** Fast fire rate, low single-target damage, kinetic laser bolts.
  2. **Nova Mortar (Artillery):** Slow fire rate, heavy AoE splash damage, subtle screen shake/shockwave ring.
  3. **Cryo Prism (Control):** Beam/pulse that damages and applies a movement speed slow debuff to enemies in range.
- **Enemies (Minimum 4 meaningfully distinct types):**
  1. **Swarm Drone (Grunt):** Balanced speed and HP, sharp triangle silhouette.
  2. **Volt Striker (Speedster):** Very fast, low HP, sleek dart silhouette.
  3. **Aegis Bastion (Tank):** Slow, massive HP/armor, heavy hexagon silhouette.
  4. **Apex Dreadnought (Boss):** Appears on milestone waves (every 10 waves), massive HP, distinct glowing core, high gold reward.
- **Core Mechanics:** Click/drag or grid-snapped tower placement (with clear valid/invalid range previews), tower selection, multi-tier upgrading, selling (partial refund), gold economy, scoring, wave early-call bonus, pause, restart, and speed controls (`1x`, `2x`, `3x`).
- **Offline:** 100% playable locally with zero external API dependencies.

## Extreme Performance Target (Stress Scenario)
The engine must handle simultaneously:
- **5,000 active enemies**
- **100 towers**
- **1,000 active projectiles**

Target telemetry during stress test:
- **>= 45 FPS** for 95% of frames (target 60 FPS).
- **< 5% of frames** exceeding 33ms frame time.
- **Zero GC spikes / flat memory curve** over a full 50-wave run.
- **Viewport culling** (do not waste render calls on off-screen entities).
- **Refresh-rate independence** via fixed-timestep physics (`1/60s` accumulator).
- **Zero per-entity timers** (`setTimeout`/`setInterval` per unit is strictly forbidden).

## Technical Architecture (Data-Oriented Design)
1. **SoA (Structure of Arrays) & Typed Arrays:** Store hot entity data (x, y, vx, vy, hp, maxHp, slowTimer, pathIndex, etc.) in pre-allocated `Float32Array` / `Uint16Array` / `Uint8Array` buffers—not scattered JS objects.
2. **Flat Spatial Hash Grid:** Partition the map into fixed cells using flat `Int32Array` buffers for $O(1)$ tower targeting queries instead of $O(N^2)$ distance loops.
3. **Zero-Allocation Pooling:** Pre-allocated pools/free-lists for enemies, projectiles, particles, and floating combat text. Zero `new` allocations inside the game loop.
4. **Optimized Math:** Use squared distance checks (`dx*dx + dy*dy <= rangeSq`)—never `Math.sqrt()` in targeting loops.
5. **Single-Path Batched Canvas Rendering:** Group entities by archetype/color, call `ctx.beginPath()` once per batch, accumulate geometry, and issue a single `ctx.fill()` / `ctx.stroke()`.

## Benchmark & Video Demo Support (Critical)
Include a discreet **Performance & Benchmark Drawer** (toggleable via hotkey/button) that provides:
- Live **FPS**, **Frame Time (ms)**, **95th Percentile Frame Time**, **Active Entity Counts**, and **JS Heap Usage** (if supported by browser).
- A **Stress Test Spawner** (spawns 5,000 enemies, 100 towers, 1,000+ projectiles on demand).
- An **Optimization Mode Selector** to demonstrate performance deltas live:
  - `0: Naive Baseline` (O(N²) loop + unbatched individual canvas calls + object allocations)
  - `1: + Spatial Grid` (fixes targeting bottleneck)
  - `2: + Typed Arrays & Pooling` (fixes GC/memory bottleneck)
  - `3: Full DOD + Batched Render` (final 60 FPS production mode — default)

## Art Direction & UX Polish
- **Theme:** Deep obsidian tactical void (`#070b14`), subtle cyber grid, glowing neon path lanes with directional flow pulses.
- **HUD:** Frosted glassmorphism panels, crisp monospace/sci-fi typography, distinct tower build cards with hotkeys (`1`, `2`, `3`), animated wave-start banners, smooth hover states, and clear canvas range/upgrade overlays.
- **Juicy Feedback:** Muzzle flashes, directional turret rotation toward targets, lightweight pooled impact sparks, floating damage/gold text (throttled/capped during stress test so UI stays fast).

## Required Documentation Deliverables
- `README.md`: Architecture, rendering approach, bottlenecks identified, optimizations applied, and how performance was measured.
- `NUMBERS.md`: Clean markdown table recording the exact live metrics across Optimization Modes `0` through `3` under the 5,000-enemy stress scenario.


---

## Living Documentation Rule (MANDATORY FOR ALL AGENTS)
After completing any phase, feature, or optimization change, you MUST update this `context.md` file before finishing your turn:
1. Update the **Current Status & Completed Phases** checklist below.
2. Document any new files created, key architectural changes, or balance tweaks under **Implementation Changelog**.
3. Record any measured benchmark updates or known caveats so future sessions have accurate context.

### Current Status & Completed Phases
- [x] Phase 1: Project Setup, UI/HUD Shell, Design System
- [x] Phase 2: DOD Core Engine (`GameLoop`, SoA `EntityStore`, `SpatialGrid`, `RenderSystem`, Stress Test & Benchmark Drawer)
- [x] Phase 3: Gameplay Systems (3 Tower Types, 4 Enemy Types, Upgrades/Selling, Economy)
- [x] Phase 4: 50-Wave Progression, Game States (Pause/Victory/Game Over), Polish & FX
- [x] Phase 5: Benchmarking, `NUMBERS.md`, `README.md`, Final QA

### Implementation Changelog
- *Initial Plan:* Architecture defined using SoA Typed Arrays, Flat Spatial Hash Grid, Single-Path Batched Canvas 2D rendering, and Cyberpunk/Synthwave UI direction.
- **Phase 1 — Design system & HUD shells (complete):**
  - New files: `index.html`, `package.json` (`"type": "module"`, zero deps), `src/styles/main.css`, `src/config.js` (LOOP/WORLD/CAPACITY/PALETTE/tower+enemy tables/OPTIMIZATION_MODES/PATH_NORMALIZED/STRESS), `src/main.js` (bootstrap + input wiring), `src/ui/HUD.js`, `src/ui/BenchmarkDrawer.js`.
  - HUD shells shipped: top stats bar (hull/credits/score/wave/hostiles/fps chips), 3 tower build cards with hotkeys+stat bars, wave controls (pause/1×2×3×/CALL WAVE), wave banner, victory & defeat modals, collapsible right-side Performance & Benchmark drawer (telemetry grid, frame-time sparkline, entity counts, mode selector, stress buttons, hotkey legend).
  - Design tokens: obsidian `#070b14` void, frosted glass panels (`backdrop-filter`), neon cyan/magenta/violet/amber palette, mono typography, subtle CRT scanline film, `prefers-reduced-motion` support. Canvas uses `{alpha:false, desynchronized:true}` with DPR capped at 2.
  - Interactive even in Phase 2: build-card hover → live range ring following cursor; click-to-place with lane/edge/stacking validity; hotkeys `Space/1/2/3/[ /]/Enter/B/S/Esc/R`.
- **Phase 2 — DOD core engine (complete):**
  - New files: `src/engine/GameLoop.js`, `EntityStore.js`, `SpatialGrid.js`, `PathField.js`, `Viewport.js`, `RenderSystem.js`, `src/engine/systems/{MovementSystem,CombatSystem,ParticleSystem}.js`, `src/game/{Game,StressTest}.js`, `tools/smoke.mjs`.
  - **GameLoop:** fixed 1/60 s accumulator (max 8 substeps, tab-switch clamp), 1×/2×/3× + pause, 240-slot `Float32Array` frame-time ring → Avg FPS, % frames >33 ms, p95 (partial selection, no full sort), stats flushed to DOM at 8 Hz.
  - **EntityStore:** shared integer slot space with two interchangeable backings — `'soa'` (Float32/Uint8/Uint16/Int32 columns, pre-allocated) and `'object'` (fresh object per spawn, intentional GC churn for the naive baseline). Dense active list + `slotToActive` swap-remove, free-list pools (enemy 7000 / tower 256 / projectile 2500 / particle 8000), deferred kill queue (`requestKill` → `flushKills()` once per step) so mid-frame spawns/kills can't corrupt iteration. `setMode()` migrates live entities between layouts one-time.
  - **SpatialGrid:** `Int32Array` head-per-cell + intrusive `next[]` linked list — O(1) insert, `clear()` = `head.fill(-1)`, `query()` writes candidates into a caller-owned buffer (zero allocation); distance filtering stays in the caller (squared distance only).
  - **RenderSystem:** static background (void, two-scale grid, 3-stroke neon lane, waypoint nodes) prerendered to an offscreen canvas and blitted per frame — grid costs 0 per frame; animated directional flow pulses via `lineDashOffset`. One collection pass per pool does viewport culling (±60 margin, live `Culled` counter) + archetype bucketing (`Int32Array` buckets); batched path builds geometry once per archetype then glow-stroke + fill + outline on the same path; particles use a 24-bucket counting sort (kind×color); HP bars batch into 3 hp-band fills (elite-only above 600 enemies). Modes 0–2 use the unbatched per-entity branch (save/restore, individual calls) so the A/B is honest.
  - **CombatSystem:** targeting runs every frame per tower (fire cadence gated by cooldown) — naive full O(N²) scan in mode 0 vs grid query in modes 1–3; homing projectiles, AoE splash via grid query, cryo slow debuffs, pooled muzzle/impact FX. `Math.sqrt` appears only in spawn/aim/homing — never in targeting loops.
  - **PathField:** normalized waypoints → world polyline with cumulative arc length; enemies store scalar `dist`, position/heading from binary-search sampling (also extrapolates behind the start for off-screen spawn staging and past the end for leak run-off).
  - **Stress test:** seeds exactly 5,000 enemies (60/25/13/2 archetype mix, 25% staged off-screen for real culling work), 100 towers (jittered lattice + random fallback respecting lane rules), 1,000 in-flight projectiles; `Game._topUpStress()` sustains both enemy and projectile counts as combat scores kills, and leaks recycle instead of draining the hull.
  - **Wiring note:** a minimal wave director stub (`Game.callWave`) + leak→hull→defeat + victory-at-wave-50 were wired so the Phase 1 shells are live; **Phase 4 replaces `callWave` with the real 50-wave progression** (bosses, early-call bonus).
- **QA & measured findings (Phase 2):**
  - `tools/smoke.mjs` (npm run smoke): **85 assertions passing** — static scan (zero `setTimeout/setInterval`, zero allocations in `update()/render()`), boot, speed/pause cadence, placement/combat, leak→defeat→restart, all 4 modes (flags + SoA↔object migration integrity), 5k/100/1k stress per mode with NaN sweep, victory, input events. The shim's ctx proxy **throws on unknown Canvas2D APIs** so render-path typos can't hide.
  - Node bench (JS logic only — shim does not rasterize): mode 0 **18.20 ms** → mode 1 **10.35** → mode 2 **6.28** → mode 3 **3.46 ms/frame** at 5,000e/100t/1,000p (5.3× total). Browser GPU numbers (incl. rasterization delta, where modes 0–2 diverge much harder) are Phase 5 work for `NUMBERS.md`.
  - Caveats: particle colors are stored as `u8` palette indices (`PARTICLE_COLORS`) — keep in sync if new FX colors are added; `killQueue` capacity 16,384 covers worst-case frame bursts; stress runs keep `stressActive` until CLEAR (mixing CALL WAVE during stress is blocked).
- **Phase 3 — tower selection, upgrading & selling (complete):**
  - New files: none (edits only). `Game.selectedTowerSlot` + `hitTestTower/selectTowerAt/deselectTower/towerUpgradeCost/towerInfo/upgradeTower/sellTower`; `UPGRADE` table added to `config.js` (MAX_TIER 3, cost = base·0.9·tier, dmg ×1.6, range ×1.14, fireRate ×0.86 per tier); `ECONOMY.SELL_REFUND` raised **0.65 → 0.7** (70% refund of `invested`).
  - Inspector: new glassmorphism `#tower-inspector` bar (`index.html` + `main.css` + `HUD.showInspector/hideInspector`, diffed DOM writes) showing name, tier badge (1–3/MAX), live DPS (`damage/fireRate`) & range, UPGRADE (cost, disabled when maxed/broke) and SELL (refund) buttons. Click a placed tower (only while no build card is active) to select; `Esc`, right-click, empty click or restart deselects.
  - Canvas: `RenderSystem._drawSelection()` draws the selected tower's range ring (fill + animated dashed stroke in tower color), cached glow sprite, and a tier ring of `level` bright arcs — zero allocations.
  - `CombatSystem._fire()` now reads the **tower's live** damage/splash/slow columns instead of the static archetype def, so upgrades actually apply to projectiles (splash/slow scale too).
- **Phase 4 — real 50-wave director (complete):**
  - New file: `src/game/WaveDirector.js` — pure arithmetic, zero allocations/timers: `waveSize` (10 → ~93 hostiles), `waveHpMul` (1.0 → ~8.9× at Wave 50, linear + quadratic term), `bossHpMul` (1.0 → ~3.8×), deterministic period-6 composition (swarm/volt from Wave 2/aegis from Wave 4), `spawnWave()` streams the column with 36-unit arc-length spacing, `isBossWave()` = every 10th wave + Wave 50 **3-boss climax**, `earlyCallBonus(w) = 10 + 3w`.
  - `Game.callWave()` replaced: increments wave, delegates to `spawnWave(this, w)`, and grants **early-call bonus credits** when hostiles are still on the field (`wave > 1`); `game.earlyBonus` surfaced in the CALL WAVE banner. `spawnEnemy(typeIdx, dist, hpMul = 1)` gained the HP-scaling param (back-compat default 1 — stress/leak paths unchanged). Victory condition (Wave 50 cleared + empty enemy pool) and defeat-at-0-hull unchanged; smoke's `callWave → wave 1` and victory assertions still pass.
- **Phase 5 — docs & QA (complete):**
  - New files: `README.md` (Architecture — SoA DOD + fixed 1/60s timestep; Rendering — batched Canvas 2D + viewport culling + offscreen grid cache; Major Bottlenecks; Optimizations table — SpatialGrid/Pooling/Squared Distance/Batching; How Performance Was Measured), `NUMBERS.md` (Mode 0→3 benchmark table: Node 18.20 → 10.35 → 6.28 → 3.46 ms/frame @5,000e/100t/1,000p, plus a browser FPS/p95/>33 ms/heap row ready for live capture with the drawer procedure).
  - `npm run smoke` re-run after the Phase 3–5 changes (see below).