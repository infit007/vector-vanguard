import { PALETTE, ENEMY_TYPES, TOWER_TYPES, CAPACITY, PARTICLE_COLORS, WORLD } from '../config.js';
import { P_KIND } from './systems/ParticleSystem.js';

const CULL_MARGIN = 60;
const CULMINATE_ENEMY_COUNT = 600; // HP bars for everyone below this…

/**
 * RenderSystem — single-path batched Canvas 2D renderer.
 *
 * Every frame:
 *   1. Blit the pre-rendered tactical background (grid + lane glow),
 *      which is only re-rasterized on resize — zero per-frame grid cost.
 *   2. Draw the animated directional flow pulses along the lane.
 *   3. One collection pass over each entity pool: viewport culling +
 *      bucketing by archetype (pre-allocated Int32Array buckets).
 *   4. Emit one path per archetype → glow-stroke + fill + outline.
 *
 * Modes 0–2 use the "unbatched" branch (per-entity save/restore and
 * individual canvas calls) so the Optimization Mode Selector shows the
 * real cost ladder; mode 3 uses the batched branch.
 */
export class RenderSystem {
  constructor(ctx, path, store) {
    this.ctx = ctx;
    this.path = path;
    this.store = store;

    this.bg = null;
    this.bgW = 0;
    this.bgH = 0;
    this.bgVersion = -1;

    this.fxTime = 0;

    // Zero-alloc archetype buckets (enemy/tower/projectile).
    this.eBuckets = ENEMY_TYPES.map(() => new Int32Array(CAPACITY.enemy));
    this.eCounts = new Int32Array(ENEMY_TYPES.length);
    this.tBuckets = TOWER_TYPES.map(() => new Int32Array(CAPACITY.tower));
    this.tCounts = new Int32Array(TOWER_TYPES.length);
    this.pBuckets = TOWER_TYPES.map(() => new Int32Array(CAPACITY.projectile));
    this.pCounts = new Int32Array(TOWER_TYPES.length);

    // Particle counting-sort workspace: kind(3) × color(8) = 24 buckets.
    this.partOrder = new Int32Array(CAPACITY.particle);
    this.partCounts = new Int32Array(24);
    this.partOffsets = new Int32Array(24);

    // Pre-rendered radial glow sprites (towers, boss cores).
    this.glowCache = new Map();

    this.stats = { draws: 0, batches: 0, culled: 0, visible: 0 };
  }

  // ─────────────────────── background prerender ───────────────────────

  _ensureBackground(view) {
    const doc = typeof document !== 'undefined' ? document : null;
    if (!doc) return;
    const w = Math.max(1, view.canvas ? view.canvas.width : 1);
    const h = Math.max(1, view.canvas ? view.canvas.height : 1);
    if (this.bgVersion === view.version && this.bgW === w && this.bgH === h) return;

    if (!this.bg) this.bg = doc.createElement('canvas');
    this.bg.width = w;
    this.bg.height = h;
    this.bgW = w;
    this.bgH = h;
    this.bgVersion = view.version;

    const g = this.bg.getContext('2d');
    if (!g) return;
    const s = view.scale * view.dpr;
    g.setTransform(s, 0, 0, s, 0, 0);
    const W = view.worldW;
    const H = view.worldH;

    // Void base + vignette
    g.fillStyle = PALETTE.bg;
    g.fillRect(0, 0, W, H);
    const vg = g.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.35, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(2,4,9,0.55)');
    g.fillStyle = vg;
    g.fillRect(0, 0, W, H);

    // Tactical grid — two scales, one path each (2 stroke calls total).
    const minor = 48;
    const major = minor * 4;
    g.lineWidth = 1;
    g.strokeStyle = PALETTE.gridMinor;
    g.beginPath();
    for (let x = 0; x <= W; x += minor) {
      if (x % major === 0) continue;
      g.moveTo(x, 0);
      g.lineTo(x, H);
    }
    for (let y = 0; y <= H; y += minor) {
      if (y % major === 0) continue;
      g.moveTo(0, y);
      g.lineTo(W, y);
    }
    g.stroke();

    g.strokeStyle = PALETTE.gridMajor;
    g.beginPath();
    for (let x = 0; x <= W; x += major) {
      g.moveTo(x, 0);
      g.lineTo(x, H);
    }
    for (let y = 0; y <= H; y += major) {
      g.moveTo(0, y);
      g.lineTo(W, y);
    }
    g.stroke();

    // Lane: glow halo → neon edge → dark fill (3 strokes).
    const p = this.path;
    const trace = (ctx2) => {
      ctx2.beginPath();
      ctx2.moveTo(p.px[0], p.py[0]);
      for (let i = 1; i < p.count; i++) ctx2.lineTo(p.px[i], p.py[i]);
    };
    g.lineJoin = 'round';
    g.lineCap = 'round';

    trace(g);
    g.lineWidth = WORLD.LANE_HALF * 2 + 26;
    g.strokeStyle = PALETTE.laneGlow;
    g.stroke();

    trace(g);
    g.lineWidth = WORLD.LANE_HALF * 2 + 8;
    g.strokeStyle = PALETTE.laneEdge;
    g.stroke();

    trace(g);
    g.lineWidth = WORLD.LANE_HALF * 2;
    g.strokeStyle = PALETTE.laneFill;
    g.stroke();

    // Waypoint nodes
    g.fillStyle = PALETTE.bg;
    g.strokeStyle = PALETTE.waypoint;
    g.lineWidth = 2;
    for (let i = 1; i < p.count - 1; i++) {
      const x = p.px[i];
      const y = p.py[i];
      g.beginPath();
      g.rect(x - 6, y - 6, 12, 12);
      g.fill();
      g.stroke();
    }
  }

