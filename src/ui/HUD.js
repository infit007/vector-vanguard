import { TOWER_TYPES } from '../config.js';

/**
 * HUD — top stats bar, tower build bar, wave controls, banners and
 * victory/defeat modals. Pure DOM: all values are diffed before write
 * so a 60 FPS loop never triggers needless layout.
 *
 * Timed effects (banner auto-hide, damage flashes) are timestamp-driven
 * and polled from the rAF loop — never setTimeout per entity.
 */
export class HUD {
  /** @param {Record<string, Function>} handlers */
  constructor(handlers = {}) {
    this.h = handlers;
    const $ = (id) => document.getElementById(id);
    this.$ = $;

    // Top bar
    this.elHealth = $('val-health');
    this.elGold = $('val-gold');
    this.elScore = $('val-score');
    this.elWave = $('val-wave');
    this.elHostiles = $('val-hostiles');
    this.elFps = $('val-fps');
    this.chipFps = $('chip-fps');
    this.chipHealth = $('chip-health');

    // Wave controls
    this.btnPause = $('btn-pause');
    this.pauseGlyph = $('pause-glyph');
    this.speedBtns = [1, 2, 3].map((n) => $('btn-speed-' + n));
    this.btnCallWave = $('btn-call-wave');

    // Build cards
    this.cards = Array.from(document.querySelectorAll('.build-card'));

    // Banner
    this.banner = $('wave-banner');
    this.bannerTitle = $('banner-title');
    this.bannerSub = $('banner-sub');
    this._bannerUntil = 0;
    this._bannerLeaving = false;

    // Modals
    this.modalLayer = $('modal-layer');
    this.modalVictory = $('modal-victory');
    this.modalDefeat = $('modal-defeat');
    this._modalShown = false;

    // Tower inspector (Phase 3)
    this.inspector = $('tower-inspector');
    this.inspSwatch = $('insp-swatch');
    this.inspName = $('insp-name');
    this.inspTier = $('insp-tier');
    this.inspDps = $('insp-dps');
    this.inspRange = $('insp-range');
    this.inspCost = $('insp-cost');
    this.inspRefund = $('insp-refund');
    this.btnUpgrade = $('btn-upgrade');
    this.btnSell = $('btn-sell');
    this._inspKey = '';

    // Damage flash bookkeeping
    this._hullFlashUntil = 0;

    // Cached values for diffing
    this._cache = { health: -1, gold: -1, score: -1, wave: -1, hostiles: -1, fps: -1 };

    this._bind();
    this.setSpeed(1);
    this.setPaused(false);
  }

