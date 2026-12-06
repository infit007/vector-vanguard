import { STRESS } from '../config.js';

/**
 * StressTest — seeds the canonical benchmark scenario on demand:
 *   5,000 enemies · 100 towers · 1,000+ in-flight projectiles.
 *
 * Enemy spawns are spread along the arc (plus a staged cohort off the
 * left edge so viewport culling has real work during entry). Towers
 * are placed on a jittered lattice that respects lane/building rules.
 * The run is flagged so leaks recycle instead of draining the hull,
 * and Game tops the population back up as towers score kills.
 */

export function runStressTest(game) {
  const { store, path } = game;

  // Fresh arena — counts must be deterministic for the benchmark.
  store.clearAll();

  const total = STRESS.ENEMIES;
  let spawned = 0;

  // ── 5,000 enemies, mixed archetypes ──
  const mix = STRESS.MIX;
  for (let i = 0; i < mix.length; i++) {
    const typeIdx = mix[i][0];
    const share = mix[i][1];
    const n = i === mix.length - 1 ? total - spawned : Math.floor(total * share);
    for (let j = 0; j < n; j++) {
      const staged = Math.random() < 0.25;
      const dist = staged
        ? -Math.random() * 320 // off-screen staging queue
        : Math.random() * path.length;
      if (game.spawnEnemy(typeIdx, dist)) spawned++;
    }
  }

  // ── 100 towers: jittered lattice first, random fallback ──
  const worldW = game._view ? game._view.worldW : 1600;
  const worldH = game._view ? game._view.worldH : 900;
  const latticeCols = 20;
  const latticeRows = 14; // 280 candidate cells for the tower quota
  const cellW = worldW / latticeCols;
  const cellH = worldH / latticeRows;
  const towerQuota = STRESS.TOWERS;
  let towers = 0;
  const typeFor = (n) => (n % 10 === 9 ? 1 : n % 4 === 3 ? 2 : 0);

  for (let r = 0; r < latticeRows && towers < towerQuota; r++) {
    for (let c = 0; c < latticeCols && towers < towerQuota; c++) {
      const x = cellW * (c + 0.5) + (Math.random() - 0.5) * cellW * 0.6;
      const y = cellH * (r + 0.5) + (Math.random() - 0.5) * cellH * 0.6;
      if (game.canPlace(x, y) && game.spawnTower(typeFor(towers), x, y) !== -1) towers++;
    }
  }
  // Fallback: random rejection sampling if the lattice was too sparse.
  for (let i = 0; towers < towerQuota && i < 4000; i++) {
    const x = 70 + Math.random() * (worldW - 140);
    const y = 70 + Math.random() * (worldH - 140);
    if (game.canPlace(x, y) && game.spawnTower(typeFor(towers), x, y) !== -1) towers++;
  }

  // ── 1,000 projectiles in flight ──
  const eKind = store.kinds.enemy;
  const tKind = store.kinds.tower;
  let projectiles = 0;
  for (let i = 0; i < STRESS.PROJECTILES; i++) {
    if (eKind.count === 0 || tKind.count === 0) break;
    const eSlot = eKind.active[(Math.random() * eKind.size) | 0];
    const tSlot = tKind.active[(Math.random() * tKind.size) | 0];
    if (!eKind.alive[eSlot] || !tKind.alive[tSlot]) continue;
    const eCols = store.cols('enemy');
    const eObjs = store.objs('enemy');
    const tCols = store.cols('tower');
    const tObjs = store.objs('tower');
    const ex = eCols ? eCols.x[eSlot] : eObjs[eSlot].x;
    const ey = eCols ? eCols.y[eSlot] : eObjs[eSlot].y;
    const tx = tCols ? tCols.x[tSlot] : tObjs[tSlot].x;
    const ty = tCols ? tCols.y[tSlot] : tObjs[tSlot].y;
    const dx = ex - tx;
    const dy = ey - ty;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const speed = 700;
    const x = tx;
    const y = ty;
    const typeIdx = tCols ? tCols.type[tSlot] : tObjs[tSlot].type;
    if (game.spawnProjectile(x, y, (dx / len) * speed, (dy / len) * speed, typeIdx, eSlot) !== -1) {
      projectiles++;
    }
  }

  game.stressActive = true;
  return { enemies: spawned, towers, projectiles };
}

/** End the stress run and restore normal leak behaviour. */
export function clearStress(game) {
  game.store.clearAll();
  game.stressActive = false;
}