  // ─────────────────────────── glow sprites ───────────────────────────

  _glow(color) {
    let c = this.glowCache.get(color);
    if (c) return c;
    const doc = typeof document !== 'undefined' ? document : null;
    if (!doc) return null;
    c = doc.createElement('canvas');
    c.width = 96;
    c.height = 96;
    const g = c.getContext('2d');
    if (g) {
      const rg = g.createRadialGradient(48, 48, 2, 48, 48, 48);
      rg.addColorStop(0, color);
      rg.addColorStop(0.35, color + '66');
      rg.addColorStop(1, color + '00');
      g.fillStyle = rg;
      g.fillRect(0, 0, 96, 96);
    }
    this.glowCache.set(color, c);
    return c;
  }

  // ───────────────────────────── render ─────────────────────────────

  /**
   * @param {object} game Game state (store, mode config, preview…)
   * @param {object} view Viewport
   * @param {number} frameDt real frame seconds (drives paused FX too)
   */
  render(game, view, frameDt) {
    const ctx = this.ctx;
    const st = this.stats;
    st.draws = 0;
    st.batches = 0;
    st.culled = 0;
    st.visible = 0;
    this.fxTime += frameDt;

    // Reset to device pixels for the background blit.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = PALETTE.bg;
    ctx.fillRect(0, 0, view.canvas.width, view.canvas.height);

    this._ensureBackground(view);
    if (this.bg) {
      ctx.drawImage(this.bg, 0, 0);
      st.draws++;
    }

    // World-space from here on.
    view.applyWorldTransform(ctx);

    this._drawFlow();

    const batched = game.batched;
    this._collect(view);
    if (batched) this._drawBatched();
    else this._drawUnbatched();
    this._drawHpBars();

    if (game.rangePreview && game.rangePreview.active) {
      this._drawRangePreview(game);
    }
    if (game.selectedTowerSlot >= 0) this._drawSelection(game);
  }

