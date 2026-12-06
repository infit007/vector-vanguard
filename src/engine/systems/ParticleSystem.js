import { CAPACITY } from '../../config.js';

/**
 * ParticleSystem — pooled impact sparks, muzzle flashes and rings.
 * Pre-allocated SoA pool; spawn helpers silently drop when full so the
 * hot loop never allocates and stress tests can't grow memory.
 *
 * Particle kinds: 0 = spark, 1 = flash, 2 = ring (expanding shockwave)
 * `color` is a u8 index into PALETTE PARTICLE_COLORS (SoA-safe).
 */
export const P_KIND = { SPARK: 0, FLASH: 1, RING: 2 };

export class ParticleSystem {
  /** @param {import('../EntityStore.js').EntityStore} store */
  constructor(store) {
    this.store = store;
    this.enabled = true;
    this.burstCap = 24; // max particles per single event (stress throttle)
  }

  _spawn() {
    if (!this.enabled) return -1;
    return this.store.spawn('particle');
  }

  spawnMuzzle(x, y, colorIdx) {
    const s = this._spawn();
    if (s === -1) return;
    this._write(s, x, y, 0, 0, 0.07, 6, P_KIND.FLASH, colorIdx);
  }

  /** Directional-ish spark burst. */
  spawnBurst(x, y, colorIdx, count, speed) {
    if (!this.enabled) return;
    const n = Math.min(count, this.burstCap);
    for (let i = 0; i < n; i++) {
      const s = this._spawn();
      if (s === -1) return;
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.45 + Math.random() * 0.75);
      this._write(s, x, y, Math.cos(a) * v, Math.sin(a) * v, 0.28 + Math.random() * 0.25, 2.6, P_KIND.SPARK, colorIdx);
    }
  }

  spawnRing(x, y, colorIdx, size, life) {
    const s = this._spawn();
    if (s === -1) return;
    this._write(s, x, y, 0, 0, life, size, P_KIND.RING, colorIdx);
  }

  _write(slot, x, y, vx, vy, life, size, kind, color) {
    const cols = this.store.cols('particle');
    if (cols) {
      cols.x[slot] = x;
      cols.y[slot] = y;
      cols.vx[slot] = vx;
      cols.vy[slot] = vy;
      cols.life[slot] = life;
      cols.maxLife[slot] = life;
      cols.size[slot] = size;
      cols.kind[slot] = kind;
      cols.color[slot] = color;
    } else {
      const p = this.store.objs('particle')[slot];
      p.x = x;
      p.y = y;
      p.vx = vx;
      p.vy = vy;
      p.life = life;
      p.maxLife = life;
      p.size = size;
      p.kind = kind;
      p.color = color;
    }
  }

  update(dt) {
    const { store } = this;
    const kind = store.kinds.particle;
    const size = kind.size;
    if (size === 0) return;
    const active = kind.active;
    const alive = kind.alive;
    const cols = store.cols('particle');
    const objs = store.objs('particle');

    if (cols) {
      const { x, y, vx, vy, life, kind: pk } = cols;
      for (let i = 0; i < size; i++) {
        const s = active[i];
        if (!alive[s]) continue;
        const l = life[s] - dt;
        if (l <= 0) {
          store.requestKill('particle', s);
          continue;
        }
        life[s] = l;
        if (pk[s] !== P_KIND.RING) {
          x[s] += vx[s] * dt;
          y[s] += vy[s] * dt;
          // drag
          vx[s] *= 1 - Math.min(1, dt * 5);
          vy[s] *= 1 - Math.min(1, dt * 5);
        }
      }
    } else {
      for (let i = 0; i < size; i++) {
        const s = active[i];
        if (!alive[s]) continue;
        const p = objs[s];
        p.life -= dt;
        if (p.life <= 0) {
          store.requestKill('particle', s);
          continue;
        }
        if (p.kind !== P_KIND.RING) {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          const damp = 1 - Math.min(1, dt * 5);
          p.vx *= damp;
          p.vy *= damp;
        }
      }
    }
  }
}
