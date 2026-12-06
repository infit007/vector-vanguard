/**
 * CombatSystem — targeting, firing, projectile flight and impacts.
 *
 * The Optimization Mode Selector switches two hot paths:
 *   • targeting : O(N²) full scan (mode 0) vs SpatialGrid query (1-3)
 *   • backing   : object columns vs SoA typed arrays (modes 0-1 vs 2-3)
 *
 * Targeting runs every frame for every tower (fire cadence is gated
 * separately by cooldown) — this is both better gameplay and the honest
 * way to expose the O(N²) bottleneck in mode 0.
 *
 * All loops branch once on layout; zero allocations per frame.
 */

export class CombatSystem {
  /**
   * @param {{store:import('../EntityStore.js').EntityStore,
   *          grid:import('../SpatialGrid.js').SpatialGrid,
   *          towerTypes:Array, enemyTypes:Array,
   *          particles:import('./ParticleSystem.js').ParticleSystem}} deps
   */
  constructor({ store, grid, towerTypes, enemyTypes, particles }) {
    this.store = store;
    this.grid = grid;
    this.towerTypes = towerTypes;
    this.enemyTypes = enemyTypes;
    this.particles = particles;

    this.useGrid = true;
    this.queryBuf = new Int32Array(store.kinds.enemy.cap);

    this.onEnemyKilled = null; // (enemyTypeIndex, reward, score) => void
    this.onDamageTaken = null; // (hpRatio) => void — HUD flash hook

    this.shotsFired = 0;
    this.impacts = 0;
  }

  update(dt) {
    this._updateTowers(dt);
    this._updateProjectiles(dt);
  }

  // ─────────────────────────── TOWERS ───────────────────────────

  _updateTowers(dt) {
    const { store, grid } = this;
    const kind = store.kinds.tower;
    const size = kind.size;
    if (size === 0) return;
    const active = kind.active;
    const alive = kind.alive;
    const cols = store.cols('tower');
    const objs = store.objs('tower');
    const eCols = store.cols('enemy');
    const eObjs = store.objs('enemy');
    const naive = !this.useGrid;
    const queryBuf = this.queryBuf;

    for (let i = 0; i < size; i++) {
      const tSlot = active[i];
      if (!alive[tSlot]) continue;

      let tx, ty, range, cooldown, fireRate;
      if (cols) {
        tx = cols.x[tSlot];
        ty = cols.y[tSlot];
        range = cols.range[tSlot];
        cooldown = cols.cooldown[tSlot] - dt;
        cols.cooldown[tSlot] = cooldown;
        fireRate = cols.fireRate[tSlot];
      } else {
        const t = objs[tSlot];
        tx = t.x;
        ty = t.y;
        range = t.range;
        t.cooldown -= dt;
        cooldown = t.cooldown;
        fireRate = t.fireRate;
      }
      if (cooldown > 0) continue;

      // ── Acquire target ──
      const rangeSq = range * range;
      let bestSlot = -1;
      let bestDistSq = Infinity;

      if (naive) {
        // MODE 0: O(N²) full scan — the baseline we're measuring against.
        const eSize = store.kinds.enemy.size;
        const eActive = store.kinds.enemy.active;
        const eAlive = store.kinds.enemy.alive;
        for (let j = 0; j < eSize; j++) {
          const s = eActive[j];
          if (!eAlive[s]) continue;
          const ex = eCols ? eCols.x[s] : eObjs[s].x;
          const ey = eCols ? eCols.y[s] : eObjs[s].y;
          const dx = ex - tx;
          const dy = ey - ty;
          const dSq = dx * dx + dy * dy;
          if (dSq <= rangeSq && dSq < bestDistSq) {
            bestDistSq = dSq;
            bestSlot = s;
          }
        }
      } else {
        // MODE 1-3: O(1) cell-range query + squared-distance filter.
        const n = grid.query(tx, ty, range, queryBuf);
        const eAlive = store.kinds.enemy.alive;
        for (let j = 0; j < n; j++) {
          const s = queryBuf[j];
          if (!eAlive[s]) continue;
          const ex = eCols ? eCols.x[s] : eObjs[s].x;
          const ey = eCols ? eCols.y[s] : eObjs[s].y;
          const dx = ex - tx;
          const dy = ey - ty;
          const dSq = dx * dx + dy * dy;
          if (dSq <= rangeSq && dSq < bestDistSq) {
            bestDistSq = dSq;
            bestSlot = s;
          }
        }
      }

      if (bestSlot === -1) continue;

      // ── Fire ──
      const gx = eCols ? eCols.x[bestSlot] : eObjs[bestSlot].x;
      const gy = eCols ? eCols.y[bestSlot] : eObjs[bestSlot].y;
      const aim = Math.atan2(gy - ty, gx - tx);
      if (cols) {
        cols.cooldown[tSlot] = fireRate;
        cols.targetSlot[tSlot] = bestSlot;
        cols.angle[tSlot] = aim;
      } else {
        const t = objs[tSlot];
        t.cooldown = fireRate;
        t.targetSlot = bestSlot;
        t.angle = aim;
      }
      this._fire(tSlot, bestSlot, tx, ty);
    }
  }

