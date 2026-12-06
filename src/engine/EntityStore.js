import { CAPACITY } from '../config.js';

/**
 * EntityStore — pre-allocated Structure-of-Arrays pools with free-list
 * recycling for enemies, towers, projectiles and particles.
 *
 * Two interchangeable backings drive the Optimization Mode Selector:
 *   • 'soa'    — flat Float32/Uint16/Uint8/Int32 columns (production)
 *   • 'object' — plain JS objects allocated per spawn (naive baseline)
 *
 * Both backings share the same integer slot space, so the SpatialGrid,
 * kill queue and all systems stay layout-agnostic.
 *
 * Lifetime rules (zero allocation inside hot loops):
 *   spawn()        → reserves a slot from the free list
 *   requestKill()  → marks dead immediately (queries skip it), queues
 *                    the slot; the active-list index is NOT mutated yet
 *   flushKills()   → swap-removes queued slots from the dense active
 *                    list and returns them to the free list
 * Systems iterate the active list over a snapshot `size` and re-check
 * `alive[slot]`, so mid-frame spawns/kills never corrupt iteration.
 */

const COLUMN_TYPES = {
  f32: Float32Array,
  u8: Uint8Array,
  u16: Uint16Array,
  i32: Int32Array,
};

/** Component schemas per entity kind. */
const SCHEMAS = {
  enemy: {
    f32: ['x', 'y', 'dist', 'speed', 'hp', 'maxHp', 'slowTimer', 'slowMul', 'radius', 'wobble', 'heading'],
    u8: ['type', 'flags'],
    u16: ['reward', 'score'],
  },
  tower: {
    f32: ['x', 'y', 'angle', 'range', 'damage', 'fireRate', 'cooldown', 'splash', 'slowFactor', 'slowDuration'],
    u8: ['type', 'level'],
    u16: ['invested'],
    i32: ['targetSlot'],
  },
  projectile: {
    f32: ['x', 'y', 'vx', 'vy', 'damage', 'splash', 'life', 'speed', 'slowFactor', 'slowDuration'],
    u8: ['type', 'ownerType'],
    i32: ['targetSlot'],
  },
  particle: {
    f32: ['x', 'y', 'vx', 'vy', 'life', 'maxLife', 'size'],
    u8: ['kind', 'color'],
  },
};

/** Object-mode defaults so naive spawns behave identically to SoA. */
const DEFAULTS = {
  slowMul: 1,
  level: 1,
  targetSlot: -1,
};

export class EntityStore {
  constructor() {
    this.mode = 'soa';
    this.kinds = {};
    for (const kind of Object.keys(SCHEMAS)) {
      this.kinds[kind] = this._makeKind(kind, CAPACITY[kind]);
    }
  }

  _makeKind(kind, cap) {
    const schema = SCHEMAS[kind];
    const k = {
      kind,
      cap,
      size: 0, // structural entries in the active list
      count: 0, // live entities
      peak: 0,
      alive: new Uint8Array(cap),
      queued: new Uint8Array(cap),
      active: new Int32Array(cap),
      slotToActive: new Int32Array(cap),
      free: new Int32Array(cap),
      freeTop: 0,
      killQueue: new Int32Array(CAPACITY.killQueue),
      killTop: 0,
      columns: null,
      objects: null,
    };
    // Free list: descending push, pop from top.
    for (let i = 0; i < cap; i++) {
      k.free[i] = cap - 1 - i;
      k.slotToActive[i] = -1;
    }
    k.freeTop = cap;
    this._allocSoa(k, schema);
    k.objects = new Array(cap).fill(null);
    return k;
  }

  _allocSoa(k, schema) {
    k.columns = {};
    for (const group of Object.keys(schema)) {
      const Ctor = COLUMN_TYPES[group];
      for (const name of schema[group]) {
        const arr = new Ctor(k.cap);
        if (name === 'slowMul') arr.fill(1);
        if (name === 'targetSlot') arr.fill(-1);
        if (name === 'level') arr.fill(1);
        k.columns[name] = arr;
      }
    }
  }

  /** Columns object for a kind, or null when running object mode. */
  cols(kind) {
    return this.mode === 'soa' ? this.kinds[kind].columns : null;
  }

