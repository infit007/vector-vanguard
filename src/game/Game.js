import {
  TOWER_TYPES,
  ENEMY_TYPES,
  OPTIMIZATION_MODES,
  ECONOMY,
  MAX_WAVES,
  WORLD,
  CAPACITY,
  PATH_NORMALIZED,
  STRESS,
  pickStressType,
} from '../config.js';
import { EntityStore } from '../engine/EntityStore.js';
import { SpatialGrid } from '../engine/SpatialGrid.js';
import { PathField } from '../engine/PathField.js';
import { RenderSystem } from '../engine/RenderSystem.js';
import { MovementSystem } from '../engine/systems/MovementSystem.js';
import { CombatSystem } from '../engine/systems/CombatSystem.js';
import { ParticleSystem } from '../engine/systems/ParticleSystem.js';

const scratchSample = { x: 0, y: 0, tx: 1, ty: 0 };

/**
 * Game — simulation orchestrator and state authority.
 *
 * Per fixed step:  movement → grid rebuild → combat → particles → flush
 * Per frame:       RenderSystem (batched or naive depending on mode)
 *
 * Owns the Optimization Mode Selector plumbing: switching modes swaps
 * the EntityStore backing, the targeting strategy and the render path
 * atomically, migrating live entities.
 */
export class Game {
  constructor(ctx) {
    this.ctx = ctx;
    this.store = new EntityStore();
    this.path = new PathField(PATH_NORMALIZED);
    this.grid = new SpatialGrid();
    this.particles = new ParticleSystem(this.store);

    this.movement = new MovementSystem({ store: this.store, path: this.path });
    this.combat = new CombatSystem({
      store: this.store,
      grid: this.grid,
      towerTypes: TOWER_TYPES,
      enemyTypes: ENEMY_TYPES,
      particles: this.particles,
    });

    this.renderer = new RenderSystem(ctx, this.path, this.store);

    // ── Run state ──
    this.gold = ECONOMY.START_GOLD;
    this.health = ECONOMY.START_HEALTH;
    this.score = 0;
    this.kills = 0;
    this.wave = 0;
    this.state = 'playing'; // 'playing' | 'defeat' | 'victory'
    this.stressActive = false;

    // ── Mode flags (atomic triple) ──
    this.modeId = 3;
    this.modeCfg = OPTIMIZATION_MODES[3];
    this.batched = this.modeCfg.batched;
    this.combat.useGrid = this.modeCfg.grid;

    // ── Interaction state ──
    this._view = null;
    this.selectedTowerType = -1; // index into TOWER_TYPES
    this.rangePreview = { active: false, x: 0, y: 0, r: 0, valid: false, snap: null };

    // ── Hooks consumed by the HUD ──
    this.onHullChanged = null; // (health) => void
    this.onGameOver = null; // (stats) => void
    this.onEconomyChanged = null; // (gold) => void

    // Scratch for placement tests (zero alloc per query).
    this._sampleOut = { x: 0, y: 0, tx: 1, ty: 0 };
  }

  // ─────────────────────────── frame steps ───────────────────────────

  update(dt) {
    if (this.state !== 'playing') return;

    this.movement.update(dt);

    if (this.combat.useGrid) this._rebuildGrid();

    this.combat.update(dt);
    this.particles.update(dt);
    this.store.flushKills();

    // Stress runs hold a constant population: kills/leaks are refilled
    // so the benchmark always measures the same load.
    if (this.stressActive) this._topUpStress();

    // Victory: final wave cleared (Phase 4 extends this with the full
    // 50-wave director — the condition itself lives here).
    if (
      !this.stressActive &&
      this.wave >= MAX_WAVES &&
      this.store.count('enemy') === 0 &&
      this.state === 'playing'
    ) {
      this.state = 'victory';
      if (this.onGameOver) {
        this.onGameOver({ score: this.score, wave: this.wave, kills: this.kills, victory: true });
      }
    }
  }

  render(view, frameDt) {
    this.renderer.render(this, view, frameDt);
  }

  _rebuildGrid() {
    const grid = this.grid;
    grid.clear();
    const kind = this.store.kinds.enemy;
    const active = kind.active;
    const alive = kind.alive;
    const cols = this.store.cols('enemy');
    const objs = this.store.objs('enemy');
    for (let i = 0; i < kind.size; i++) {
      const s = active[i];
      if (!alive[s]) continue;
      if (cols) grid.insert(s, cols.x[s], cols.y[s]);
      else grid.insert(s, objs[s].x, objs[s].y);
    }
  }

