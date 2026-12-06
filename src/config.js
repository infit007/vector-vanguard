/* ═══════════════════════════════════════════════════════════════
   VECTOR VANGUARD — Static configuration, balance tables & design
   tokens consumed by the canvas renderer. No runtime dependencies.
   ═══════════════════════════════════════════════════════════════ */

/** Fixed-timestep simulation constants. */
export const LOOP = {
  STEP: 1 / 60, // 60 Hz fixed physics tick
  MAX_SUBSTEPS: 8, // spiral-of-death guard
  MAX_FRAME_DT: 0.25, // clamp long rAF gaps (tab switch etc.)
  STATS_INTERVAL: 150, // ms between HUD/benchmark DOM flushes
  RING_SIZE: 240, // 4 s of frame-time history @60fps
};

/** World layout. The visible world always fills the viewport. */
export const WORLD = {
  MIN_WIDTH: 1100, // logical world is never narrower than this
  HEIGHT: 900, // logical world height at 16:9
  CELL_SIZE: 96, // spatial hash cell edge (world units)
  LANE_HALF: 26, // half-width of the enemy lane for placement tests
  EDGE_PAD: 46, // keep towers inside this margin
};

/** Pre-allocated pool capacities (SoA buffer sizes). */
export const CAPACITY = {
  enemy: 7000,
  tower: 256,
  projectile: 2500,
  particle: 8000,
  killQueue: 16384,
};

/** Canonical stress-test scenario (Benchmark drawer + NUMBERS.md). */
export const STRESS = {
  ENEMIES: 5000,
  TOWERS: 100,
  PROJECTILES: 1000,
  /** [typeIndex, share] spawn mix — shared by seeder and top-up. */
  MIX: [
    [0, 0.6], // swarm
    [1, 0.25], // volt
    [2, 0.13], // aegis
    [3, 0.02], // apex
  ],
};

/** Sample a spawn type from the stress mix (cumulative lookup). */
export function pickStressType(rand = Math.random) {
  const mix = STRESS.MIX;
  let r = rand();
  for (let i = 0; i < mix.length; i++) {
    r -= mix[i][1];
    if (r <= 0) return mix[i][0];
  }
  return mix[mix.length - 1][0];
}

/** Canvas / HUD palette (mirrors CSS custom properties). */
export const PALETTE = {
  bg: '#070b14',
  gridMinor: 'rgba(0, 240, 255, 0.045)',
  gridMajor: 'rgba(0, 240, 255, 0.09)',
  laneFill: '#0a1322',
  laneGlow: 'rgba(255, 47, 214, 0.14)',
  laneEdge: 'rgba(0, 240, 255, 0.30)',
  flowPulse: 'rgba(125, 249, 255, 0.55)',
  waypoint: '#00f0ff',
  hpHigh: '#7dffa0',
  hpMid: '#ffb347',
  hpLow: '#ff3b5c',
  rangeValid: 'rgba(0, 240, 255, 0.85)',
  rangeInvalid: 'rgba(255, 59, 92, 0.9)',
  rangeFillValid: 'rgba(0, 240, 255, 0.07)',
  rangeFillInvalid: 'rgba(255, 59, 92, 0.08)',
  snapCell: 'rgba(0, 240, 255, 0.10)',
  previewTower: '#00f0ff',
};

/**
 * Normalized path (0..1 of world bounds). Start is off-screen left,
 * end is off-screen right so leaks/staging sit outside the viewport.
 */
export const PATH_NORMALIZED = [
  [-0.06, 0.20],
  [0.16, 0.20],
  [0.16, 0.55],
  [0.40, 0.55],
  [0.40, 0.16],
  [0.64, 0.16],
  [0.64, 0.68],
  [0.86, 0.68],
  [0.86, 0.38],
  [1.06, 0.38],
];

/** Particle color palette (u8 index → hex), shared by renderer & FX. */
export const PARTICLE_COLORS = [
  '#00f0ff', // 0 cyan
  '#ffb347', // 1 amber
  '#7df9ff', // 2 ice
  '#ff2fd6', // 3 magenta
  '#ff3b5c', // 4 danger
  '#ffffff', // 5 white
  '#7dffa0', // 6 lime
  '#c084fc', // 7 violet
];

/** Tower archetypes — hotkeys 1/2/3. Balance is Phase 3-owned but the
 *  tables live here so HUD previews & combat share one source of truth. */
