import { TOWER_TYPES } from './config.js';
import { Viewport } from './engine/Viewport.js';
import { GameLoop } from './engine/GameLoop.js';
import { Game } from './game/Game.js';
import { runStressTest, clearStress } from './game/StressTest.js';
import { HUD } from './ui/HUD.js';
import { BenchmarkDrawer } from './ui/BenchmarkDrawer.js';

// ─────────────────────────── canvas & core ───────────────────────────

const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });

const viewport = new Viewport(canvas);
const game = new Game(ctx);
game.bindCombatCallbacks();

// ─────────────────────────── HUD wiring ───────────────────────────

const state = {
  hoverType: -1, // build-card hover (transient)
  mouse: { x: 0, y: 0, inside: false },
};

function effectivePreviewType() {
  return state.hoverType >= 0 ? state.hoverType : game.selectedTowerType;
}

function refreshPreview() {
  if (!state.mouse.inside) return;
  const t = effectivePreviewType();
  game.setRangePreview(t, state.mouse.x, state.mouse.y);
}

function selectTower(idx) {
  game.selectedTowerType = game.selectedTowerType === idx ? -1 : idx;
  hud.setTowerActive(game.selectedTowerType);
  refreshPreview();
}

function togglePause() {
  if (game.state !== 'playing') return;
  const paused = loop.togglePause();
  hud.setPaused(paused);
  if (paused) hud.showBanner('PAUSED', 'SIMULATION HALTED', 1200);
}

function setSpeed(n) {
  const wasPaused = loop.paused;
  loop.setSpeed(n);
  hud.setSpeed(n);
  if (wasPaused) hud.setPaused(false); // selecting a speed resumes play
}

function callWave() {
  if (game.state !== 'playing' || game.stressActive) return;
  const count = game.callWave();
  if (count > 0) {
    let sub = `${count} HOSTILES INBOUND`;
    if (game.earlyBonus > 0) sub += ` · EARLY CALL +${game.earlyBonus} CR`;
    hud.showBanner(`WAVE ${String(game.wave).padStart(2, '0')}`, sub, 1900);
  }
}

function runStress() {
  const res = runStressTest(game);
  hud.showBanner(
    'STRESS TEST ENGAGED',
    `${res.enemies} HOSTILES · ${res.towers} TOWERS · ${res.projectiles} ROUNDS`,
    2600
  );
  game.selectedTowerType = -1;
  hud.setTowerActive(-1);
  game.deselectTower();
  hud.hideInspector();
  game.rangePreview.active = false;
  document.getElementById('btn-call-wave').disabled = true;
}

function clearArena() {
  clearStress(game);
  document.getElementById('btn-call-wave').disabled = false;
  hud.showBanner('ARENA CLEARED', 'TELEMETRY RESET', 1400);
}

function setMode(id) {
  const prev = game.modeId;
  game.setMode(id);
  drawer.setMode(id);
  if (prev !== id) {
    const cfg = game.modeCfg;
    hud.showBanner(cfg.short, cfg.desc.toUpperCase().slice(0, 46), 1700);
  }
}

function restart() {
  game.reset();
  hud.hideModal();
  hud.setSpeed(loop.speed || 1);
  loop.setSpeed(1);
  loop.paused = false;
  hud.setPaused(false);
  hud.setTowerActive(-1);
  game.selectedTowerType = -1;
  game.deselectTower();
  hud.hideInspector();
  game.rangePreview.active = false;
  hud.showBanner('SYSTEM REBOOT', 'DEFENSE GRID ONLINE', 1600);
}

const hud = new HUD({
  onTogglePause: togglePause,
  onSpeed: setSpeed,
  onCallWave: callWave,
  onTowerSelect: selectTower,
  onTowerHover: (idx) => {
    state.hoverType = idx;
    refreshPreview();
  },
  onRestart: restart,
  onUpgrade: () => {
    const info = game.upgradeTower();
    if (info) hud.showInspector(info);
  },
  onSell: () => {
    const refund = game.sellTower();
    if (refund !== null) {
      hud.hideInspector();
      hud.showBanner('SOLD', `+${refund} CREDITS REFUNDED`, 1000);
    }
  },
  onDeselect: () => {
    game.deselectTower();
    hud.hideInspector();
  },
});

const drawer = new BenchmarkDrawer({
  game,
  loop: null, // set below (loop needs no drawer reference)
  handlers: {
    onToggleDrawer: () => drawer.toggle(),
    onStress: runStress,
    onClear: clearArena,
    onMode: setMode,
  },
});

// ─────────────────────────── game loop ───────────────────────────