  _fire(tSlot, eSlot, ox, oy) {
    const { store } = this;
    const tCols = store.cols('tower');
    const tObjs = store.objs('tower');
    const tType = tCols ? tCols.type[tSlot] : tObjs[tSlot].type;
    const def = this.towerTypes[tType];

    // Live tower stats — upgrades scale damage/splash/slow per tier.
    let damage, splash, slowFactor, slowDuration;
    if (tCols) {
      damage = tCols.damage[tSlot];
      splash = tCols.splash[tSlot];
      slowFactor = tCols.slowFactor[tSlot];
      slowDuration = tCols.slowDuration[tSlot];
    } else {
      const t = tObjs[tSlot];
      damage = t.damage;
      splash = t.splash;
      slowFactor = t.slowFactor;
      slowDuration = t.slowDuration;
    }

    const pSlot = store.spawn('projectile');
    if (pSlot === -1) return; // pool full — drop the shot
    this.shotsFired++;

    const ex = eX(store, eSlot);
    const ey = eY(store, eSlot);
    const dx = ex - ox;
    const dy = ey - oy;
    const inv = 1 / (Math.sqrt(dx * dx + dy * dy) || 1);
    const speed = def.projectileSpeed;

    const pCols = store.cols('projectile');
    if (pCols) {
      pCols.x[pSlot] = ox;
      pCols.y[pSlot] = oy;
      pCols.vx[pSlot] = dx * inv * speed;
      pCols.vy[pSlot] = dy * inv * speed;
      pCols.speed[pSlot] = speed;
      pCols.damage[pSlot] = damage;
      pCols.splash[pSlot] = splash;
      pCols.life[pSlot] = 2.4;
      pCols.slowFactor[pSlot] = slowFactor;
      pCols.slowDuration[pSlot] = slowDuration;
      pCols.type[pSlot] = tType;
      pCols.ownerType[pSlot] = tType;
      pCols.targetSlot[pSlot] = eSlot;
    } else {
      const p = store.objs('projectile')[pSlot];
      p.x = ox;
      p.y = oy;
      p.vx = dx * inv * speed;
      p.vy = dy * inv * speed;
      p.speed = speed;
      p.damage = damage;
      p.splash = splash;
      p.life = 2.4;
      p.slowFactor = slowFactor;
      p.slowDuration = slowDuration;
      p.type = tType;
      p.ownerType = tType;
      p.targetSlot = eSlot;
    }

    if (this.particles) this.particles.spawnMuzzle(ox, oy, def.colorIndex);
  }

  // ───────────────────────── PROJECTILES ─────────────────────────

  _updateProjectiles(dt) {
    const { store, grid } = this;
    const kind = store.kinds.projectile;
    const size = kind.size;
    if (size === 0) return;
    const active = kind.active;
    const alive = kind.alive;
    const cols = store.cols('projectile');
    const objs = store.objs('projectile');
    const queryBuf = this.queryBuf;
    const eAlive = store.kinds.enemy.alive;

    for (let i = 0; i < size; i++) {
      const slot = active[i];
      if (!alive[slot]) continue;

      let px, py, vx, vy, speed, life, damage, splash, slowFactor, slowDuration, pType, target;
      if (cols) {
        px = cols.x[slot];
        py = cols.y[slot];
        vx = cols.vx[slot];
        vy = cols.vy[slot];
        speed = cols.speed[slot];
        life = cols.life[slot] - dt;
        cols.life[slot] = life;
        damage = cols.damage[slot];
        splash = cols.splash[slot];
        slowFactor = cols.slowFactor[slot];
        slowDuration = cols.slowDuration[slot];
        pType = cols.type[slot];
        target = cols.targetSlot[slot];
      } else {
        const p = objs[slot];
        px = p.x;
        py = p.y;
        vx = p.vx;
        vy = p.vy;
        speed = p.speed;
        p.life -= dt;
        life = p.life;
        damage = p.damage;
        splash = p.splash;
        slowFactor = p.slowFactor;
        slowDuration = p.slowDuration;
        pType = p.type;
        target = p.targetSlot;
      }

      if (life <= 0) {
        store.requestKill('projectile', slot);
        continue;
      }

      // ── Homing steer toward live target ──
      let tx = px + vx;
      let ty = py + vy;
      if (target !== -1 && eAlive[target]) {
        const gx = eX(store, target);
        const gy = eY(store, target);
        const dx = gx - px;
        const dy = gy - py;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const ix = (dx / dist) * speed;
        const iy = (dy / dist) * speed;
        // Light steering blend keeps bolts snappy without jitter.
        vx += (ix - vx) * Math.min(1, dt * 14);
        vy += (iy - vy) * Math.min(1, dt * 14);
        if (cols) {
          cols.vx[slot] = vx;
          cols.vy[slot] = vy;
        } else {
          objs[slot].vx = vx;
          objs[slot].vy = vy;
        }
      }
      px += vx * dt;
      py += vy * dt;
      if (cols) {
        cols.x[slot] = px;
        cols.y[slot] = py;
      } else {
        objs[slot].x = px;
        objs[slot].y = py;
      }

      // ── Impact detection ──
      let hitSlot = -1;
      if (target !== -1 && eAlive[target]) {
        const gx = eX(store, target);
        const gy = eY(store, target);
        const dx = gx - px;
        const dy = gy - py;
        const hitR = (splash > 0 ? 14 : 10) + eRadius(store, target);
        if (dx * dx + dy * dy <= hitR * hitR) hitSlot = target;
      } else {
        // Target died — proximity fuse against anything nearby.
        if (this.useGrid) {
          const n = grid.query(px, py, 26, queryBuf);
          for (let j = 0; j < n; j++) {
            const s = queryBuf[j];
            if (!eAlive[s]) continue;
            const dx = eX(store, s) - px;
            const dy = eY(store, s) - py;
            const hitR = (splash > 0 ? 14 : 10) + eRadius(store, s);
            if (dx * dx + dy * dy <= hitR * hitR) {
              hitSlot = s;
              break;
            }
          }
        } else {
          const eKind = store.kinds.enemy;
          for (let j = 0; j < eKind.size; j++) {
            const s = eKind.active[j];
            if (!eAlive[s]) continue;
            const dx = eX(store, s) - px;
            const dy = eY(store, s) - py;
            const hitR = (splash > 0 ? 14 : 10) + eRadius(store, s);
            if (dx * dx + dy * dy <= hitR * hitR) {
              hitSlot = s;
              break;
            }
          }
        }
      }

      if (hitSlot !== -1) {
        this._impact(slot, hitSlot, px, py, damage, splash, slowFactor, slowDuration, pType);
      }
    }
  }