  _drawFlow() {
    const ctx = this.ctx;
    const p = this.path;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p.px[0], p.py[0]);
    for (let i = 1; i < p.count; i++) ctx.lineTo(p.px[i], p.py[i]);
    ctx.setLineDash([14, 34]);
    ctx.lineDashOffset = -this.fxTime * 70;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.strokeStyle = PALETTE.flowPulse;
    ctx.globalAlpha = 0.8;
    ctx.stroke();
    ctx.restore();
    this.stats.draws++;
    this.stats.batches++;
  }

  // ─────────────────────── collection: cull + bucket ───────────────────────

  _collect(view) {
    const { store } = this;
    const W = view.worldW;
    const H = view.worldH;
    const x0 = -CULL_MARGIN;
    const y0 = -CULL_MARGIN;
    const x1 = W + CULL_MARGIN;
    const y1 = H + CULL_MARGIN;

    // ── enemies ──
    const eCounts = this.eCounts;
    eCounts.fill(0);
    const eKind = store.kinds.enemy;
    const eActive = eKind.active;
    const eAlive = eKind.alive;
    const eCols = store.cols('enemy');
    const eObjs = store.objs('enemy');
    const eBuckets = this.eBuckets;
    for (let i = 0; i < eKind.size; i++) {
      const s = eActive[i];
      if (!eAlive[s]) continue;
      const x = eCols ? eCols.x[s] : eObjs[s].x;
      if (x < x0 || x > x1) { this.stats.culled++; continue; }
      const y = eCols ? eCols.y[s] : eObjs[s].y;
      if (y < y0 || y > y1) { this.stats.culled++; continue; }
      const t = eCols ? eCols.type[s] : eObjs[s].type;
      eBuckets[t][eCounts[t]++] = s;
      this.stats.visible++;
    }

    // ── towers ──
    const tCounts = this.tCounts;
    tCounts.fill(0);
    const tKind = store.kinds.tower;
    const tActive = tKind.active;
    const tAlive = tKind.alive;
    const tCols = store.cols('tower');
    const tObjs = store.objs('tower');
    const tBuckets = this.tBuckets;
    for (let i = 0; i < tKind.size; i++) {
      const s = tActive[i];
      if (!tAlive[s]) continue;
      const x = tCols ? tCols.x[s] : tObjs[s].x;
      if (x < x0 || x > x1) { this.stats.culled++; continue; }
      const y = tCols ? tCols.y[s] : tObjs[s].y;
      if (y < y0 || y > y1) { this.stats.culled++; continue; }
      const t = tCols ? tCols.type[s] : tObjs[s].type;
      tBuckets[t][tCounts[t]++] = s;
      this.stats.visible++;
    }

    // ── projectiles ──
    const pCounts = this.pCounts;
    pCounts.fill(0);
    const pKind = store.kinds.projectile;
    const pActive = pKind.active;
    const pAlive = pKind.alive;
    const pCols = store.cols('projectile');
    const pObjs = store.objs('projectile');
    const pBuckets = this.pBuckets;
    for (let i = 0; i < pKind.size; i++) {
      const s = pActive[i];
      if (!pAlive[s]) continue;
      const x = pCols ? pCols.x[s] : pObjs[s].x;
      if (x < x0 || x > x1) { this.stats.culled++; continue; }
      const y = pCols ? pCols.y[s] : pObjs[s].y;
      if (y < y0 || y > y1) { this.stats.culled++; continue; }
      const t = pCols ? pCols.type[s] : pObjs[s].type;
      pBuckets[t][pCounts[t]++] = s;
      this.stats.visible++;
    }

    // ── particles: counting sort into kind×color buckets ──
    const counts = this.partCounts;
    counts.fill(0);
    const aKind = store.kinds.particle;
    const aActive = aKind.active;
    const aAlive = aKind.alive;
    const aCols = store.cols('particle');
    const aObjs = store.objs('particle');
    const order = this.partOrder;
    for (let i = 0; i < aKind.size; i++) {
      const s = aActive[i];
      if (!aAlive[s]) continue;
      const x = aCols ? aCols.x[s] : aObjs[s].x;
      if (x < x0 || x > x1) { this.stats.culled++; continue; }
      const y = aCols ? aCols.y[s] : aObjs[s].y;
      if (y < y0 || y > y1) { this.stats.culled++; continue; }
      const k = aCols ? aCols.kind[s] : aObjs[s].kind;
      const c = aCols ? aCols.color[s] : aObjs[s].color;
      const b = k * 8 + (c & 7);
      counts[b]++;
      this.stats.visible++;
    }
    // Scatter into contiguous bucket runs (counting sort, zero alloc).
    const offsets = this.partOffsets;
    let acc = 0;
    for (let b = 0; b < 24; b++) {
      offsets[b] = acc;
      acc += counts[b];
    }
    for (let i = 0; i < aKind.size; i++) {
      const s = aActive[i];
      if (!aAlive[s]) continue;
      const x = aCols ? aCols.x[s] : aObjs[s].x;
      if (x < x0 || x > x1) continue;
      const y = aCols ? aCols.y[s] : aObjs[s].y;
      if (y < y0 || y > y1) continue;
      const k = aCols ? aCols.kind[s] : aObjs[s].kind;
      const c = aCols ? aCols.color[s] : aObjs[s].color;
      const b = k * 8 + (c & 7);
      order[offsets[b]++] = s;
    }
    this.partTotal = acc;
  }

  // ───────────────────────── batched drawing ─────────────────────────

  _drawBatched() {
    this._drawEnemiesBatched();
    this._drawTowersBatched();
    this._drawProjectilesBatched();
    this._drawParticlesBatched();
  }

  _drawEnemiesBatched() {
    const ctx = this.ctx;
    const { store } = this;
    const eCols = store.cols('enemy');
    const eObjs = store.objs('enemy');
    const nTypes = ENEMY_TYPES.length;

    for (let t = 0; t < nTypes; t++) {
      const n = this.eCounts[t];
      if (n === 0) continue;
      const bucket = this.eBuckets[t];
      const def = ENEMY_TYPES[t];
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const s = bucket[i];
        const x = eCols ? eCols.x[s] : eObjs[s].x;
        const y = eCols ? eCols.y[s] : eObjs[s].y;
        const h = eCols ? eCols.heading[s] : eObjs[s].heading;
        const r = eCols ? eCols.radius[s] : eObjs[s].radius;
        this._enemyPath(ctx, t, x, y, h, r);
      }
      // Glow halo → fill → outline on the SAME path (geometry built once).
      ctx.globalAlpha = 0.16;
      ctx.lineWidth = 6;
      ctx.strokeStyle = def.stroke;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = def.fill;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.stroke();
      this.stats.draws += 3;
      this.stats.batches++;

      if (t === 3) this._drawApexCores(eCols, eObjs, bucket, n);
    }
  }

  _enemyPath(ctx, t, x, y, heading, r) {
    const cos = Math.cos(heading);
    const sin = Math.sin(heading);
    const put = (ux, uy) => {
      ctx.lineTo(x + ux * cos - uy * sin, y + ux * sin + uy * cos);
    };
    if (t === 0) {
      // Swarm — sharp triangle
      ctx.moveTo(x + r * cos, y + r * sin);
      put(-r * 0.75, r * 0.72);
      put(-r * 0.75, -r * 0.72);
      ctx.closePath();
    } else if (t === 1) {
      // Volt — sleek dart
      ctx.moveTo(x + r * 1.45 * cos, y + r * 1.45 * sin);
      put(-r * 0.9, r * 0.55);
      put(-r * 0.35, 0);
      put(-r * 0.9, -r * 0.55);
      ctx.closePath();
    } else if (t === 2) {
      // Aegis — heavy hexagon (axis-aligned, no rotation)
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3;
        const px = x + Math.cos(a) * r;
        const py = y + Math.sin(a) * r;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else {
      // Apex — octagon
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4 + Math.PI / 8;
        const px = x + Math.cos(a) * r;
        const py = y + Math.sin(a) * r;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    }
  }

  _drawApexCores(eCols, eObjs, bucket, n) {
    const ctx = this.ctx;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const s = bucket[i];
      const type = eCols ? eCols.type[s] : eObjs[s].type;
      if (type !== 3) continue;
      const x = eCols ? eCols.x[s] : eObjs[s].x;
      const y = eCols ? eCols.y[s] : eObjs[s].y;
      const r = eCols ? eCols.radius[s] : eObjs[s].radius;
      ctx.moveTo(x + r * 0.42, y);
      ctx.arc(x, y, r * 0.42, 0, Math.PI * 2);
    }
    ctx.fillStyle = ENEMY_TYPES[3].core;
    ctx.fill();
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.globalAlpha = 1;
    this.stats.draws += 2;
    this.stats.batches++;
  }

  _drawTowersBatched() {
    const ctx = this.ctx;
    const { store } = this;
    const tCols = store.cols('tower');
    const tObjs = store.objs('tower');

    for (let t = 0; t < TOWER_TYPES.length; t++) {
      const n = this.tCounts[t];
      if (n === 0) continue;
      const bucket = this.tBuckets[t];
      const def = TOWER_TYPES[t];

      // Soft ground glow (drawImage sprite, one per tower — cheap at ≤256).
      const glow = this._glow(def.color);
      if (glow) {
        for (let i = 0; i < n; i++) {
          const s = bucket[i];
          const x = tCols ? tCols.x[s] : tObjs[s].x;
          const y = tCols ? tCols.y[s] : tObjs[s].y;
          const g = 34;
          ctx.drawImage(glow, x - g, y - g, g * 2, g * 2);
          this.stats.draws++;
        }
      }

      // Bases — one compound path.
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const s = bucket[i];
        const x = tCols ? tCols.x[s] : tObjs[s].x;
        const y = tCols ? tCols.y[s] : tObjs[s].y;
        const r = t === 1 ? 15 : 13;
        for (let k = 0; k < 6; k++) {
          const a = (k * Math.PI) / 3 + Math.PI / 6;
          const px = x + Math.cos(a) * r;
          const py = y + Math.sin(a) * r;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      }
      ctx.globalAlpha = 0.2;
      ctx.lineWidth = 5;
      ctx.strokeStyle = def.color;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#0c1526';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.stroke();
      this.stats.draws += 3;
      this.stats.batches++;

      // Barrels — rotated rects accumulated manually (no ctx.rotate).
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const s = bucket[i];
        const x = tCols ? tCols.x[s] : tObjs[s].x;
        const y = tCols ? tCols.y[s] : tObjs[s].y;
        const a = tCols ? tCols.angle[s] : tObjs[s].angle;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        const len = t === 1 ? 22 : 19;
        const w = t === 1 ? 6.5 : 4.5;
        const bx = x + cos * 6;
        const by = y + sin * 6;
        const ex = x + cos * (6 + len);
        const ey = y + sin * (6 + len);
        const nx = -sin * w;
        const ny = cos * w;
        ctx.moveTo(bx + nx, by + ny);
        ctx.lineTo(ex + nx, ey + ny);
        ctx.lineTo(ex - nx, ey - ny);
        ctx.lineTo(bx - nx, by - ny);
        ctx.closePath();
      }
      ctx.fillStyle = def.color;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.stroke();
      this.stats.draws += 2;
      this.stats.batches++;
    }
  }

  _drawProjectilesBatched() {
    const ctx = this.ctx;
    const { store } = this;
    const pCols = store.cols('projectile');
    const pObjs = store.objs('projectile');

    for (let t = 0; t < TOWER_TYPES.length; t++) {
      const n = this.pCounts[t];
      if (n === 0) continue;
      const bucket = this.pBuckets[t];
      const def = TOWER_TYPES[t];

      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const s = bucket[i];
        const x = pCols ? pCols.x[s] : pObjs[s].x;
        const y = pCols ? pCols.y[s] : pObjs[s].y;
        const vx = pCols ? pCols.vx[s] : pObjs[s].vx;
        const vy = pCols ? pCols.vy[s] : pObjs[s].vy;
        const tl = t === 1 ? 0.05 : 0.032;
        ctx.moveTo(x, y);
        ctx.lineTo(x - vx * tl, y - vy * tl);
      }
      ctx.lineCap = 'round';
      ctx.globalAlpha = 0.22;
      ctx.lineWidth = 7;
      ctx.strokeStyle = def.color;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 2.6;
      ctx.stroke();
      this.stats.draws += 2;
      this.stats.batches++;
    }
  }

  _drawParticlesBatched() {
    const ctx = this.ctx;
    const { store } = this;
    const aCols = store.cols('particle');
    const aObjs = store.objs('particle');
    const order = this.partOrder;
    const counts = this.partCounts;
    const offsets = this.partOffsets;
    // Recompute run starts (offsets were consumed during scatter).
    let start = 0;
    const starts = this.partOffsets; // reuse: rebuild in place
    for (let b = 0; b < 24; b++) {
      starts[b] = start;
      start += counts[b];
    }

    for (let b = 0; b < 24; b++) {
      const n = counts[b];
      if (n === 0) continue;
      const kind = b >> 3;
      const color = PARTICLE_COLORS[(b & 7) % PARTICLE_COLORS.length];
      const base = starts[b];

      if (kind === P_KIND.RING) {
        // Rings fade via alpha — drawn individually (rare, mortar-only).
        for (let i = 0; i < n; i++) {
          const s = order[base + i];
          const x = aCols ? aCols.x[s] : aObjs[s].x;
          const y = aCols ? aCols.y[s] : aObjs[s].y;
          const life = aCols ? aCols.life[s] : aObjs[s].life;
          const maxLife = aCols ? aCols.maxLife[s] : aObjs[s].maxLife;
          const size = aCols ? aCols.size[s] : aObjs[s].size;
          const p = 1 - life / (maxLife || 1);
          ctx.globalAlpha = Math.max(0, 1 - p);
          ctx.beginPath();
          ctx.arc(x, y, size * (1 + p * 1.8), 0, Math.PI * 2);
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = color;
          ctx.stroke();
          this.stats.draws++;
        }
        ctx.globalAlpha = 1;
        continue;
      }

      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const s = order[base + i];
        const x = aCols ? aCols.x[s] : aObjs[s].x;
        const y = aCols ? aCols.y[s] : aObjs[s].y;
        const life = aCols ? aCols.life[s] : aObjs[s].life;
        const maxLife = aCols ? aCols.maxLife[s] : aObjs[s].maxLife;
        const size = aCols ? aCols.size[s] : aObjs[s].size;
        const r = Math.max(0.4, size * (life / (maxLife || 1)));
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.globalAlpha = kind === P_KIND.FLASH ? 0.85 : 0.9;
      ctx.fillStyle = color;
      ctx.fill();
      ctx.globalAlpha = 1;
      this.stats.draws++;
      this.stats.batches++;
    }
  }

  // ──────────────────────── unbatched drawing ────────────────────────

  _drawUnbatched() {
    this._drawEnemiesUnbatched();
    this._drawTowersUnbatched();
    this._drawProjectilesUnbatched();
    this._drawParticlesUnbatched();
  }

  _drawEnemiesUnbatched() {
    const ctx = this.ctx;
    const { store } = this;
    const eCols = store.cols('enemy');
    const eObjs = store.objs('enemy');
    const nTypes = ENEMY_TYPES.length;

    for (let t = 0; t < nTypes; t++) {
      const n = this.eCounts[t];
      if (n === 0) continue;
      const bucket = this.eBuckets[t];
      const def = ENEMY_TYPES[t];
      for (let i = 0; i < n; i++) {
        const s = bucket[i];
        const x = eCols ? eCols.x[s] : eObjs[s].x;
        const y = eCols ? eCols.y[s] : eObjs[s].y;
        const h = eCols ? eCols.heading[s] : eObjs[s].heading;
        const r = eCols ? eCols.radius[s] : eObjs[s].radius;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(h);
        ctx.beginPath();
        this._enemyPath(ctx, t, 0, 0, 0, r); // drawn at origin under transform
        ctx.fillStyle = def.fill;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = def.stroke;
        ctx.stroke();
        ctx.restore();
        this.stats.draws += 2;
      }
      this.stats.batches += n;
      if (t === 3) this._drawApexCores(eCols, eObjs, bucket, n);
    }
  }

  _drawTowersUnbatched() {
    const ctx = this.ctx;
    const { store } = this;
    const tCols = store.cols('tower');
    const tObjs = store.objs('tower');

    for (let t = 0; t < TOWER_TYPES.length; t++) {
      const n = this.tCounts[t];
      if (n === 0) continue;
      const bucket = this.tBuckets[t];
      const def = TOWER_TYPES[t];
      const glow = this._glow(def.color);
      const r = t === 1 ? 15 : 13;
      const len = t === 1 ? 22 : 19;
      const w = t === 1 ? 6.5 : 4.5;

      for (let i = 0; i < n; i++) {
        const s = bucket[i];
        const x = tCols ? tCols.x[s] : tObjs[s].x;
        const y = tCols ? tCols.y[s] : tObjs[s].y;
        const a = tCols ? tCols.angle[s] : tObjs[s].angle;

        if (glow) {
          const g = 34;
          ctx.drawImage(glow, x - g, y - g, g * 2, g * 2);
          this.stats.draws++;
        }

        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          const ang = (k * Math.PI) / 3 + Math.PI / 6;
          const px = x + Math.cos(ang) * r;
          const py = y + Math.sin(ang) * r;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = '#0c1526';
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = def.color;
        ctx.stroke();

        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(a);
        ctx.beginPath();
        ctx.rect(6, -w, len, w * 2);
        ctx.fillStyle = def.color;
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.stroke();
        ctx.restore();
        this.stats.draws += 4;
      }
      this.stats.batches += n;
    }
  }

  _drawProjectilesUnbatched() {
    const ctx = this.ctx;
    const { store } = this;
    const pCols = store.cols('projectile');
    const pObjs = store.objs('projectile');

    for (let t = 0; t < TOWER_TYPES.length; t++) {
      const n = this.pCounts[t];
      if (n === 0) continue;
      const bucket = this.pBuckets[t];
      const def = TOWER_TYPES[t];
      const tl = t === 1 ? 0.05 : 0.032;
      for (let i = 0; i < n; i++) {
        const s = bucket[i];
        const x = pCols ? pCols.x[s] : pObjs[s].x;
        const y = pCols ? pCols.y[s] : pObjs[s].y;
        const vx = pCols ? pCols.vx[s] : pObjs[s].vx;
        const vy = pCols ? pCols.vy[s] : pObjs[s].vy;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - vx * tl, y - vy * tl);
        ctx.lineCap = 'round';
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = def.color;
        ctx.stroke();
        this.stats.draws++;
      }
      this.stats.batches += n;
    }
  }

  _drawParticlesUnbatched() {
    const ctx = this.ctx;
    const { store } = this;
    const kind = store.kinds.particle;
    const active = kind.active;
    const alive = kind.alive;
    const aCols = store.cols('particle');
    const aObjs = store.objs('particle');

    for (let i = 0; i < kind.size; i++) {
      const s = active[i];
      if (!alive[s]) continue;
      const x = aCols ? aCols.x[s] : aObjs[s].x;
      const y = aCols ? aCols.y[s] : aObjs[s].y;
      const life = aCols ? aCols.life[s] : aObjs[s].life;
      const maxLife = aCols ? aCols.maxLife[s] : aObjs[s].maxLife;
      const size = aCols ? aCols.size[s] : aObjs[s].size;
      const pk = aCols ? aCols.kind[s] : aObjs[s].kind;
      const ci = aCols ? aCols.color[s] : aObjs[s].color;
      const color = PARTICLE_COLORS[(ci & 7) % PARTICLE_COLORS.length];
      const p = 1 - life / (maxLife || 1);

      if (pk === P_KIND.RING) {
        ctx.globalAlpha = Math.max(0, 1 - p);
        ctx.beginPath();
        ctx.arc(x, y, size * (1 + p * 1.8), 0, Math.PI * 2);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = color;
        ctx.stroke();
      } else {
        const r = Math.max(0.4, size * (life / (maxLife || 1)));
        ctx.globalAlpha = pk === P_KIND.FLASH ? 0.85 : 0.9;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      }
      this.stats.draws++;
    }
    ctx.globalAlpha = 1;
    this.stats.batches += kind.count;
  }

  // ─────────────────────────── HP bars ───────────────────────────

  _drawHpBars() {
    const { store } = this;
    const eKind = store.kinds.enemy;
    if (eKind.count === 0) return;
    const ctx = this.ctx;
    const eCols = store.cols('enemy');
    const eObjs = store.objs('enemy');
    const eliteOnly = eKind.count > CULMINATE_ENEMY_COUNT;

    // Pass 0: bar backgrounds (single batch).
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.beginPath();
    this._hpBarRects(ctx, eCols, eObjs, eliteOnly, -1);
    ctx.fill();
    ctx.globalAlpha = 1;
    this.stats.draws++;

    // Passes 1–3: hp bands (green / amber / red), one fill each.
    const bands = [PALETTE.hpHigh, PALETTE.hpMid, PALETTE.hpLow];
    for (let band = 0; band < 3; band++) {
      ctx.fillStyle = bands[band];
      ctx.beginPath();
      const any = this._hpBarRects(ctx, eCols, eObjs, eliteOnly, band);
      if (!any) continue;
      ctx.fill();
      this.stats.draws++;
      this.stats.batches++;
    }
  }

  /** Adds rect()s for the given hp band (−1 = all, for backgrounds). */
  _hpBarRects(ctx, eCols, eObjs, eliteOnly, band) {
    const { store } = this;
    const kind = store.kinds.enemy;
    const active = kind.active;
    const alive = kind.alive;
    let any = false;
    for (let i = 0; i < kind.size; i++) {
      const s = active[i];
      if (!alive[s]) continue;
      const type = eCols ? eCols.type[s] : eObjs[s].type;
      if (eliteOnly && type < 2) continue;
      const hp = eCols ? eCols.hp[s] : eObjs[s].hp;
      const maxHp = eCols ? eCols.maxHp[s] : eObjs[s].maxHp;
      if (hp >= maxHp && band !== -1) continue;
      if (band !== -1) {
        const ratio = hp / maxHp;
        const b = ratio > 0.6 ? 0 : ratio > 0.3 ? 1 : 2;
        if (b !== band) continue;
      }
      const x = eCols ? eCols.x[s] : eObjs[s].x;
      const y = eCols ? eCols.y[s] : eObjs[s].y;
      const r = eCols ? eCols.radius[s] : eObjs[s].radius;
      if (band === -1) {
        ctx.rect(x - 11, y - r - 10, 22, 3.2);
      } else {
        const ratio = Math.max(0, hp / maxHp);
        ctx.rect(x - 11, y - r - 10, 22 * ratio, 3.2);
      }
      any = true;
    }
    return any;
  }

  // ───────────────────────── range preview ─────────────────────────

  _drawRangePreview(game) {
    const ctx = this.ctx;
    const pv = game.rangePreview;
    const valid = pv.valid;
    ctx.save();
    // Snap cell highlight
    if (pv.snap) {
      ctx.fillStyle = PALETTE.snapCell;
      ctx.strokeStyle = PALETTE.laneEdge;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.rect(pv.snap.x - 24, pv.snap.y - 24, 48, 48);
      ctx.fill();
      ctx.stroke();
      this.stats.draws += 2;
    }
    ctx.beginPath();
    ctx.arc(pv.x, pv.y, pv.r, 0, Math.PI * 2);
    ctx.fillStyle = valid ? PALETTE.rangeFillValid : PALETTE.rangeFillInvalid;
    ctx.fill();
    ctx.setLineDash([9, 9]);
    ctx.lineDashOffset = -this.fxTime * 26;
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = valid ? PALETTE.rangeValid : PALETTE.rangeInvalid;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(pv.x, pv.y, pv.r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.restore();
    this.stats.draws += 4;
  }

  // ───────────────────── selected tower (Phase 3) ─────────────────────

  /** Range ring + glow + tier ring for the inspected tower. */
  _drawSelection(game) {
    const slot = game.selectedTowerSlot;
    const store = this.store;
    if (slot < 0 || !store.kinds.tower.alive[slot]) return;
    const ctx = this.ctx;
    const cols = store.cols('tower');
    const objs = store.objs('tower');
    const t = cols ? null : objs[slot];
    const x = cols ? cols.x[slot] : t.x;
    const y = cols ? cols.y[slot] : t.y;
    const range = cols ? cols.range[slot] : t.range;
    const level = cols ? cols.level[slot] : t.level;
    const type = cols ? cols.type[slot] : t.type;
    const color = TOWER_TYPES[type].color;
    const TAU = Math.PI * 2;

    ctx.save();

    // Glow sprite behind the selected base.
    const glow = this._glow(color);
    if (glow) {
      ctx.globalAlpha = 0.75;
      const g = 44;
      ctx.drawImage(glow, x - g, y - g, g * 2, g * 2);
      ctx.globalAlpha = 1;
      this.stats.draws++;
    }

    // Range ring — filled + dashed animated stroke.
    ctx.beginPath();
    ctx.arc(x, y, range, 0, TAU);
    ctx.fillStyle = 'rgba(0, 240, 255, 0.05)';
    ctx.fill();
    ctx.setLineDash([10, 10]);
    ctx.lineDashOffset = -this.fxTime * 30;
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.setLineDash([]);
    this.stats.draws += 2;

    // Tier ring — `level` bright arc segments around the base.
    const tierR = 22;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    for (let i = 0; i < level; i++) {
      const a0 = -Math.PI / 2 + (i * TAU) / 3 - 0.6;
      ctx.beginPath();
      ctx.arc(x, y, tierR, a0, a0 + 1.2);
      ctx.strokeStyle = i === level - 1 ? color : '#ffffff';
      ctx.globalAlpha = i === level - 1 ? 1 : 0.55;
      ctx.stroke();
      this.stats.draws++;
    }
    ctx.globalAlpha = 1;
    ctx.restore();
    this.stats.batches++;
  }
}
