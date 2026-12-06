/**
 * BenchmarkDrawer — Performance & Benchmark panel.
 *
 * Flushes telemetry to the DOM at the GameLoop's stats cadence (8 Hz),
 * draws a frame-time sparkline from the loop's ring buffer, and hosts
 * the Optimization Mode Selector + 5K Stress Test controls.
 */
export class BenchmarkDrawer {
  /** @param {{game:object, loop:object, handlers:Record<string,Function>}} deps */
  constructor({ game, loop, handlers = {} }) {
    this.game = game;
    this.loop = loop;
    this.h = handlers;

    const $ = (id) => document.getElementById(id);
    this.root = $('bench-drawer');
    this.toggleBtn = $('bench-toggle');
    this.modeLabel = $('drawer-mode');

    this.tele = {
      fps: $('tele-fps'),
      frame: $('tele-frame'),
      p95: $('tele-p95'),
      slow: $('tele-slow'),
      heap: $('tele-heap'),
      draws: $('tele-draws'),
      entities: $('tele-entities'),
      culled: $('tele-culled'),
    };
    this.cnt = {
      enemies: $('cnt-enemies'),
      towers: $('cnt-towers'),
      projectiles: $('cnt-projectiles'),
      particles: $('cnt-particles'),
    };

    this.spark = $('spark-canvas');
    this.sparkCtx = this.spark ? this.spark.getContext('2d') : null;
    this.sparkW = this.spark ? this.spark.width : 0;
    this.sparkH = this.spark ? this.spark.height : 0;

    this.modeBtns = Array.from(document.querySelectorAll('.mode-btn'));
    this.modeDesc = $('mode-desc');
    this.btnStress = $('btn-stress');
    this.btnClear = $('btn-clear');

    this.isOpen = false;
    this._lastVersion = -1;

    this._bind();
    this.setMode(game.modeId);
  }

  _bind() {
    const h = this.h;
    this.toggleBtn?.addEventListener('click', () => h.onToggleDrawer?.());
    this.btnStress?.addEventListener('click', () => h.onStress?.());
    this.btnClear?.addEventListener('click', () => h.onClear?.());
    this.modeBtns.forEach((btn) => {
      btn.addEventListener('click', () => h.onMode?.(Number(btn.dataset.mode)));
    });
  }

  setOpen(open) {
    this.isOpen = open;
    if (this.root) this.root.dataset.open = String(open);
    this.toggleBtn?.setAttribute('aria-expanded', String(open));
  }

  toggle() {
    this.setOpen(!this.isOpen);
    return this.isOpen;
  }

  setMode(id) {
    const cfg = this.game.modeCfg;
    this.modeBtns.forEach((btn) => {
      const active = Number(btn.dataset.mode) === id;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    if (this.modeDesc) this.modeDesc.textContent = cfg.desc;
    if (this.modeLabel) this.modeLabel.textContent = cfg.short;
  }

  /**
   * Called every frame; early-outs until the loop's stats cadence
   * produces a new version (so DOM writes stay at 8 Hz).
   */
  update(now) {
    const stats = this.loop.getStats();
    const due = stats.version !== this._lastVersion || now - (this._lastSpark || 0) >= 100;
    if (!due) return;
    this._lastVersion = stats.version;
    this._lastSpark = now;

    this._flushStats(stats);
    this._drawSpark();
  }

  _flushStats(stats) {
    const t = this.tele;

    // Writes value into the existing text node, preserving the <i>unit</i>.
    const setVal = (el, value, unit, cls) => {
      if (!el) return;
      const first = el.firstChild;
      if (first && first.nodeType === 3) {
        if (first.nodeValue !== value) first.nodeValue = value;
      } else {
        el.textContent = value;
      }
      if (unit) {
        let i = el.querySelector('i');
        if (!i) {
          i = document.createElement('i');
          el.appendChild(i);
        }
        if (i.textContent !== unit) i.textContent = unit;
      }
      if (cls !== undefined) {
        el.classList.toggle('is-warn', cls === 'warn');
        el.classList.toggle('is-bad', cls === 'bad');
      }
    };

    const fpsCls = stats.fps < 30 ? 'bad' : stats.fps < 45 ? 'warn' : '';
    setVal(t.fps, stats.paused ? '—' : String(Math.round(stats.fps)), null, stats.paused ? '' : fpsCls);
    setVal(t.frame, stats.avgMs.toFixed(1), 'ms', stats.avgMs > 33 ? 'bad' : stats.avgMs > 22 ? 'warn' : '');
    setVal(t.p95, stats.p95Ms.toFixed(1), 'ms', stats.p95Ms > 33 ? 'bad' : stats.p95Ms > 22 ? 'warn' : '');
    setVal(t.slow, stats.slowPct.toFixed(1), '%', stats.slowPct > 5 ? 'bad' : stats.slowPct > 2 ? 'warn' : '');

    // JS heap (Chromium only) — silently shows — elsewhere.
    const mem = typeof performance !== 'undefined' && performance.memory;
    if (mem && mem.usedJSHeapSize) {
      setVal(t.heap, (mem.usedJSHeapSize / 1048576).toFixed(1), 'MB');
    } else {
      setVal(t.heap, '—', null);
    }

    const rs = this.game.renderer.stats;
    setVal(t.draws, `${rs.draws}/${rs.batches}`, null);

    const counts = this.game.counts();
    setVal(t.entities, String(counts.enemies + counts.towers + counts.projectiles + counts.particles), null);
    setVal(t.culled, String(rs.culled), null);

    setVal(this.cnt.enemies, String(counts.enemies), null);
    setVal(this.cnt.towers, String(counts.towers), null);
    setVal(this.cnt.projectiles, String(counts.projectiles), null);
    setVal(this.cnt.particles, String(counts.particles), null);
  }

  /** Frame-time history bars: green <16.7, amber <33, red ≥33 ms. */
  _drawSpark() {
    const ctx = this.sparkCtx;
    if (!ctx) return;
    const w = this.sparkW;
    const h = this.sparkH;
    ctx.clearRect(0, 0, w, h);

    // 16.7 ms reference line
    const refY = h - (16.7 / 50) * h;
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, refY);
    ctx.lineTo(w, refY);
    ctx.stroke();

    const ring = this.loop.ring;
    const n = this.loop.ringCount;
    if (n === 0) return;
    const size = ring.length;
    const barW = w / size;
    for (let i = 0; i < n; i++) {
      const idx = (this.loop.ringHead + size - n + i) % size;
      const ms = ring[idx];
      const bh = Math.min(h, (ms / 50) * h);
      const x = i * barW;
      ctx.fillStyle =
        ms >= 33 ? 'rgba(255, 59, 92, 0.9)' : ms > 16.7 ? 'rgba(255, 179, 71, 0.75)' : 'rgba(0, 240, 255, 0.55)';
      ctx.fillRect(x, h - bh, Math.max(1, barW - 0.5), bh);
    }
  }
}