export const TOWER_TYPES = [
  {
    id: 'pulse',
    name: 'Pulse Turret',
    hotkey: '1',
    cost: 50,
    range: 168,
    damage: 7,
    fireRate: 0.13, // seconds between shots
    projectileSpeed: 980,
    splash: 0,
    slowFactor: 0,
    slowDuration: 0,
    color: '#00f0ff',
    colorIndex: 0,
    blurb: 'Rapid-fire kinetic bolts. Cheap, reliable DPS.',
  },
  {
    id: 'nova',
    name: 'Nova Mortar',
    hotkey: '2',
    cost: 140,
    range: 265,
    damage: 58,
    fireRate: 1.6,
    projectileSpeed: 520,
    splash: 88,
    slowFactor: 0,
    slowDuration: 0,
    color: '#ffb347',
    colorIndex: 1,
    blurb: 'Slow arcing shells with heavy AoE splash.',
  },
  {
    id: 'cryo',
    name: 'Cryo Prism',
    hotkey: '3',
    cost: 95,
    range: 195,
    damage: 5,
    fireRate: 0.5,
    projectileSpeed: 720,
    splash: 0,
    slowFactor: 0.45, // multiplies enemy speed down to 45%
    slowDuration: 1.4,
    color: '#7df9ff',
    colorIndex: 2,
    blurb: 'Chills targets, slowing them for 1.4s.',
  },
];

/** Enemy archetypes. */
export const ENEMY_TYPES = [
  {
    id: 'swarm',
    name: 'Swarm Drone',
    hp: 58,
    speed: 96,
    radius: 9,
    reward: 3,
    score: 10,
    fill: '#0e2237',
    stroke: '#00f0ff',
    core: 'rgba(0, 240, 255, 0.9)',
  },
  {
    id: 'volt',
    name: 'Volt Striker',
    hp: 30,
    speed: 176,
    radius: 8,
    reward: 4,
    score: 15,
    fill: '#1c1030',
    stroke: '#c084fc',
    core: 'rgba(192, 132, 252, 0.9)',
  },
  {
    id: 'aegis',
    name: 'Aegis Bastion',
    hp: 460,
    speed: 54,
    radius: 14,
    reward: 12,
    score: 40,
    fill: '#2b1d0a',
    stroke: '#ffb347',
    core: 'rgba(255, 179, 71, 0.9)',
  },
  {
    id: 'apex',
    name: 'Apex Dreadnought',
    hp: 4200,
    speed: 44,
    radius: 22,
    reward: 90,
    score: 300,
    fill: '#2b0a16',
    stroke: '#ff3b5c',
    core: 'rgba(255, 47, 214, 0.95)',
  },
];

/**
 * Optimization Mode Selector — cumulative ladder.
 * Each step keeps every optimization from the previous step.
 */
export const OPTIMIZATION_MODES = [
  {
    id: 0,
    key: 'naive',
    label: 'Naive Baseline',
    short: 'MODE 0 · NAIVE',
    desc: 'O(N²) targeting loops, one canvas call per entity, fresh object allocation on every spawn.',
    store: 'object',
    grid: false,
    batched: false,
  },
  {
    id: 1,
    key: 'grid',
    label: '+ Spatial Grid',
    short: 'MODE 1 · +GRID',
    desc: 'Flat typed-array hash grid turns targeting into O(1) range queries instead of O(N²).',
    store: 'object',
    grid: true,
    batched: false,
  },
  {
    id: 2,
    key: 'soa',
    label: '+ SoA Pooling',
    short: 'MODE 2 · +SOA',
    desc: 'Structure-of-Arrays typed buffers + free-list pooling eliminate GC churn and cache-miss scatter.',
    store: 'soa',
    grid: true,
    batched: false,
  },
  {
    id: 3,
    key: 'dod',
    label: 'Full Batched DOD',
    short: 'MODE 3 · FULL DOD',
    desc: 'Single-path batched canvas rendering on top of grid + SoA — the production configuration.',
    store: 'soa',
    grid: true,
    batched: true,
  },
];

/** Economy. */
export const ECONOMY = {
  START_GOLD: 250,
  START_HEALTH: 20,
  SELL_REFUND: 0.7, // selling refunds 70% of invested credits
};

/** Tower upgrade rules (tiers 1–3). */
export const UPGRADE = {
  MAX_TIER: 3,
  COST_FACTOR: 0.9, // cost = round(baseCost * COST_FACTOR * currentTier)
  DMG_MUL: 1.6, // per-tier damage multiplier
  RANGE_MUL: 1.14, // per-tier range multiplier
  FIRE_MUL: 0.86, // per-tier cooldown multiplier (lower = faster)
};

export const MAX_WAVES = 50;