  // ─────────────────────────── viewport ───────────────────────────

  /** Called by Viewport on resize (path + grid must follow the world). */
  onResize(view) {
    this._view = view;
    this.path.resize(view.worldW, view.worldH);
    this.grid.resize(view.worldW, view.worldH);
  }

  // ───────────────────────── mode selector ─────────────────────────

  setMode(id) {
    const cfg = OPTIMIZATION_MODES[id];
    if (!cfg || id === this.modeId) return this.modeId;
    this.modeId = id;
    this.modeCfg = cfg;
    this.batched = cfg.batched;
    this.combat.useGrid = cfg.grid;
    this.store.setMode(cfg.store);
    if (cfg.grid) this._rebuildGrid();
    return id;
  }

  // ───────────────────────── spawning ─────────────────────────

  /**
   * Spawn an enemy at an arc-length position along the path.
   * @returns {boolean} false if the pool is exhausted
   */
  spawnEnemy(typeIdx, dist) {
    const slot = this.store.spawn('enemy');
    if (slot === -1) return false;
    const def = ENEMY_TYPES[typeIdx];
    this.path.sample(dist, scratchSample);

    const cols = this.store.cols('enemy');
    if (cols) {
      cols.x[slot] = scratchSample.x;
      cols.y[slot] = scratchSample.y;
      cols.dist[slot] = dist;
      cols.speed[slot] = def.speed;
      cols.hp[slot] = def.hp;
      cols.maxHp[slot] = def.hp;
      cols.slowTimer[slot] = 0;
      cols.slowMul[slot] = 1;
      cols.radius[slot] = def.radius;
      cols.wobble[slot] = Math.random() * Math.PI * 2;
      cols.heading[slot] = Math.atan2(scratchSample.ty, scratchSample.tx);
      cols.type[slot] = typeIdx;
      cols.flags[slot] = 0;
      cols.reward[slot] = def.reward;
      cols.score[slot] = def.score;
    } else {
      const e = this.store.objs('enemy')[slot];
      e.x = scratchSample.x;
      e.y = scratchSample.y;
      e.dist = dist;
      e.speed = def.speed;
      e.hp = def.hp;
      e.maxHp = def.hp;
      e.slowTimer = 0;
      e.slowMul = 1;
      e.radius = def.radius;
      e.wobble = Math.random() * Math.PI * 2;
      e.heading = Math.atan2(scratchSample.ty, scratchSample.tx);
      e.type = typeIdx;
      e.flags = 0;
      e.reward = def.reward;
      e.score = def.score;
    }
    return true;
  }

  spawnTower(typeIdx, x, y) {
    const slot = this.store.spawn('tower');
    if (slot === -1) return -1;
    const def = TOWER_TYPES[typeIdx];
    const cols = this.store.cols('tower');
    if (cols) {
      cols.x[slot] = x;
      cols.y[slot] = y;
      cols.angle[slot] = -Math.PI / 2;
      cols.range[slot] = def.range;
      cols.damage[slot] = def.damage;
      cols.fireRate[slot] = def.fireRate;
      cols.cooldown[slot] = 0;
      cols.splash[slot] = def.splash;
      cols.slowFactor[slot] = def.slowFactor;
      cols.slowDuration[slot] = def.slowDuration;
      cols.type[slot] = typeIdx;
      cols.level[slot] = 1;
      cols.invested[slot] = def.cost;
      cols.targetSlot[slot] = -1;
    } else {
      const t = this.store.objs('tower')[slot];
      t.x = x;
      t.y = y;
      t.angle = -Math.PI / 2;
      t.range = def.range;
      t.damage = def.damage;
      t.fireRate = def.fireRate;
      t.cooldown = 0;
      t.splash = def.splash;
      t.slowFactor = def.slowFactor;
      t.slowDuration = def.slowDuration;
      t.type = typeIdx;
      t.level = 1;
      t.invested = def.cost;
      t.targetSlot = -1;
    }
    return slot;
  }