  _bind() {
    const h = this.h;
    this.btnPause?.addEventListener('click', () => h.onTogglePause?.());
    this.speedBtns.forEach((btn, i) => {
      btn?.addEventListener('click', () => h.onSpeed?.(i + 1));
    });
    this.btnCallWave?.addEventListener('click', () => h.onCallWave?.());

    this.cards.forEach((card) => {
      const idx = TOWER_INDEX[card.dataset.tower];
      card.addEventListener('click', () => h.onTowerSelect?.(idx));
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          h.onTowerSelect?.(idx);
        }
      });
      // Hover → live range preview following the cursor (Phase 3 adds snapping).
      card.addEventListener('mouseenter', () => h.onTowerHover?.(idx));
      card.addEventListener('mouseleave', () => h.onTowerHover?.(-1));
    });

    this.$('btn-restart-victory')?.addEventListener('click', () => h.onRestart?.());
    this.$('btn-restart-defeat')?.addEventListener('click', () => h.onRestart?.());

    // Tower inspector actions
    this.btnUpgrade?.addEventListener('click', () => h.onUpgrade?.());
    this.btnSell?.addEventListener('click', () => h.onSell?.());
    this.$('btn-deselect')?.addEventListener('click', () => h.onDeselect?.());
  }

  // ───────────────────────── tower inspector ─────────────────────────

  /** Render the inspector for `info` (Game.towerInfo) — diffed writes. */
  showInspector(info) {
    if (!this.inspector || !info) return;
    if (this.inspector.hidden) {
      this.inspector.hidden = false;
      this._inspKey = '';
    }
    const key =
      info.slot + '|' + info.level + '|' + Math.round(info.dps) + '|' +
      Math.round(info.range) + '|' + info.upgradeCost + '|' +
      (info.canUpgrade ? 1 : 0) + '|' + info.sellValue;
    if (key === this._inspKey) return;
    this._inspKey = key;

    if (this.inspName) this.inspName.textContent = info.name.toUpperCase();
    if (this.inspTier) {
      this.inspTier.textContent = info.maxed ? 'TIER ' + info.level + ' · MAX' : 'TIER ' + info.level;
      this.inspTier.classList.toggle('is-max', info.maxed);
    }
    if (this.inspDps) this.inspDps.textContent = String(Math.round(info.dps));
    if (this.inspRange) this.inspRange.textContent = String(Math.round(info.range));
    if (this.inspCost) {
      this.inspCost.innerHTML = info.maxed ? 'MAX' : '&#9670; ' + info.upgradeCost;
    }
    if (this.inspRefund) this.inspRefund.innerHTML = '&#9670; ' + info.sellValue;
    if (this.btnUpgrade) {
      this.btnUpgrade.disabled = info.maxed || !info.canUpgrade;
      this.btnUpgrade.title = info.maxed
        ? 'Maximum tier reached'
        : info.canUpgrade
          ? 'Upgrade one tier'
          : 'Not enough credits';
    }
    if (this.inspSwatch) this.inspSwatch.style.setProperty('--insp-color', info.color);
  }

  hideInspector() {
    if (this.inspector && !this.inspector.hidden) {
      this.inspector.hidden = true;
      this._inspKey = '';
    }
  }

  // ───────────────────────── stats ─────────────────────────

  setStats({ health, gold, score, wave, hostiles, fps }) {
    const c = this._cache;
    if (health !== c.health) {
      c.health = health;
      this.elHealth.textContent = String(Math.max(0, health));
    }
    if (gold !== c.gold) {
      c.gold = gold;
      this.elGold.textContent = String(gold);
    }
    if (score !== c.score) {
      c.score = score;
      this.elScore.textContent = String(score);
    }
    if (wave !== c.wave) {
      c.wave = wave;
      this.elWave.innerHTML =
        String(wave).padStart(2, '0') + '<span class="chip-sub">/50</span>';
    }
    if (hostiles !== c.hostiles) {
      c.hostiles = hostiles;
      this.elHostiles.textContent = String(hostiles);
    }
    if (fps !== c.fps) {
      c.fps = fps;
      this.elFps.textContent = String(Math.round(fps));
      this.chipFps.classList.toggle('is-warn', fps < 50 && fps >= 30);
      this.chipFps.classList.toggle('is-bad', fps < 30);
    }
  }

  setPaused(paused) {
    this.btnPause?.classList.toggle('is-paused', paused);
    if (this.pauseGlyph) this.pauseGlyph.innerHTML = paused ? '&#9654;' : '&#10074;&#10074;';
    this.btnPause?.setAttribute('aria-label', paused ? 'Resume' : 'Pause');
  }

  setSpeed(n) {
    this.speedBtns.forEach((btn, i) => {
      btn?.classList.toggle('is-active', i + 1 === n);
    });
  }

  setTowerActive(idx) {
    this.cards.forEach((card, i) => {
      card.classList.toggle('is-active', i === idx);
    });
  }

  /** Affordability state for the three build cards. */
  setAffordability(gold) {
    this.cards.forEach((card) => {
      const cost = COSTS[card.dataset.tower];
      card.classList.toggle('is-unaffordable', gold < cost);
    });
  }

  flashHull(now) {
    this._hullFlashUntil = now + 450;
    this.chipHealth.classList.remove('is-flash');
    // Force reflow so the animation can retrigger.
    void this.chipHealth.offsetWidth;
    this.chipHealth.classList.add('is-flash');
  }

  // ───────────────────────── banner ─────────────────────────

  showBanner(title, sub, durationMs = 1800, now = performance.now()) {
    if (!this.banner) return;
    this.bannerTitle.textContent = title;
    this.bannerSub.textContent = sub;
    this.banner.hidden = false;
    this.banner.classList.remove('is-leaving');
    // Restart the entrance animation.
    this.banner.style.animation = 'none';
    void this.banner.offsetWidth;
    this.banner.style.animation = '';
    this._bannerUntil = now + durationMs;
    this._bannerLeaving = false;
  }

  /** Poll from the rAF loop — hides/animates the banner without timers. */
  tick(now) {
    if (this._bannerUntil && !this._bannerLeaving && now >= this._bannerUntil) {
      this._bannerLeaving = true;
      this.banner?.classList.add('is-leaving');
      this._bannerUntil = now + 400;
    } else if (this._bannerLeaving && now >= this._bannerUntil) {
      if (this.banner) this.banner.hidden = true;
      this.banner?.classList.remove('is-leaving');
      this._bannerLeaving = false;
      this._bannerUntil = 0;
    }

    if (this._hullFlashUntil && now >= this._hullFlashUntil) {
      this.chipHealth?.classList.remove('is-flash');
      this._hullFlashUntil = 0;
    }
  }

  // ───────────────────────── modals ─────────────────────────

  showModal(kind, stats) {
    if (!this.modalLayer) return;
    this.modalLayer.hidden = false;
    this.modalVictory.hidden = kind !== 'victory';
    this.modalDefeat.hidden = kind !== 'defeat';
    const prefix = kind === 'victory' ? 'victory' : 'defeat';
    const set = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(v);
    };
    set(`${prefix}-score`, stats.score ?? 0);
    if (kind === 'victory') set('victory-waves', stats.waves ?? 50);
    else set('defeat-wave', stats.wave ?? 1);
    set(`${prefix}-kills`, stats.kills ?? 0);
    this._modalShown = true;
  }

  hideModal() {
    if (this.modalLayer) this.modalLayer.hidden = true;
    this._modalShown = false;
  }

  get isModalShown() {
    return this._modalShown;
  }
}

const TOWER_INDEX = Object.fromEntries(TOWER_TYPES.map((t, i) => [t.id, i]));
const COSTS = Object.fromEntries(TOWER_TYPES.map((t) => [t.id, t.cost]));