const loop = new GameLoop({
  update: (dt) => game.update(dt),
  render: (frameDt) => {
    game.render(viewport, frameDt);

    const counts = game.counts();
    hud.setStats({
      health: game.health,
      gold: game.gold,
      score: game.score,
      wave: game.wave,
      hostiles: counts.enemies,
      fps: loop.fps,
    });
    hud.setAffordability(game.gold);

    // Tower inspector (Phase 3) — diffed DOM writes.
    if (game.selectedTowerSlot >= 0) hud.showInspector(game.towerInfo(game.selectedTowerSlot));
    else hud.hideInspector();

    const now = performance.now();
    hud.tick(now);
    drawer.update(now);
  },
});
drawer.loop = loop;

// ─────────────────────────── game → HUD hooks ───────────────────────────

game.onHullChanged = () => {
  hud.flashHull(performance.now());
};
game.onEconomyChanged = () => {
  refreshPreview();
};
game.onGameOver = (stats) => {
  hud.showModal(stats.victory ? 'victory' : 'defeat', stats);
  loop.paused = true;
  hud.setPaused(true);
};

// ─────────────────────────── resize ───────────────────────────

function handleResize() {
  viewport.resize();
  game.onResize(viewport);
  refreshPreview();
}
handleResize();

if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => handleResize());
  ro.observe(canvas);
} else {
  window.addEventListener('resize', handleResize);
}

// ─────────────────────────── pointer input ───────────────────────────

const worldPos = { x: 0, y: 0 };

canvas.addEventListener('mousemove', (e) => {
  viewport.clientToWorld(e.clientX, e.clientY, worldPos);
  state.mouse.x = worldPos.x;
  state.mouse.y = worldPos.y;
  state.mouse.inside = true;
  refreshPreview();
});

canvas.addEventListener('mouseleave', () => {
  state.mouse.inside = false;
  game.rangePreview.active = false;
});

canvas.addEventListener('click', (e) => {
  if (game.state !== 'playing') return;
  viewport.clientToWorld(e.clientX, e.clientY, worldPos);
  const t = effectivePreviewType();
  if (t < 0) {
    // Inspection mode: click a placed tower to select it, empty space deselects.
    game.selectTowerAt(worldPos.x, worldPos.y);
    if (game.selectedTowerSlot >= 0) hud.showInspector(game.towerInfo(game.selectedTowerSlot));
    else hud.hideInspector();
    return;
  }
  if (game.tryPlaceTower(t, worldPos.x, worldPos.y)) {
    hud.showBanner('DEPLOYED', TOWER_TYPES[t].name.toUpperCase(), 900);
    refreshPreview();
  }
});

canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  game.selectedTowerType = -1;
  state.hoverType = -1;
  hud.setTowerActive(-1);
  game.rangePreview.active = false;
  game.deselectTower();
  hud.hideInspector();
});

// ─────────────────────────── keyboard ───────────────────────────

window.addEventListener('keydown', (e) => {
  // Let focused buttons handle their own Space/Enter.
  const onButton = e.target && e.target.closest && e.target.closest('button');
  if (onButton && (e.code === 'Space' || e.code === 'Enter')) return;

  switch (e.code) {
    case 'Space':
      e.preventDefault();
      togglePause();
      break;
    case 'Digit1':
    case 'Digit2':
    case 'Digit3':
      selectTower(Number(e.code.slice(5)) - 1);
      break;
    case 'BracketLeft': {
      // Adjust speed without touching pause state.
      const n = Math.max(1, loop.speed - 1);
      loop.speed = n;
      hud.setSpeed(n);
      break;
    }
    case 'BracketRight': {
      const n = Math.min(3, loop.speed + 1);
      loop.speed = n;
      hud.setSpeed(n);
      break;
    }
    case 'KeyB':
      drawer.toggle();
      break;
    case 'KeyS':
      runStress();
      break;
    case 'Enter':
      callWave();
      break;
    case 'Escape':
      game.selectedTowerType = -1;
      state.hoverType = -1;
      hud.setTowerActive(-1);
      game.rangePreview.active = false;
      game.deselectTower();
      hud.hideInspector();
      break;
    case 'KeyR':
      if (game.state !== 'playing') restart();
      break;
    default:
      break;
  }
});

// ─────────────────────────── visibility guard ───────────────────────────

document.addEventListener('visibilitychange', () => {
  if (document.hidden) loop.stop();
  else loop.start();
});

// ─────────────────────────── boot ───────────────────────────

hud.showBanner('VECTOR VANGUARD', 'DEFENSE GRID ONLINE', 2200);
loop.start();

// Debug/QA handle (used by tools/smoke.mjs and the browser console).
globalThis.__VV__ = {
  game,
  loop,
  hud,
  drawer,
  viewport,
  setMode,
  setSpeed,
  togglePause,
  runStress,
  clearArena,
  callWave,
  restart,
};