  /** In-flight projectile (stress seeding + combat reuse). */
  spawnProjectile(x, y, vx, vy, typeIdx, targetSlot) {
    const slot = this.store.spawn('projectile');
    if (slot === -1) return -1;
    const def = TOWER_TYPES[typeIdx];
    const cols = this.store.cols('projectile');
    if (cols) {
      cols.x[slot] = x;
      cols.y[slot] = y;
      cols.vx[slot] = vx;
      cols.vy[slot] = vy;
      cols.speed[slot] = def.projectileSpeed;
      cols.damage[slot] = def.damage;
      cols.splash[slot] = def.splash;
      cols.life[slot] = 2.4;
      cols.slowFactor[slot] = def.slowFactor;
      cols.slowDuration[slot] = def.slowDuration;
      cols.type[slot] = typeIdx;
      cols.ownerType[slot] = typeIdx;
      cols.targetSlot[slot] = targetSlot;
    } else {
      const p = this.store.objs('projectile')[slot];
      p.x = x;
      p.y = y;
      p.vx = vx;
      p.vy = vy;
      p.speed = def.projectileSpeed;
      p.damage = def.damage;
      p.splash = def.splash;
      p.life = 2.4;
      p.slowFactor = def.slowFactor;
      p.slowDuration = def.slowDuration;
      p.type = typeIdx;
      p.ownerType = typeIdx;
      p.targetSlot = targetSlot;
    }
    return slot;
  }

  // ───────────────────────── placement ─────────────────────────

  /** Squared-distance validity test for a tower footprint at (x,y). */
  canPlace(x, y, radius = 15) {
    const view = this._view;
    if (view) {
      if (
        x < WORLD.EDGE_PAD ||
        y < WORLD.EDGE_PAD ||
        x > view.worldW - WORLD.EDGE_PAD ||
        y > view.worldH - WORLD.EDGE_PAD
      ) {
        return false;
      }
    }
    const laneNeed = WORLD.LANE_HALF + radius + 6;
    if (this.path.distanceSqToPath(x, y) < laneNeed * laneNeed) return false;
    // No tower stacking.
    const kind = this.store.kinds.tower;
    const cols = this.store.cols('tower');
    const objs = this.store.objs('tower');
    const minDist = radius * 2 + 6;
    const minDistSq = minDist * minDist;
    for (let i = 0; i < kind.size; i++) {
      const s = kind.active[i];
      if (!kind.alive[s]) continue;
      const tx = cols ? cols.x[s] : objs[s].x;
      const ty = cols ? cols.y[s] : objs[s].y;
      const dx = tx - x;
      const dy = ty - y;
      if (dx * dx + dy * dy < minDistSq) return false;
    }
    return true;
  }

  tryPlaceTower(typeIdx, x, y) {
    const def = TOWER_TYPES[typeIdx];
    if (!def || this.gold < def.cost) return false;
    if (!this.canPlace(x, y)) return false;
    if (this.spawnTower(typeIdx, x, y) === -1) return false;
    this.gold -= def.cost;
    if (this.onEconomyChanged) this.onEconomyChanged(this.gold);
    return true;
  }

  setRangePreview(typeIdx, x, y) {
    const pv = this.rangePreview;
    if (typeIdx < 0) {
      pv.active = false;
      return;
    }
    const def = TOWER_TYPES[typeIdx];
    pv.active = true;
    pv.x = x;
    pv.y = y;
    pv.r = def.range;
    pv.valid = this.canPlace(x, y) && this.gold >= def.cost;
    pv.snap = null; // grid snapping arrives with Phase 3 placement
  }

  // ───────────────────────── combat callbacks ─────────────────────────

  /** Wire once at construction: economy scoring + hull damage. */
  bindCombatCallbacks() {
    this.combat.onEnemyKilled = (typeIdx, reward, score) => {
      this.gold += reward;
      this.score += score;
      this.kills++;
      if (this.onEconomyChanged) this.onEconomyChanged(this.gold);
    };
    this.movement.onReachEnd = (slot) => {
      if (this.stressActive) {
        // Stress runs recycle instead of draining the hull.
        this._recycleEnemy(slot);
        return;
      }
      this.store.requestKill('enemy', slot);
      this.health--;
      if (this.onHullChanged) this.onHullChanged(this.health);
      if (this.health <= 0 && this.state === 'playing') {
        this.health = 0;
        this.state = 'defeat';
        if (this.onGameOver) {
          this.onGameOver({ score: this.score, wave: this.wave, kills: this.kills, victory: false });
        }
      }
    };
  }

