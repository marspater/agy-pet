/**
 * Interactive Pixel Terrarium & Multi-Agent Swarm Engine.
 *
 * Manages:
 * - Main pet roaming, 16-angle mouse gaze tracking, mood animations, animated Codex speech bubbles
 * - Subagent / Swarm companion pets (floating glass nameplates, live mood dots, click-to-open chat)
 * - Bouncing physics treats with dynamic floor contact shadows
 * - Soft radial contact shadows + 4 curated atmospheric backdrops (minimal / desk / garden / night)
 */
(function (scope) {
  const { CodexSpriteSheet, drawProceduralPet } = scope.PetSprites;

  const TREAT_ICONS = ['🍙', '☕', '🍪', '🍜', '🍓', '🧁'];

  const MOOD_DOT_COLORS = {
    working: '#34d399',
    review: '#60a5fa',
    waiting: '#fbbf24',
    jumping: '#c084fc',
    waving: '#f472b6',
    failed: '#f87171',
    sleeping: '#94a3b8',
    idle: '#71717a',
  };

  class PetTerrarium {
    constructor(canvas, { onPatMain, onDoubleClickMain, onHoverMainChange, onEatTreat, onClickCompanion, onOverlayPointerDown, onSpriteLoaded } = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.onPatMain = onPatMain;
      this.onDoubleClickMain = onDoubleClickMain;
      this.onHoverMainChange = onHoverMainChange;
      this.onEatTreat = onEatTreat;
      this.onClickCompanion = onClickCompanion;
      this.onOverlayPointerDown = onOverlayPointerDown;
      this.onSpriteLoaded = onSpriteLoaded;
      this.dragMoved = false;
      this._patClickTimer = null;
      this._hoveredMain = false;

      this.width = 320;
      this.height = 240;
      this.dpr = window.devicePixelRatio || 1;
      this.isDark = true;
      this.scene = 'minimal';
      this.overlayMode = false;
      this.overlaySize = 'medium';
      this.overlayBackdrop = false;
      this.edgePeek = { side: '', tucked: false, strip: 84, progress: 0 };
      this.petScale = 1.0;
      this.hostBg = '';
      this.suppressActivityBubble = false;

      this.spriteCache = new Map(); // petId -> CodexSpriteSheet
      this.singleImageCache = new Map(); // petId -> { img, loaded, error }
      this.sceneImages = new Map(); // sceneKey -> { img, ready, failed }
      this.petsById = new Map();
      this.hasHydratedPet = false;
      this.hasHydratedCompanions = false;

      // Main pet physics state
      this.main = {
        petId: 'builtin:mochi',
        x: null,
        y: 180,
        vx: 0,
        facing: 1,
        targetX: null,
        roamCooldown: 2.2,
        liveMood: 'idle',
        overrideMood: null,
        transientMood: null,
        transientUntil: 0,
        bubbleText: '',
        bubbleUntil: 0,
        bubbleStartSec: 0,
        lastBubbleKey: '',
        activity: '',
      };

      // Subagent / Swarm companion actors
      this.companions = [];
      this.hoveredCompanion = null;

      // Interactive entities
      this.treats = [];
      this.particles = [];
      this.ambient = [];

      this.pointer = { x: 0, y: 0, inside: false, globalActive: false, lastMoveSec: -10, lastGazeIdx: -1 };
      this.timeSec = 0;
      this.lastTs = 0;
      this.rafId = null;

      this.#bindEvents();
      this.#initAmbient();
      this.resize();
      this.start();
    }

    #initAmbient() {
      this.ambient = [];
      for (let i = 0; i < 28; i++) {
        this.ambient.push({
          x: Math.random(),
          y: Math.random(),
          s: 0.55 + Math.random() * 1.35,
          phase: Math.random() * Math.PI * 2,
          speed: 0.018 + Math.random() * 0.036,
          tilt: Math.random() * Math.PI,
        });
      }
    }

    #bindEvents() {
      this.canvas.addEventListener('pointermove', (e) => {
        const r = this.canvas.getBoundingClientRect();
        const nx = e.clientX - r.left;
        const ny = e.clientY - r.top;
        if (Math.hypot(nx - this.pointer.x, ny - this.pointer.y) >= 1.5) {
          this.pointer.lastMoveSec = this.timeSec;
        }
        this.pointer.x = nx;
        this.pointer.y = ny;
        this.pointer.inside = true;
        this.hoveredCompanion = this.#hitTestCompanion(this.pointer.x, this.pointer.y);
        const hitMain = !this.hoveredCompanion && this.#hitTestMain(this.pointer.x, this.pointer.y);
        if (hitMain !== this._hoveredMain) {
          this._hoveredMain = hitMain;
          this.onHoverMainChange?.(hitMain);
        }
        this.canvas.style.cursor = this.hoveredCompanion || hitMain ? 'pointer' : 'default';
      });

      this.canvas.addEventListener('pointerleave', () => {
        this.pointer.inside = false;
        this.hoveredCompanion = null;
        if (this._hoveredMain) {
          this._hoveredMain = false;
          this.onHoverMainChange?.(false);
        }
        this.canvas.style.cursor = 'default';
      });

      this.canvas.addEventListener('pointerdown', (e) => {
        if (e.button === 0 && this.overlayMode) {
          this.dragMoved = false;
          this.onOverlayPointerDown?.(e);
        }
      });

      this.canvas.addEventListener('dblclick', (e) => {
        if (this.dragMoved) return;
        const r = this.canvas.getBoundingClientRect();
        const cx = e.clientX - r.left;
        const cy = e.clientY - r.top;
        if (this.#hitTestMain(cx, cy)) {
          clearTimeout(this._patClickTimer);
          this._patClickTimer = null;
          this.triggerTransient('jumping', 0.9, '');
          this.spawnHaloParticles(this.main.x, this.mainFootY() - 78, 'sparkle', 4);
          this.onDoubleClickMain?.();
        }
      });

      this.canvas.addEventListener('click', (e) => {
        if (this.dragMoved) {
          this.dragMoved = false;
          return;
        }
        const r = this.canvas.getBoundingClientRect();
        const cx = e.clientX - r.left;
        const cy = e.clientY - r.top;

        // 1. Check companion click FIRST -> jump to subagent conversation
        const sub = this.#hitTestCompanion(cx, cy);
        if (sub) {
          this.spawnParticles(sub.x, this.floorY() - 32, '✦', 3);
          this.onClickCompanion?.(sub);
          return;
        }

        // 2. Check main pet click -> pat (briefly debounced so double-click jumps cleanly without fake pat)
        if (this.#hitTestMain(cx, cy)) {
          clearTimeout(this._patClickTimer);
          this._patClickTimer = setTimeout(() => {
            this._patClickTimer = null;
            this.triggerPat();
            this.onPatMain?.();
          }, 210);
          return;
        }

        // 3. Clicking empty floor nudges pet to walk over
        if (!this.overlayMode && this.effectiveMainMood() === 'idle') {
          this.main.targetX = Math.max(46, Math.min(this.width - 46, cx));
          this.main.roamCooldown = 3.5;
        }
      });
    }

    markDragged() {
      this.dragMoved = true;
    }

    floorY() {
      if (this.overlayMode) return Math.round(this.height * 0.91);
      return Math.round(this.height * 0.72);
    }

    mainFootY() {
      if (this.overlayMode) return this.floorY() + 4;
      return Math.min(this.height - 16, this.floorY() + Math.round(this.height * 0.13));
    }

    mainScale() {
      const pet = this.petsById.get(this.main.petId);
      const sc = this.petScale || 1.0;
      if (this.overlayMode) {
        if (pet?.kind === 'spritesheet') {
          const desired = 146 * sc;
          const targetH = Math.min(desired, this.height * 0.94);
          return targetH / 208;
        }
        if (pet?.kind === 'single_image') {
          const desired = 128 * sc;
          return Math.min(desired, this.height * 0.86) / 140;
        }
        return Math.min(2.15, Math.max(0.7, 1.24 * sc));
      }
      const compact = this.height < 210 || this.width < 260;
      if (pet?.kind === 'spritesheet') {
        const base = compact
          ? Math.min(104, this.height * 0.60)
          : Math.min(276, Math.max(156, Math.min(this.height * 0.45, this.width * 0.34)));
        const targetH = Math.min(this.height * 0.88, Math.max(66, base * sc));
        return targetH / 208;
      }
      if (pet?.kind === 'single_image') {
        const base = compact
          ? Math.min(92, this.height * 0.56)
          : Math.min(220, Math.max(132, Math.min(this.height * 0.40, this.width * 0.30)));
        return Math.min(this.height * 0.82, Math.max(56, base * sc)) / 140;
      }
      const baseProc = compact
        ? 0.86
        : Math.min(2.05, Math.max(0.95, Math.min(this.height / 240, this.width / 320)));
      return Math.min(2.35, Math.max(0.58, baseProc * sc));
    }

    setSuppressActivityBubble(on) {
      this.suppressActivityBubble = Boolean(on);
    }

    setOverlayMode(on, size = 'medium', scale = null) {
      this.overlayMode = Boolean(on);
      if (size) this.overlaySize = size;
      if (Number.isFinite(Number(scale))) {
        this.setScale(Number(scale));
      } else if (size) {
        this.setOverlaySize(size);
      }
      this.main.x = this.width * 0.5;
      this.resize();
    }

    setScale(scale) {
      const n = Number(scale);
      if (!Number.isFinite(n)) return;
      this.petScale = Math.round(Math.min(1.65, Math.max(0.6, n)) * 100) / 100;
      this.overlaySize = this.petScale < 0.88 ? 'small' : (this.petScale > 1.15 ? 'large' : 'medium');
    }

    setOverlaySize(size) {
      if (size === 'small') this.setScale(0.78);
      else if (size === 'large') this.setScale(1.26);
      else if (size === 'medium') this.setScale(1.0);
    }

    setGlobalPointer(localX, localY) {
      if (Math.hypot(localX - this.pointer.x, localY - this.pointer.y) >= 4) {
        this.pointer.lastMoveSec = this.timeSec;
      }
      this.pointer.x = localX;
      this.pointer.y = localY;
      this.pointer.globalActive = true;
    }

    getMainHitbox() {
      const fy = this.mainFootY();
      const pet = this.petsById.get(this.main.petId);
      const scale = this.mainScale();
      const h = pet?.kind === 'spritesheet'
        ? Math.round(188 * scale)
        : pet?.kind === 'single_image'
          ? Math.round(140 * scale)
          : Math.round(78 * scale);
      const w = pet?.kind === 'spritesheet'
        ? Math.round(118 * scale)
        : pet?.kind === 'single_image'
          ? Math.round(126 * scale)
          : Math.round(74 * scale);
      return {
        x: Math.max(0, Math.round(this.main.x - w / 2)),
        y: Math.max(0, Math.round(fy - h)),
        w,
        h: Math.min(this.height, h + 10),
      };
    }

    // Top of the drawn pet; the built-in sprites are about 20 units shorter than their hitbox.
    getMainHeadY() {
      const kind = this.petsById.get(this.main.petId)?.kind;
      const slack = kind === 'spritesheet' || kind === 'single_image' ? 0 : 20 * this.mainScale();
      return Math.round(this.getMainHitbox().y + slack);
    }

    #hitTestMain(px, py) {
      const hb = this.getMainHitbox();
      return px >= hb.x && px <= hb.x + hb.w && py >= hb.y && py <= hb.y + hb.h;
    }

    getOverlayBackdropRect() {
      if (!this.overlayMode || !this.overlayBackdrop) return null;
      const sc = this.petScale || 1.0;
      const hasComps = this.#visibleCompanions().length > 0;
      const fy = this.mainFootY();
      const cardW = Math.min(this.width - 18, Math.round((hasComps ? 274 : 204) * sc));
      const cardH = Math.min(this.height - 8, Math.round(136 * sc));
      const x = Math.round((this.width - cardW) * 0.5);
      const bottom = Math.min(this.height - 4, fy + Math.round(6 * sc));
      const y = Math.max(4, bottom - cardH);
      const r = Math.round(Math.min(20, Math.max(12, 16 * sc)));
      return { x, y, w: cardW, h: Math.max(40, bottom - y), r };
    }

    setOverlayBackdrop(enabled) {
      this.overlayBackdrop = Boolean(enabled);
    }

    setEdgePeek(side, tucked, strip = 84) {
      this.edgePeek.side = side === 'left' || side === 'right' ? side : '';
      this.edgePeek.tucked = Boolean(this.edgePeek.side && tucked);
      if (Number.isFinite(Number(strip)) && Number(strip) > 30) {
        this.edgePeek.strip = Number(strip);
      }
      if (!this.edgePeek.side) {
        this.edgePeek.progress = 0;
      }
    }

    #companionSlotLayout(index) {
      const compact = this.width < 355 || this.overlayMode;
      // Keep companions firmly ON the floor surface in sidecar mode (never floating above horizon!)
      const slots = this.overlayMode
        ? [
            { xFrac: 0.16, yOff: -6 },
            { xFrac: 0.84, yOff: -6 },
          ]
        : (compact
            ? [
                { xFrac: 0.16, yOff: 14 },
                { xFrac: 0.84, yOff: 14 },
              ]
            : [
                { xFrac: 0.14, yOff: 18 },
                { xFrac: 0.86, yOff: 18 },
                { xFrac: 0.29, yOff: 8 },
                { xFrac: 0.71, yOff: 8 },
              ]);
      const s = slots[index % slots.length];
      return {
        homeX: Math.max(32, Math.min(this.width - 32, this.width * s.xFrac)),
        yOff: s.yOff,
        scale: compact ? 0.50 : (index >= 2 ? 0.52 : 0.58),
      };
    }

    #visibleCompanions() {
      const cap = (this.width < 355 || this.overlayMode) ? 2 : 4;
      return this.companions.slice(0, cap);
    }

    #hitTestCompanion(px, py) {
      const fy = this.floorY();
      for (const c of this.#visibleCompanions()) {
        const cy = fy + (c.yOff ?? -16);
        const pillHalfW = c._pillW ? c._pillW / 2 + 4 : 44;
        if (Math.abs(px - c.x) <= Math.max(30, pillHalfW) && py >= cy - 56 && py <= cy + 24) {
          return c;
        }
      }
      return null;
    }

    resize() {
      const r = this.canvas.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const wasInit = this.main.x === null;
      this.width = r.width;
      this.height = r.height;
      this.dpr = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = Math.round(this.width * this.dpr);
      this.canvas.height = Math.round(this.height * this.dpr);
      this.main.x = wasInit
        ? this.width * 0.5
        : Math.max(46, Math.min(this.width - 46, this.main.x));
      this.main.y = this.mainFootY();
      for (let i = 0; i < this.companions.length; i++) {
        const layout = this.#companionSlotLayout(i);
        this.companions[i].homeX = layout.homeX;
        this.companions[i].yOff = layout.yOff;
        this.companions[i].scale = layout.scale;
        this.companions[i].x = layout.homeX;
      }
    }

    setTheme(isDark, hostBg = '') {
      this.isDark = Boolean(isDark);
      this.hostBg = hostBg || '';
    }

    setScene(scene) {
      this.scene = scene || 'minimal';
    }

    setPetsCatalog(pets, tokenUrlFn) {
      this.petsById.clear();
      const now = Date.now();
      for (const cache of [this.spriteCache, this.singleImageCache]) {
        for (const [id, rec] of cache) {
          const url = (pets || []).find((p) => p.id === id)?.sheetUrl;
          const replaced = rec.sheetUrl !== url; // re-hatched under the same id, or deleted
          if (replaced || (rec.error && now - rec.requestedAt > 5000)) cache.delete(id);
        }
      }
      for (const p of pets || []) {
        this.petsById.set(p.id, p);
        if (p.kind === 'spritesheet' && !this.spriteCache.has(p.id)) {
          this.spriteCache.set(
            p.id,
            new CodexSpriteSheet(p, tokenUrlFn(p.sheetUrl), () => {
              this.onSpriteLoaded?.(p.id);
            })
          );
          Object.assign(this.spriteCache.get(p.id), { requestedAt: now, sheetUrl: p.sheetUrl });
        } else if (p.kind === 'single_image' && !this.singleImageCache.has(p.id)) {
          const img = new Image();
          const rec = { img, loaded: false, error: false, requestedAt: now, sheetUrl: p.sheetUrl };
          img.onload = () => {
            rec.loaded = true;
            this.onSpriteLoaded?.(p.id);
          };
          img.onerror = () => { rec.error = true; };
          img.src = tokenUrlFn(p.sheetUrl);
          this.singleImageCache.set(p.id, rec);
        }
      }
    }

    /**
     * Render a crisp HiDPI thumbnail of any pet (Codex spritesheet or procedural pixel art)
     * onto a small preview canvas inside the Wardrobe gallery.
     */
    renderPetThumbnail(targetCanvas, petMeta) {
      if (!targetCanvas || !petMeta) return;
      const cssW = 64;
      const cssH = 64;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (targetCanvas.width !== Math.round(cssW * dpr)) {
        targetCanvas.width = Math.round(cssW * dpr);
        targetCanvas.height = Math.round(cssH * dpr);
      }
      const ctx = targetCanvas.getContext('2d');
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cssW, cssH);

      if (petMeta.kind === 'spritesheet') {
        const sheet = this.spriteCache.get(petMeta.id);
        if (sheet && sheet.loaded && !sheet.error) {
          const scale = 60 / Math.max(1, sheet.cellH);
          sheet.draw(ctx, {
            x: cssW / 2,
            y: cssH - 2,
            scale,
            state: 'idle',
            timeSec: 0,
            gazeAngle: null,
          });
          ctx.restore();
          return;
        }
      }

      if (petMeta.kind === 'single_image') {
        const rec = this.singleImageCache.get(petMeta.id);
        if (rec && rec.loaded && !rec.error && rec.img.naturalWidth > 0) {
          const ar = rec.img.naturalWidth / Math.max(1, rec.img.naturalHeight);
          let dw = 54;
          let dh = 54;
          if (ar >= 1) dh = 54 / ar;
          else dw = 54 * ar;
          ctx.imageSmoothingEnabled = rec.img.naturalWidth > 256;
          ctx.drawImage(rec.img, (cssW - dw) / 2, cssH - dh - 4, dw, dh);
          ctx.restore();
          return;
        }
      }

      drawProceduralPet(ctx, {
        species: petMeta.species || 'cat',
        x: cssW / 2,
        y: cssH - 8,
        scale: 0.74,
        state: 'idle',
        facing: 1,
        timeSec: 0,
      });
      ctx.restore();
    }

    /**
     * Render a crisp 22x22 CSS (44x44 Retina) head/portrait avatar for Mini Capsule mode.
     */
    renderMiniAvatar(targetCanvas, petMeta) {
      if (!targetCanvas || !petMeta) return;
      const cssW = 22;
      const cssH = 22;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (targetCanvas.width !== Math.round(cssW * dpr)) {
        targetCanvas.width = Math.round(cssW * dpr);
        targetCanvas.height = Math.round(cssH * dpr);
      }
      const ctx = targetCanvas.getContext('2d');
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cssW, cssH);

      if (petMeta.kind === 'spritesheet') {
        const sheet = this.spriteCache.get(petMeta.id);
        if (sheet && sheet.loaded && !sheet.error) {
          const scale = 30 / Math.max(1, sheet.cellH);
          sheet.draw(ctx, {
            x: cssW / 2,
            y: cssH + 8,
            scale,
            state: 'idle',
            timeSec: 0,
            gazeAngle: null,
          });
          ctx.restore();
          return;
        }
      }

      if (petMeta.kind === 'single_image') {
        const rec = this.singleImageCache.get(petMeta.id);
        if (rec && rec.loaded && !rec.error && rec.img.naturalWidth > 0) {
          const ar = rec.img.naturalWidth / Math.max(1, rec.img.naturalHeight);
          let dw = 20;
          let dh = 20;
          if (ar >= 1) dh = 20 / ar;
          else dw = 20 * ar;
          ctx.drawImage(rec.img, (cssW - dw) / 2, (cssH - dh) / 2, dw, dh);
          ctx.restore();
          return;
        }
      }

      drawProceduralPet(ctx, {
        species: petMeta.species || 'cat',
        x: cssW / 2,
        y: cssH - 1,
        scale: 0.34,
        state: 'idle',
        facing: 1,
        timeSec: 0,
      });
      ctx.restore();
    }

    setActivePet(petId, { silent = false } = {}) {
      const isFirst = !this.hasHydratedPet;
      this.hasHydratedPet = true;
      if (this.main.petId !== petId) {
        this.main.petId = petId;
        if (!isFirst && !silent) {
          this.triggerTransient('waving', 2.2, scope.PetI18n?.pick('bubblePat') || 'Ready');
          this.spawnHaloParticles(this.main.x, this.mainFootY() - 62, 'sparkle', 5);
        }
      }
    }

    setLiveMood(mood, activity = '') {
      const prev = this.main.liveMood;
      this.main.liveMood = mood || 'idle';
      this.main.activity = activity || '';
      if (this.hasHydratedPet && mood !== prev && mood === 'jumping') {
        this.spawnHaloParticles(this.main.x, this.mainFootY() - 72, 'sparkle', 6);
      } else if (this.hasHydratedPet && mood !== prev && mood === 'waving') {
        this.spawnHaloParticles(this.main.x, this.mainFootY() - 68, 'sparkle', 4);
      }
    }

    setOverrideMood(mood) {
      this.main.overrideMood = mood || null;
      if (mood) {
        this.main.targetX = null;
      }
    }

    syncCompanions(list) {
      const existing = new Map(this.companions.map((c) => [c.conversationId, c]));
      const next = [];
      const ordered = [...(list || [])].sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)));
      const n = ordered.length;
      for (let i = 0; i < n; i++) {
        const item = ordered[i];
        const prev = existing.get(item.conversationId);
        const layout = this.#companionSlotLayout(i);
        if (prev) {
          prev.role = item.role;
          prev.mood = item.mood || 'idle';
          prev.activity = item.activity || '';
          prev.active = Boolean(item.active);
          prev.homeX = layout.homeX;
          prev.yOff = layout.yOff;
          prev.scale = layout.scale;
          next.push(prev);
        } else {
          next.push({
            conversationId: item.conversationId,
            role: item.role,
            petId: item.petId || 'builtin:bibo',
            mood: item.mood || 'idle',
            activity: item.activity || '',
            active: Boolean(item.active),
            homeX: layout.homeX,
            yOff: layout.yOff,
            scale: layout.scale,
            x: layout.homeX,
            targetX: null,
            facing: layout.homeX < this.width * 0.5 ? 1 : -1,
            roamCd: 1.5 + Math.random() * 3,
          });
          if (this.hasHydratedCompanions) {
            this.spawnHaloParticles(layout.homeX, this.floorY() + layout.yOff - 32, 'sparkle', 3);
          }
        }
      }
      this.hasHydratedCompanions = true;
      this.companions = next;
    }

    triggerTransient(mood, durationSec, bubbleText = '') {
      this.main.transientMood = mood;
      this.main.transientUntil = this.timeSec + durationSec;
      if (bubbleText) {
        this.main.bubbleText = bubbleText;
        this.main.bubbleStartSec = this.timeSec;
        this.main.bubbleUntil = this.timeSec + Math.max(2.4, durationSec);
      }
    }

    triggerPat() {
      const msg = scope.PetI18n?.pick('bubblePat') || 'Hehe ♡';
      this.triggerTransient('waving', 2.2, msg);
      this.spawnHaloParticles(this.main.x, this.mainFootY() - 78, 'heart', 5);
    }

    dropTreat() {
      const x = 44 + Math.random() * Math.max(40, this.width - 88);
      const icon = TREAT_ICONS[Math.floor(Math.random() * TREAT_ICONS.length)];
      this.treats.push({
        x,
        y: 28,
        vx: (Math.random() - 0.5) * 65,
        vy: -30,
        icon,
        eaten: false,
      });
    }

    spawnParticles(x, y, kind = 'sparkle', count = 4) {
      this.spawnHaloParticles(x, y, kind === '♡' ? 'heart' : 'sparkle', count);
    }

    spawnHaloParticles(x, y, kind = 'sparkle', count = 4) {
      for (let i = 0; i < count; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const offsetX = side * (22 + Math.random() * 20);
        const offsetY = (Math.random() - 0.6) * 20;
        this.particles.push({
          x: x + offsetX,
          y: y + offsetY,
          vx: side * (12 + Math.random() * 18),
          vy: -26 - Math.random() * 24,
          kind,
          size: 3.2 + Math.random() * 1.8,
          life: 0,
          maxLife: 0.95 + Math.random() * 0.4,
        });
      }
    }

    effectiveMainMood() {
      if (this.main.overrideMood) return this.main.overrideMood;
      if (this.main.transientMood && this.timeSec < this.main.transientUntil) {
        return this.main.transientMood;
      }
      return this.main.liveMood || 'idle';
    }

    start() {
      if (this.rafId) return;
      const tick = (ts) => {
        if (!this.lastTs) this.lastTs = ts;
        const dt = Math.min(0.05, (ts - this.lastTs) / 1000);
        this.lastTs = ts;
        this.timeSec += dt;
        this.#update(dt);
        this.#render();
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    stop() {
      if (this.rafId) cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    #update(dt) {
      const fy = this.mainFootY();
      this.main.y = fy;

      // Smoothly interpolate edge-peek tucked progress (0 = standing upright, 1 = peeking sideways from edge)
      const targetPeek = (this.overlayMode && this.edgePeek.side && this.edgePeek.tucked) ? 1 : 0;
      const diffPeek = targetPeek - this.edgePeek.progress;
      if (Math.abs(diffPeek) < 0.004) {
        this.edgePeek.progress = targetPeek;
      } else {
        this.edgePeek.progress += diffPeek * Math.min(1, dt * 11);
      }

      // 1. Update bouncing treats
      for (const tr of this.treats) {
        tr.vy += 420 * dt;
        tr.x += tr.vx * dt;
        tr.y += tr.vy * dt;
        if (tr.x < 24) { tr.x = 24; tr.vx = Math.abs(tr.vx) * 0.6; }
        if (tr.x > this.width - 24) { tr.x = this.width - 24; tr.vx = -Math.abs(tr.vx) * 0.6; }
        if (tr.y >= fy - 6) {
          tr.y = fy - 6;
          tr.vy = -Math.abs(tr.vy) * 0.45;
          tr.vx *= 0.78;
          if (Math.abs(tr.vy) < 18) tr.vy = 0;
        }
      }

      // 2. Main pet movement
      const activeTreat = this.treats.find((tr) => !tr.eaten);
      const baseMood = this.effectiveMainMood();

      if (activeTreat && !this.main.overrideMood) {
        const dx = activeTreat.x - this.main.x;
        if (Math.abs(dx) < 22 && Math.abs(activeTreat.y - (fy - 6)) < 36) {
          activeTreat.eaten = true;
          const msg = scope.PetI18n?.pick('bubbleFeed') || 'Yum!';
          this.triggerTransient('jumping', 2.2, msg);
          this.spawnParticles(activeTreat.x, fy - 42, '♡', 5);
          this.onEatTreat?.();
        } else {
          const speed = 130;
          const stepX = Math.sign(dx) * Math.min(Math.abs(dx), speed * dt);
          this.main.x += stepX;
          this.main.facing = dx >= 0 ? 1 : -1;
          this.main.vx = stepX / Math.max(0.001, dt);
        }
      } else if (baseMood === 'idle') {
        if (this.overlayMode) {
          const homeX = this.width * 0.5;
          const dx = homeX - this.main.x;
          if (Math.abs(dx) > 2) {
            const stepX = Math.sign(dx) * Math.min(Math.abs(dx), 64 * dt);
            this.main.x += stepX;
            this.main.facing = dx >= 0 ? 1 : -1;
            this.main.vx = stepX / Math.max(0.001, dt);
          } else {
            this.main.x = homeX;
            this.main.vx = 0;
          }
        } else if (this.main.targetX !== null) {
          const dx = this.main.targetX - this.main.x;
          if (Math.abs(dx) < 4) {
            this.main.targetX = null;
            this.main.vx = 0;
            this.main.roamCooldown = 3 + Math.random() * 4;
          } else {
            const speed = 58;
            const stepX = Math.sign(dx) * Math.min(Math.abs(dx), speed * dt);
            this.main.x += stepX;
            this.main.facing = dx >= 0 ? 1 : -1;
            this.main.vx = stepX / Math.max(0.001, dt);
          }
        } else {
          this.main.vx = 0;
          this.main.roamCooldown -= dt;
          if (this.main.roamCooldown <= 0 && !this.pointer.inside) {
            this.main.targetX = 54 + Math.random() * Math.max(30, this.width - 108);
            this.main.roamCooldown = 4 + Math.random() * 5;
          }
        }
      } else {
        this.main.vx = 0;
      }

      this.treats = this.treats.filter((tr) => !tr.eaten);

      // 3. Companion subagent pets gentle roaming strictly within wing slot
      for (const c of this.companions) {
        const home = c.homeX ?? c.x;
        const roamSpan = this.width < 310 ? 8 : 14;
        if (c.mood === 'idle') {
          if (c.targetX !== null) {
            const dx = c.targetX - c.x;
            if (Math.abs(dx) < 2) {
              c.targetX = null;
              c.roamCd = 3 + Math.random() * 4;
            } else {
              c.x += Math.sign(dx) * Math.min(Math.abs(dx), 26 * dt);
              c.facing = dx >= 0 ? 1 : -1;
            }
          } else {
            c.roamCd -= dt;
            if (c.roamCd <= 0) {
              c.targetX = home + (Math.random() * 2 - 1) * roamSpan;
              c.roamCd = 3 + Math.random() * 5;
            }
          }
        } else {
          const dx = home - c.x;
          if (Math.abs(dx) > 1) {
            c.x += Math.sign(dx) * Math.min(Math.abs(dx), 40 * dt);
          }
          c.facing = home < this.width * 0.5 ? 1 : -1;
        }
        c.x = Math.max(24, Math.min(this.width - 24, c.x));
      }

      // 4. Particles
      for (const p of this.particles) {
        p.life += dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 32 * dt;
      }
      this.particles = this.particles.filter((p) => p.life < p.maxLife);
    }

    // -----------------------------------------------------------------------
    // Curated Pixel-Art Scene Loader + Live Pixel Atmospheric Effects
    // -----------------------------------------------------------------------
    #getSceneArtImage(key) {
      if (!key) return null;
      let rec = this.sceneImages.get(key);
      if (!rec) {
        const img = new Image();
        rec = { img, ready: false, failed: false };
        img.onload = () => { rec.ready = true; };
        img.onerror = () => { rec.failed = true; };
        img.src = `/scenes/${key}.jpg`;
        this.sceneImages.set(key, rec);
      }
      return rec.ready && !rec.failed && rec.img.naturalWidth > 0 ? rec.img : null;
    }

    #drawPixelArtScene(ctx, img, sceneKey, w = this.width, h = this.height, fy = this.floorY()) {
      const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
      const canvasRatio = w / Math.max(1, h);

      // Horizon-anchored aspect-fill so the ~70% room horizon aligns cleanly with floorY (72%)
      let dw, dh, dx, dy;
      if (canvasRatio > imgRatio) {
        dw = w;
        dh = w / imgRatio;
        dx = 0;
        dy = Math.min(0, Math.max(h - dh, fy - dh * 0.70));
      } else {
        dh = h;
        dw = h * imgRatio;
        dx = (w - dw) * 0.5;
        dy = 0;
      }

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, Math.round(dx), Math.round(dy), Math.round(dw), Math.round(dh));
      ctx.restore();

      // Gentle twilight veil if viewing daytime garden under dark IDE theme
      if (sceneKey === 'garden' && this.isDark) {
        ctx.fillStyle = 'rgba(18, 16, 36, 0.30)';
        ctx.fillRect(0, 0, w, h);
      }

      // Live crisp pixel-art atmospheric overlay per scene
      if (sceneKey === 'desk-light' || sceneKey === 'desk-dark') {
        const isDarkDesk = sceneKey === 'desk-dark';
        const isActive = this.main.liveMood === 'working' || this.main.liveMood === 'review';

        // Subtle breathing ambient glow near center-back desk monitors when agent is actively coding
        if (isActive) {
          const pulse = 0.05 + 0.04 * Math.sin(this.timeSec * 3.0);
          const gx = w * 0.48;
          const gy = fy * 0.66;
          const mg = ctx.createRadialGradient(gx, gy, 8, gx, gy, Math.min(w * 0.28, 220));
          mg.addColorStop(0, isDarkDesk ? `rgba(56, 189, 248, ${(pulse * 1.6).toFixed(3)})` : `rgba(96, 165, 250, ${pulse.toFixed(3)})`);
          mg.addColorStop(1, 'rgba(56, 189, 248, 0)');
          ctx.fillStyle = mg;
          ctx.fillRect(0, 0, w, fy + 24);
        }

        // Crisp 2x2 / 3x3 pixel sunlight / lamplight dust motes drifting gently
        for (const a of this.ambient.slice(0, 16)) {
          const px = Math.round(((a.x * w + Math.sin(this.timeSec * 0.6 + a.phase) * 10) % w + w) % w);
          const py = Math.round(((a.y * (fy + 16) + this.timeSec * (3.5 + a.s * 1.5)) % Math.max(60, fy + 16)));
          const alpha = 0.16 + 0.24 * Math.abs(Math.sin(this.timeSec * 1.0 + a.phase));
          const sz = a.s > 1.45 ? 3 : 2;
          ctx.fillStyle = isDarkDesk
            ? `rgba(254, 240, 138, ${(alpha * 0.8).toFixed(3)})`
            : `rgba(255, 251, 224, ${alpha.toFixed(3)})`;
          ctx.fillRect(px, py, sz, sz);
        }
      } else if (sceneKey === 'garden') {
        // Tumbling crisp pixel sakura petals drifting across the courtyard
        for (const a of this.ambient.slice(0, 22)) {
          const px = Math.round((((a.x * w + this.timeSec * (16 * a.s) + Math.sin(this.timeSec * 1.5 + a.phase) * 14) % (w + 24)) + (w + 24)) % (w + 24) - 12);
          const py = Math.round(((a.y * h + this.timeSec * (12 * a.s)) % Math.max(60, h)));
          const flip = Math.sin(this.timeSec * 3.2 + a.phase) > 0;
          ctx.fillStyle = a.s > 1.35 ? 'rgba(255, 228, 240, 0.92)' : 'rgba(249, 168, 212, 0.88)';
          ctx.fillRect(px, py, flip ? 4 : 3, flip ? 2 : 3);
          ctx.fillStyle = 'rgba(244, 114, 182, 0.72)';
          ctx.fillRect(px + 1, py + 1, 2, 1);
        }
      } else if (sceneKey === 'night') {
        // Twinkling crisp 2x2 pixel stars in the upper night sky
        for (const a of this.ambient) {
          if (a.y > 0.44) continue;
          const tw = Math.pow(Math.abs(Math.sin(this.timeSec * 1.4 + a.phase)), 2.2);
          if (tw < 0.2) continue;
          const px = Math.round(a.x * w);
          const py = Math.round(a.y * fy + 8);
          ctx.fillStyle = `rgba(241, 245, 255, ${(tw * 0.9).toFixed(2)})`;
          ctx.fillRect(px, py, 2, 2);
          if (tw > 0.75 && a.s > 1.45) {
            ctx.fillStyle = `rgba(191, 219, 254, ${(tw * 0.45).toFixed(2)})`;
            ctx.fillRect(px - 2, py, 6, 2);
            ctx.fillRect(px, py - 2, 2, 6);
          }
        }

        // Occasional crisp pixel shooting star
        const meteorPhase = (this.timeSec * 0.16) % 1;
        if (meteorPhase < 0.12) {
          const p = meteorPhase / 0.12;
          const sx = Math.round(w * 0.18 + p * w * 0.36);
          const sy = Math.round(18 + p * Math.min(84, fy * 0.22));
          for (let step = 0; step < 8; step++) {
            const a = ((1 - p) * (1 - step / 8) * 0.85).toFixed(2);
            ctx.fillStyle = `rgba(255, 255, 255, ${a})`;
            ctx.fillRect(sx - step * 4, sy - step * 2, 3, 2);
          }
        }
      }

      // Subtle bottom gradient edge so the HUD bar blends cleanly over pixel floor
      const footShade = ctx.createLinearGradient(0, h - 28, 0, h);
      footShade.addColorStop(0, 'rgba(0, 0, 0, 0)');
      footShade.addColorStop(1, this.isDark ? 'rgba(0, 0, 0, 0.22)' : 'rgba(0, 0, 0, 0.08)');
      ctx.fillStyle = footShade;
      ctx.fillRect(0, h - 28, w, 28);
    }

    // -----------------------------------------------------------------------
    // Curated Atmospheric Backdrops (Studio / Desk / Sakura / Night)
    // Scales gracefully from narrow 280px sidebars to full-width 1000px+ panes
    // -----------------------------------------------------------------------
    #renderBackdrop(ctx, w = this.width, h = this.height, fy = this.floorY()) {
      const s = Math.min(1.85, Math.max(0.68, Math.min(w / 480, h / 360)));

      // Use high-detail Nano Banana pixel-art backgrounds for desk / garden / night
      const artKey =
        this.scene === 'desk'
          ? (this.isDark ? 'desk-dark' : 'desk-light')
          : this.scene === 'garden'
            ? 'garden'
            : this.scene === 'night'
              ? 'night'
              : '';
      if (artKey) {
        const artImg = this.#getSceneArtImage(artKey);
        if (artImg) {
          this.#drawPixelArtScene(ctx, artImg, artKey, w, h, fy);
          return;
        }
      }

      if (this.scene === 'minimal') {
        // Codex Studio: seamless IDE-integrated neutral stage with architectural depth
        ctx.fillStyle = this.hostBg || (this.isDark ? '#121214' : '#fafafa');
        ctx.fillRect(0, 0, w, h);

        // Soft overhead arch spotlight
        const glow = ctx.createRadialGradient(w * 0.5, fy * 0.52, 12, w * 0.5, fy * 0.65, Math.max(w * 0.55, 220));
        if (this.isDark) {
          glow.addColorStop(0, 'rgba(255, 255, 255, 0.055)');
          glow.addColorStop(0.55, 'rgba(255, 255, 255, 0.018)');
          glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
        } else {
          glow.addColorStop(0, 'rgba(15, 23, 42, 0.036)');
          glow.addColorStop(0.55, 'rgba(15, 23, 42, 0.012)');
          glow.addColorStop(1, 'rgba(15, 23, 42, 0)');
        }
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, w, h);

        // Subtle recessed studio arch on larger panes
        if (w >= 420 && h >= 280) {
          const archW = Math.min(w * 0.46, 360);
          const archH = Math.min(fy * 0.72, 260);
          const ax = (w - archW) / 2;
          const ay = fy - archH;
          ctx.strokeStyle = this.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.045)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(ax, fy);
          ctx.lineTo(ax, ay + archW * 0.35);
          ctx.arc(w / 2, ay + archW * 0.35, archW / 2, Math.PI, 0, false);
          ctx.lineTo(ax + archW, fy);
          ctx.stroke();
        }

        // Subtle architectural surface floor
        const floorGrad = ctx.createLinearGradient(0, fy, 0, h);
        if (this.isDark) {
          floorGrad.addColorStop(0, 'rgba(255, 255, 255, 0.035)');
          floorGrad.addColorStop(1, 'rgba(0, 0, 0, 0.18)');
        } else {
          floorGrad.addColorStop(0, 'rgba(0, 0, 0, 0.028)');
          floorGrad.addColorStop(1, 'rgba(0, 0, 0, 0.055)');
        }
        ctx.fillStyle = floorGrad;
        ctx.fillRect(0, fy, w, h - fy);

        // Soft studio rug under walking area
        const rugW = Math.min(w * 0.62, 520);
        const rugH = Math.max(22, (h - fy) * 0.48);
        ctx.fillStyle = this.isDark ? 'rgba(255,255,255,0.025)' : 'rgba(15,23,42,0.03)';
        ctx.beginPath();
        ctx.ellipse(w * 0.5, fy + (h - fy) * 0.46, rugW / 2, rugH / 2, 0, 0, Math.PI * 2);
        ctx.fill();

        // Delicate fading hairline horizon
        const lineGrad = ctx.createLinearGradient(0, 0, w, 0);
        const lineCol = this.isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.08)';
        lineGrad.addColorStop(0, 'transparent');
        lineGrad.addColorStop(0.12, lineCol);
        lineGrad.addColorStop(0.88, lineCol);
        lineGrad.addColorStop(1, 'transparent');
        ctx.fillStyle = lineGrad;
        ctx.fillRect(0, fy, w, 1);

        // Quiet floating ambient motes
        for (const a of this.ambient.slice(0, 14)) {
          const driftY = ((a.y * (fy - 24) - this.timeSec * 5 * a.s) % Math.max(40, fy - 24) + (fy - 24)) % Math.max(40, fy - 24);
          const alpha = 0.06 + 0.08 * Math.abs(Math.sin(this.timeSec * 0.8 + a.phase));
          ctx.fillStyle = this.isDark ? `rgba(255,255,255,${alpha.toFixed(3)})` : `rgba(0,0,0,${(alpha * 0.65).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(a.x * w, driftY + 10, a.s * 0.95, 0, Math.PI * 2);
          ctx.fill();
        }
        return;
      }

      if (this.scene === 'night') {
        const sky = ctx.createLinearGradient(0, 0, 0, fy);
        sky.addColorStop(0, '#080b14');
        sky.addColorStop(0.55, '#11162a');
        sky.addColorStop(1, '#1d2240');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, fy);

        // Soft indigo nebula wash
        const neb = ctx.createRadialGradient(w * 0.28, fy * 0.35, 10, w * 0.28, fy * 0.35, Math.max(w * 0.45, 220));
        neb.addColorStop(0, 'rgba(99, 102, 241, 0.12)');
        neb.addColorStop(1, 'rgba(99, 102, 241, 0)');
        ctx.fillStyle = neb;
        ctx.fillRect(0, 0, w, fy);

        // Twinkling multi-scale stars
        for (const a of this.ambient) {
          const alpha = 0.18 + 0.72 * Math.pow(Math.abs(Math.sin(this.timeSec * 1.15 + a.phase)), 1.6);
          ctx.fillStyle = `rgba(235, 240, 255, ${alpha.toFixed(2)})`;
          const r = (a.s > 1.5 ? 1.5 : 0.9) * Math.min(1.3, s);
          ctx.beginPath();
          ctx.arc(a.x * w, a.y * (fy - 36) + 10, r, 0, Math.PI * 2);
          ctx.fill();
        }

        // Proportional glowing lunar halo + crescent moon
        const moonR = Math.round(14 * s);
        const mx = w - Math.round(54 * s);
        const my = Math.round(44 * s);
        const halo = ctx.createRadialGradient(mx, my, moonR * 0.4, mx, my, moonR * 4.2);
        halo.addColorStop(0, 'rgba(254, 243, 199, 0.28)');
        halo.addColorStop(0.45, 'rgba(199, 210, 254, 0.08)');
        halo.addColorStop(1, 'rgba(199, 210, 254, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(mx, my, moonR * 4.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#fef3c7';
        ctx.beginPath();
        ctx.arc(mx, my, moonR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0e1324';
        ctx.beginPath();
        ctx.arc(mx + moonR * 0.44, my - moonR * 0.28, moonR * 0.88, 0, Math.PI * 2);
        ctx.fill();

        // Warm draped rooftop string lights across upper edge on medium/wide panes
        if (w >= 340 && fy >= 150) {
          ctx.strokeStyle = 'rgba(226, 232, 240, 0.22)';
          ctx.lineWidth = 1.2;
          const sag = Math.min(46, fy * 0.14);
          ctx.beginPath();
          ctx.moveTo(0, 12);
          ctx.quadraticCurveTo(w * 0.5, 12 + sag, w, 14);
          ctx.stroke();
          const bulbCount = Math.max(5, Math.min(13, Math.floor(w / 72)));
          for (let i = 1; i < bulbCount; i++) {
            const t = i / bulbCount;
            const bx = t * w;
            const by = (1 - t) * (1 - t) * 12 + 2 * (1 - t) * t * (12 + sag) + t * t * 14;
            const glowA = 0.26 + 0.12 * Math.sin(this.timeSec * 1.6 + i * 1.3);
            const bg = ctx.createRadialGradient(bx, by + 3, 1, bx, by + 3, 14 * Math.min(1.2, s));
            bg.addColorStop(0, `rgba(253, 224, 71, ${glowA.toFixed(2)})`);
            bg.addColorStop(1, 'rgba(253, 224, 71, 0)');
            ctx.fillStyle = bg;
            ctx.beginPath();
            ctx.arc(bx, by + 3, 14 * Math.min(1.2, s), 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#fef08a';
            ctx.beginPath();
            ctx.arc(bx, by + 3, 2.6, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Occasional subtle shooting star
        const meteorPhase = (this.timeSec * 0.18) % 1;
        if (meteorPhase < 0.14) {
          const p = meteorPhase / 0.14;
          const sx = w * 0.22 + p * w * 0.34;
          const sy = 22 + p * Math.min(72, fy * 0.22);
          const mg = ctx.createLinearGradient(sx, sy, sx - 38 * s, sy - 14 * s);
          mg.addColorStop(0, `rgba(255,255,255,${((1 - p) * 0.72).toFixed(2)})`);
          mg.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.strokeStyle = mg;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx - 38 * s, sy - 14 * s);
          ctx.stroke();
        }

        // Full-width layered city skyline with softly lit apartment windows
        const bCount = Math.max(8, Math.ceil(w / (44 * Math.min(1.25, s))));
        const bStep = w / bCount;
        for (let i = 0; i < bCount; i++) {
          const seed = Math.sin(i * 12.9898 + 4.1414) * 43758.5453;
          const frac = seed - Math.floor(seed);
          const bh = Math.round((26 + frac * 66) * Math.min(1.4, s));
          const bw = Math.max(18, Math.round(bStep * (0.72 + (frac * 0.25))));
          const bx = Math.round(i * bStep + 2);
          const by = fy - bh;
          ctx.fillStyle = i % 2 === 0 ? 'rgba(13, 17, 34, 0.78)' : 'rgba(20, 25, 48, 0.65)';
          ctx.fillRect(bx, by, bw, bh);

          // Tiny warm lit windows
          const cols = Math.max(1, Math.floor((bw - 8) / 8));
          const rows = Math.max(1, Math.floor((bh - 10) / 10));
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              const wSeed = Math.sin((i * 31 + r * 17 + c * 7) * 1.7);
              if (wSeed > 0.35) {
                ctx.fillStyle = wSeed > 0.78 ? 'rgba(253, 230, 138, 0.55)' : 'rgba(191, 219, 254, 0.28)';
                ctx.fillRect(bx + 5 + c * 8, by + 6 + r * 10, 3.5, 4.5);
              }
            }
          }
        }

        // Rooftop guardrail along horizon
        const railH = Math.round(16 * Math.min(1.3, s));
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(0, fy - railH);
        ctx.lineTo(w, fy - railH);
        ctx.moveTo(0, fy - railH * 0.45);
        ctx.lineTo(w, fy - railH * 0.45);
        const postGap = Math.max(46, Math.round(68 * s));
        for (let x = 18; x < w; x += postGap) {
          ctx.moveTo(x, fy - railH);
          ctx.lineTo(x, fy);
        }
        ctx.stroke();

        // Stone terrace floor with subtle tile lines & lunar rim
        const terrace = ctx.createLinearGradient(0, fy, 0, h);
        terrace.addColorStop(0, '#1a1f32');
        terrace.addColorStop(1, '#0f121e');
        ctx.fillStyle = terrace;
        ctx.fillRect(0, fy, w, h - fy);
        ctx.fillStyle = 'rgba(226, 232, 240, 0.16)';
        ctx.fillRect(0, fy, w, 1.5);
        return;
      }

      if (this.scene === 'garden') {
        const sky = ctx.createLinearGradient(0, 0, 0, fy);
        if (this.isDark) {
          sky.addColorStop(0, '#151320');
          sky.addColorStop(0.6, '#231b2e');
          sky.addColorStop(1, '#312339');
        } else {
          sky.addColorStop(0, '#eaf2ff');
          sky.addColorStop(0.55, '#fbf1f6');
          sky.addColorStop(1, '#fce2ee');
        }
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, fy);

        // Soft warm morning sun / evening glow
        const sunX = w * 0.78;
        const sunY = fy * 0.28;
        const sunGlow = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, Math.max(90, 110 * s));
        sunGlow.addColorStop(0, this.isDark ? 'rgba(251, 207, 232, 0.16)' : 'rgba(255, 250, 235, 0.85)');
        sunGlow.addColorStop(1, 'rgba(255, 250, 235, 0)');
        ctx.fillStyle = sunGlow;
        ctx.beginPath();
        ctx.arc(sunX, sunY, Math.max(90, 110 * s), 0, Math.PI * 2);
        ctx.fill();

        // Soft drifting clouds
        const cloudDrift = Math.sin(this.timeSec * 0.25) * 14;
        ctx.fillStyle = this.isDark ? 'rgba(249, 168, 212, 0.08)' : 'rgba(255, 255, 255, 0.75)';
        for (const [cx, cy, cw, ch] of [
          [w * 0.56 + cloudDrift, fy * 0.22, 68 * s, 18 * s],
          [w * 0.76 - cloudDrift * 0.6, fy * 0.34, 52 * s, 14 * s],
        ]) {
          ctx.beginPath();
          ctx.roundRect(cx, cy, cw, ch, ch / 2);
          ctx.fill();
        }

        // Layered distant sakura hills
        ctx.fillStyle = this.isDark ? 'rgba(244, 114, 182, 0.07)' : 'rgba(244, 114, 182, 0.13)';
        ctx.beginPath();
        ctx.moveTo(0, fy);
        ctx.quadraticCurveTo(w * 0.24, fy - 62 * s, w * 0.55, fy - 24 * s);
        ctx.quadraticCurveTo(w * 0.8, fy - 52 * s, w, fy - 28 * s);
        ctx.lineTo(w, fy);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = this.isDark ? 'rgba(52, 211, 153, 0.09)' : 'rgba(134, 239, 172, 0.32)';
        ctx.beginPath();
        ctx.moveTo(0, fy);
        ctx.quadraticCurveTo(w * 0.32, fy - 26 * s, w * 0.68, fy - 12 * s);
        ctx.quadraticCurveTo(w * 0.88, fy - 22 * s, w, fy - 10 * s);
        ctx.lineTo(w, fy);
        ctx.closePath();
        ctx.fill();

        // Overhanging Sakura tree branch from top-left corner
        if (w >= 300 && fy >= 130) {
          ctx.strokeStyle = this.isDark ? '#4a3542' : '#7c5547';
          ctx.lineWidth = Math.max(3, 4.5 * s);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(-6, fy * 0.16);
          ctx.quadraticCurveTo(w * 0.14, fy * 0.22, w * 0.26, fy * 0.12);
          ctx.moveTo(w * 0.12, fy * 0.19);
          ctx.quadraticCurveTo(w * 0.18, fy * 0.28, w * 0.24, fy * 0.30);
          ctx.stroke();

          const clusters = [
            [w * 0.05, fy * 0.14, 26],
            [w * 0.13, fy * 0.16, 30],
            [w * 0.21, fy * 0.13, 24],
            [w * 0.26, fy * 0.11, 18],
            [w * 0.19, fy * 0.26, 21],
            [w * 0.24, fy * 0.29, 16],
          ];
          for (const [bx, by, br] of clusters) {
            const rad = br * Math.min(1.4, s);
            ctx.fillStyle = this.isDark ? 'rgba(244, 114, 182, 0.32)' : 'rgba(251, 182, 206, 0.82)';
            ctx.beginPath();
            ctx.arc(bx, by, rad, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = this.isDark ? 'rgba(251, 207, 232, 0.22)' : 'rgba(253, 242, 248, 0.72)';
            ctx.beginPath();
            ctx.arc(bx - rad * 0.22, by - rad * 0.2, rad * 0.56, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Cozy wooden garden bench on the left flank
        if (w >= 420) {
          const bx = Math.round(w * 0.1);
          const bw = Math.round(92 * Math.min(1.4, s));
          const bh = Math.round(30 * Math.min(1.4, s));
          const woodCol = this.isDark ? '#4a3a35' : '#c08b62';
          const legCol = this.isDark ? '#334155' : '#64748b';
          ctx.fillStyle = legCol;
          ctx.fillRect(bx + 8, fy - bh * 0.55, 4, bh * 0.55);
          ctx.fillRect(bx + bw - 12, fy - bh * 0.55, 4, bh * 0.55);
          ctx.fillStyle = woodCol;
          ctx.beginPath();
          ctx.roundRect(bx, fy - bh, bw, bh * 0.26, 3);
          ctx.roundRect(bx, fy - bh * 0.62, bw, bh * 0.24, 3);
          ctx.fill();
        }

        // Gracefully tumbling oval sakura petals
        for (const a of this.ambient.slice(0, 18)) {
          const px = ((a.x * w + this.timeSec * 14 * a.s + Math.sin(this.timeSec * 1.4 + a.phase) * 10) % (w + 24)) - 12;
          const py = ((a.y * fy + this.timeSec * 11 * a.s) % Math.max(40, fy));
          const rot = a.tilt + this.timeSec * (0.9 + a.s * 0.4);
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(rot);
          ctx.fillStyle = this.isDark ? 'rgba(249, 168, 212, 0.48)' : 'rgba(244, 114, 182, 0.62)';
          ctx.beginPath();
          ctx.ellipse(0, 0, 3.6 * a.s * 0.78, 1.9 * a.s * 0.78, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // Layered meadow floor with tiny blossoms
        const grass = ctx.createLinearGradient(0, fy, 0, h);
        if (this.isDark) {
          grass.addColorStop(0, '#162c24');
          grass.addColorStop(1, '#0e1d17');
        } else {
          grass.addColorStop(0, '#dcfce7');
          grass.addColorStop(1, '#bbf7d0');
        }
        ctx.fillStyle = grass;
        ctx.fillRect(0, fy, w, h - fy);
        ctx.fillStyle = this.isDark ? 'rgba(52, 211, 153, 0.28)' : 'rgba(16, 185, 129, 0.35)';
        ctx.fillRect(0, fy, w, 1.5);

        // Soft clover/flower flecks on lawn
        for (let i = 0; i < 10; i++) {
          const fx = ((i * 0.113 + 0.06) % 0.92) * w;
          const fyy = fy + 14 + ((i * 37) % Math.max(18, Math.floor((h - fy) * 0.72)));
          ctx.fillStyle = i % 2 === 0
            ? (this.isDark ? 'rgba(251, 207, 232, 0.35)' : 'rgba(244, 114, 182, 0.45)')
            : (this.isDark ? 'rgba(254, 240, 138, 0.32)' : 'rgba(255, 255, 255, 0.75)');
          ctx.beginPath();
          ctx.arc(fx, fyy, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
        return;
      }

      // ---------------------------------------------------------------------
      // Cozy Studio Desk ('desk') — responsive room + props for any pane size
      // ---------------------------------------------------------------------
      const wall = ctx.createLinearGradient(0, 0, 0, fy);
      if (this.isDark) {
        wall.addColorStop(0, '#15171e');
        wall.addColorStop(1, '#1d2029');
      } else {
        wall.addColorStop(0, '#f8f6f0');
        wall.addColorStop(1, '#ede8dc');
      }
      ctx.fillStyle = wall;
      ctx.fillRect(0, 0, w, fy);

      // Subtle warm wall wainscot / baseboard band near desk top
      const baseBandH = Math.round(14 * s);
      ctx.fillStyle = this.isDark ? 'rgba(255,255,255,0.025)' : 'rgba(120, 95, 65, 0.05)';
      ctx.fillRect(0, fy - baseBandH, w, baseBandH);

      // 1. Proportional architectural window + sunlight shaft (upper-right)
      if (h >= 165) {
        const winW = Math.round(Math.min(230, Math.max(82, w * 0.23)));
        const winH = Math.round(Math.min(180, Math.max(60, fy * 0.42)));
        const wx = w - winW - Math.round(24 * s);
        const wy = Math.round(Math.max(16, fy * 0.1));

        // Soft angled sunlight / moonlight shaft falling onto the desk
        const beam = ctx.createLinearGradient(wx + winW * 0.6, wy, wx - winW * 0.9, fy + 40);
        if (this.isDark) {
          beam.addColorStop(0, 'rgba(186, 210, 255, 0.085)');
          beam.addColorStop(1, 'rgba(186, 210, 255, 0)');
        } else {
          beam.addColorStop(0, 'rgba(255, 247, 214, 0.56)');
          beam.addColorStop(0.65, 'rgba(255, 247, 214, 0.22)');
          beam.addColorStop(1, 'rgba(255, 247, 214, 0)');
        }
        ctx.fillStyle = beam;
        ctx.beginPath();
        ctx.moveTo(wx, wy + winH);
        ctx.lineTo(wx + winW, wy);
        ctx.lineTo(wx + winW - winW * 0.42, fy + 24);
        ctx.lineTo(wx - winW * 0.95, fy + 24);
        ctx.closePath();
        ctx.fill();

        // Recessed window pane
        const winGrad = ctx.createLinearGradient(wx, wy, wx, wy + winH);
        if (this.isDark) {
          winGrad.addColorStop(0, '#0d1221');
          winGrad.addColorStop(1, '#1b2540');
        } else {
          winGrad.addColorStop(0, '#cfe4ff');
          winGrad.addColorStop(0.7, '#e8f3ff');
          winGrad.addColorStop(1, '#f7fbff');
        }
        ctx.fillStyle = winGrad;
        ctx.beginPath();
        ctx.roundRect(wx, wy, winW, winH, 6);
        ctx.fill();

        // Sky contents (moon + stars at night, drifting clouds in daylight)
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(wx + 2, wy + 2, winW - 4, winH - 4, 5);
        ctx.clip();
        if (this.isDark) {
          ctx.fillStyle = 'rgba(254, 243, 199, 0.9)';
          ctx.beginPath();
          ctx.arc(wx + winW * 0.72, wy + winH * 0.3, Math.max(5, winW * 0.075), 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
          for (const [sx, sy] of [[0.22, 0.24], [0.42, 0.18], [0.3, 0.62], [0.76, 0.68]]) {
            ctx.beginPath();
            ctx.arc(wx + winW * sx, wy + winH * sy, 1.3, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
          const drift = Math.sin(this.timeSec * 0.32) * (winW * 0.06);
          ctx.beginPath();
          ctx.roundRect(wx + winW * 0.14 + drift, wy + winH * 0.24, winW * 0.34, winH * 0.13, 8);
          ctx.roundRect(wx + winW * 0.46 - drift * 0.7, wy + winH * 0.52, winW * 0.32, winH * 0.12, 8);
          ctx.fill();
        }
        ctx.restore();

        // Crisp wooden/architectural window frame + sill
        ctx.strokeStyle = this.isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(115, 92, 68, 0.24)';
        ctx.lineWidth = Math.max(1.5, 2 * Math.min(1.4, s));
        ctx.beginPath();
        ctx.roundRect(wx, wy, winW, winH, 6);
        ctx.moveTo(wx + winW / 2, wy);
        ctx.lineTo(wx + winW / 2, wy + winH);
        ctx.moveTo(wx, wy + winH * 0.52);
        ctx.lineTo(wx + winW, wy + winH * 0.52);
        ctx.stroke();

        // Window sill ledge
        ctx.fillStyle = this.isDark ? '#2a2d38' : '#e2d7c5';
        ctx.beginPath();
        ctx.roundRect(wx - 7, wy + winH - 1, winW + 14, Math.max(6, 7 * s), 3);
        ctx.fill();
      }

      // 2. Wall floating bookshelf + framed mini art + clock (left / center wall on wider panes)
      if (w >= 320 && fy >= 150) {
        const shelfW = Math.round(Math.min(220, Math.max(110, w * 0.24)));
        const shelfX = Math.round(Math.max(22, w * 0.065));
        const shelfY = Math.round(fy * 0.38);
        const shelfH = Math.max(6, Math.round(7 * s));

        // Books resting on shelf
        const bookSpecs = [
          { w: 12, h: 32, c: this.isDark ? '#475569' : '#6b8eae' },
          { w: 10, h: 28, c: this.isDark ? '#57534e' : '#d49a6a' },
          { w: 13, h: 35, c: this.isDark ? '#3f6212' : '#7ea88e' },
          { w: 9, h: 25, c: this.isDark ? '#7c2d12' : '#c97a7e' },
          { w: 11, h: 31, c: this.isDark ? '#312e81' : '#8b85b8' },
        ];
        let curBx = shelfX + Math.round(10 * s);
        for (const b of bookSpecs) {
          const bw = Math.round(b.w * Math.min(1.35, s));
          const bh = Math.round(b.h * Math.min(1.35, s));
          if (curBx + bw > shelfX + shelfW - 32 * s) break;
          ctx.fillStyle = b.c;
          ctx.beginPath();
          ctx.roundRect(curBx, shelfY - bh, bw, bh, 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.22)';
          ctx.fillRect(curBx + 2, shelfY - bh + 5, bw - 4, 2);
          curBx += bw + 2;
        }

        // Small trailing vine pot on right end of shelf
        const spX = shelfX + shelfW - Math.round(24 * s);
        const potW = Math.round(18 * Math.min(1.3, s));
        const potH = Math.round(15 * Math.min(1.3, s));
        ctx.fillStyle = this.isDark ? '#7c4a38' : '#c97b58';
        ctx.beginPath();
        ctx.roundRect(spX, shelfY - potH, potW, potH, 3);
        ctx.fill();
        ctx.fillStyle = this.isDark ? '#2d6a4f' : '#529471';
        ctx.beginPath();
        ctx.arc(spX + potW * 0.35, shelfY - potH - 4, 6 * Math.min(1.3, s), 0, Math.PI * 2);
        ctx.arc(spX + potW * 0.72, shelfY - potH - 2, 5.5 * Math.min(1.3, s), 0, Math.PI * 2);
        ctx.arc(spX + potW * 0.95, shelfY - potH + 5, 4.2 * Math.min(1.3, s), 0, Math.PI * 2);
        ctx.fill();

        // Shelf plank + subtle drop shadow
        ctx.fillStyle = this.isDark ? 'rgba(0,0,0,0.28)' : 'rgba(100,80,55,0.1)';
        ctx.fillRect(shelfX + 3, shelfY + shelfH, shelfW - 6, 4);
        ctx.fillStyle = this.isDark ? '#3a322c' : '#cbb79c';
        ctx.beginPath();
        ctx.roundRect(shelfX, shelfY, shelfW, shelfH, 3);
        ctx.fill();

        // Framed minimalist poster + wall clock on middle wall (when wide enough)
        if (w >= 540 && fy >= 220) {
          const frameW = Math.round(64 * Math.min(1.35, s));
          const frameH = Math.round(78 * Math.min(1.35, s));
          const fx = Math.round(w * 0.42);
          const fyy = Math.round(fy * 0.16);
          ctx.fillStyle = this.isDark ? '#262936' : '#ffffff';
          ctx.strokeStyle = this.isDark ? 'rgba(255,255,255,0.14)' : 'rgba(115, 92, 68, 0.25)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.roundRect(fx, fyy, frameW, frameH, 4);
          ctx.fill();
          ctx.stroke();

          // Soft minimalist mountain & sun art inside frame
          const pad = 7;
          ctx.fillStyle = this.isDark ? '#1e293b' : '#f4ece1';
          ctx.fillRect(fx + pad, fyy + pad, frameW - pad * 2, frameH - pad * 2);
          ctx.fillStyle = this.isDark ? '#f59e0b' : '#e08e6d';
          ctx.beginPath();
          ctx.arc(fx + frameW * 0.64, fyy + frameH * 0.34, frameW * 0.13, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = this.isDark ? '#475569' : '#8fa99b';
          ctx.beginPath();
          ctx.moveTo(fx + pad, fyy + frameH - pad);
          ctx.lineTo(fx + frameW * 0.44, fyy + frameH * 0.54);
          ctx.lineTo(fx + frameW - pad, fyy + frameH - pad);
          ctx.closePath();
          ctx.fill();

          // Live analog wall clock beside the poster
          const clockR = Math.round(19 * Math.min(1.35, s));
          const cx = fx + frameW + Math.round(44 * s);
          const cy = fyy + clockR + 8;
          ctx.fillStyle = this.isDark ? '#232632' : '#fffdf9';
          ctx.strokeStyle = this.isDark ? 'rgba(255,255,255,0.18)' : 'rgba(115, 92, 68, 0.28)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, cy, clockR, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          const now = new Date();
          const minA = ((now.getMinutes() + now.getSeconds() / 60) / 60) * Math.PI * 2 - Math.PI / 2;
          const hrA = (((now.getHours() % 12) + now.getMinutes() / 60) / 12) * Math.PI * 2 - Math.PI / 2;
          ctx.strokeStyle = this.isDark ? '#cbd5e1' : '#57534e';
          ctx.lineWidth = 1.6;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(hrA) * clockR * 0.48, cy + Math.sin(hrA) * clockR * 0.48);
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(minA) * clockR * 0.72, cy + Math.sin(minA) * clockR * 0.72);
          ctx.stroke();
        }
      }

      // 3. Cozy studio props along the back edge of the desk (monitor + coffee left, plant + lamp right)
      if (w >= 340 && fy >= 120) {
        // Left flank: sleek studio monitor with subtle live code bars + steaming coffee mug
        const monW = Math.round(Math.min(144, Math.max(76, w * 0.15)));
        const monH = Math.round(monW * 0.62);
        const mx = Math.round(Math.max(20, w * 0.055));
        const standH = Math.round(14 * Math.min(1.3, s));
        const my = fy - monH - standH;

        // Monitor stand
        ctx.fillStyle = this.isDark ? '#333846' : '#b8b0a4';
        ctx.fillRect(mx + monW * 0.44, fy - standH, monW * 0.12, standH);
        ctx.beginPath();
        ctx.roundRect(mx + monW * 0.28, fy - 4, monW * 0.44, 5, 2.5);
        ctx.fill();

        // Monitor bezel & glowing screen
        ctx.fillStyle = this.isDark ? '#262a36' : '#334155';
        ctx.beginPath();
        ctx.roundRect(mx, my, monW, monH, 6);
        ctx.fill();
        ctx.fillStyle = this.isDark ? '#0f172a' : '#1e293b';
        ctx.beginPath();
        ctx.roundRect(mx + 4, my + 4, monW - 8, monH - 8, 3.5);
        ctx.fill();

        // Subtle live code lines on screen (gently shimmer when agent is active)
        const isActive = this.main.mood === 'working' || this.main.mood === 'review';
        const lineCols = ['#60a5fa', '#34d399', '#c084fc', '#fbbf24', '#94a3b8'];
        const rowCount = Math.max(3, Math.floor((monH - 18) / 10));
        for (let i = 0; i < rowCount; i++) {
          const pulse = isActive ? (0.55 + 0.35 * Math.sin(this.timeSec * 3.2 + i * 1.1)) : 0.45;
          const lw = (monW - 22) * (0.34 + ((i * 29) % 52) / 100);
          ctx.fillStyle = lineCols[i % lineCols.length];
          ctx.globalAlpha = pulse;
          ctx.beginPath();
          ctx.roundRect(mx + 10, my + 11 + i * 10, lw, 3.5, 1.8);
          ctx.fill();
        }
        ctx.globalAlpha = 1;

        // Steaming ceramic coffee mug next to monitor
        const mugX = mx + monW + Math.round(14 * s);
        const mugW = Math.round(16 * Math.min(1.3, s));
        const mugH = Math.round(18 * Math.min(1.3, s));
        ctx.fillStyle = this.isDark ? '#e2e8f0' : '#ffffff';
        ctx.strokeStyle = this.isDark ? 'rgba(255,255,255,0.2)' : 'rgba(120,95,65,0.25)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.roundRect(mugX, fy - mugH + 2, mugW, mugH, 4);
        ctx.fill();
        ctx.stroke();
        // Mug handle
        ctx.beginPath();
        ctx.arc(mugX + mugW, fy - mugH * 0.48 + 2, mugH * 0.25, -Math.PI / 2, Math.PI / 2);
        ctx.stroke();
        // Gentle animated steam curls
        ctx.strokeStyle = this.isDark ? 'rgba(226,232,240,0.25)' : 'rgba(148,132,112,0.32)';
        ctx.lineWidth = 1.2;
        for (let k = 0; k < 2; k++) {
          const sx = mugX + mugW * (0.35 + k * 0.34);
          const sway = Math.sin(this.timeSec * 1.8 + k * 2.1) * 2.5;
          ctx.beginPath();
          ctx.moveTo(sx, fy - mugH - 2);
          ctx.quadraticCurveTo(sx + sway, fy - mugH - 9, sx - sway * 0.6, fy - mugH - 16);
          ctx.stroke();
        }

        // Right flank: potted indoor plant + architect desk lamp
        const plantX = w - Math.round(Math.max(38, w * 0.08));
        const pPotW = Math.round(28 * Math.min(1.35, s));
        const pPotH = Math.round(26 * Math.min(1.35, s));
        // Leaves
        const leafAngles = [-0.72, -0.35, 0.05, 0.42, 0.78];
        for (let i = 0; i < leafAngles.length; i++) {
          const ang = leafAngles[i] + Math.sin(this.timeSec * 0.9 + i) * 0.03;
          const len = (24 + (i % 2) * 10) * Math.min(1.35, s);
          ctx.save();
          ctx.translate(plantX, fy - pPotH + 2);
          ctx.rotate(ang);
          ctx.fillStyle = i % 2 === 0
            ? (this.isDark ? '#2d6a4f' : '#5ea37c')
            : (this.isDark ? '#40916c' : '#78bc94');
          ctx.beginPath();
          ctx.ellipse(0, -len * 0.55, 6.5 * Math.min(1.3, s), len * 0.55, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        // Terracotta pot
        ctx.fillStyle = this.isDark ? '#8c533e' : '#cc7e5b';
        ctx.beginPath();
        ctx.moveTo(plantX - pPotW * 0.5, fy - pPotH + 2);
        ctx.lineTo(plantX + pPotW * 0.5, fy - pPotH + 2);
        ctx.lineTo(plantX + pPotW * 0.38, fy + 2);
        ctx.lineTo(plantX - pPotW * 0.38, fy + 2);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = this.isDark ? '#a4644c' : '#da8d6a';
        ctx.beginPath();
        ctx.roundRect(plantX - pPotW * 0.54, fy - pPotH - 2, pPotW * 1.08, 6, 3);
        ctx.fill();

        // Warm desk lamp (left of plant on medium/wide panes)
        if (w >= 480) {
          const lx = plantX - Math.round(72 * Math.min(1.35, s));
          const lh = Math.round(78 * Math.min(1.35, s));
          const lampGlow = ctx.createRadialGradient(lx - 14 * s, fy - lh * 0.55, 4, lx - 18 * s, fy, 86 * s);
          lampGlow.addColorStop(0, this.isDark ? 'rgba(253, 224, 71, 0.16)' : 'rgba(254, 243, 199, 0.38)');
          lampGlow.addColorStop(1, 'rgba(254, 243, 199, 0)');
          ctx.fillStyle = lampGlow;
          ctx.beginPath();
          ctx.arc(lx - 16 * s, fy - lh * 0.35, 86 * s, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = this.isDark ? '#94a3b8' : '#64748b';
          ctx.lineWidth = 2.4;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(lx, fy);
          ctx.lineTo(lx + 10 * s, fy - lh * 0.52);
          ctx.lineTo(lx - 10 * s, fy - lh);
          ctx.stroke();
          // Base & shade
          ctx.fillStyle = this.isDark ? '#475569' : '#64748b';
          ctx.beginPath();
          ctx.roundRect(lx - 12 * s, fy - 4, 24 * s, 5, 2.5);
          ctx.fill();
          ctx.fillStyle = this.isDark ? '#e2e8f0' : '#475569';
          ctx.beginPath();
          ctx.moveTo(lx - 12 * s, fy - lh - 3);
          ctx.lineTo(lx - 24 * s, fy - lh + 13 * s);
          ctx.lineTo(lx - 1 * s, fy - lh + 11 * s);
          ctx.closePath();
          ctx.fill();
        }
      }

      // Floating warm dust motes in the sunlight
      for (const a of this.ambient.slice(0, 12)) {
        const mx = w * (0.42 + a.x * 0.52);
        const my = ((a.y * fy + this.timeSec * 4 * a.s) % Math.max(40, fy));
        const alpha = 0.08 + 0.14 * Math.abs(Math.sin(this.timeSec * 0.9 + a.phase));
        ctx.fillStyle = this.isDark
          ? `rgba(191, 219, 254, ${(alpha * 0.7).toFixed(3)})`
          : `rgba(217, 165, 78, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(mx, my, a.s * 1.1, 0, Math.PI * 2);
        ctx.fill();
      }

      // 4. Warm walnut / natural oak desk surface with subtle grain + cozy felt desk mat
      const wood = ctx.createLinearGradient(0, fy, 0, h);
      if (this.isDark) {
        wood.addColorStop(0, '#26211e');
        wood.addColorStop(1, '#181513');
      } else {
        wood.addColorStop(0, '#ebe1d0');
        wood.addColorStop(1, '#dcccb4');
      }
      ctx.fillStyle = wood;
      ctx.fillRect(0, fy, w, h - fy);

      // Subtle wood grain planks
      ctx.strokeStyle = this.isDark ? 'rgba(255,255,255,0.028)' : 'rgba(130, 96, 56, 0.06)';
      ctx.lineWidth = 1;
      const grainStep = Math.max(18, Math.round((h - fy) / 5));
      for (let gy = fy + grainStep; gy < h; gy += grainStep) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }

      // Cozy centered desk mat where the pet walks
      if (w >= 320 && h - fy >= 48) {
        const matW = Math.min(w * 0.68, 620);
        const matH = Math.min((h - fy) * 0.56, 118);
        const matX = (w - matW) / 2;
        const matY = fy + Math.max(14, (h - fy - matH) * 0.42);
        ctx.fillStyle = this.isDark ? 'rgba(30, 41, 59, 0.45)' : 'rgba(120, 106, 90, 0.11)';
        ctx.beginPath();
        ctx.roundRect(matX, matY, matW, matH, 12);
        ctx.fill();
        ctx.strokeStyle = this.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(120, 96, 68, 0.14)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Specular bevel line along desk top
      ctx.fillStyle = this.isDark ? 'rgba(255, 238, 215, 0.12)' : 'rgba(255, 255, 255, 0.74)';
      ctx.fillRect(0, fy, w, 1.5);
      ctx.fillStyle = this.isDark ? 'rgba(0, 0, 0, 0.35)' : 'rgba(120, 90, 50, 0.14)';
      ctx.fillRect(0, fy + 1.5, w, 1);
    }

    // -----------------------------------------------------------------------
    // Soft Radial Contact Shadow
    // -----------------------------------------------------------------------
    #drawShadow(ctx, x, y, rx, alphaScale = 1) {
      ctx.save();
      const ry = Math.max(4, rx * 0.24);
      ctx.translate(x, y + 2);
      ctx.scale(1, ry / rx);
      const grad = ctx.createRadialGradient(0, 0, rx * 0.08, 0, 0, rx);
      const peak = (this.isDark ? 0.36 : 0.16) * alphaScale;
      grad.addColorStop(0, `rgba(0, 0, 0, ${peak.toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(0, 0, 0, ${(peak * 0.42).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // -----------------------------------------------------------------------
    // Codex-Style Animated Speech Bubble with Pointer Tail
    // -----------------------------------------------------------------------
    #drawBubble(ctx, x, y, text) {
      if (!text) return;
      if (this.main.lastBubbleKey !== text) {
        this.main.lastBubbleKey = text;
        this.main.bubbleStartSec = this.timeSec;
      }
      const age = Math.max(0, this.timeSec - this.main.bubbleStartSec);
      const enter = Math.min(1, age / 0.18);
      const ease = 1 - Math.pow(1 - enter, 3);
      const scale = 0.92 + 0.08 * ease;
      const liftY = (1 - ease) * 4;

      ctx.save();
      ctx.font = '500 11.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
      const clipped = text.length > 34 ? text.slice(0, 33) + '…' : text;
      const tw = ctx.measureText(clipped).width;
      const padX = 10;
      const bw = Math.min(this.width - 18, tw + padX * 2);
      const bh = 25;
      const bx = Math.max(9, Math.min(this.width - bw - 9, x - bw / 2));
      const by = Math.max(9, y - bh - 12);
      const tailX = Math.max(bx + 12, Math.min(bx + bw - 12, x));

      const cx = bx + bw / 2;
      const cy = by + bh / 2;
      ctx.globalAlpha = ease;
      ctx.translate(cx, cy + liftY);
      ctx.scale(scale, scale);
      ctx.translate(-cx, -cy);

      // Soft macOS drop shadow
      ctx.shadowColor = this.isDark ? 'rgba(0, 0, 0, 0.36)' : 'rgba(0, 0, 0, 0.12)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 4;

      ctx.fillStyle = this.isDark ? 'rgba(24, 24, 27, 0.92)' : 'rgba(255, 255, 255, 0.96)';
      ctx.strokeStyle = this.isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.09)';
      ctx.lineWidth = 1;

      // Pill body + smooth triangular pointer tail
      const r = 10;
      ctx.beginPath();
      ctx.moveTo(bx + r, by);
      ctx.lineTo(bx + bw - r, by);
      ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + r);
      ctx.lineTo(bx + bw, by + bh - r);
      ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - r, by + bh);
      ctx.lineTo(tailX + 4.5, by + bh);
      ctx.lineTo(tailX, by + bh + 4.5);
      ctx.lineTo(tailX - 4.5, by + bh);
      ctx.lineTo(bx + r, by + bh);
      ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - r);
      ctx.lineTo(bx, by + r);
      ctx.quadraticCurveTo(bx, by, bx + r, by);
      ctx.closePath();
      ctx.fill();

      ctx.shadowColor = 'transparent';
      ctx.stroke();

      ctx.fillStyle = this.isDark ? '#f4f4f6' : '#17171a';
      ctx.textBaseline = 'middle';
      ctx.fillText(clipped, bx + padX, by + bh / 2 + 0.5);
      ctx.restore();
    }

    // -----------------------------------------------------------------------
    // Subagent / Swarm Companion Actor + Refined Floating Glass Nameplate
    // -----------------------------------------------------------------------
    #renderCompanion(ctx, c) {
      const cy = this.floorY() + (c.yOff ?? -16);
      const scaleMul = Math.max(0.74, Math.min(1.28, 0.85 + ((this.petScale || 1.0) - 1.0) * 0.48));
      const scale = (c.scale ?? 0.56) * scaleMul;
      const petMeta = this.petsById.get(c.petId);
      const species = petMeta?.species || 'bot';
      const isHover = this.hoveredCompanion === c;
      const moveState = c.mood === 'idle' && c.targetX !== null
        ? (c.facing >= 0 ? 'walk-right' : 'walk-left')
        : c.mood;

      // Subtle luminous ground ring on hover
      if (isHover) {
        ctx.save();
        ctx.strokeStyle = this.isDark ? 'rgba(255, 255, 255, 0.35)' : 'rgba(23, 23, 26, 0.25)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(c.x, cy + 2, Math.round(28 * scale), Math.max(5, Math.round(7 * scale)), 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      this.#drawShadow(ctx, c.x, cy, Math.round(26 * scale));
      drawProceduralPet(ctx, {
        species,
        x: c.x,
        y: cy,
        scale,
        state: moveState,
        facing: c.facing,
        timeSec: this.timeSec + c.x * 0.01,
      });

      // Refined macOS micro-pill nameplate
      ctx.save();
      const compact = this.width < 355 || this.overlayMode;
      ctx.font = compact
        ? '500 9.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif'
        : '500 10.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
      const maxLen = compact ? 10 : 12;
      const label = c.role.length > maxLen ? c.role.slice(0, maxLen - 1) + '…' : c.role;
      const lw = ctx.measureText(label).width;
      const pw = lw + (compact ? 16 : 19);
      const ph = compact ? 16 : 18;
      const px = Math.max(4, Math.min(this.width - pw - 4, c.x - pw / 2));
      const py = cy + 8;
      c._pillW = pw;

      ctx.shadowColor = this.isDark ? 'rgba(0, 0, 0, 0.32)' : 'rgba(0, 0, 0, 0.10)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;

      if (isHover) {
        ctx.fillStyle = this.isDark ? '#f4f4f6' : '#17171a';
        ctx.strokeStyle = 'transparent';
      } else {
        ctx.fillStyle = this.isDark ? 'rgba(22, 22, 25, 0.84)' : 'rgba(255, 255, 255, 0.90)';
        ctx.strokeStyle = this.isDark ? 'rgba(255, 255, 255, 0.11)' : 'rgba(0, 0, 0, 0.085)';
      }
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 999);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      if (!isHover) ctx.stroke();

      // Status dot
      ctx.fillStyle = MOOD_DOT_COLORS[c.mood] || '#71717a';
      ctx.beginPath();
      ctx.arc(px + (compact ? 6.5 : 8), py + ph / 2, compact ? 2.4 : 2.7, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = isHover
        ? (this.isDark ? '#111113' : '#ffffff')
        : (this.isDark ? '#f4f4f6' : '#17171a');
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + (compact ? 11.5 : 14), py + ph / 2 + 0.5);
      ctx.restore();
    }

    #drawSingleImagePet(ctx, img, { x, y, scale, state, facing, timeSec }) {
      const targetH = 140 * scale;
      const ar = img.naturalWidth / Math.max(1, img.naturalHeight);
      const drawH = ar >= 1 ? Math.min(targetH, (targetH * 1.18) / ar) : targetH;
      const drawW = drawH * ar;

      let hopY = 0;
      let sx = 1;
      let sy = 1;
      let rot = 0;
      let shakeX = 0;

      if (state === 'walk-left' || state === 'walk-right') {
        const phase = timeSec * 9.5;
        const arc = Math.abs(Math.sin(phase));
        hopY = -arc * 12 * scale;
        sy = 0.94 + arc * 0.12;
        sx = 1 / sy;
        rot = Math.sin(phase) * 0.08;
      } else if (state === 'jumping') {
        const phase = (timeSec * 3.6) % 1;
        const arc = Math.sin(phase * Math.PI);
        hopY = -arc * 24 * scale;
        sy = phase < 0.14 || phase > 0.86 ? 0.88 : 1.07;
        sx = 1 / sy;
      } else if (state === 'working' || state === 'review') {
        const bob = Math.abs(Math.sin(timeSec * 5.2));
        hopY = -bob * 4 * scale;
        sy = 0.97 + bob * 0.05;
        sx = 1 / sy;
        rot = Math.sin(timeSec * 2.6) * 0.04;
      } else if (state === 'waving') {
        rot = Math.sin(timeSec * 7.5) * 0.11;
        sy = 1 + Math.sin(timeSec * 4) * 0.03;
        sx = 1 / sy;
      } else if (state === 'waiting') {
        rot = Math.sin(timeSec * 2.1) * 0.05;
        sy = 1 + Math.sin(timeSec * 2.4) * 0.025;
        sx = 1 / sy;
      } else if (state === 'sleeping') {
        sy = 0.90 + Math.sin(timeSec * 1.5) * 0.028;
        sx = 1.08 - Math.sin(timeSec * 1.5) * 0.02;
      } else if (state === 'failed') {
        shakeX = Math.sin(timeSec * 28) * 3.5 * scale;
        rot = Math.sin(timeSec * 28) * 0.05;
      } else {
        // Gentle organic idle breathing + subtle cursor-follow lean
        sy = 1 + Math.sin(timeSec * 2.4) * 0.032;
        sx = 1 / sy;
        if (this.pointer.inside || this.pointer.globalActive) {
          const dx = this.pointer.x - x;
          rot = Math.max(-0.05, Math.min(0.05, dx / 1800));
        }
      }

      ctx.save();
      ctx.translate(x + shakeX, y + hopY);
      ctx.rotate(rot);
      ctx.scale((facing < 0 ? -1 : 1) * sx, sy);
      ctx.imageSmoothingEnabled = img.naturalWidth > 256;
      ctx.drawImage(img, -drawW / 2, -drawH, drawW, drawH);
      ctx.restore();
      return y - drawH + hopY;
    }

    #roundedRectPath(ctx, x, y, w, h, r) {
      const rr = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + rr, y);
      ctx.lineTo(x + w - rr, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
      ctx.lineTo(x + w, y + h - rr);
      ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
      ctx.lineTo(x + rr, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
      ctx.lineTo(x, y + rr);
      ctx.quadraticCurveTo(x, y, x + rr, y);
      ctx.closePath();
    }

    #renderOverlayBackdrop(ctx) {
      const rect = this.getOverlayBackdropRect();
      if (!rect) return;
      const peekFade = this.edgePeek.side ? Math.max(0, 1 - this.edgePeek.progress * 1.45) : 1;
      if (peekFade <= 0.02) return;

      const { x, y, w, h, r } = rect;
      const cardFy = Math.round(h * 0.78);

      // 1. Soft floating card drop shadow beneath the miniature diorama
      ctx.save();
      ctx.globalAlpha = peekFade;
      ctx.shadowColor = this.isDark ? 'rgba(0, 0, 0, 0.44)' : 'rgba(15, 23, 42, 0.22)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 5;
      ctx.fillStyle = this.isDark ? '#14151b' : '#f4f6fa';
      this.#roundedRectPath(ctx, x, y, w, h, r);
      ctx.fill();
      ctx.restore();

      // 2. Clipped miniature scene (identical to sidecar: Studio / Desk / Sakura / Night)
      ctx.save();
      ctx.globalAlpha = peekFade;
      this.#roundedRectPath(ctx, x, y, w, h, r);
      ctx.clip();
      ctx.translate(x, y);
      this.#renderBackdrop(ctx, w, h, cardFy);
      ctx.restore();

      // 3. Crisp specular glass hairline rim matching Codex banners & dock
      ctx.save();
      ctx.globalAlpha = peekFade;
      this.#roundedRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, Math.max(4, r - 0.5));
      ctx.strokeStyle = this.isDark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(15, 23, 42, 0.14)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Subtle inner top specular glint
      const glint = ctx.createLinearGradient(x, y, x, y + 18);
      glint.addColorStop(0, this.isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.55)');
      glint.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.strokeStyle = glint;
      this.#roundedRectPath(ctx, x + 1.5, y + 1.5, w - 3, h - 3, Math.max(3, r - 1.5));
      ctx.stroke();
      ctx.restore();
    }

    #renderMainPet(ctx) {
      const fy = this.mainFootY();
      const baseMood = this.effectiveMainMood();
      const animState = Math.abs(this.main.vx) > 6
        ? (this.main.vx > 0 ? 'walk-right' : 'walk-left')
        : baseMood;

      const petMeta = this.petsById.get(this.main.petId);
      const scale = this.mainScale();
      const sheet = petMeta?.kind === 'spritesheet' ? this.spriteCache.get(petMeta.id) : null;

      // Compute smooth edge-peek side-tilting head geometry (0 = normal center, 1 = peeking head out of bezel)
      const peekSide = this.overlayMode ? this.edgePeek.side : '';
      const rawPeek = peekSide ? this.edgePeek.progress : 0;
      const peekEase = rawPeek * rawPeek * (3 - 2 * rawPeek);

      let drawX = this.main.x;
      let drawY = fy;
      let peekRot = 0;
      let effectiveFacing = this.main.facing;
      let headAnchorX = this.main.x;
      let headAnchorY = fy - 86;

      if (peekEase > 0.005 && peekSide) {
        const isRight = peekSide === 'right';
        const topTrim = sheet?.contentTopFrac ?? 0.13;
        const petH = petMeta?.kind === 'spritesheet'
          ? 208 * scale * (1 - topTrim)
          : petMeta?.kind === 'single_image'
            ? 136 * scale
            : 74 * scale;
        const headH = petMeta?.kind === 'spritesheet'
          ? petH * 0.70
          : petMeta?.kind === 'single_image'
            ? petH * 0.66
            : petH * 0.64;
        const baseTilt = petMeta?.kind === 'spritesheet' || petMeta?.kind === 'single_image' ? 0.54 : 0.66;
        const sway = Math.sin(this.timeSec * 2.1) * 0.04;
        const dir = isRight ? -1 : 1;
        const strip = Math.max(54, Math.min(this.width * 0.46, this.edgePeek.strip || 84));
        const headDepth = Math.min(strip * 0.54, Math.max(30, petH * 0.34));
        const sinT = Math.sin(baseTilt);
        const peekX = isRight
          ? (strip - headDepth) + headH * sinT
          : (this.width - strip + headDepth) - headH * sinT;
        const peekY = fy - Math.round(6 * (this.petScale || 1));

        drawX = this.main.x + (peekX - this.main.x) * peekEase;
        drawY = fy + (peekY - fy) * peekEase;
        peekRot = dir * (baseTilt + sway) * peekEase;
        if (peekEase > 0.35) {
          effectiveFacing = isRight ? -1 : 1;
        }
        headAnchorX = drawX + Math.sin(peekRot) * headH;
        headAnchorY = drawY - Math.cos(peekRot) * headH;
      }

      const shadowAlpha = Math.max(0, 1 - peekEase * 1.4);
      if (shadowAlpha > 0.02) {
        const shadowRx = petMeta?.kind === 'spritesheet'
          ? Math.round(46 * scale)
          : petMeta?.kind === 'single_image'
            ? Math.round(38 * scale)
            : Math.round(26 * scale);
        ctx.save();
        ctx.globalAlpha = shadowAlpha;
        this.#drawShadow(ctx, this.main.x, fy, Math.max(20, shadowRx));
        ctx.restore();
      }

      let topY = drawY - 76;

      ctx.save();
      ctx.translate(drawX, drawY);
      if (Math.abs(peekRot) > 0.001) {
        ctx.rotate(peekRot);
      }

      if (petMeta?.kind === 'single_image') {
        const rec = this.singleImageCache.get(petMeta.id);
        if (rec && rec.loaded && !rec.error && rec.img.naturalWidth > 0) {
          const relTop = this.#drawSingleImagePet(ctx, rec.img, {
            x: 0,
            y: 0,
            scale,
            state: peekEase > 0.5 ? 'idle' : animState,
            facing: effectiveFacing,
            timeSec: this.timeSec,
          });
          topY = drawY + relTop;
        } else {
          drawProceduralPet(ctx, {
            species: 'cat',
            x: 0,
            y: 0,
            scale: 1,
            state: peekEase > 0.5 ? 'idle' : animState,
            facing: effectiveFacing,
            timeSec: this.timeSec,
          });
        }
      } else if (petMeta?.kind === 'spritesheet') {
        let gazeAngle = null;
        const effectiveAnim = peekEase > 0.5 ? 'idle' : animState;
        const gazeFresh = (this.timeSec - this.pointer.lastMoveSec) < (this.pointer.inside ? 1.8 : 1.35);
        if (effectiveAnim === 'idle' && gazeFresh && (this.pointer.inside || this.pointer.globalActive)) {
          const anchorX = peekEase > 0.1 ? headAnchorX : this.main.x;
          const anchorY = peekEase > 0.1
            ? headAnchorY
            : (fy - 208 * scale * (1 - (petMeta.gazeAnchor?.y ?? 0.3)));
          const dx = this.pointer.x - anchorX;
          const dy = this.pointer.y - anchorY;
          if (Math.hypot(dx, dy) > 22) {
            // Soften downward pitch so typing in a bottom chat input maps to a friendly side-glance
            // instead of bowing the head straight down; reserve straight-down gaze for close near-feet hover.
            const closeBeneathFeet = Math.abs(dx) <= 48 && dy > 22 && dy <= 150;
            const effDy = dy > 0 && !closeBeneathFeet ? dy * 0.42 : dy;
            const fromTop = (((Math.atan2(effDy, dx) + Math.PI / 2) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
            const sector = (Math.PI * 2) / 16;
            const prevIdx = this.pointer.lastGazeIdx;
            let chosenIdx;
            if (prevIdx >= 0) {
              const prevCenter = prevIdx * sector;
              let diff = Math.abs(fromTop - prevCenter);
              if (diff > Math.PI) diff = Math.PI * 2 - diff;
              chosenIdx = diff < sector * 0.64 ? prevIdx : (Math.round(fromTop / sector) % 16);
            } else {
              chosenIdx = Math.round(fromTop / sector) % 16;
            }
            // Clamp strong head-bowed sectors (7=SSE, 8=S, 9=SSW) unless cursor is directly under feet
            if (!closeBeneathFeet && (chosenIdx === 7 || chosenIdx === 8 || chosenIdx === 9)) {
              if (chosenIdx === 8) {
                chosenIdx = -1; // return to upright front-facing idle breathing
              } else {
                chosenIdx = chosenIdx === 7 ? 6 : 10;
              }
            }
            this.pointer.lastGazeIdx = chosenIdx;
            if (chosenIdx >= 0) {
              gazeAngle = chosenIdx * sector - Math.PI / 2;
            }
          }
        } else if (peekEase > 0.45 && sheet?.hasGazeRows) {
          // Gently glance inward into the desktop while peeking out from the screen edge
          gazeAngle = peekSide === 'right' ? Math.PI : 0;
        } else if (!gazeFresh) {
          this.pointer.lastGazeIdx = -1;
        }
        const drawn = sheet?.draw(ctx, {
          x: 0,
          y: 0,
          scale,
          state: effectiveAnim,
          timeSec: this.timeSec,
          gazeAngle,
        });
        const topTrim = sheet?.contentTopFrac ?? 0.13;
        topY = drawY - 208 * scale * (1 - topTrim);
        if (!drawn) {
          drawProceduralPet(ctx, {
            species: 'cat',
            x: 0,
            y: 0,
            scale: 1,
            state: effectiveAnim,
            facing: effectiveFacing,
            timeSec: this.timeSec,
          });
        }
      } else {
        drawProceduralPet(ctx, {
          species: petMeta?.species || 'cat',
          x: 0,
          y: 0,
          scale,
          state: peekEase > 0.5 ? 'idle' : animState,
          facing: effectiveFacing,
          timeSec: this.timeSec,
        });
        topY = drawY - 68 * scale;
      }

      ctx.restore();

      // Speech bubble (skip when tucked into edge-peek or when Codex banner is visible above pet)
      let bubble = '';
      if (peekEase < 0.25) {
        if (this.main.bubbleText && this.timeSec < this.main.bubbleUntil) {
          bubble = this.main.bubbleText;
        } else if (!this.suppressActivityBubble && this.main.activity && baseMood !== 'idle') {
          bubble = this.main.activity;
        }
      }
      if (bubble) {
        this.#drawBubble(ctx, this.main.x, topY, bubble);
      } else {
        this.main.lastBubbleKey = '';
      }
    }

    #render() {
      const ctx = this.ctx;
      ctx.save();
      ctx.scale(this.dpr, this.dpr);

      if (this.overlayMode) {
        ctx.clearRect(0, 0, this.width, this.height);
        if (this.overlayBackdrop) {
          this.#renderOverlayBackdrop(ctx);
        }
      } else {
        this.#renderBackdrop(ctx);
      }

      // Render subagent / swarm companion pets in depth-sorted background row (hidden while edge-peeking)
      const hideForPeek = this.overlayMode && this.edgePeek.side && this.edgePeek.progress > 0.25;
      if (!hideForPeek) {
        const visComps = [...this.#visibleCompanions()].sort((a, b) => (a.yOff ?? 8) - (b.yOff ?? 8));
        for (const c of visComps) {
          this.#renderCompanion(ctx, c);
        }
      }

      // Render bouncing treats with dynamic ground shadows
      const fy = this.mainFootY();
      ctx.font = '17px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const tr of this.treats) {
        const heightAboveFloor = Math.max(0, (fy - 6) - tr.y);
        const shadowScale = Math.max(0.35, 1 - heightAboveFloor / 180);
        this.#drawShadow(ctx, tr.x, fy, 11 * shadowScale, shadowScale * 0.85);
        ctx.fillText(tr.icon, tr.x, tr.y);
      }
      ctx.textAlign = 'left';

      // Render main pet in foreground
      this.#renderMainPet(ctx);

      // Render delicate vector sparkles & translucent hearts along outer halo
      ctx.save();
      for (const p of this.particles) {
        const prog = p.life / p.maxLife;
        const alpha = Math.max(0, (1 - prog * prog) * 0.72);
        ctx.globalAlpha = alpha;
        if (p.kind === 'heart') {
          ctx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillStyle = '#f472b6';
          ctx.fillText('♡', p.x, p.y);
        } else {
          const r = (p.size || 3.8) * (1 - prog * 0.3);
          ctx.fillStyle = this.isDark ? '#fde68a' : '#f59e0b';
          ctx.beginPath();
          ctx.moveTo(p.x, p.y - r);
          ctx.quadraticCurveTo(p.x, p.y, p.x + r, p.y);
          ctx.quadraticCurveTo(p.x, p.y, p.x, p.y + r);
          ctx.quadraticCurveTo(p.x, p.y, p.x - r, p.y);
          ctx.quadraticCurveTo(p.x, p.y, p.x, p.y - r);
          ctx.fill();
        }
      }
      ctx.restore();

      ctx.restore();
    }
  }

  scope.PetTerrarium = PetTerrarium;
})(typeof globalThis !== 'undefined' ? globalThis : window);