  /** Object array for a kind, or null when running SoA mode. */
  objs(kind) {
    return this.mode === 'object' ? this.kinds[kind].objects : null;
  }

  isSoa() {
    return this.mode === 'soa';
  }

  spawn(kind) {
    const k = this.kinds[kind];
    if (k.freeTop === 0) return -1; // pool exhausted — caller drops
    const slot = k.free[--k.freeTop];
    k.alive[slot] = 1;
    k.queued[slot] = 0;
    k.active[k.size] = slot;
    k.slotToActive[slot] = k.size;
    k.size++;
    k.count++;
    if (k.count > k.peak) k.peak = k.count;

    if (this.mode === 'object') {
      // Naive baseline: fresh object every spawn → GC pressure (intentional).
      const o = { slot };
      const schema = SCHEMAS[kind];
      for (const group of Object.keys(schema)) {
        for (const name of schema[group]) {
          o[name] = name in DEFAULTS ? DEFAULTS[name] : 0;
        }
      }
      k.objects[slot] = o;
    }
    return slot;
  }

  /** Mark dead now (safe for queries), queue structural removal. */
  requestKill(kind, slot) {
    const k = this.kinds[kind];
    if (!k.alive[slot] || k.queued[slot]) return;
    k.alive[slot] = 0;
    k.queued[slot] = 1;
    k.count--;
    k.killQueue[k.killTop++] = slot;
  }

  /** Swap-remove all queued slots; call once per simulation step. */
  flushKills() {
    for (const kind of Object.keys(this.kinds)) {
      const k = this.kinds[kind];
      if (k.killTop === 0) continue;
      for (let q = 0; q < k.killTop; q++) {
        const slot = k.killQueue[q];
        k.queued[slot] = 0;
        const idx = k.slotToActive[slot];
        const lastIdx = --k.size;
        const lastSlot = k.active[lastIdx];
        k.active[idx] = lastSlot;
        k.slotToActive[lastSlot] = idx;
        k.slotToActive[slot] = -1;
        k.free[k.freeTop++] = slot;
        if (this.mode === 'object') k.objects[slot] = null;
      }
      k.killTop = 0;
    }
  }

  /** Live entity count. */
  count(kind) {
    return this.kinds[kind].count;
  }

  /** Structural active-list length (iterate with re-checking alive). */
  size(kind) {
    return this.kinds[kind].size;
  }

  active(kind) {
    return this.kinds[kind].active;
  }

  aliveArr(kind) {
    return this.kinds[kind].alive;
  }

  clear(kind) {
    const k = this.kinds[kind];
    for (let i = 0; i < k.size; i++) {
      const slot = k.active[i];
      k.alive[slot] = 0;
      k.queued[slot] = 0;
      k.slotToActive[slot] = -1;
      k.free[k.freeTop++] = slot;
      if (this.mode === 'object') k.objects[slot] = null;
    }
    k.size = 0;
    k.count = 0;
    k.killTop = 0;
  }

  clearAll() {
    for (const kind of Object.keys(this.kinds)) this.clear(kind);
  }

  /**
   * Switch backing layout, migrating every live entity.
   * One-time cost on mode change — never inside the frame loop.
   */
  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;

    for (const kind of Object.keys(this.kinds)) {
      const k = this.kinds[kind];
      const schema = SCHEMAS[kind];
      const groups = Object.keys(schema);

      if (mode === 'soa') {
        // object → SoA
        for (let i = 0; i < k.size; i++) {
          const slot = k.active[i];
          if (!k.alive[slot]) continue;
          const o = k.objects[slot];
          if (!o) continue;
          for (const g of groups) {
            for (const name of schema[g]) k.columns[name][slot] = o[name];
          }
          k.objects[slot] = null;
        }
      } else {
        // SoA → object
        for (let i = 0; i < k.size; i++) {
          const slot = k.active[i];
          if (!k.alive[slot]) continue;
          const o = { slot };
          for (const g of groups) {
            for (const name of schema[g]) o[name] = k.columns[name][slot];
          }
          k.objects[slot] = o;
        }
      }
    }
  }
}
