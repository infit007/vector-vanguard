/**
 * MovementSystem — advances every enemy along the waypoint path.
 *
 * Layout-agnostic: branches once per loop (not per entity) between the
 * SoA columns and the object backing. Position/heading come from
 * PathField sampling (binary search), slow debuffs decay here.
 */

const scratch = { x: 0, y: 0, tx: 1, ty: 0 };

export class MovementSystem {
  /** @param {{store:import('../EntityStore.js').EntityStore, path:import('../PathField.js').PathField}} deps */
  constructor({ store, path }) {
    this.store = store;
    this.path = path;
    this.onReachEnd = null; // (slot) => void — leak handling hook
  }

  update(dt) {
    const { store, path } = this;
    const kind = store.kinds.enemy;
    const size = kind.size; // snapshot — safe vs mid-frame spawns
    if (size === 0) return;
    const active = kind.active;
    const alive = kind.alive;
    const cols = store.cols('enemy');
    const objs = store.objs('enemy');
    const total = path.length;

    if (cols) {
      const { x, y, dist, speed, heading, slowTimer, slowMul } = cols;
      for (let i = 0; i < size; i++) {
        const slot = active[i];
        if (!alive[slot]) continue;

        let spd = speed[slot];
        const st = slowTimer[slot];
        if (st > 0) {
          const nt = st - dt;
          slowTimer[slot] = nt;
          spd *= slowMul[slot];
        }
        const d = dist[slot] + spd * dt;
        dist[slot] = d;

        path.sample(d, scratch);
        x[slot] = scratch.x;
        y[slot] = scratch.y;
        heading[slot] = Math.atan2(scratch.ty, scratch.tx);

        if (d >= total && this.onReachEnd) this.onReachEnd(slot);
      }
    } else {
      for (let i = 0; i < size; i++) {
        const slot = active[i];
        if (!alive[slot]) continue;
        const e = objs[slot];

        let spd = e.speed;
        if (e.slowTimer > 0) {
          e.slowTimer -= dt;
          spd *= e.slowMul;
        }
        e.dist += spd * dt;

        path.sample(e.dist, scratch);
        e.x = scratch.x;
        e.y = scratch.y;
        e.heading = Math.atan2(scratch.ty, scratch.tx);

        if (e.dist >= total && this.onReachEnd) this.onReachEnd(slot);
      }
    }
  }
}
