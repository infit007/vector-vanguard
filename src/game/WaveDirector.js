import { MAX_WAVES } from '../config.js';

/**
 * WaveDirector — deterministic 50-wave progression.
 *
 * Pure arithmetic per call: no allocations, no timers, no per-entity
 * state. The Game calls `spawnWave()` exactly once per CALL WAVE and
 * everything else (HP scaling, composition, bosses) is derived from the
 * wave number alone.
 *
 * Design:
 *   • count grows linearly  Wave 1 → 50 (10 → ~93 hostiles)
 *   • HP scales super-linearly (linear term + quadratic end-game term)
 *   • all 4 enemy types rotate in by wave: swarm(1), volt(2), aegis(4)
 *   • Apex Dreadnought boss on every 10th wave + a 3-boss climax at 50
 *   • early-call bonus is owned by Game.callWave() (credits, not spawns)
 */

/** Hostiles in the main column for wave `w`. */
export function waveSize(w) {
  return Math.min(96, 8 + Math.round(w * 1.7));
}

/** HP multiplier for regular enemies (1.0 at wave 1 → ~8.9 at wave 50). */
export function waveHpMul(w) {
  const t = w / MAX_WAVES;
  return 1 + (w - 1) * 0.14 + t * t;
}

/** HP multiplier for Apex bosses (1.0 at wave 10 → ~3.8 at wave 50). */
export function bossHpMul(w) {
  return 1 + Math.max(0, w - 10) * 0.07;
}

/** Boss waves: 10, 20, 30, 40 and the Wave 50 climax. */
export function isBossWave(w) {
  return w % 10 === 0 || w === MAX_WAVES;
}

/**
 * Spawn the full composition for wave `w` onto `game`.
 * @returns {number} hostiles actually spawned (pool-exhaustion safe)
 */
export function spawnWave(game, w) {
  const count = waveSize(w);
  const hpMul = waveHpMul(w);
  let spawned = 0;

  // Main column — deterministic composition pattern, period 6:
  //   [swarm, swarm, volt, swarm, swarm, aegis] with unlock waves.
  for (let i = 0; i < count; i++) {
    let typeIdx = 0;
    if (w >= 4 && i % 6 === 5) typeIdx = 2; // Aegis Bastion (tank)
    else if (w >= 2 && i % 3 === 2) typeIdx = 1; // Volt Striker (speed)
    // Spawn spacing of 36 arc-length units streams them single-file.
    if (!game.spawnEnemy(typeIdx, -i * 36 - 12, hpMul)) return spawned;
    spawned++;
  }

  // Boss tail — Apex Dreadnought(s) marching behind the column.
  if (isBossWave(w)) {
    const bosses = w === MAX_WAVES ? 3 : 1 + Math.floor(w / 25); // wave 50 climax: 3
    const bMul = bossHpMul(w);
    for (let b = 0; b < bosses; b++) {
      if (!game.spawnEnemy(3, -count * 36 - 60 - b * 130, bMul)) return spawned;
      spawned++;
    }
  }

  return spawned;
}

/** Early-call bonus credits for calling wave `w` while hostiles remain. */
export function earlyCallBonus(w) {
  return 10 + w * 3;
}
