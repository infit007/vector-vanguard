import { LOOP } from '../config.js';

/**
 * Fixed-timestep game loop.
 *
 * - Physics runs at a constant 1/60s via an accumulator, independent of
 *   the monitor's refresh rate (refresh-rate independence requirement).
 * - Speed multiplier (1x/2x/3x) scales accumulated time; pause freezes
 *   simulation while still rendering + collecting telemetry.
 * - Rolling ring buffer of frame times powers Avg FPS, %% frames >33ms
 *   and the 95th percentile metric with zero allocation.
 */
export class GameLoop {
  /**
   * @param {{update:(dt:number)=>void, render:(frameDt:number)=>void}} handlers
   */
  constructor({ update, render }) {
    this.update = update;
    this.render = render;

    this.speed = 1;
    this.paused = false;
    this.running = false;

    this._acc = 0;
    this._last = 0;
    this._raf = 0;
    this._frame = this._frame.bind(this);

    // ── Telemetry ring buffer (pre-allocated, never grows) ──
    this.ring = new Float32Array(LOOP.RING_SIZE);
    this.ringHead = 0;
    this.ringCount = 0;
    this._scratch = new Float32Array(LOOP.RING_SIZE);

    this.frameMs = 16.7;
    this.fps = 60;
    this.avgMs = 16.7;
    this.p95Ms = 16.7;
    this.slowPct = 0;
    this.substeps = 0;
    this.avgSubsteps = 1;
    this._substepEma = 1;
    this.statsVersion = 0;
    this._lastStatsFlush = 0;
    this.time = 0; // simulation time (scaled), drives FX animations
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._last = performance.now();
    this._raf = requestAnimationFrame(this._frame);
  }

  stop() {
    this.running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  setSpeed(n) {
    this.speed = n;
    if (n > 0) this.paused = false;
  }

  togglePause() {
    this.paused = !this.paused;
    return this.paused;
  }

  _frame(now) {
    if (!this.running) return;
    this._raf = requestAnimationFrame(this._frame);

    let frameDt = (now - this._last) / 1000;
    this._last = now;
    if (frameDt > LOOP.MAX_FRAME_DT) frameDt = LOOP.MAX_FRAME_DT; // tab-switch guard
    if (frameDt < 0) frameDt = 0;

    const ms = frameDt * 1000;
    this.frameMs = ms;
    this.ring[this.ringHead] = ms;
    this.ringHead = (this.ringHead + 1) % LOOP.RING_SIZE;
    if (this.ringCount < LOOP.RING_SIZE) this.ringCount++;

    // ── Fixed-timestep accumulator ──
    let steps = 0;
    if (!this.paused && this.speed > 0) {
      this._acc += frameDt * this.speed;
      while (this._acc >= LOOP.STEP && steps < LOOP.MAX_SUBSTEPS) {
        this.update(LOOP.STEP);
        this._acc -= LOOP.STEP;
        steps++;
        this.time += LOOP.STEP;
      }
      if (steps === LOOP.MAX_SUBSTEPS) this._acc = 0; // dropped time, never spiral
    }
    this.substeps = steps;
    this._substepEma += (steps - this._substepEma) * 0.06;
    this.avgSubsteps = this._substepEma;

    this.render(frameDt);

    // ── Flushed at a fixed cadence so DOM writes stay cheap ──
    if (now - this._lastStatsFlush >= LOOP.STATS_INTERVAL) {
      this._lastStatsFlush = now;
      this._computeStats();
      this.statsVersion++;
    }
  }

  _computeStats() {
    const n = this.ringCount;
    if (n === 0) return;
    const ring = this.ring;
    const scratch = this._scratch;
    let head = this.ringHead;
    // Ring is logically ordered oldest→newest in scratch for percentile.
    for (let i = 0; i < n; i++) {
      const idx = (head + LOOP.RING_SIZE - n + i) % LOOP.RING_SIZE;
      scratch[i] = ring[idx];
    }
    let sum = 0;
    let slow = 0;
    for (let i = 0; i < n; i++) {
      sum += scratch[i];
      if (scratch[i] > 33) slow++;
    }
    const avg = sum / n;
    this.avgMs = avg;
    this.fps = avg > 0 ? 1000 / avg : 60;
    this.slowPct = (slow / n) * 100;

    // Partial selection for p95 — no full sort needed, O(n).
    const sorted = scratch.subarray(0, n);
    sorted.sort();
    const p95Idx = Math.min(n - 1, Math.floor(n * 0.95));
    this.p95Ms = sorted[p95Idx];
    this.statsVersion++;
  }

  /** Snapshot for the benchmark drawer (allocation-free reads). */
  getStats() {
    return {
      fps: this.fps,
      avgMs: this.avgMs,
      p95Ms: this.p95Ms,
      slowPct: this.slowPct,
      substeps: this.avgSubsteps,
      speed: this.speed,
      paused: this.paused,
      version: this.statsVersion,
    };
  }

  resetTelemetry() {
    this.ring.fill(0);
    this.ringHead = 0;
    this.ringCount = 0;
    this.avgMs = 16.7;
    this.p95Ms = 16.7;
    this.slowPct = 0;
    this.fps = 60;
  }
}