  _impact(pSlot, directSlot, ix, iy, damage, splash, slowFactor, slowDuration, pType) {
    const { store, grid } = this;
    this.impacts++;
    const colorIdx = this.towerTypes[pType].colorIndex;

    if (splash > 0) {
      // AoE: damage everything inside the blast (grid query).
      const rSq = splash * splash;
      if (this.useGrid) {
        const n = grid.query(ix, iy, splash, this.queryBuf);
        for (let j = 0; j < n; j++) {
          const s = this.queryBuf[j];
          if (!store.kinds.enemy.alive[s]) continue;
          const dx = eX(store, s) - ix;
          const dy = eY(store, s) - iy;
          if (dx * dx + dy * dy <= rSq) this._damageEnemy(s, damage);
        }
      } else {
        const eKind = store.kinds.enemy;
        for (let j = 0; j < eKind.size; j++) {
          const s = eKind.active[j];
          if (!eKind.alive[s]) continue;
          const dx = eX(store, s) - ix;
          const dy = eY(store, s) - iy;
          if (dx * dx + dy * dy <= rSq) this._damageEnemy(s, damage);
        }
      }
      if (this.particles) this.particles.spawnBurst(ix, iy, colorIdx, 10, 150);
    } else {
      this._damageEnemy(directSlot, damage);
      if (slowFactor > 0) this._applySlow(directSlot, slowFactor, slowDuration);
      if (this.particles) this.particles.spawnBurst(ix, iy, colorIdx, 5, 120);
    }

    store.requestKill('projectile', pSlot);
  }

  _damageEnemy(slot, amount) {
    const { store } = this;
    const cols = store.cols('enemy');
    let hp, typeIdx;
    if (cols) {
      hp = cols.hp[slot] - amount;
      cols.hp[slot] = hp;
      typeIdx = cols.type[slot];
      if (hp <= 0) {
        const reward = cols.reward[slot];
        const score = cols.score[slot];
        store.requestKill('enemy', slot);
        if (this.onEnemyKilled) this.onEnemyKilled(typeIdx, reward, score);
      }
    } else {
      const e = store.objs('enemy')[slot];
      e.hp -= amount;
      hp = e.hp;
      typeIdx = e.type;
      if (hp <= 0) {
        store.requestKill('enemy', slot);
        if (this.onEnemyKilled) this.onEnemyKilled(typeIdx, e.reward, e.score);
      }
    }
    if (this.onDamageTaken && hp > 0) this.onDamageTaken(hp);
  }

  _applySlow(slot, factor, duration) {
    const { store } = this;
    const cols = store.cols('enemy');
    if (cols) {
      cols.slowTimer[slot] = duration;
      cols.slowMul[slot] = factor;
    } else {
      const e = store.objs('enemy')[slot];
      e.slowTimer = duration;
      e.slowMul = factor;
    }
  }
}

// ── Shared entity accessors (single place, easily inlinable) ──

export function eX(store, slot) {
  const c = store.cols('enemy');
  return c ? c.x[slot] : store.kinds.enemy.objects[slot].x;
}
export function eY(store, slot) {
  const c = store.cols('enemy');
  return c ? c.y[slot] : store.kinds.enemy.objects[slot].y;
}
export function eRadius(store, slot) {
  const c = store.cols('enemy');
  return c ? c.radius[slot] : store.kinds.enemy.objects[slot].radius;
}
