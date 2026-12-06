import { WORLD } from '../config.js';

/**
 * Viewport — owns canvas sizing, devicePixelRatio scaling and the
 * world↔screen transform.
 *
 * Scale is chosen so the logical world always covers the viewport:
 *   scale = min(cssW / MIN_WIDTH, cssH / HEIGHT)
 * guaranteeing worldW ≥ 1100 and worldH ≥ 900 while keeping units
 * uniform (circles stay circles, ranges stay accurate).
 */
export class Viewport {
  constructor(canvas) {
    this.canvas = canvas;
    this.cssW = 1;
    this.cssH = 1;
    this.dpr = 1;
    this.scale = 1;
    this.worldW = WORLD.MIN_WIDTH;
    this.worldH = WORLD.HEIGHT;
    this.version = 0;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(1, rect.width || window.innerWidth || 1);
    const cssH = Math.max(1, rect.height || window.innerHeight || 1);
    const dpr = Math.min(window.devicePixelRatio || 1, 2); // cap at 2 for perf

    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;

    const bw = Math.round(cssW * dpr);
    const bh = Math.round(cssH * dpr);
    if (this.canvas.width !== bw) this.canvas.width = bw;
    if (this.canvas.height !== bh) this.canvas.height = bh;

    this.scale = Math.min(cssW / WORLD.MIN_WIDTH, cssH / WORLD.HEIGHT);
    this.worldW = cssW / this.scale;
    this.worldH = cssH / this.scale;
    this.version++;
    return this;
  }

  /** CSS pixels → world units. */
  clientToWorld(clientX, clientY, out) {
    const rect = this.canvas.getBoundingClientRect();
    out.x = (clientX - rect.left) / this.scale;
    out.y = (clientY - rect.top) / this.scale;
    return out;
  }

  /** Apply world-space transform to the 2D context (call after ctx.setTransform reset). */
  applyWorldTransform(ctx) {
    const s = this.scale * this.dpr;
    ctx.setTransform(s, 0, 0, s, 0, 0);
  }
}
