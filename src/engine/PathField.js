/**
 * PathField — precomputed waypoint polyline with cumulative arc-length
 * sampling. Enemies store a scalar `dist` along the path; position and
 * heading are derived in O(log segments) via binary search (no sqrt in
 * the movement loop beyond the one-time segment projection).
 *
 * The same data drives the glowing lane renderer in RenderSystem.
 */
export class PathField {
  constructor(normalizedPoints) {
    this.norm = normalizedPoints;
    const n = normalizedPoints.length;
    this.px = new Float32Array(n);
    this.py = new Float32Array(n);
    this.cum = new Float32Array(n);
    this.tx = new Float32Array(n - 1); // segment tangents (unit)
    this.ty = new Float32Array(n - 1);
    this.segLen = new Float32Array(n - 1);
    this.count = n;
    this.length = 0;
    this.worldW = 0;
    this.worldH = 0;
    this._out = { x: 0, y: 0, tx: 1, ty: 0 };
  }

  /** Recompute world-space points after a viewport resize. */
  resize(worldW, worldH) {
    this.worldW = worldW;
    this.worldH = worldH;
    const n = this.count;
    for (let i = 0; i < n; i++) {
      this.px[i] = this.norm[i][0] * worldW;
      this.py[i] = this.norm[i][1] * worldH;
    }
    let acc = 0;
    this.cum[0] = 0;
    for (let i = 0; i < n - 1; i++) {
      const dx = this.px[i + 1] - this.px[i];
      const dy = this.py[i + 1] - this.py[i];
      const len = Math.sqrt(dx * dx + dy * dy);
      this.segLen[i] = len;
      this.tx[i] = dx / len;
      this.ty[i] = dy / len;
      acc += len;
      this.cum[i + 1] = acc;
    }
    this.length = acc;
  }

  /**
   * Sample position + unit tangent at arc-length `dist`.
   * Negative dist extrapolates backwards off-screen (spawn staging);
   * dist past the end overshoots along the final tangent (leak run-off).
   * Writes into `out` ({x,y,tx,ty}) — caller owns the object.
   */
  sample(dist, out) {
    const n = this.count;
    if (dist <= 0) {
      out.x = this.px[0] + this.tx[0] * dist;
      out.y = this.py[0] + this.ty[0] * dist;
      out.tx = this.tx[0];
      out.ty = this.ty[0];
      return out;
    }
    const total = this.length;
    if (dist >= total) {
      const over = dist - total;
      out.x = this.px[n - 1] + this.tx[n - 2] * over;
      out.y = this.py[n - 1] + this.ty[n - 2] * over;
      out.tx = this.tx[n - 2];
      out.ty = this.ty[n - 2];
      return out;
    }
    // Binary search: largest i with cum[i] <= dist.
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.cum[mid] <= dist) lo = mid;
      else hi = mid - 1;
    }
    const seg = Math.min(lo, n - 2);
    const local = dist - this.cum[seg];
    out.x = this.px[seg] + this.tx[seg] * local;
    out.y = this.py[seg] + this.ty[seg] * local;
    out.tx = this.tx[seg];
    out.ty = this.ty[seg];
    return out;
  }

  /**
   * Squared distance from point (px,py) to the closest path segment.
   * Used for tower placement validity — no Math.sqrt.
   */
  distanceSqToPath(px, py) {
    let best = Infinity;
    const n = this.count;
    for (let i = 0; i < n - 1; i++) {
      const ax = this.px[i];
      const ay = this.py[i];
      const bx = this.px[i + 1];
      const by = this.py[i + 1];
      const abx = bx - ax;
      const aby = by - ay;
      const apx = px - ax;
      const apy = py - ay;
      const abLenSq = abx * abx + aby * aby;
      let t = abLenSq > 0 ? (apx * abx + apy * aby) / abLenSq : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const cx = apx - abx * t;
      const cy = apy - aby * t;
      const d = cx * cx + cy * cy;
      if (d < best) best = d;
    }
    return best;
  }
}