  /** Respawn a leaked stress enemy back at the start (keeps 5k steady). */
  _recycleEnemy(slot) {
    const cols = this.store.cols('enemy');
    const typeIdx = cols ? cols.type[slot] : this.store.objs('enemy')[slot].type;
    this.store.requestKill('enemy', slot);
    this.spawnEnemy(typeIdx, -Math.random() * 40);
  }

  /** Refill the stress population back to STRESS.ENEMIES. */
  _topUpStress() {
    let deficit = STRESS.ENEMIES - this.store.count('enemy');
    while (deficit-- > 0) {
      const dist = Math.random() < 0.25 ? -Math.random() * 320 : Math.random() * this.path.length;
      if (!this.spawnEnemy(pickStressType(), dist)) break; // pool exhausted
    }

    // Sustained projectile load: natural tower fire alone can't hold
    // 1k in flight, so the benchmark tops the pool up as well.
    deficit = STRESS.PROJECTILES - this.store.count('projectile');
    if (deficit > 0) this._seedProjectiles(deficit);
  }

  /** Fire `n` projectiles from random live towers at random live enemies. */
  _seedProjectiles(n) {
    const { store } = this;
    const eKind = store.kinds.enemy;
    const tKind = store.kinds.tower;
    if (eKind.count === 0 || tKind.count === 0) return;
    const eCols = store.cols('enemy');
    const eObjs = store.objs('enemy');
    const tCols = store.cols('tower');
    const tObjs = store.objs('tower');

    for (let i = 0; i < n; i++) {
      const eSlot = eKind.active[(Math.random() * eKind.size) | 0];
      const tSlot = tKind.active[(Math.random() * tKind.size) | 0];
      if (eSlot === undefined || tSlot === undefined) break;
      if (!eKind.alive[eSlot] || !tKind.alive[tSlot]) continue;

      const ex = eCols ? eCols.x[eSlot] : eObjs[eSlot].x;
      const ey = eCols ? eCols.y[eSlot] : eObjs[eSlot].y;
      const tx = tCols ? tCols.x[tSlot] : tObjs[tSlot].x;
      const ty = tCols ? tCols.y[tSlot] : tObjs[tSlot].y;
      const dx = ex - tx;
      const dy = ey - ty;
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      const typeIdx = tCols ? tCols.type[tSlot] : tObjs[tSlot].type;
      const speed = TOWER_TYPES[typeIdx].projectileSpeed;
      if (this.spawnProjectile(tx, ty, (dx / len) * speed, (dy / len) * speed, typeIdx, eSlot) === -1) break;
    }
  }

  // ───────────────────────── wave stub (Phase 4 replaces) ─────────────────────────

  /**
   * Minimal wave director placeholder: streams a formation onto the
   * path. Phase 4 swaps this for the full 50-wave progression with
   * milestone bosses and early-call bonuses.
   */
  callWave() {
    if (this.state !== 'playing') return 0;
    this.wave++;
    const w = this.wave;
    const count = Math.min(60, 12 + w * 3);
    const tankEvery = w >= 3 ? 5 : Infinity;
    const speedEvery = w >= 2 ? 3 : Infinity;
    for (let i = 0; i < count; i++) {
      let typeIdx = 0;
      if (w >= 10 && i === count - 1) typeIdx = 3; // boss flavor
      else if (i % tankEvery === 0 && w >= 3) typeIdx = 2;
      else if (i % speedEvery === 0 && w >= 2) typeIdx = 1;
      this.spawnEnemy(typeIdx, -i * 30 - 10);
    }
    return count;
  }

  // ───────────────────────── lifecycle ─────────────────────────

  reset() {
    this.store.clearAll();
    this.gold = ECONOMY.START_GOLD;
    this.health = ECONOMY.START_HEALTH;
    this.score = 0;
    this.kills = 0;
    this.wave = 0;
    this.state = 'playing';
    this.stressActive = false;
    this.selectedTowerType = -1;
    this.rangePreview.active = false;
    if (this.onEconomyChanged) this.onEconomyChanged(this.gold);
    if (this.onHullChanged) this.onHullChanged(this.health);
  }

  /** Live entity counts for HUD/benchmark. */
  counts() {
    const s = this.store;
    return {
      enemies: s.count('enemy'),
      towers: s.count('tower'),
      projectiles: s.count('projectile'),
      particles: s.count('particle'),
    };
  }

  get capacities() {
    return CAPACITY;
  }
}
