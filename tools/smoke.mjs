/**
 * Vector Vanguard — headless smoke test & JS-level benchmark.
 *
 * Runs the real game modules under a minimal DOM/Canvas shim (no
 * dependencies), drives synthetic rAF frames, and asserts the Phase 1+2
 * behaviours: boot, loop cadence, mode ladder, stress-test counts,
 * leak/defeat/restart flows, NaN-freedom and DOM integrity.
 *
 *   node tools/smoke.mjs           → assertions only
 *   node tools/smoke.mjs --bench   → + per-mode frame-time table
 *
 * NOTE: the canvas shim does not rasterize, so bench numbers reflect JS
 * logic cost only (targeting, movement, batching geometry). Real GPU
 * numbers are captured in-browser for NUMBERS.md (Phase 5).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(root, 'index.html'), 'utf8');

// ───────────────────────── parse index.html for ids/classes ─────────────────────────

const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const classesInHtml = new Set();
for (const m of html.matchAll(/\bclass="([^"]+)"/g)) {
  m[1].split(/\s+/).forEach((c) => c && classesInHtml.add(c));
}
if (!ids.has('game-canvas')) fail('index.html is missing #game-canvas');

// ───────────────────────── element shim ─────────────────────────

const listeners = new Map(); // target → {type: [fn]}

function recordOn(target) {
  if (!target.__listeners) target.__listeners = new Map();
  return target.__listeners;
}

function makeStyle() {
  const store = {};
  return new Proxy(store, {
    get(t, p) {
      if (p === 'setProperty' || p === 'removeProperty') return () => {};
      return p in t ? t[p] : '';
    },
    set(t, p, v) {
      t[p] = v;
      return true;
    },
  });
}

function makeClassList(el) {
  const set = el._classSet;
  return {
    add: (...cs) => cs.forEach((c) => set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      const want = force === undefined ? !set.has(c) : !!force;
      if (want) set.add(c);
      else set.delete(c);
      return want;
    },
    contains: (c) => set.has(c),
  };
}

const elementCache = new Map();

function makeEl(tag = 'div', id = '') {
  const el = {
    tagName: tag.toUpperCase(),
    id,
    _classSet: new Set(),
    dataset: {},
    hidden: false,
    disabled: false,
    offsetWidth: 100,
    clientWidth: 1280,
    clientHeight: 720,
    width: 300,
    height: 150,
    children: [],
    _text: '',
    style: makeStyle(),
    attributes: new Map(),
  };
  el.classList = makeClassList(el);

  Object.defineProperty(el, 'textContent', {
    get: () => el._text,
    set: (v) => {
      el._text = String(v);
      el.children = v === '' ? [] : [{ nodeType: 3, nodeValue: String(v) }];
    },
  });
  Object.defineProperty(el, 'innerHTML', {
    get: () => el._text,
    set: (v) => {
      el._text = String(v);
      el.children = v === '' ? [] : [{ nodeType: 3, nodeValue: String(v) }];
    },
  });
  Object.defineProperty(el, 'firstChild', {
    get: () => el.children[0] || null,
  });

  el.appendChild = (child) => {
    el.children.push(child);
    if (child.nodeType === 3) el._text += child.nodeValue;
    return child;
  };
  el.removeChild = (child) => {
    const i = el.children.indexOf(child);
    if (i >= 0) el.children.splice(i, 1);
    return child;
  };
  el.querySelector = (sel) => {
    if (sel === 'i') return el.children.find((c) => c.tagName === 'I') || null;
    return null;
  };
  el.querySelectorAll = () => [];
  el.closest = () => null;
  el.setAttribute = (k, v) => el.attributes.set(k, String(v));
  el.getAttribute = (k) => (el.attributes.has(k) ? el.attributes.get(k) : null);
  el.addEventListener = (type, fn) => {
    const map = recordOn(el);
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  };
  el.removeEventListener = () => {};
  el.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    right: 1280,
    bottom: 720,
    width: 1280,
    height: 720,
    x: 0,
    y: 0,
  });
  el.focus = () => {};
  el.click = () => fire(el, 'click', {});
  el.getContext = () => getCtx(el);
  return el;
}

// ───────────────────────── canvas 2d shim ─────────────────────────

const ctxCache = new WeakMap();

// Strict Canvas2D surface: unknown member access throws so API typos
// (ctx.fillSyle, ctx.begnPath…) surface in the smoke test.
const CTX_METHODS = new Set([
  'save', 'restore', 'scale', 'rotate', 'translate', 'transform', 'setTransform',
  'resetTransform', 'getTransform', 'clearRect', 'fillRect', 'strokeRect',
  'beginPath', 'closePath', 'moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo',
  'arc', 'arcTo', 'ellipse', 'rect', 'roundRect', 'fill', 'stroke', 'clip',
  'isPointInPath', 'isPointInStroke', 'drawImage', 'createImageData', 'getImageData',
  'putImageData', 'createLinearGradient', 'createRadialGradient', 'createConicGradient',
  'createPattern', 'getLineDash', 'setLineDash', 'measureText', 'reset',
]);
const CTX_PROPS = new Set([
  'canvas', 'globalAlpha', 'globalCompositeOperation', 'imageSmoothingEnabled',
  'imageSmoothingQuality', 'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap',
  'lineJoin', 'miterLimit', 'lineDashOffset', 'shadowBlur', 'shadowColor',
  'shadowOffsetX', 'shadowOffsetY', 'filter', 'font', 'textAlign', 'textBaseline',
  'direction', 'letterSpacing', 'wordSpacing',
]);

function getCtx(canvasEl) {
  if (ctxCache.has(canvasEl)) return ctxCache.get(canvasEl);
  const state = { canvas: canvasEl };
  const ctx = new Proxy(state, {
    get(t, p) {
      if (typeof p === 'symbol') return undefined;
      if (p in t) return t[p];
      if (CTX_PROPS.has(p)) return t[p]; // unset state props read as undefined
      if (p === 'measureText') return () => ({ width: 0 });
      if (p === 'createLinearGradient' || p === 'createRadialGradient' || p === 'createConicGradient') {
        return () => ({ addColorStop: () => {} });
      }
      if (p === 'createPattern') return () => null;
      if (p === 'getImageData') return () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 });
      if (p === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
      if (p === 'getLineDash') return () => [];
      if (CTX_METHODS.has(p)) return () => undefined;
      throw new Error(`Unknown Canvas2D API accessed: ctx.${String(p)}`);
    },
    set(t, p, v) {
      if (typeof p === 'symbol') return true;
      if (!CTX_PROPS.has(p)) throw new Error(`Unknown Canvas2D property set: ctx.${String(p)}`);
      t[p] = v;
      return true;
    },
  });
  ctxCache.set(canvasEl, ctx);
  return ctx;
}

// ───────────────────────── document / window shim ─────────────────────────

function parseDataAttrs(tagHtml) {
  const data = {};
  for (const m of tagHtml.matchAll(/data-([a-z-]+)="([^"]*)"/g)) {
    const key = m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    data[key] = m[2];
  }
  return data;
}

function elementsByClass(cls) {
  const out = [];
  const re = new RegExp(`<([a-z]+)([^>]*class="[^"]*\\b${cls}\\b[^"]*"[^>]*)>`, 'g');
  for (const m of html.matchAll(re)) {
    const el = makeEl(m[1]);
    Object.assign(el.dataset, parseDataAttrs(m[2]));
    out.push(el);
  }
  return out;
}

const documentShim = {
  hidden: false,
  getElementById(id) {
    if (!ids.has(id)) return null; // catches wiring typos against index.html
    if (!elementCache.has(id)) elementCache.set(id, makeEl(id === 'game-canvas' || id === 'spark-canvas' ? 'canvas' : 'div', id));
    return elementCache.get(id);
  },
  createElement(tag) {
    return makeEl(tag);
  },
  querySelector(sel) {
    if (sel.startsWith('.')) {
      const list = elementsByClass(sel.slice(1));
      return list[0] || null;
    }
    if (sel.startsWith('#')) return documentShim.getElementById(sel.slice(1));
    return null;
  },
  querySelectorAll(sel) {
    if (sel.startsWith('.')) return elementsByClass(sel.slice(1));
    return [];
  },
  addEventListener(type, fn) {
    const map = recordOn(documentShim);
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  },
  removeEventListener() {},
  body: makeEl('body'),
  documentElement: makeEl('html'),
};

const windowShim = {
  innerWidth: 1280,
  innerHeight: 720,
  devicePixelRatio: 1,
  addEventListener(type, fn) {
    const map = recordOn(windowShim);
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  },
  removeEventListener() {},
};

// rAF driver
let rafTime = 0;
const rafQueue = [];
globalThis.requestAnimationFrame = (cb) => {
  rafQueue.push(cb);
  return rafQueue.length;
};
globalThis.cancelAnimationFrame = () => {
  rafQueue.length = 0;
};

class ResizeObserverShim {
  constructor(cb) {
    this.cb = cb;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

globalThis.window = windowShim;
globalThis.document = documentShim;
globalThis.ResizeObserver = ResizeObserverShim;
globalThis.devicePixelRatio = 1;

// Event dispatch helpers
function fire(target, type, ev = {}) {
  const map = target.__listeners;
  if (!map || !map.has(type)) return;
  ev.preventDefault = ev.preventDefault || (() => {});
  ev.stopPropagation = ev.stopPropagation || (() => {});
  for (const fn of map.get(type)) fn(ev);
}
function key(code) {
  fire(windowShim, 'keydown', { code, target: { closest: () => null } });
}
function tickFrames(n, dtMs = 16.667) {
  for (let i = 0; i < n; i++) {
    rafTime += dtMs;
    const cbs = rafQueue.splice(0, rafQueue.length);
    if (cbs.length === 0) throw new Error('rAF queue empty — loop stopped?');
    for (const cb of cbs) cb(rafTime);
  }
}

// ───────────────────────── assertion helpers ─────────────────────────

let passed = 0;
const failures = [];
function assert(cond, msg) {
  if (cond) passed++;
  else failures.push(msg);
}
function fail(msg) {
  failures.push(msg);
}
function section(name) {
  console.log(`\n── ${name}`);
}

// ───────────────────────── static source scan ─────────────────────────

section('Static source scan');
{
  const jsFiles = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const p = path.join(dir, entry);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.js')) jsFiles.push(p);
    }
  };
  walk(path.join(root, 'src'));

  let timerHits = 0;
  let allocHits = 0;
  for (const f of jsFiles) {
    const src = readFileSync(f, 'utf8');
    // Strip block/line comments to avoid doc-comment false positives.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    if (/\bsetTimeout\s*\(|\bsetInterval\s*\(/.test(code)) {
      timerHits++;
      failures.push(`per-entity timer API found in ${path.relative(root, f)}`);
    }
    // Allocation ban inside the three hot update methods.
    const hotRe = /(update|render)\s*\([^)]*\)\s*\{[\s\S]*?\n  \}/g;
    for (const m of code.matchAll(hotRe)) {
      if (/\bnew\s+(Float32|Int32|Uint8|Uint16|Array|Object|Map|Set)\b/.test(m[0])) {
        allocHits++;
        failures.push(`allocation in hot path of ${path.relative(root, f)}`);
      }
    }
  }
  assert(timerHits === 0, 'no setTimeout/setInterval anywhere in src/');
  assert(allocHits === 0, 'no typed-array/object allocation inside update()/render()');
  console.log(`  scanned ${jsFiles.length} files · timers=${timerHits} hotAllocs=${allocHits}`);
}

// ───────────────────────── boot the game ─────────────────────────

section('Boot');
await import(pathToFileURL(path.join(root, 'src', 'main.js')).href).catch((e) => {
  failures.push('main.js threw during import: ' + e.stack);
});

const VV = globalThis.__VV__;
assert(!!VV, 'globalThis.__VV__ debug handle exposed');
if (!VV) finish();

const { game, loop, hud, drawer, viewport } = VV;

assert(game.modeId === 3, 'boots in Mode 3 (Full Batched DOD)');
assert(game.batched === true, 'batched render flag on');
assert(game.combat.useGrid === true, 'spatial grid flag on');
assert(game.store.mode === 'soa', 'entity store in SoA mode');
assert(viewport.worldW >= 1100 && viewport.worldH >= 900, `world bounds sane (${viewport.worldW.toFixed(0)}×${viewport.worldH.toFixed(0)})`);
assert(ids.has('bench-drawer') && !!drawer.root, 'benchmark drawer element resolved');

tickFrames(90); // 1.5 s idle
assert(loop.ringCount > 60, 'telemetry ring collecting');
assert(Number.isFinite(loop.fps) && loop.fps > 0, 'fps finite after boot');
assert(loop.avgSubsteps >= 0.9 && loop.avgSubsteps <= 1.2, `1x runs ~1 substep/frame (${loop.avgSubsteps.toFixed(2)})`);

// ───────────────────────── speed / pause ─────────────────────────

section('Loop: speed & pause');
VV.setSpeed(3);
tickFrames(120);
assert(loop.avgSubsteps > 2.4 && loop.avgSubsteps < 3.6, `3x runs ~3 substeps/frame (${loop.avgSubsteps.toFixed(2)})`);
VV.setSpeed(1);
key('Space');
assert(loop.paused === true, 'Space pauses the loop');
tickFrames(30);
assert(loop.substeps === 0, 'paused frames run zero simulation steps');
key('Space');
assert(loop.paused === false, 'Space resumes the loop');
tickFrames(30);

// ───────────────────────── wave stub & combat ─────────────────────────

section('Wave stub, placement & combat');
const before = game.counts().enemies;
VV.callWave();
assert(game.wave === 1, 'callWave increments wave');
assert(game.counts().enemies > before, 'wave spawns enemies');

// Place five pulse turrets on valid spots.
let placed = 0;
for (let y = 60; y < viewport.worldH - 60 && placed < 5; y += 40) {
  for (let x = 60; x < viewport.worldW - 60 && placed < 5; x += 40) {
    if (game.canPlace(x, y) && game.tryPlaceTower(0, x, y)) placed++;
  }
}
assert(placed === 5, `placed 5 towers via canPlace/tryPlace (${placed})`);
assert(game.gold < 250, 'tower placement spends gold');

const goldBefore = game.gold;
tickFrames(600); // 10 s of combat
const counts = game.counts();
assert(game.kills > 0, `combat produces kills (${game.kills})`);
assert(game.gold >= goldBefore, 'kills credit gold');
assert(counts.projectiles > 0 || game.kills > 0, 'projectiles fly or resolve');
assert(counts.particles >= 0, 'particle pool alive');

// ───────────────────────── leak & defeat ─────────────────────────

section('Leak → defeat → restart');
game.health = 1;
game.spawnEnemy(0, game.path.length - 0.5);
tickFrames(30);
assert(game.state === 'defeat', 'hull at 0 → defeat state');
assert(hud.isModalShown, 'defeat modal shown');
VV.restart();
assert(game.state === 'playing' && game.health === 20, 'restart restores run state');
assert(!hud.isModalShown, 'restart hides modal');
tickFrames(30);

// ───────────────────────── optimization mode ladder ─────────────────────────

section('Optimization mode ladder');
const ladder = [
  { id: 0, store: 'object', grid: false, batched: false },
  { id: 1, store: 'object', grid: true, batched: false },
  { id: 2, store: 'soa', grid: true, batched: false },
  { id: 3, store: 'soa', grid: true, batched: true },
];
for (const step of ladder) {
  VV.setMode(step.id);
  assert(game.modeId === step.id, `mode ${step.id} selected`);
  assert(game.store.mode === step.store, `mode ${step.id} → store '${step.store}'`);
  assert(game.combat.useGrid === step.grid, `mode ${step.id} → grid=${step.grid}`);
  assert(game.batched === step.batched, `mode ${step.id} → batched=${step.batched}`);
  tickFrames(45); // entities migrate + frames render under each mode
  const c = game.counts();
  assert(Number.isFinite(c.enemies), `mode ${step.id} keeps counts finite`);
}

// Object↔SoA migration integrity with a populated store.
VV.setMode(0);
VV.runStress();
const sampleBefore = [];
{
  const k = game.store.kinds.enemy;
  for (let i = 0; i < Math.min(10, k.size); i++) {
    const s = k.active[i];
    if (k.alive[s]) sampleBefore.push([s, game.store.objs('enemy')[s].x, game.store.objs('enemy')[s].y, game.store.objs('enemy')[s].hp]);
  }
}
VV.setMode(3);
{
  const cols = game.store.cols('enemy');
  let migrated = 0;
  for (const [s, x, y, hp] of sampleBefore) {
    if (Math.abs(cols.x[s] - x) < 0.01 && Math.abs(cols.y[s] - y) < 0.01 && Math.abs(cols.hp[s] - hp) < 0.01) migrated++;
  }
  assert(migrated === sampleBefore.length, `object→SoA migration preserves data (${migrated}/${sampleBefore.length})`);
}
tickFrames(30);

// ───────────────────────── stress test ─────────────────────────

section('5k stress test');
VV.runStress();
let sc = game.counts();
assert(sc.enemies === 5000, `stress spawns 5,000 enemies (${sc.enemies})`);
assert(sc.towers === 100, `stress spawns 100 towers (${sc.towers})`);
assert(sc.projectiles >= 1000, `stress seeds ≥1,000 projectiles (${sc.projectiles})`);
assert(game.stressActive === true, 'stress mode flag set');

// Steady-state population + NaN sweep under load, per mode.
for (const step of ladder) {
  VV.setMode(step.id);
  tickFrames(90);
  sc = game.counts();
  assert(sc.enemies >= 4990 && sc.enemies <= 5000, `mode ${step.id} holds population (${sc.enemies})`);
  assert(game.health === 20, `mode ${step.id} stress recycles leaks (hull ${game.health})`);

  const k = game.store.kinds.enemy;
  const cols = game.store.cols('enemy');
  const objs = game.store.objs('enemy');
  let nan = 0;
  for (let i = 0; i < k.size; i++) {
    const s = k.active[i];
    if (!k.alive[s]) continue;
    const x = cols ? cols.x[s] : objs[s].x;
    const y = cols ? cols.y[s] : objs[s].y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) nan++;
  }
  assert(nan === 0, `mode ${step.id} has zero NaN positions (${nan})`);
}

// Combat must stay alive under load (projectiles actually resolve).
const killsBeforeStress = game.kills;
tickFrames(120);
assert(game.kills > killsBeforeStress, `stress combat keeps scoring kills (+${game.kills - killsBeforeStress})`);
const sustained = game.counts();
assert(sustained.projectiles >= 900, `sustained projectile load ≥900 (${sustained.projectiles})`);
assert(sustained.enemies >= 4990, `sustained enemy load ≥4990 (${sustained.enemies})`);

// Telemetry sanity under load.
tickFrames(60);
assert(Number.isFinite(loop.avgMs) && loop.avgMs > 0, 'avg frame time finite under load');
assert(Number.isFinite(loop.p95Ms) && loop.p95Ms >= 0, 'p95 frame time finite');
assert(loop.slowPct >= 0 && loop.slowPct <= 100, 'slow% within [0,100]');
assert(game.renderer.stats.visible > 4000, `renderer sees the swarm (${game.renderer.stats.visible})`);
assert(game.renderer.stats.culled > 0, `viewport culling active (${game.renderer.stats.culled} culled)`);

// HUD reflects the load.
tickFrames(40);
const hostilesText = documentShim.getElementById('val-hostiles').textContent;
assert(Number(hostilesText) > 4000, `HUD hostiles chip shows load (${hostilesText})`);
const fpsText = documentShim.getElementById('tele-fps').textContent;
assert(fpsText !== 'NaN' && fpsText !== '', `drawer fps value sane (${fpsText})`);

// Clear arena back to zero.
VV.clearArena();
sc = game.counts();
assert(sc.enemies === 0 && sc.towers === 0 && sc.projectiles === 0, 'clear arena empties pools');
tickFrames(30);

// ───────────────────────── victory path ─────────────────────────

section('Victory path');
game.wave = 50;
tickFrames(2); // no enemies left after clear → victory fires
assert(game.state === 'victory', `wave 50 cleared → victory (${game.state})`);
assert(hud.isModalShown, 'victory modal shown');
VV.restart();
assert(game.state === 'playing', 'restart after victory works');

// ───────────────────────── interaction events ─────────────────────────

section('Input events');
key('Digit2');
assert(game.selectedTowerType === 1, 'Digit2 selects Nova Mortar');
// Click somewhere valid to place.
const canvasEl = documentShim.getElementById('game-canvas');
fire(canvasEl, 'mousemove', { clientX: 300, clientY: 300 });
const gold0 = game.gold;
// Find a valid spot by scanning a few cursor positions.
let placedByClick = false;
for (let gx = 80; gx < viewport.worldW - 80 && !placedByClick; gx += 50) {
  for (let gy = 80; gy < viewport.worldH - 80 && !placedByClick; gy += 50) {
    if (!game.canPlace(gx / viewport.scale, gy / viewport.scale)) continue;
    fire(canvasEl, 'click', { clientX: gx, clientY: gy });
    placedByClick = game.gold < gold0;
  }
}
assert(placedByClick, 'canvas click places selected tower');
key('Escape');
assert(game.selectedTowerType === -1, 'Escape clears selection');
key('KeyB');
assert(drawer.isOpen === true, 'B opens benchmark drawer');
key('KeyB');
assert(drawer.isOpen === false, 'B closes benchmark drawer');
key('KeyS');
assert(game.stressActive === true, 'S triggers stress test');
tickFrames(30);
VV.clearArena();

// ───────────────────────── optional bench ─────────────────────────

if (process.argv.includes('--bench')) {
  section('Bench (node, JS-only — no rasterization)');
  console.log('  mode | avg ms/frame | target counts');
  for (const step of ladder) {
    VV.setMode(step.id);
    VV.runStress();
    tickFrames(30); // warm-up: fill pools, settle caches
    const N = 90;
    const t0 = performance.now();
    tickFrames(N);
    const t1 = performance.now();
    const per = (t1 - t0) / N;
    console.log(`   ${step.id}   |    ${per.toFixed(2)} ms    | ${game.counts().enemies}e ${game.counts().towers}t ${game.counts().projectiles}p`);
    VV.clearArena();
  }
}

// ───────────────────────── report ─────────────────────────

function finish() {
  console.log('\n════════════════════════════════════');
  if (failures.length === 0) {
    console.log(`  ✅ SMOKE PASS — ${passed} assertions`);
    process.exit(0);
  } else {
    console.log(`  ❌ SMOKE FAIL — ${failures.length} failure(s), ${passed} passed`);
    for (const f of failures) console.log(`   · ${f}`);
    process.exit(1);
  }
}
finish();
