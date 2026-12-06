import { WORLD, CAPACITY } from '../config.js';

/**
 * SpatialGrid — flat typed-array spatial hash.
 *
 * Cells store entity slots as an intrusive linked list:
 *   head[cell] → slot → next[slot] → …
 *
 * • clear()    : head.fill(-1) — O(cells), next[] untouched
 * • insert()   : O(1) push-front
 * • query()    : walks the cells overlapping a circle, writing candidate
 *                slots into a caller-owned Int32Array (zero allocation)
 *
 * Only enemies are inserted (towers query, projectiles are steered by
 * homing), so `next` is sized to the enemy pool.
 */
export class SpatialGrid {
  constructor() {
    this.cellSize = WORLD.CELL_SIZE;
    this.cols = 0;
    this.rows = 0;
    this.heads = new Int32Array(0);
    this.next = new Int32Array(CAPACITY.enemy).fill(-1);
    this.worldW = 0;
    this.worldH = 0;
  }

  resize(worldW, worldH) {
    this.worldW = worldW;
    this.worldH = worldH;
    this.cols = Math.max(1, Math.ceil(worldW / this.cellSize));
    this.rows = Math.max(1, Math.ceil(worldH / this.cellSize));
    const cells = this.cols * this.rows;
    if (this.heads.length !== cells) {
      this.heads = new Int32Array(cells);
    }
    this.heads.fill(-1);
  }

  clear() {
    this.heads.fill(-1);
  }

  _cellX(x) {
    let c = (x / this.cellSize) | 0;
    if (c < 0) c = 0;
    else if (c >= this.cols) c = this.cols - 1;
    return c;
  }

  _cellY(y) {
    let r = (y / this.cellSize) | 0;
    if (r < 0) r = 0;
    else if (r >= this.rows) r = this.rows - 1;
    return r;
  }

  /** O(1) push-front insert. */
  insert(slot, x, y) {
    const cell = this._cellY(y) * this.cols + this._cellX(x);
    this.next[slot] = this.heads[cell];
    this.heads[cell] = slot;
  }

  /**
   * Collect slots whose cell overlaps the query circle.
   * @param {number} x @param {number} y @param {number} radius
   * @param {Int32Array} out caller-owned buffer (≥ enemy capacity)
   * @returns {number} candidate count (distance filtering is the caller's job)
   */
  query(x, y, radius, out) {
    const c0 = this._cellX(x - radius);
    const c1 = this._cellX(x + radius);
    const r0 = this._cellY(y - radius);
    const r1 = this._cellY(y + radius);
    const cols = this.cols;
    const heads = this.heads;
    const next = this.next;
    let n = 0;
    const max = out.length;
    for (let r = r0; r <= r1; r++) {
      const rowBase = r * cols;
      for (let c = c0; c <= c1; c++) {
        let slot = heads[rowBase + c];
        while (slot !== -1) {
          if (n < max) out[n++] = slot;
          slot = next[slot];
        }
      }
    }
    return n;
  }
}
