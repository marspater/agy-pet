/**
 * AGY Pet Frontend Controller
 * Codex-style stacked & expandable floating banners, New Task / Reply compose switch,
 * hover-pause & persistent waiting/error alerts, swipe-to-dismiss, optimistic feedback,
 * double-click jump, hover-to-peek, live pet thumbnails, and Sidecar SSE jump bridge.
 */
(() => {
  const I18N = window.PetI18n;
  const t = I18N.t;
  const $ = (id) => document.getElementById(id);

  const ICONS = {
    bell: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"></path><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"></path></svg>',
    bellOff: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5"></path><path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7"></path><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"></path><line x1="2" y1="2" x2="22" y2="22"></line></svg>',
    checkSm: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"></path></svg>',
    reply: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>',
    jump: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"></path><path d="M7 7h10v10"></path></svg>',
    close: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg>',
    sendUp: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19V5"></path><path d="m5 12 7-7 7 7"></path></svg>',
  };

  const ALERT_PRIORITY = { error: 4, waiting: 3, completed: 2, subagent: 1 };

  const urlParams = new URLSearchParams(location.search);
  let readToken = '';
  let readTokenAt = 0;
  let readTokenRequest = null;
  const isOverlay = urlParams.get('overlay') === '1';
  const isSidecarIframe = window.parent && window.parent !== window;
  const convId = () => window.sidecar?.conversationId || urlParams.get('conversationId') || '';

  const canvasEl = $('terrarium');
  const petNameEl = $('pet-name');
  const petLevelEl = $('pet-level');
  const moodPillEl = $('mood-pill');
  const moodLabelEl = $('mood-label');
  const xpFillEl = $('xp-fill');
  const xpTextEl = $('xp-text');
  const ctxHudBtnEl = $('ctx-hud-btn');
  const ctxHudTextEl = $('ctx-hud-text');
  const affinityTextEl = $('affinity-text');
  const sessionStatEl = $('session-stat');
  const hudSessDotEl = $('hud-sess-dot');
  const hudSessBtnEl = $('hud-sessions-btn');
  const hoverHintEl = $('hover-hint');

  const bannerStackEl = $('banner-stack');
  const stackBarEl = $('stack-bar');
  const stackSummaryEl = $('stack-summary');
  const bannerListEl = $('banner-list');
  const btnStackNewEl = $('btn-stack-new');
  const btnStackMiniEl = $('btn-stack-mini');
  const btnSoundEl = $('btn-sound');
  const btnStackCloseEl = $('btn-stack-close');

  const miniCapsuleEl = $('mini-capsule');
  const miniDotEl = $('mini-dot');
  const miniAvatarEl = $('mini-avatar');
  const miniLabelEl = $('mini-label');
  const miniComposeEl = $('mini-compose');
  const edgePeekTabEl = $('edge-peek-tab');
  const edgePeekDotEl = $('edge-peek-dot');

  const codexDockEl = $('codex-dock');
  const dockReplyEl = $('dock-reply');
  const dockActivityEl = $('dock-activity');
  const dockDotEl = $('dock-dot');
  const dockExpandEl = $('dock-expand');

  const drawerBackdropEl = $('drawer-backdrop');
  const drawerEl = $('wardrobe-drawer');
  const petGridEl = $('pet-grid');
  const scaleSliderEl = $('scale-slider');
  const scaleValueEl = $('scale-value');
  const btnScaleResetEl = $('btn-scale-reset');
  const chkOverlayBackdrop = $('chk-overlay-backdrop');
  const chkSubagents = $('chk-subagents');
  const btnDemoSwarm = $('btn-demo-swarm');
  const btnOverlay = $('btn-overlay');
  const importPngNameEl = $('import-png-name');
  const importPngFileEl = $('import-png-file');
  const chkImportCutoutEl = $('chk-import-cutout');
  const btnImportPngEl = $('btn-import-png');
  const hatchInputEl = $('hatch-input');
  const toastEl = $('toast');

  const SCENES = ['minimal', 'desk', 'garden', 'night'];
  const forcedScene = urlParams.get('scene') || '';
  const forcedPet = urlParams.get('pet') || '';

  let currentSnapshot = null;
  let demoSwarmOn = false;
  let previewMood = '';
  let overlayRunning = false;
  let stackExpanded = false;
  let bannerSnoozed = false;
  let peekActive = false;
  let peekShowTimer = null;
  let peekHideTimer = null;
  let bannerHovering = false;
  let composeNewOpen = false;
  let openReplySessionId = '';
  let highlightedSubId = '';
  let lastSeenAlertId = 0;
  let alertsBootstrapped = false;
  let unreadAlertKind = '';
  let activeAlert = null;
  let alertBatchCompletedCount = 0;
  let alertCreatedAt = 0;
  let alertHideTimer = null;
  let toastTimer = null;
  let renderedPetIdsKey = '';
  let lastBannerRenderSig = '';
  let justSwiped = false;
  let currentScale = 1.0;
  let lastSyncedProfileScale = null;
  let scaleSaveTimer = null;
  let scaleHoldUntil = 0; // ignore the saved scale while a newer one is on its way to the server
  let lastBusyCount = 0;
  let miniMode = false;
  let miniDragMoved = false;
  let edgePeekSide = '';
  let edgePeekRevealed = true;
  let edgePeekStrip = 84;

  // Per-session dismissal & optimistic reply maps
  const dismissedBySession = new Map(); // sessionId -> updatedAt at dismissal
  const optimisticSent = new Map();     // sessionId -> expiresAtMs

  function postNative(payload) {
    try {
      window.webkit?.messageHandlers?.petOverlay?.postMessage(payload);
    } catch {}
  }

  function withTokenUrl(path) {
    if (!readToken) return path;
    const sep = path.includes('?') ? '&' : '?';
    return `${path}${sep}token=${encodeURIComponent(readToken)}`;
  }

  async function apiGet(path) {
    const res = await window.sidecar.fetch(path, { method: 'GET' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function ensureReadToken() {
    if (readToken && Date.now() - readTokenAt < 30000) return readToken;
    if (!readTokenRequest) readTokenRequest = apiGet('/api/read-token').then(result => {
      readToken = typeof result.token === 'string' ? result.token : '';
      if (!readToken) throw new Error('Read token unavailable');
      readTokenAt = Date.now();
      return readToken;
    }).finally(() => { readTokenRequest = null; });
    return readTokenRequest;
  }

  async function apiPost(path, body = {}) {
    const res = await window.sidecar.fetch(path, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function showToast(msg, ms = 2200) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), ms);
  }

  // Gentle 2-note Web Audio chime for proactive status alerts (when enabled)
  function playAlertChime(kind) {
    if (!currentSnapshot?.profile?.soundEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const notes = kind === 'error' ? [440, 330] : [659.25, 880];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, ctx.currentTime + i * 0.09);
        gain.gain.exponentialRampToValueAtTime(0.055, ctx.currentTime + i * 0.09 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.09 + 0.18);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.09);
        osc.stop(ctx.currentTime + i * 0.09 + 0.19);
      });
      setTimeout(() => ctx.close().catch(() => {}), 500);
    } catch {}
  }

  // -------------------------------------------------------------------------
  // Theme Sync (Sidecar CSS vars + live macOS Dark/Light appearance)
  // -------------------------------------------------------------------------
  let isLightTheme = false;

  function parseLuminance(str) {
    if (!str) return null;
    const s = str.trim();
    let r, g, b;
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
    if (hex) {
      const h = hex[1];
      if (h.length === 3) {
        r = parseInt(h[0] + h[0], 16);
        g = parseInt(h[1] + h[1], 16);
        b = parseInt(h[2] + h[2], 16);
      } else {
        r = parseInt(h.slice(0, 2), 16);
        g = parseInt(h.slice(2, 4), 16);
        b = parseInt(h.slice(4, 6), 16);
      }
    } else {
      const rgb = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s);
      if (!rgb) return null;
      r = Number(rgb[1]);
      g = Number(rgb[2]);
      b = Number(rgb[3]);
    }
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }

  function syncTheme() {
    const forced = (urlParams.get('theme') || '').toLowerCase();
    const bgRaw = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
    const lum = parseLuminance(bgRaw);
    if (forced === 'light' || forced === 'dark') {
      isLightTheme = forced === 'light';
    } else if (lum !== null && !isOverlay) {
      isLightTheme = lum > 0.55;
    } else if (window.matchMedia) {
      isLightTheme = window.matchMedia('(prefers-color-scheme: light)').matches;
    }
    document.documentElement.dataset.theme = isLightTheme ? 'light' : 'dark';
    terrarium.setTheme(!isLightTheme, !isOverlay && lum !== null ? bgRaw : '');
  }

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    if (mq.addEventListener) mq.addEventListener('change', syncTheme);
  }

  // -------------------------------------------------------------------------
  // Cross-Session / Subagent Jump, Quick Reply & New Background Task
  // -------------------------------------------------------------------------
  async function focusConversation(targetId, parentId = '', labelTitle = '') {
    if (!targetId || targetId.startsWith('demo-')) return;

    // Clear persistent waiting/error alert for this target once user jumps to handle it
    if (activeAlert && (activeAlert.conversationId === targetId || activeAlert.parentConversationId === targetId)) {
      clearActiveAlert();
    }

    if (isSidecarIframe && window.sidecar?.ui?.toggleConversation) {
      window.sidecar.ui.toggleConversation(targetId);
      if (stackExpanded) setStackExpanded(false);
      if (labelTitle) showToast(t('toastJumped', { title: labelTitle.slice(0, 18) }), 1600);
      return;
    }

    if (!currentSnapshot?.capabilities?.hostSdk) {
      postNative({ type: 'activateAntigravity' });
      if (stackExpanded) setStackExpanded(false);
      showToast(t('jumpDisabled'), 2600);
      return;
    }

    const focusPromise = apiPost('/api/ui/focus', {
      conversationId: targetId,
      parentConversationId: parentId || '',
    });
    postNative({ type: 'activateAntigravity' });
    if (isOverlay && stackExpanded) {
      setStackExpanded(false);
    }

    try {
      const res = await focusPromise;
      if (res.bridged) {
        if (labelTitle) showToast(t('toastJumped', { title: labelTitle.slice(0, 18) }), 1600);
      } else {
        showToast(t('toastBridgeHint'), 2600);
      }
    } catch {}
  }

  async function sendQuickReply(session, text) {
    const msg = String(text || '').trim();
    if (!msg || !session?.id) return;
    if (!currentSnapshot?.capabilities?.agentActions) { showToast(t('agentActionsDisabled'), 3200); return; }
    // Optimistic UI feedback immediately before roundtrip completes!
    optimisticSent.set(session.id, Date.now() + 6000);
    if (activeAlert && (activeAlert.conversationId === session.id || activeAlert.parentConversationId === session.id)) {
      clearActiveAlert();
    }
    openReplySessionId = '';
    postNative({ type: 'focusInput', active: false });
    if (currentSnapshot) renderBannerDeck(currentSnapshot, { force: true });

    try {
      await apiPost('/api/sessions/reply', {
        conversationId: session.id,
        projectId: session.projectId || '',
        message: msg,
      });
      showToast(t('toastReplySent', { title: (session.title || '').slice(0, 16) }), 2000);
      await pollState();
    } catch (err) {
      optimisticSent.delete(session.id);
      showToast(`Error: ${err.message}`, 2400);
      if (currentSnapshot) renderBannerDeck(currentSnapshot, { force: true });
    }
  }

  async function startNewBackgroundTask(text) {
    const msg = String(text || '').trim();
    if (!msg) return;
    if (!currentSnapshot?.capabilities?.agentActions) { showToast(t('agentActionsDisabled'), 3200); return; }
    const focused = (currentSnapshot?.sessions || []).find((s) => s.isFocused) || (currentSnapshot?.sessions || [])[0];
    composeNewOpen = false;
    postNative({ type: 'focusInput', active: false });
    terrarium.triggerTransient('working', 2.4, '');
    if (currentSnapshot) renderBannerDeck(currentSnapshot, { force: true });

    try {
      await apiPost('/api/sessions/new', {
        message: msg,
        projectId: focused?.projectId || '',
      });
      showToast(t('toastTaskStarted'), 2200);
      setTimeout(() => pollState(), 700);
    } catch (err) {
      showToast(`Error: ${err.message}`, 2400);
    }
  }

  // -------------------------------------------------------------------------
  // Sidecar Host SSE + Poll-Fallback Bridge (<5ms jump from Floating Overlay)
  // -------------------------------------------------------------------------
  const bridgeId = isSidecarIframe && !isOverlay && typeof window.sidecar?.ui?.toggleConversation === 'function'
    ? `b_${Math.random().toString(36).slice(2, 10)}`
    : '';
  const isPaneVisible = () => window.innerWidth > 0 && window.innerHeight > 0;
  const handledFocusReqIds = new Set();

  function handleIncomingFocus(msg) {
    if (!msg?.conversationId || !window.sidecar?.ui?.toggleConversation) return;
    const reqId = Number(msg.reqId || 0);
    if (reqId && handledFocusReqIds.has(reqId)) return;
    if (reqId) {
      handledFocusReqIds.add(reqId);
      if (handledFocusReqIds.size > 40) {
        const first = handledFocusReqIds.values().next().value;
        handledFocusReqIds.delete(first);
      }
    }
    window.sidecar.ui.toggleConversation(msg.conversationId);
    if (reqId && bridgeId) {
      apiPost('/api/ui/ack', { reqId, bridgeId }).catch(() => {});
    }
  }

  let lastReportedPaneVis = null;
  let lastReportedPageVis = null;
  function reportBridgeState(force = false) {
    if (!bridgeId) return;
    const vis = isPaneVisible();
    const pageVis = !document.hidden;
    if (!force && vis === lastReportedPaneVis && pageVis === lastReportedPageVis) return;
    lastReportedPaneVis = vis;
    lastReportedPageVis = pageVis;
    apiPost('/api/ui/bridge-state', {
      bridgeId,
      visible: vis,
      pageVisible: pageVis,
      conversationId: convId(),
    }).catch(() => {});
  }

  if (bridgeId && typeof EventSource !== 'undefined') {
    let activeEs = null;
    let sseSuperseded = false;
    let sseRetryTimer = null;

    const closeBridge = () => {
      if (sseRetryTimer) {
        clearTimeout(sseRetryTimer);
        sseRetryTimer = null;
      }
      if (activeEs) {
        try { activeEs.close(); } catch {}
        activeEs = null;
      }
    };

    const connectBridge = async () => {
      if (activeEs || sseSuperseded) return;
      try { await ensureReadToken(); } catch {
        if (!sseRetryTimer) sseRetryTimer = setTimeout(() => { sseRetryTimer = null; connectBridge(); },3000);
        return;
      }
      if (activeEs || sseSuperseded) return;
      const qs = new URLSearchParams({
        bridgeId,
        visible: isPaneVisible() ? '1' : '0',
        pageVisible: document.hidden ? '0' : '1',
        conversationId: convId(),
      });
      const es = new EventSource(withTokenUrl(`/api/ui/events?${qs.toString()}`));
      activeEs = es;
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'superseded') {
            sseSuperseded = true;
            closeBridge();
            return;
          }
          if (msg.type === 'focus-conversation') {
            handleIncomingFocus(msg);
          }
        } catch {}
      };
      es.onerror = () => {
        readTokenAt = 0; // A backend restart invalidates scoped tokens.
        if (activeEs === es) activeEs = null;
        es.close();
        if (!sseSuperseded && !sseRetryTimer) {
          sseRetryTimer = setTimeout(() => {
            sseRetryTimer = null;
            connectBridge();
          }, 3000);
        }
      };
    };

    const maybeReviveBridge = () => {
      if (sseSuperseded && isPaneVisible() && !document.hidden) {
        sseSuperseded = false;
        connectBridge();
      }
    };

    connectBridge();
    window.addEventListener('resize', () => { reportBridgeState(false); maybeReviveBridge(); });
    document.addEventListener('visibilitychange', () => { reportBridgeState(false); maybeReviveBridge(); });
    window.addEventListener('focus', () => { reportBridgeState(true); maybeReviveBridge(); });
    window.addEventListener('pagehide', closeBridge);
    window.addEventListener('beforeunload', closeBridge);
  }

  // -------------------------------------------------------------------------
  // Terrarium Instance
  // -------------------------------------------------------------------------
  const terrarium = new window.PetTerrarium(canvasEl, {
    onOverlayPointerDown() {
      postNative({ type: 'beginPossibleDrag' });
    },
    onHoverMainChange(hovered) {
      if (!isOverlay || stackExpanded) return;
      clearTimeout(peekShowTimer);
      clearTimeout(peekHideTimer);
      if (hovered && bannerSnoozed) {
        peekShowTimer = setTimeout(() => {
          peekActive = true;
          if (currentSnapshot) renderBannerDeck(currentSnapshot, { force: true });
          syncNativeBounds();
        }, 520);
      } else if (!hovered && peekActive && !bannerHovering) {
        peekHideTimer = setTimeout(() => {
          if (!bannerHovering) {
            peekActive = false;
            if (currentSnapshot) renderBannerDeck(currentSnapshot, { force: true });
            syncNativeBounds();
          }
        }, 360);
      }
    },
    onSpriteLoaded(petId) {
      const thumb = petGridEl?.querySelector(`canvas.pet-thumb[data-pet-id="${CSS.escape(petId)}"]`);
      const meta = (currentSnapshot?.pets || []).find((p) => p.id === petId);
      if (thumb && meta) {
        terrarium.renderPetThumbnail(thumb, meta);
      }
      if (miniAvatarEl && meta && (forcedPet || currentSnapshot?.profile?.activePetId) === petId) {
        terrarium.renderMiniAvatar(miniAvatarEl, meta);
      }
    },
    async onPatMain() {
      showToast(t('toastPat'), 1500);
      try {
        applySnapshot(await apiPost('/api/interact', { action: 'pet', conversationId: convId() }));
      } catch {}
    },
    onDoubleClickMain() {
      const items = buildBannerItems(currentSnapshot);
      const urgent = items.find((i) => i.status === 'waiting' || i.status === 'error') || items[0];
      if (isOverlay) {
        if (urgent) {
          focusConversation(urgent.jumpId, urgent.parentId, urgent.title);
        } else {
          postNative({ type: 'activateAntigravity' });
        }
      } else {
        setStackExpanded(!stackExpanded);
      }
    },
    async onEatTreat() {
      showToast(t('toastFeed'), 1500);
      try {
        applySnapshot(await apiPost('/api/interact', { action: 'feed', conversationId: convId() }));
      } catch {}
    },
    onClickCompanion(sub) {
      if (!sub) return;
      if (sub.conversationId && !sub.conversationId.startsWith('demo-')) {
        highlightedSubId = sub.conversationId;
        focusConversation(sub.conversationId, sub.parentConversationId || '', sub.role);
        if (isOverlay && !stackExpanded && sub.lastText) {
          promoteAlertBanner({
            kind: 'subagent',
            conversationId: sub.conversationId,
            parentConversationId: sub.parentConversationId || '',
            title: sub.role,
            text: sub.activity || sub.lastText,
          });
        } else if (stackExpanded && currentSnapshot) {
          renderBannerDeck(currentSnapshot, { force: true });
        }
      } else {
        showToast(`${sub.role} · ${sub.activity || moodText(sub.mood)}`, 1800);
      }
    },
  });

  new ResizeObserver(() => {
    terrarium.resize();
    if (isOverlay) syncNativeBounds();
  }).observe(canvasEl.parentElement);

  window.addEventListener('resize', () => {
    terrarium.resize();
    if (isOverlay) syncNativeBounds();
  });

  canvasEl.addEventListener('pointermove', () => {
    const sub = terrarium.hoveredCompanion;
    if (sub) {
      hoverHintEl.textContent = sub.conversationId.startsWith('demo-')
        ? `${sub.role} · ${moodText(sub.mood)}`
        : `${sub.role} · ${t('clickToOpenSub')}`;
      hoverHintEl.classList.remove('hidden');
    } else {
      hoverHintEl.classList.add('hidden');
    }
  });
  canvasEl.addEventListener('pointerleave', () => hoverHintEl.classList.add('hidden'));

  // -------------------------------------------------------------------------
  // Banner Notification Lifecycle (Hover-Pause + Persistent Waiting/Error)
  // -------------------------------------------------------------------------
  function isPersistentAlert(alert) {
    return alert && (alert.kind === 'waiting' || alert.kind === 'error');
  }

  function clearActiveAlert() {
    clearTimeout(alertHideTimer);
    alertHideTimer = null;
    activeAlert = null;
    alertBatchCompletedCount = 0;
  }

  function scheduleAlertAutoDismiss(ms = 8500) {
    clearTimeout(alertHideTimer);
    alertHideTimer = null;
    if (!activeAlert || isPersistentAlert(activeAlert) || bannerHovering) return;
    alertHideTimer = setTimeout(() => {
      if (bannerHovering) return;
      clearActiveAlert();
      if (currentSnapshot) renderBannerDeck(currentSnapshot);
      syncNativeBounds();
    }, ms);
  }

  bannerStackEl?.addEventListener('pointerenter', () => {
    bannerHovering = true;
    clearTimeout(alertHideTimer);
    clearTimeout(peekHideTimer);
  });

  bannerStackEl?.addEventListener('pointerleave', () => {
    bannerHovering = false;
    if (activeAlert && !isPersistentAlert(activeAlert)) {
      scheduleAlertAutoDismiss(2800);
    }
    if (peekActive && !stackExpanded) {
      peekHideTimer = setTimeout(() => {
        if (!bannerHovering) {
          peekActive = false;
          if (currentSnapshot) renderBannerDeck(currentSnapshot, { force: true });
          syncNativeBounds();
        }
      }, 360);
    }
  });

  function promoteAlertBanner(alert) {
    if (!alert) return;
    const now = Date.now();
    const incomingPrio = ALERT_PRIORITY[alert.kind] || 1;
    const currentPrio = activeAlert ? (ALERT_PRIORITY[activeAlert.kind] || 1) : 0;

    // Coalesce burst completions within 2.5s cleanly
    if (activeAlert && activeAlert.kind === 'completed' && alert.kind === 'completed' && (now - alertCreatedAt) < 2500) {
      alertBatchCompletedCount = Math.max(2, alertBatchCompletedCount + 1);
      activeAlert = { ...alert, batchCount: alertBatchCompletedCount };
      alertCreatedAt = now;
    } else if (!activeAlert || incomingPrio >= currentPrio || alert.conversationId === activeAlert.conversationId) {
      activeAlert = alert;
      alertBatchCompletedCount = alert.kind === 'completed' ? 1 : 0;
      alertCreatedAt = now;
    }

    bannerSnoozed = false;
    peekActive = false;
    if (alert.conversationId) dismissedBySession.delete(alert.conversationId);
    if (alert.parentConversationId) dismissedBySession.delete(alert.parentConversationId);

    scheduleAlertAutoDismiss(8500);
    if (currentSnapshot) renderBannerDeck(currentSnapshot); // unforced: keeps text being typed
    syncNativeBounds();
  }

  // -------------------------------------------------------------------------
  // Codex-Style Stacked & Expandable Floating Banner Deck + Swipe-to-Dismiss
  // -------------------------------------------------------------------------
  function formatAge(ms) {
    if (!ms) return '';
    const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (sec < 35) return I18N.lang === 'zh' ? '刚刚' : 'now';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h`;
    return `${Math.floor(hr / 24)}d`;
  }

  function statusSubtitle(sess) {
    const optExp = optimisticSent.get(sess.id);
    if (optExp && optExp > Date.now()) {
      return t('toastSentOptimistic');
    }
    const statusLabelMap = {
      running: t('statusRunning'),
      waiting: t('statusWaiting'),
      completed: t('statusDone'),
      error: t('statusError'),
      idle: t('statusIdle'),
    };
    if (sess.activity) return sess.activity;
    return statusLabelMap[sess.status] || t('statusIdle');
  }

  function buildBannerItems(snap) {
    const sessions = Array.isArray(snap?.sessions) ? snap.sessions : [];
    const items = [];
    const seen = new Set();

    // 1. Active proactive alert promotes to front of stack
    if (activeAlert) {
      const prefixMap = {
        completed: t('alertDone'),
        waiting: t('alertWait'),
        error: t('alertErr'),
        subagent: t('alertSub'),
      };
      const matchSess = sessions.find((s) => s.id === (activeAlert.parentConversationId || activeAlert.conversationId));
      const targetId = activeAlert.conversationId || matchSess?.id || '';
      const subText = activeAlert.batchCount > 1
        ? t('alertBatchDone', { n: activeAlert.batchCount })
        : (activeAlert.text || prefixMap[activeAlert.kind] || '');
      items.push({
        id: matchSess?.id || targetId,
        jumpId: targetId,
        parentId: activeAlert.parentConversationId || '',
        projectId: matchSess?.projectId || '',
        title: activeAlert.title || matchSess?.title || targetId,
        subtitle: activeAlert.batchCount > 1
          ? subText
          : (prefixMap[activeAlert.kind] && subText && !subText.startsWith(prefixMap[activeAlert.kind])
              ? `${prefixMap[activeAlert.kind]} · ${subText}`
              : (subText || prefixMap[activeAlert.kind] || '')),
        status: activeAlert.kind || 'completed',
        updatedAt: Date.now(),
        contextTokens: matchSess?.contextTokens || 0,
        cacheHitPct: matchSess?.cacheHitPct || 0,
        contextLevel: matchSess?.contextLevel || 'ok',
        subagents: matchSess?.subagents || [],
        isAlert: true,
        isFocused: Boolean(matchSess?.isFocused),
      });
      if (matchSess?.id) seen.add(matchSess.id);
      if (targetId) seen.add(targetId);
    }

    // 2. Sessions ordered by backend live priority (skip explicitly dismissed unchanged cards)
    for (const sess of sessions) {
      if (seen.has(sess.id)) continue;
      const dismissedTs = dismissedBySession.get(sess.id);
      const hasHighCtx = sess.contextLevel === 'warn' || sess.contextLevel === 'high';
      if (!stackExpanded && !hasHighCtx && dismissedTs && dismissedTs === (sess.updatedAt || 0) && sess.status !== 'running' && sess.status !== 'waiting') {
        continue;
      }
      seen.add(sess.id);
      const isOptimistic = (optimisticSent.get(sess.id) || 0) > Date.now();
      const ctxLbl = (sess.contextTokens || 0) >= 150000 ? formatCtxTokens(sess.contextTokens) : '';
      const rawSub = statusSubtitle(sess);
      const subtitle = (!isOptimistic && hasHighCtx && sess.status !== 'running' && sess.status !== 'error')
        ? t('ctxBannerHint', { ctx: ctxLbl })
        : rawSub;
      items.push({
        id: sess.id,
        jumpId: sess.id,
        parentId: '',
        projectId: sess.projectId || '',
        title: sess.title || sess.id,
        subtitle,
        status: isOptimistic ? 'running' : (sess.status || 'idle'),
        updatedAt: sess.updatedAt || 0,
        contextTokens: sess.contextTokens || 0,
        cacheHitPct: sess.cacheHitPct || 0,
        contextLevel: sess.contextLevel || 'ok',
        subagents: sess.subagents || [],
        isAlert: false,
        isOptimistic,
        isFocused: Boolean(sess.isFocused),
      });
    }

    return items;
  }

  function attachSwipeDismiss(card, onDismiss) {
    card.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      if (ev.target.closest('button, input, .reply-box')) return;
      const startX = ev.clientX;
      const startY = ev.clientY;
      let dx = 0;
      let swiping = false;

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };

      const onMove = (mEv) => {
        const curDx = mEv.clientX - startX;
        const curDy = mEv.clientY - startY;
        if (!swiping) {
          if (Math.abs(curDx) > 10 && Math.abs(curDx) > Math.abs(curDy) * 1.4) {
            swiping = true;
            card.classList.add('swiping');
          } else if (Math.abs(curDy) > 12) {
            cleanup();
            return;
          }
        }
        if (swiping) {
          dx = curDx;
          card.style.transform = `translateX(${dx}px)`;
          card.style.opacity = String(Math.max(0.22, 1 - Math.abs(dx) / 180));
        }
      };

      const onUp = () => {
        cleanup();
        if (!swiping) return;
        card.classList.remove('swiping');
        justSwiped = true;
        setTimeout(() => { justSwiped = false; }, 140);

        if (Math.abs(dx) >= 72) {
          card.classList.add(dx > 0 ? 'swipe-out-right' : 'swipe-out-left');
          setTimeout(() => onDismiss(), 175);
        } else {
          card.style.transform = '';
          card.style.opacity = '';
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  function dismissBannerItem(item) {
    if (item.isAlert) {
      clearActiveAlert();
    } else if (item.id) {
      dismissedBySession.set(item.id, item.updatedAt || Date.now());
    }
    if (!stackExpanded) {
      const remaining = buildBannerItems(currentSnapshot);
      if (remaining.length === 0) {
        bannerSnoozed = true;
        peekActive = false;
      }
    }
    if (currentSnapshot) renderBannerDeck(currentSnapshot, { force: true });
    syncNativeBounds();
  }

  function setStackExpanded(next, { focusReplyForId = '', openNewCompose = false } = {}) {
    stackExpanded = Boolean(next);
    if (stackExpanded) {
      bannerSnoozed = false;
      peekActive = false;
      unreadAlertKind = '';
      dockDotEl?.classList.add('hidden');
      composeNewOpen = Boolean(openNewCompose);
      if (focusReplyForId) {
        composeNewOpen = false;
        openReplySessionId = focusReplyForId;
      } else if (composeNewOpen) {
        openReplySessionId = '';
      }
    } else {
      composeNewOpen = false;
      openReplySessionId = '';
      postNative({ type: 'focusInput', active: false });
    }

    document.documentElement.classList.toggle('popover-open', stackExpanded);
    bannerStackEl.classList.toggle('expanded', stackExpanded);
    dockExpandEl?.setAttribute('aria-expanded', stackExpanded ? 'true' : 'false');
    if (dockExpandEl) {
      dockExpandEl.title = stackExpanded ? t('dockCollapseTitle') : t('dockExpandTitle');
    }
    hudSessBtnEl?.setAttribute('aria-expanded', stackExpanded ? 'true' : 'false');

    if (currentSnapshot) {
      renderBannerDeck(currentSnapshot, { force: true });
    }

    if (stackExpanded && (focusReplyForId || openNewCompose)) {
      requestAnimationFrame(() => {
        const inp = bannerListEl.querySelector('.reply-input');
        if (inp) {
          postNative({ type: 'focusInput', active: true });
          inp.focus();
        }
      });
    }

    postNative({ type: 'setExpanded', expanded: stackExpanded });
    const resync = () => {
      terrarium.resize();
      syncNativeBounds();
    };
    requestAnimationFrame(resync);
    if (isOverlay) {
      setTimeout(resync, 85);
      setTimeout(resync, 210);
    }
  }

  function buildComposeCard(items) {
    const card = document.createElement('div');
    card.className = 'banner-card compose-card reply-open';
    card.style.setProperty('--idx', '0');

    const head = document.createElement('div');
    head.className = 'compose-head';

    const tabs = document.createElement('div');
    tabs.className = 'compose-tabs';

    const tabNew = document.createElement('button');
    tabNew.type = 'button';
    tabNew.className = 'compose-tab active';
    tabNew.textContent = t('composeTabNew');

    const tabReply = document.createElement('button');
    tabReply.type = 'button';
    tabReply.className = 'compose-tab';
    tabReply.textContent = t('composeTabReply');
    tabReply.disabled = items.length === 0;
    tabReply.addEventListener('click', () => {
      const target = items.find((i) => i.status === 'waiting') || items[0];
      if (!target) return;
      composeNewOpen = false;
      openReplySessionId = target.id;
      renderBannerDeck(currentSnapshot, { force: true });
      requestAnimationFrame(() => {
        const inp = bannerListEl.querySelector('.reply-input');
        if (inp) {
          postNative({ type: 'focusInput', active: true });
          inp.focus();
        }
      });
    });

    tabs.append(tabNew, tabReply);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'banner-act-btn';
    closeBtn.innerHTML = ICONS.close;
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.addEventListener('click', () => {
      composeNewOpen = false;
      postNative({ type: 'focusInput', active: false });
      renderBannerDeck(currentSnapshot, { force: true });
    });

    head.append(tabs, closeBtn);
    card.appendChild(head);

    const rbox = document.createElement('div');
    rbox.className = 'reply-box';

    const composer = document.createElement('div');
    composer.className = 'reply-composer';

    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'reply-input';
    inp.placeholder = t('newTaskPlaceholder');
    inp.addEventListener('focus', () => postNative({ type: 'focusInput', active: true }));
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault();
        startNewBackgroundTask(inp.value);
      } else if (ev.key === 'Escape') {
        ev.stopPropagation();
        composeNewOpen = false;
        postNative({ type: 'focusInput', active: false });
        renderBannerDeck(currentSnapshot, { force: true });
      }
    });

    const sendB = document.createElement('button');
    sendB.type = 'button';
    sendB.className = 'reply-send';
    sendB.title = t('btnSend');
    sendB.setAttribute('aria-label', t('btnSend'));
    sendB.innerHTML = ICONS.sendUp;
    sendB.addEventListener('click', () => startNewBackgroundTask(inp.value));

    composer.append(inp, sendB);

    const chips = document.createElement('div');
    chips.className = 'quick-chips';
    const presets = I18N.lang === 'zh'
      ? [['总结改动', '总结最近改动'], ['跑测试', '跑测试并汇报结果'], ['检查代码', '检查未提交代码风险']]
      : [['Summarize changes', 'Summarize recent changes'], ['Run tests', 'Run tests and report'], ['Review diff', 'Review uncommitted diff']];
    for (const [label, phrase] of presets) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'q-chip';
      chip.textContent = label;
      chip.title = phrase;
      chip.addEventListener('click', () => startNewBackgroundTask(phrase));
      chips.appendChild(chip);
    }

    rbox.append(composer, chips);
    card.appendChild(rbox);
    return card;
  }

  function renderBannerDeck(snap, { force = false } = {}) {
    if (!bannerStackEl || !bannerListEl) return;

    // Preserve active typing / Chinese IME composition inside quick-reply or new-task input
    if (!force && document.activeElement && document.activeElement.classList.contains('reply-input')) {
      return;
    }

    const items = buildBannerItems(snap);
    const shouldShow = stackExpanded || (isOverlay ? ((!bannerSnoozed || peekActive) && items.length > 0) : Boolean(activeAlert));

    bannerStackEl.classList.toggle('hidden', !shouldShow);
    bannerStackEl.classList.toggle('expanded', stackExpanded);
    stackBarEl.classList.toggle('hidden', !stackExpanded);

    // Suppress redundant Canvas activity bubble whenever the Codex floating banner is visible
    terrarium.setSuppressActivityBubble(shouldShow);

    if (!shouldShow) {
      lastBannerRenderSig = '';
      return;
    }

    // Update whisper-quiet floating header bar when expanded
    const sum = snap.sessionSummary || { running: 0, total: 0 };
    stackSummaryEl.textContent = t('popHeader', { run: sum.running || 0, total: sum.total || 0 });
    const soundOn = Boolean(snap.profile?.soundEnabled);
    btnSoundEl.innerHTML = soundOn ? ICONS.bell : ICONS.bellOff;
    btnSoundEl.classList.toggle('active', soundOn);
    btnSoundEl.title = soundOn ? t('soundOn') : t('soundOff');
    btnStackNewEl?.classList.toggle('active', composeNewOpen);

    // Avoid redundant DOM churn on 1.5s poll so CSS hover/swipe animations stay buttery smooth
    const renderSig = JSON.stringify({
      exp: stackExpanded,
      compose: composeNewOpen,
      reply: openReplySessionId,
      hi: highlightedSubId,
      items: (stackExpanded ? items : items.slice(0, 3)).map((it) => [
        it.id, it.title, it.subtitle, it.status, it.isAlert, it.isOptimistic, it.subagents?.length || 0, it.contextLevel, Math.round((it.contextTokens || 0) / 1000),
      ]),
    });
    if (!force && renderSig === lastBannerRenderSig) {
      return;
    }
    lastBannerRenderSig = renderSig;

    bannerListEl.innerHTML = '';
    bannerListEl.classList.remove('has-depth-2', 'has-depth-3');

    if (stackExpanded && composeNewOpen) {
      bannerListEl.appendChild(buildComposeCard(items));
    }

    if (items.length === 0) {
      if (!composeNewOpen) {
        const empty = document.createElement('div');
        empty.className = 'banner-empty';
        empty.textContent = t('popEmpty');
        bannerListEl.appendChild(empty);
      }
      return;
    }

    const visibleItems = stackExpanded ? items : items.slice(0, 3);
    if (!stackExpanded) {
      if (visibleItems.length === 2) bannerListEl.classList.add('has-depth-2');
      else if (visibleItems.length >= 3) bannerListEl.classList.add('has-depth-3');
    }

    visibleItems.forEach((item, index) => {
      const card = document.createElement('div');
      card.className = `banner-card${openReplySessionId === item.id ? ' reply-open' : ''}${item.isOptimistic ? ' optimistic-sent' : ''}`;
      if (!stackExpanded) {
        card.dataset.depth = String(index);
      } else {
        card.style.setProperty('--idx', String(index + (composeNewOpen ? 1 : 0)));
      }

      if (stackExpanded || index === 0) {
        attachSwipeDismiss(card, () => dismissBannerItem(item));
      }

      card.addEventListener('click', () => {
        if (justSwiped) return;
        if (!stackExpanded && items.length > 1) {
          setStackExpanded(true);
        } else {
          focusConversation(item.jumpId, item.parentId, item.title);
        }
      });

      const head = document.createElement('div');
      head.className = 'banner-head';

      const showDot = stackExpanded || item.status === 'running' || item.status === 'waiting' || item.status === 'error' || item.isAlert;
      if (showDot) {
        card.classList.add('has-dot');
        const dot = document.createElement('span');
        dot.className = `pill-dot ${item.status || 'idle'}`;
        head.appendChild(dot);
      }

      const title = document.createElement('div');
      title.className = 'banner-title';
      title.textContent = item.title;
      title.title = item.title;
      head.appendChild(title);

      const hasCtxWarn = item.contextLevel === 'warn' || item.contextLevel === 'high';
      if ((item.contextTokens || 0) > 0 && (stackExpanded || (index === 0 && hasCtxWarn))) {
        const ctxTag = document.createElement('span');
        ctxTag.className = `banner-ctx-tag${hasCtxWarn ? ` ${item.contextLevel}` : ''}`;
        const ctxLbl = formatCtxTokens(item.contextTokens);
        ctxTag.textContent = hasCtxWarn ? `🧹 ${ctxLbl}` : ctxLbl;
        ctxTag.title = t('ctxTagTitle', { ctx: ctxLbl, cache: item.cacheHitPct ?? 0 });
        head.appendChild(ctxTag);
      }

      if (!stackExpanded && index === 0 && items.length > 1) {
        const more = document.createElement('span');
        const bgHasWarn = items.slice(1).some((x) => x.contextLevel === 'warn' || x.contextLevel === 'high');
        more.className = `banner-stack-count${bgHasWarn ? ' has-ctx-warn' : ''}`;
        more.textContent = t('stackMore', { n: items.length - 1 });
        head.appendChild(more);
      }

      if (stackExpanded && item.updatedAt) {
        const age = document.createElement('span');
        age.className = 'banner-age';
        age.textContent = formatAge(item.updatedAt);
        head.appendChild(age);
      }

      if (stackExpanded || index === 0) {
        const actions = document.createElement('div');
        actions.className = 'banner-actions';

        const replyBtn = document.createElement('button');
        replyBtn.type = 'button';
        replyBtn.className = `banner-act-btn${openReplySessionId === item.id ? ' active' : ''}`;
        replyBtn.title = t('btnReply');
        replyBtn.setAttribute('aria-label', t('btnReply'));
        replyBtn.innerHTML = ICONS.reply;
        replyBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (!stackExpanded) {
            setStackExpanded(true, { focusReplyForId: item.id });
            return;
          }
          composeNewOpen = false;
          openReplySessionId = openReplySessionId === item.id ? '' : item.id;
          renderBannerDeck(snap, { force: true });
          if (openReplySessionId === item.id) {
            requestAnimationFrame(() => {
              const inp = bannerListEl.querySelector('.reply-input');
              if (inp) {
                postNative({ type: 'focusInput', active: true });
                inp.focus();
              }
            });
          } else {
            postNative({ type: 'focusInput', active: false });
          }
        });

        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.className = 'banner-act-btn';
        jumpBtn.title = t('btnLocate');
        jumpBtn.setAttribute('aria-label', t('btnLocate'));
        jumpBtn.innerHTML = ICONS.jump;
        jumpBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          focusConversation(item.jumpId, item.parentId, item.title);
        });

        if (canUseAgent()) actions.append(replyBtn);
        actions.append(jumpBtn);

        if (!stackExpanded) {
          const hideBtn = document.createElement('button');
          hideBtn.type = 'button';
          hideBtn.className = 'banner-act-btn';
          hideBtn.title = t('dismissBanner');
          hideBtn.setAttribute('aria-label', t('dismissBanner'));
          hideBtn.innerHTML = ICONS.close;
          hideBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            clearActiveAlert();
            bannerSnoozed = true;
            peekActive = false;
            renderBannerDeck(snap, { force: true });
            syncNativeBounds();
          });
          actions.appendChild(hideBtn);
        }

        head.appendChild(actions);
      }

      card.appendChild(head);

      if (item.subtitle) {
        const sub = document.createElement('div');
        sub.className = 'banner-subtitle';
        sub.textContent = item.subtitle;
        card.appendChild(sub);
      }

      if (stackExpanded && Array.isArray(item.subagents) && item.subagents.length > 0) {
        const tree = document.createElement('div');
        tree.className = 'sub-tree';
        for (const sub of item.subagents.slice(-4)) {
          const srow = document.createElement('div');
          srow.className = `sub-row${sub.conversationId === highlightedSubId ? ' highlight' : ''}`;
          srow.title = sub.lastText || sub.activity || t('clickToOpenSub');
          srow.addEventListener('click', (ev) => {
            ev.stopPropagation();
            focusConversation(sub.conversationId, item.id, sub.role);
          });

          const sdot = document.createElement('span');
          sdot.className = `pill-dot ${sub.active ? 'running' : 'idle'}`;

          const srole = document.createElement('span');
          srole.className = 'sub-role';
          srole.textContent = sub.role;

          const ssep = document.createElement('span');
          ssep.className = 'sub-sep';
          ssep.textContent = '·';

          const sinfo = document.createElement('span');
          sinfo.className = 'sub-info';
          sinfo.textContent = sub.activity || sub.lastText || moodText(sub.mood);

          const sjump = document.createElement('span');
          sjump.className = 'sub-jump-icon';
          sjump.innerHTML = ICONS.jump;

          srow.append(sdot, srole, ssep, sinfo, sjump);
          tree.appendChild(srow);
        }
        card.appendChild(tree);
      }

      if (stackExpanded && openReplySessionId === item.id) {
        const rbox = document.createElement('div');
        rbox.className = 'reply-box';
        rbox.addEventListener('click', (ev) => ev.stopPropagation());

        const composer = document.createElement('div');
        composer.className = 'reply-composer';

        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'reply-input';
        inp.placeholder = t('replyPlaceholder');
        inp.addEventListener('focus', () => postNative({ type: 'focusInput', active: true }));
        inp.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
            ev.preventDefault();
            sendQuickReply(item, inp.value);
          } else if (ev.key === 'Escape') {
            ev.stopPropagation();
            openReplySessionId = '';
            postNative({ type: 'focusInput', active: false });
            renderBannerDeck(snap, { force: true });
          }
        });

        const sendB = document.createElement('button');
        sendB.type = 'button';
        sendB.className = 'reply-send';
        sendB.title = t('btnSend');
        sendB.setAttribute('aria-label', t('btnSend'));
        sendB.innerHTML = ICONS.sendUp;
        sendB.addEventListener('click', () => sendQuickReply(item, inp.value));

        composer.append(inp, sendB);

        const chips = document.createElement('div');
        chips.className = 'quick-chips';
        const presets = I18N.lang === 'zh'
          ? ['继续', '可以，按这个做', '跑一下测试验证']
          : ['Continue', 'Looks good, go ahead', 'Run tests and verify'];
        for (const phrase of presets) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'q-chip';
          chip.textContent = phrase;
          chip.addEventListener('click', () => sendQuickReply(item, phrase));
          chips.appendChild(chip);
        }

        rbox.append(composer, chips);
        card.appendChild(rbox);
      }

      bannerListEl.appendChild(card);
    });

    if (isOverlay) {
      requestAnimationFrame(() => syncNativeBounds());
    }
  }

  // Codex 3-Action Dock & Header Actions
  dockReplyEl?.addEventListener('click', () => {
    const items = buildBannerItems(currentSnapshot);
    const waiting = items.find((i) => i.status === 'waiting');
    if (waiting && !composeNewOpen) {
      setStackExpanded(true, { focusReplyForId: waiting.id });
    } else {
      setStackExpanded(true, { openNewCompose: true });
    }
  });

  btnStackNewEl?.addEventListener('click', () => {
    composeNewOpen = !composeNewOpen;
    if (composeNewOpen) openReplySessionId = '';
    renderBannerDeck(currentSnapshot, { force: true });
    if (composeNewOpen) {
      requestAnimationFrame(() => {
        const inp = bannerListEl.querySelector('.reply-input');
        if (inp) {
          postNative({ type: 'focusInput', active: true });
          inp.focus();
        }
      });
    } else {
      postNative({ type: 'focusInput', active: false });
    }
  });

  dockActivityEl?.addEventListener('click', () => {
    const items = buildBannerItems(currentSnapshot);
    const target = items[0];
    if (target) {
      unreadAlertKind = '';
      dockDotEl?.classList.add('hidden');
      focusConversation(target.jumpId, target.parentId, target.title);
    } else {
      setStackExpanded(!stackExpanded);
    }
  });

  dockExpandEl?.addEventListener('click', () => setStackExpanded(!stackExpanded));
  hudSessBtnEl?.addEventListener('click', () => setStackExpanded(!stackExpanded));
  btnStackCloseEl?.addEventListener('click', () => setStackExpanded(false));
  btnStackMiniEl?.addEventListener('click', () => setMiniMode(true));

  miniCapsuleEl?.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || ev.target.closest('button')) return;
    miniDragMoved = false;
    postNative({ type: 'beginPossibleDrag' });
  });
  miniCapsuleEl?.addEventListener('click', (ev) => {
    if (ev.target.closest('button')) return;
    if (miniDragMoved) {
      miniDragMoved = false;
      return;
    }
    setMiniMode(false);
  });
  miniCapsuleEl?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      setMiniMode(false);
    }
  });
  miniComposeEl?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    openQuickCompose();
  });
  bannerStackEl?.addEventListener('click', (ev) => {
    if (!isOverlay && stackExpanded && ev.target === bannerStackEl) {
      setStackExpanded(false);
    }
  });

  btnSoundEl?.addEventListener('click', async () => {
    const next = !currentSnapshot?.profile?.soundEnabled;
    try {
      applySnapshot(await apiPost('/api/interact', { action: 'toggle-sound', enabled: next, conversationId: convId() }));
      showToast(next ? t('soundOn') : t('soundOff'), 1500);
    } catch {}
  });

  // -------------------------------------------------------------------------
  // UI Rendering from Snapshot + Live Pet Thumbnails
  // -------------------------------------------------------------------------
  function moodText(mood) {
    const map = {
      idle: 'moodIdle',
      waiting: 'moodWaiting',
      working: 'moodWorking',
      review: 'moodReview',
      jumping: 'moodJumping',
      waving: 'moodWaving',
      failed: 'moodFailed',
      sleeping: 'moodSleeping',
    };
    return t(map[mood] || 'moodIdle');
  }

  function displayPetName(pet) {
    if (!pet) return 'Pet';
    if (I18N.lang === 'zh' && pet.displayNameZh) return pet.displayNameZh;
    return pet.displayName || pet.id;
  }

  function sourceBadgeLabel(src) {
    if (src === 'codex') return t('sourceCodex');
    if (src === 'hatched') return t('sourceHatched');
    if (src === 'custom') return t('sourceCustom');
    return t('sourceBuiltin');
  }

  function buildDemoCompanions() {
    return [
      { conversationId: 'demo-1', role: 'Researcher', petId: 'builtin:bibo', mood: 'review', activity: 'Searching docs...', active: true },
      { conversationId: 'demo-2', role: 'Tester', petId: 'builtin:kuro', mood: 'working', activity: 'Running pytest...', active: true },
      { conversationId: 'demo-3', role: 'Reviewer', petId: 'builtin:pip', mood: 'waiting', activity: 'Checking diff...', active: true },
    ];
  }

  function renderPetGrid(snap) {
    const pets = snap.pets || [];
    const activeId = forcedPet || snap.profile?.activePetId;
    const nextKey = pets.map((p) => p.id).join('|');

    if (nextKey === renderedPetIdsKey && petGridEl.children.length === pets.length) {
      petGridEl.querySelectorAll('.pet-card').forEach((card) => {
        card.classList.toggle('active', card.dataset.petId === activeId);
      });
      return;
    }

    renderedPetIdsKey = nextKey;
    petGridEl.innerHTML = '';

    for (const pet of pets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.petId = pet.id;
      btn.className = `pet-card${pet.id === activeId ? ' active' : ''}`;

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'pet-thumb-wrap';

      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.className = 'pet-thumb';
      thumbCanvas.dataset.petId = pet.id;
      terrarium.renderPetThumbnail(thumbCanvas, pet);

      const check = document.createElement('span');
      check.className = 'pet-active-check';
      check.innerHTML = ICONS.checkSm;

      thumbWrap.append(thumbCanvas, check);

      if (pet.deletable) {
        const delBtn = document.createElement('span');
        delBtn.className = 'pet-delete-btn';
        delBtn.setAttribute('role', 'button');
        delBtn.tabIndex = 0;
        delBtn.title = t('deletePetTitle');
        delBtn.setAttribute('aria-label', t('deletePetTitle'));
        delBtn.innerHTML = ICONS.close;
        const doDelete = async (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          try {
            const next = await apiPost('/api/pets/delete', {
              petId: pet.id,
              conversationId: convId(),
            });
            applySnapshot(next);
            showToast(t('toastPetDeleted', { name: displayPetName(pet) }), 2200);
          } catch {}
        };
        delBtn.addEventListener('click', doDelete);
        delBtn.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') doDelete(ev);
        });
        thumbWrap.appendChild(delBtn);
      }

      const meta = document.createElement('div');
      meta.className = 'pet-card-meta';

      const nameRow = document.createElement('div');
      nameRow.className = 'pet-card-name';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = displayPetName(pet);

      const badge = document.createElement('span');
      const safeSource = ['codex', 'hatched', 'custom', 'builtin'].includes(pet.source) ? pet.source : 'builtin';
      badge.className = `src-badge ${safeSource}`;
      badge.textContent = sourceBadgeLabel(safeSource);

      nameRow.append(nameSpan, badge);

      const desc = document.createElement('div');
      desc.className = 'pet-card-desc';
      desc.textContent = (I18N.lang === 'zh' && pet.descriptionZh) ? pet.descriptionZh : (pet.description || '');

      meta.append(nameRow, desc);
      btn.append(thumbWrap, meta);

      btn.addEventListener('click', async () => {
        try {
          const next = await apiPost('/api/interact', {
            action: 'select-pet',
            petId: pet.id,
            conversationId: convId(),
          });
          applySnapshot(next);
        } catch {}
      });
      petGridEl.appendChild(btn);
    }
  }

  function clampScale(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 1.0;
    return Math.round(Math.min(1.65, Math.max(0.6, n)) * 100) / 100;
  }

  function updateScaleControlsUI(scale) {
    const pct = Math.round(scale * 100);
    if (scaleSliderEl && document.activeElement !== scaleSliderEl) {
      scaleSliderEl.value = String(pct);
    }
    if (scaleValueEl) scaleValueEl.textContent = `${pct}%`;
    if (btnScaleResetEl) btnScaleResetEl.classList.toggle('hidden', Math.abs(scale - 1.0) < 0.02);
    document.querySelectorAll('.scale-preset-btn[data-scale]').forEach((btn) => {
      const target = Number(btn.dataset.scale);
      btn.classList.toggle('active', Math.abs(target - scale) < 0.035);
    });
  }

  function applyPetScale(scale, { persist = false, notifyNative = false, showHud = false } = {}) {
    const next = clampScale(scale);
    currentScale = next;
    document.documentElement.style.setProperty('--pet-scale', String(next));
    document.documentElement.dataset.overlaySize = next < 0.88 ? 'small' : (next > 1.15 ? 'large' : 'medium');
    terrarium.setScale(next);
    updateScaleControlsUI(next);
    requestAnimationFrame(() => {
      terrarium.resize();
      if (isOverlay) syncNativeBounds();
    });
    if (notifyNative && isOverlay) {
      postNative({ type: 'setScale', scale: next });
    }
    if (showHud) {
      showToast(t('scaleToast', { pct: Math.round(next * 100) }), 950);
    }
    if (persist) {
      lastSyncedProfileScale = next;
      scaleHoldUntil = Date.now() + 2000;
      clearTimeout(scaleSaveTimer);
      scaleSaveTimer = setTimeout(() => {
        apiPost('/api/interact', { action: 'set-scale', scale: next, conversationId: convId() }).catch(() => {});
      }, 280);
    }
  }

  function setMiniMode(next, { notifyNative = true } = {}) {
    if (!isOverlay) return;
    const on = Boolean(next);
    if (miniMode === on && document.documentElement.classList.contains('mini-mode') === on) return;
    miniMode = on;
    if (miniMode && stackExpanded) {
      setStackExpanded(false);
    }
    document.documentElement.classList.toggle('mini-mode', miniMode);
    miniCapsuleEl?.classList.toggle('hidden', !miniMode);
    if (notifyNative) {
      postNative({ type: 'setMiniMode', mini: miniMode });
    }
    if (currentSnapshot) renderMiniCapsule(currentSnapshot);
    const resync = () => {
      terrarium.resize();
      syncNativeBounds();
    };
    requestAnimationFrame(resync);
    setTimeout(resync, 90);
  }

  function setEdgePeekState(side, revealed, strip) {
    if (!isOverlay) return;
    edgePeekSide = side || '';
    edgePeekRevealed = revealed !== false;
    if (Number.isFinite(Number(strip)) && Number(strip) > 30) {
      edgePeekStrip = Math.round(Number(strip));
    }
    const tucked = Boolean(edgePeekSide) && !edgePeekRevealed;
    document.documentElement.classList.toggle('edge-peeking', tucked);
    document.documentElement.style.setProperty('--peek-strip', `${edgePeekStrip}px`);
    if (edgePeekSide) {
      document.documentElement.dataset.edgePeek = edgePeekSide;
    } else {
      delete document.documentElement.dataset.edgePeek;
    }
    edgePeekTabEl?.classList.toggle('hidden', !tucked);
    terrarium.setEdgePeek(edgePeekSide, tucked, edgePeekStrip);
    if (edgePeekSide && edgePeekRevealed && !miniMode) {
      terrarium.triggerTransient('waving', 1.1, '');
    }
    requestAnimationFrame(() => syncNativeBounds());
  }

  function canUseAgent() {
    return Boolean(currentSnapshot?.capabilities?.agentActions);
  }

  // Grey out controls that the local security settings would refuse anyway.
  function updateCapabilityUI(snap) {
    const canAct = canUseAgent();
    for (const [el, key] of [[dockReplyEl, 'dockReplyTitle'], [btnStackNewEl, 'composeTabNew'], [miniComposeEl, 'miniComposeTitle']]) {
      if (!el) continue;
      el.disabled = !canAct;
      el.title = t(canAct ? key : 'agentActionsDisabled');
    }
    const canTrack = Boolean(snap.capabilities?.transcriptMetrics);
    chkSubagents.disabled = !canTrack;
    chkSubagents.closest('label').title = canTrack ? '' : t('subagentsUnavailable');
  }

  function openQuickCompose() {
    if (miniMode) setMiniMode(false);
    if (!canUseAgent()) {
      showToast(t('agentActionsDisabled'), 3200);
      return;
    }
    const items = buildBannerItems(currentSnapshot);
    const waiting = items.find((i) => i.status === 'waiting');
    if (waiting) {
      setStackExpanded(true, { focusReplyForId: waiting.id });
    } else {
      setStackExpanded(true, { openNewCompose: true });
    }
  }

  function renderMiniCapsule(snap) {
    if (!miniCapsuleEl || !snap) return;
    const sum = snap.sessionSummary || { total: 0, running: 0, waiting: 0 };
    const effectivePetId = forcedPet || snap.profile?.activePetId || 'builtin:mochi';
    const activePet = (snap.pets || []).find((p) => p.id === effectivePetId);
    if (miniAvatarEl && activePet) {
      terrarium.renderMiniAvatar(miniAvatarEl, activePet);
    }

    const alertKind = activeAlert?.kind || (sum.waiting > 0 ? 'waiting' : (sum.running > 0 ? 'running' : 'idle'));
    if (miniDotEl) miniDotEl.className = `pill-dot ${alertKind}`;
    if (edgePeekDotEl) edgePeekDotEl.className = `pill-dot ${alertKind}`;
    if (edgePeekTabEl) edgePeekTabEl.classList.toggle('idle-dot', alertKind === 'idle');
    miniCapsuleEl.classList.toggle('alert-waiting', alertKind === 'waiting');
    miniCapsuleEl.classList.toggle('alert-error', alertKind === 'error');
    miniCapsuleEl.classList.toggle('alert-completed', alertKind === 'completed');

    if (miniLabelEl) {
      if (activeAlert?.title) {
        miniLabelEl.textContent = activeAlert.title;
      } else if (sum.waiting > 0) {
        miniLabelEl.textContent = t('pillWaiting', { n: sum.waiting });
      } else if (sum.running > 0) {
        const runningSess = (snap.sessions || []).find((s) => s.status === 'running');
        miniLabelEl.textContent = runningSess?.title || t('pillRunning', { n: sum.running });
      } else {
        miniLabelEl.textContent = displayPetName(activePet) || t('miniIdle');
      }
    }
  }

  function computeInteractiveRects() {
    if (miniMode && miniCapsuleEl) {
      const r = miniCapsuleEl.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) {
        return [{
          x: Math.round(r.left - 4),
          y: Math.round(r.top - 4),
          w: Math.round(r.width + 8),
          h: Math.round(r.height + 8),
        }];
      }
      return [{ x: 4, y: 4, w: Math.max(80, window.innerWidth - 8), h: Math.max(36, window.innerHeight - 8) }];
    }
    const rects = [];
    const cRect = canvasEl.getBoundingClientRect();
    if (edgePeekSide && !edgePeekRevealed) {
      const strip = Math.max(54, Math.min(window.innerWidth, edgePeekStrip || 84));
      rects.push({
        x: edgePeekSide === 'right' ? 0 : Math.max(0, Math.round(window.innerWidth - strip)),
        y: Math.max(0, Math.round(cRect.top - 4)),
        w: Math.round(strip),
        h: Math.round(cRect.height + 16),
      });
      return rects;
    }
    const bgRect = terrarium.getOverlayBackdropRect();
    if (bgRect) {
      rects.push({
        x: Math.round(cRect.left + bgRect.x - 4),
        y: Math.round(cRect.top + bgRect.y - 4),
        w: Math.round(bgRect.w + 8),
        h: Math.round(bgRect.h + 8),
      });
    }
    const hb = terrarium.getMainHitbox();
    rects.push({
      x: Math.round(cRect.left + hb.x - 8),
      y: Math.round(cRect.top + hb.y - 8),
      w: Math.round(hb.w + 16),
      h: Math.round(hb.h + 16),
    });
    if (terrarium.companions.length > 0) {
      rects.push({
        x: 6,
        y: Math.round(cRect.top + cRect.height * 0.36),
        w: Math.round(window.innerWidth - 12),
        h: Math.round(cRect.height * 0.62),
      });
    }
    for (const el of [codexDockEl, stackBarEl, bannerListEl]) {
      if (!el || el.classList.contains('hidden')) continue;
      if ((el === stackBarEl || el === bannerListEl) && bannerStackEl.classList.contains('hidden')) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) {
        rects.push({
          x: Math.round(r.left - 4),
          y: Math.round(r.top - 4),
          w: Math.round(r.width + 8),
          h: Math.round(r.height + 8),
        });
      }
    }
    return rects;
  }

  function formatCtxTokens(tokens) {
    const n = Number(tokens) || 0;
    if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
    return `${Math.max(1, Math.round(n / 1000))}k`;
  }

  function updateContextSenseUI(snap) {
    const sessions = snap?.sessions || [];
    const focused = sessions.find((s) => s.isFocused) || sessions[0] || null;
    const hudTok = Number(snap?.stats?.contextTokens || focused?.contextTokens || 0);
    const hudCache = Number(snap?.stats?.cacheHitPct ?? focused?.cacheHitPct ?? 0);
    const hudLvl = snap?.stats?.contextLevel || focused?.contextLevel || 'ok';

    if (ctxHudBtnEl && ctxHudTextEl) {
      if (hudTok > 0) {
        const lbl = formatCtxTokens(hudTok);
        ctxHudBtnEl.classList.remove('hidden');
        ctxHudBtnEl.classList.toggle('warn', hudLvl === 'warn');
        ctxHudBtnEl.classList.toggle('high', hudLvl === 'high');
        ctxHudTextEl.textContent = hudLvl === 'ok' ? lbl : `🧹 ${lbl}`;
        ctxHudBtnEl.title = t('ctxHudTitle', { ctx: lbl, cache: hudCache });
      } else {
        ctxHudBtnEl.classList.add('hidden');
      }
    }
  }

  // What the native panel needs to place the visible pet instead of its transparent window.
  function measurePet() {
    if (miniMode) {
      const width = miniCapsuleEl?.offsetWidth || 0;
      return width > 4 ? { miniHalf: Math.ceil(width / 2) } : {};
    }
    const hb = terrarium.getMainHitbox();
    const bg = terrarium.getOverlayBackdropRect();
    const stage = canvasEl.getBoundingClientRect();
    const dock = codexDockEl.getBoundingClientRect();
    if (stage.height < 4 || dock.height < 4) return {};
    const companions = terrarium.companions.length > 0;
    const headY = terrarium.getMainHeadY();
    const headroom = companions ? Math.min(headY, stage.height * 0.36) : headY;
    const top = Math.round(bg ? Math.min(headroom, bg.y) : headroom);
    document.documentElement.style.setProperty('--pet-headroom', `${top}px`);
    return {
      bodyHalf: Math.ceil(Math.max(hb.w, dock.width, bg?.w || 0, companions ? stage.width - 12 : 0) / 2),
      coreHeight: Math.round(dock.bottom - stage.top) + 10,
      headroom: top,
    };
  }

  function syncNativeBounds(extra = {}) {
    if (!isOverlay) return;
    const petMetrics = measurePet();
    const sum = currentSnapshot?.sessionSummary || { waiting: 0 };
    const hasUrgentAlert = Boolean(
      (activeAlert && (activeAlert.kind === 'waiting' || activeAlert.kind === 'error')) ||
      (sum.waiting || 0) > 0
    );
    postNative({
      type: 'state',
      expanded: stackExpanded,
      mini: miniMode,
      hasUrgentAlert,
      rects: computeInteractiveRects(),
      ...petMetrics,
      ...extra,
    });
  }

  function applySnapshot(snap) {
    if (!snap) return;
    currentSnapshot = snap;

    const effectivePetId = forcedPet || snap.profile?.activePetId || 'builtin:mochi';
    const effectiveScene = forcedScene || snap.profile?.scene || 'minimal';

    terrarium.setPetsCatalog(snap.pets, withTokenUrl);
    terrarium.setActivePet(effectivePetId);
    terrarium.setScene(effectiveScene);
    terrarium.setLiveMood(snap.mood, snap.activity);

    const effectiveMood = previewMood || snap.mood || 'idle';
    const activePet = (snap.pets || []).find((p) => p.id === effectivePetId);

    petNameEl.textContent = displayPetName(activePet);
    petLevelEl.textContent = `Lv.${snap.stats?.level || 1}`;
    moodPillEl.className = `mood-pill ${effectiveMood}`;
    moodLabelEl.textContent = moodText(effectiveMood);

    xpFillEl.style.width = `${Math.round((snap.stats?.levelProgress || 0) * 100)}%`;
    xpTextEl.textContent = `${snap.stats?.xp || 0} XP`;
    affinityTextEl.textContent = String(snap.stats?.affinity ?? 50);

    const rawCompanions = snap.companions || [];
    const companions = demoSwarmOn
      ? buildDemoCompanions()
      : (isOverlay ? rawCompanions.slice(-2) : rawCompanions);
    terrarium.syncCompanions(companions);

    const sum = snap.sessionSummary || { total: 0, running: 0, waiting: 0, subagentsRunning: 0 };
    const dotClass = sum.waiting > 0 ? 'waiting' : (sum.running > 0 ? 'running' : 'idle');
    if (hudSessDotEl) hudSessDotEl.className = `pill-dot ${dotClass}`;

    const pillParts = [];
    if (sum.waiting > 0) pillParts.push(t('pillWaiting', { n: sum.waiting }));
    else if (sum.running > 0) pillParts.push(t('pillRunning', { n: sum.running }));
    else if ((sum.total || 0) > 0) pillParts.push(t('pillSessions', { n: sum.total }));
    else pillParts.push(t('pillEmpty'));

    if (companions.length > 0) {
      pillParts.push(t('pillSubagents', { n: companions.length }));
    }
    const summaryLabel = pillParts.join(' · ');
    if (sessionStatEl) sessionStatEl.textContent = summaryLabel;

    if (dockActivityEl) {
      dockActivityEl.className = `dock-btn dock-activity ${dotClass}`;
      dockActivityEl.title = `${t('dockJumpTitle')} (${summaryLabel})`;
    }

    // A hidden banner returns only when something new starts running or waiting.
    const busyCount = (sum.running || 0) + (sum.waiting || 0);
    if (bannerSnoozed && busyCount > lastBusyCount) {
      bannerSnoozed = false;
      peekActive = false;
    }
    lastBusyCount = busyCount;

    // "Error" and "needs input" are over once their session is running again.
    if (isPersistentAlert(activeAlert)) {
      const sess = (snap.sessions || []).find((s) => s.id === activeAlert.conversationId);
      if (sess?.status === 'running') clearActiveAlert();
    }

    // Expire old optimistic states
    const now = Date.now();
    for (const [k, exp] of optimisticSent.entries()) {
      if (exp <= now) optimisticSent.delete(k);
    }

    // Proactive Transition Alerts -> Promote onto top of Codex Banner Stack
    const newestAlert = (snap.alerts || [])[0];
    if (!alertsBootstrapped) {
      lastSeenAlertId = newestAlert?.id || 0;
      alertsBootstrapped = true;
    } else if (newestAlert && newestAlert.id > lastSeenAlertId) {
      const freshAlerts = snap.alerts.filter((a) => a.id > lastSeenAlertId).reverse(); // oldest first
      lastSeenAlertId = newestAlert.id;
      if (!stackExpanded) {
        unreadAlertKind = newestAlert.kind || 'completed';
        if (dockDotEl) {
          dockDotEl.className = `dock-badge-dot ${unreadAlertKind}`;
          dockDotEl.classList.remove('hidden');
        }
      }
      const animMap = { completed: 'jumping', waiting: 'waving', error: 'failed', subagent: 'waving' };
      terrarium.triggerTransient(animMap[newestAlert.kind] || 'waving', 3.2, '');
      playAlertChime(newestAlert.kind);
      for (const alert of freshAlerts) promoteAlertBanner(alert);
    }

    updateCapabilityUI(snap);
    renderBannerDeck(snap);
    renderMiniCapsule(snap);
    updateContextSenseUI(snap);

    const profileScale = clampScale(snap.profile?.petScale ?? 1.0);
    if (lastSyncedProfileScale === null) {
      lastSyncedProfileScale = profileScale;
      if (!isOverlay) {
        applyPetScale(profileScale);
      } else {
        updateScaleControlsUI(currentScale);
      }
    } else if (Date.now() >= scaleHoldUntil && Math.abs(profileScale - lastSyncedProfileScale) >= 0.015) {
      lastSyncedProfileScale = profileScale;
      applyPetScale(profileScale, { notifyNative: isOverlay });
    }

    const overlayBackdropOn = Boolean(snap.profile?.overlayBackdrop);
    terrarium.setOverlayBackdrop(overlayBackdropOn);

    document.querySelectorAll('.seg-btn[data-scene]').forEach((b) => {
      b.classList.toggle('active', b.dataset.scene === effectiveScene);
    });
    if (chkOverlayBackdrop) chkOverlayBackdrop.checked = overlayBackdropOn;
    chkSubagents.checked = snap.profile?.showSubagents !== false;
    if (!drawerEl.classList.contains('hidden')) {
      renderPetGrid(snap);
    }

    syncNativeBounds({
      activePetId: effectivePetId,
      scene: effectiveScene,
      overlayBackdrop: overlayBackdropOn,
      showSubagents: snap.profile?.showSubagents !== false,
      subagentsAvailable: Boolean(snap.capabilities?.transcriptMetrics),
      hasCompanions: companions.length > 0,
      pets: (snap.pets || []).map((p) => ({
        id: p.id,
        name: displayPetName(p),
        source: p.source,
      })),
    });
  }

  async function pollState() {
    try {
      await ensureReadToken();
      syncTheme();
      const qs = new URLSearchParams({ conversationId: convId() });
      if (bridgeId) {
        qs.set('bridgeId', bridgeId);
        qs.set('visible', isPaneVisible() ? '1' : '0');
        qs.set('pageVisible', document.hidden ? '0' : '1');
      }
      const snap = await apiGet(`/api/state?${qs.toString()}`);
      if (snap?.pendingFocus && bridgeId) {
        handleIncomingFocus(snap.pendingFocus);
      }
      applySnapshot(snap);
    } catch {}
  }

  // -------------------------------------------------------------------------
  // Controls, Keyboard Ergonomics & Drawer
  // -------------------------------------------------------------------------
  function openDrawer(focusHatch = false) {
    drawerBackdropEl.classList.remove('hidden');
    drawerEl.classList.remove('hidden');
    if (currentSnapshot) renderPetGrid(currentSnapshot);
    if (focusHatch) requestAnimationFrame(() => hatchInputEl.focus());
  }

  function closeDrawer() {
    drawerBackdropEl.classList.add('hidden');
    drawerEl.classList.add('hidden');
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!drawerEl.classList.contains('hidden')) {
      closeDrawer();
    } else if (stackExpanded) {
      setStackExpanded(false);
    }
  });

  $('btn-feed').addEventListener('click', () => terrarium.dropTreat());
  $('btn-pat').addEventListener('click', async () => {
    terrarium.triggerPat();
    showToast(t('toastPat'), 1500);
    try {
      applySnapshot(await apiPost('/api/interact', { action: 'pet', conversationId: convId() }));
    } catch {}
  });

  $('btn-scene').addEventListener('click', async () => {
    const cur = currentSnapshot?.profile?.scene || 'minimal';
    const next = SCENES[(SCENES.indexOf(cur) + 1) % SCENES.length];
    try {
      applySnapshot(await apiPost('/api/interact', { action: 'set-scene', scene: next, conversationId: convId() }));
    } catch {}
  });

  $('btn-wardrobe').addEventListener('click', () => openDrawer(false));
  $('btn-quick-hatch').addEventListener('click', () => openDrawer(true));
  $('drawer-close').addEventListener('click', closeDrawer);
  drawerBackdropEl.addEventListener('click', closeDrawer);

  document.querySelectorAll('.seg-btn[data-scene]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        applySnapshot(await apiPost('/api/interact', { action: 'set-scene', scene: b.dataset.scene, conversationId: convId() }));
      } catch {}
    });
  });

  chkOverlayBackdrop?.addEventListener('change', async () => {
    try {
      applySnapshot(await apiPost('/api/interact', { action: 'toggle-overlay-backdrop', enabled: chkOverlayBackdrop.checked, conversationId: convId() }));
    } catch {}
  });

  scaleSliderEl?.addEventListener('input', () => {
    const next = clampScale(Number(scaleSliderEl.value) / 100);
    applyPetScale(next, { persist: true });
  });

  btnScaleResetEl?.addEventListener('click', () => {
    applyPetScale(1.0, { persist: true, showHud: true });
  });

  document.querySelectorAll('.scale-preset-btn[data-scale]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyPetScale(Number(btn.dataset.scale), { persist: true });
    });
  });

  chkSubagents.addEventListener('change', async () => {
    try {
      applySnapshot(await apiPost('/api/interact', {
        action: 'toggle-subagents',
        enabled: chkSubagents.checked,
        conversationId: convId(),
      }));
    } catch {}
  });

  btnDemoSwarm.addEventListener('click', () => {
    demoSwarmOn = !demoSwarmOn;
    btnDemoSwarm.classList.toggle('active', demoSwarmOn);
    btnDemoSwarm.textContent = demoSwarmOn ? t('demoSwarmStop') : t('demoSwarm');
    if (currentSnapshot) applySnapshot(currentSnapshot);
  });

  document.querySelectorAll('.state-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      previewMood = chip.dataset.mood || '';
      document.querySelectorAll('.state-chip').forEach((c) => c.classList.toggle('active', c === chip));
      terrarium.setOverrideMood(previewMood || null);
      if (currentSnapshot) applySnapshot(currentSnapshot);
    });
  });

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Embedded panes may lack clipboard permission; a selected field still copies on a click.
      const field = document.createElement('textarea');
      field.value = text;
      field.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(field);
      field.select();
      const copied = document.execCommand('copy');
      field.remove();
      if (!copied) throw new Error('Copy blocked');
    }
  }

  async function triggerHatch() {
    const desc = hatchInputEl.value.trim() || 'cute cyberpunk pixel shiba wearing sunglasses';
    const prompt = `Use the hatch-pet skill to hatch a new custom companion pet for AGY Pet: "${desc}"`;
    closeDrawer();
    if (currentSnapshot?.capabilities?.agentActions && convId()) {
      try {
        await apiPost('/api/sessions/reply', { conversationId: convId(), message: prompt });
        showToast(t('toastHatchSent'), 2600);
        return;
      } catch {}
    }
    try {
      await copyText(prompt);
      showToast(t('toastHatchCopied'), 2600);
    } catch { showToast(t('hatchCopyFailed'), 3200); }
  }

  $('btn-do-hatch').addEventListener('click', triggerHatch);
  hatchInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      triggerHatch();
    }
  });

  ctxHudBtnEl?.addEventListener('click', () => {
    setStackExpanded(!stackExpanded);
  });

  function readAsDataUrlRaw(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        let dataUrl = String(reader.result || '');
        if (!/^data:image\/(png|webp|jpeg|jpg);base64,/i.test(dataUrl)) {
          const extMatch = /\.(png|webp|jpe?g)$/i.exec(file.name || '');
          const commaIdx = dataUrl.indexOf(',');
          if (extMatch && commaIdx !== -1) {
            const ext = extMatch[1].toLowerCase() === 'jpg' ? 'jpeg' : extMatch[1].toLowerCase();
            dataUrl = `data:image/${ext};base64,${dataUrl.slice(commaIdx + 1)}`;
          }
        }
        resolve(dataUrl);
      };
      reader.onerror = () => reject(new Error('File read error'));
      reader.readAsDataURL(file);
    });
  }

  /**
   * Pure frontend HTML5 Canvas processor for 1-PNG uploads:
   * - Resizes oversized images cleanly into <=512px (keeping crisp pixel-art sharp when <=128px)
   * - Flood-fills uniform solid/white backgrounds from image borders + soft alpha/de-spill feathering
   * - Auto-trims empty transparent padding with bottom-flush alignment so pet feet touch the floor
   */
  async function processUploadedPetImage(file, autoCutout = true) {
    const objUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Decode failed'));
        el.src = objUrl;
      });
      const nw = img.naturalWidth || img.width;
      const nh = img.naturalHeight || img.height;
      if (!nw || !nh) return readAsDataUrlRaw(file);

      const maxSide = 512;
      const scale = Math.max(nw, nh) > maxSide ? (maxSide / Math.max(nw, nh)) : 1;
      const w = Math.max(1, Math.round(nw * scale));
      const h = Math.max(1, Math.round(nh * scale));

      const work = document.createElement('canvas');
      work.width = w;
      work.height = h;
      const ctx = work.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = nw > 128 || nh > 128;
      if (ctx.imageSmoothingEnabled) ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);

      const imgData = ctx.getImageData(0, 0, w, h);
      const d = imgData.data;

      if (autoCutout && w >= 4 && h >= 4) {
        const corners = [
          [0, 0],
          [w - 1, 0],
          [0, h - 1],
          [w - 1, h - 1],
        ];
        let transparentCorners = 0;
        const opaqueSamples = [];
        for (const [cx, cy] of corners) {
          const i = (cy * w + cx) * 4;
          if (d[i + 3] < 28) {
            transparentCorners++;
          } else {
            opaqueSamples.push([d[i], d[i + 1], d[i + 2]]);
          }
        }

        // Run corner/border flood-fill only if image is not already transparent-background
        if (transparentCorners < 3 && opaqueSamples.length >= 2) {
          // Pick consensus corner color (pair of corners with closest RGB)
          let bestPair = [opaqueSamples[0], opaqueSamples[1]];
          let bestPairDiff = 999;
          for (let a = 0; a < opaqueSamples.length; a++) {
            for (let b = a + 1; b < opaqueSamples.length; b++) {
              const diff = Math.max(
                Math.abs(opaqueSamples[a][0] - opaqueSamples[b][0]),
                Math.abs(opaqueSamples[a][1] - opaqueSamples[b][1]),
                Math.abs(opaqueSamples[a][2] - opaqueSamples[b][2])
              );
              if (diff < bestPairDiff) {
                bestPairDiff = diff;
                bestPair = [opaqueSamples[a], opaqueSamples[b]];
              }
            }
          }

          if (bestPairDiff <= 48) {
            const bgR = (bestPair[0][0] + bestPair[1][0]) >> 1;
            const bgG = (bestPair[0][1] + bestPair[1][1]) >> 1;
            const bgB = (bestPair[0][2] + bestPair[1][2]) >> 1;
            const hardTol = 36;
            const softTol = 68;
            const colorDist = (r, g, b) => {
              const dr = Math.abs(r - bgR);
              const dg = Math.abs(g - bgG);
              const db = Math.abs(b - bgB);
              return Math.max(dr, dg, db) * 0.65 + (dr + dg + db) * 0.22;
            };

            const total = w * h;
            const visited = new Uint8Array(total);
            const queue = new Int32Array(total);
            let qHead = 0;
            let qTail = 0;

            const trySeed = (x, y) => {
              const idx = y * w + x;
              if (visited[idx]) return;
              const p = idx * 4;
              if (d[p + 3] < 24 || colorDist(d[p], d[p + 1], d[p + 2]) <= hardTol) {
                visited[idx] = 1;
                queue[qTail++] = idx;
              }
            };

            for (let x = 0; x < w; x++) {
              trySeed(x, 0);
              trySeed(x, h - 1);
            }
            for (let y = 1; y < h - 1; y++) {
              trySeed(0, y);
              trySeed(w - 1, y);
            }

            while (qHead < qTail) {
              const idx = queue[qHead++];
              d[idx * 4 + 3] = 0;
              const x = idx % w;
              const y = (idx - x) / w;
              if (x > 0) trySeed(x - 1, y);
              if (x + 1 < w) trySeed(x + 1, y);
              if (y > 0) trySeed(x, y - 1);
              if (y + 1 < h) trySeed(x, y + 1);
            }

            // Anti-aliased halo feathering & background color de-spill along silhouette boundary
            for (let y = 0; y < h; y++) {
              for (let x = 0; x < w; x++) {
                const idx = y * w + x;
                if (visited[idx]) continue;
                const touchesBg =
                  (x > 0 && visited[idx - 1]) ||
                  (x + 1 < w && visited[idx + 1]) ||
                  (y > 0 && visited[idx - w]) ||
                  (y + 1 < h && visited[idx + w]);
                if (!touchesBg) continue;
                const p = idx * 4;
                const cd = colorDist(d[p], d[p + 1], d[p + 2]);
                if (cd < softTol) {
                  const ramp = Math.max(0.08, Math.min(1, (cd - hardTol * 0.5) / (softTol - hardTol * 0.5)));
                  d[p + 3] = Math.round(d[p + 3] * ramp);
                  // Subtle RGB de-spill away from removed background color
                  const keep = Math.max(0.35, ramp);
                  d[p] = Math.max(0, Math.min(255, Math.round((d[p] - bgR * (1 - keep)) / keep)));
                  d[p + 1] = Math.max(0, Math.min(255, Math.round((d[p + 1] - bgG * (1 - keep)) / keep)));
                  d[p + 2] = Math.max(0, Math.min(255, Math.round((d[p + 2] - bgB * (1 - keep)) / keep)));
                }
              }
            }
          }
        }
      }

      ctx.putImageData(imgData, 0, 0);

      // Auto-crop transparent outer padding & align character feet flush to bottom
      let minX = w, minY = h, maxX = -1, maxY = -1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (d[(y * w + x) * 4 + 3] >= 16) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      if (maxX >= minX && maxY >= minY) {
        const pad = Math.max(2, Math.round(Math.max(maxX - minX + 1, maxY - minY + 1) * 0.03));
        const sx = Math.max(0, minX - pad);
        const sy = Math.max(0, minY - pad);
        const ex = Math.min(w - 1, maxX + pad);
        const ey = Math.min(h - 1, maxY + 1); // bottom-flush so feet stand squarely on the shadow
        const cw = ex - sx + 1;
        const ch = ey - sy + 1;
        if (cw > 0 && ch > 0 && (cw < w || ch < h)) {
          const cropped = document.createElement('canvas');
          cropped.width = cw;
          cropped.height = ch;
          cropped.getContext('2d').drawImage(work, sx, sy, cw, ch, 0, 0, cw, ch);
          return cropped.toDataURL('image/png');
        }
      }
      return work.toDataURL('image/png');
    } catch {
      return readAsDataUrlRaw(file);
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  if (btnImportPngEl && importPngFileEl) {
    btnImportPngEl.addEventListener('click', () => {
      importPngFileEl.click();
    });
    if (importPngNameEl) {
      importPngNameEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          importPngFileEl.click();
        }
      });
    }
    importPngFileEl.addEventListener('change', async () => {
      const file = importPngFileEl.files?.[0];
      importPngFileEl.value = '';
      if (!file) return;
      if (file.size > 12 * 1024 * 1024) {
        showToast(t('toastImportTooLarge'), 2600);
        return;
      }
      const isSupported =
        /^image\/(png|webp|jpeg|jpg)$/i.test(file.type || '') ||
        /\.(png|webp|jpe?g)$/i.test(file.name || '');
      if (!isSupported) {
        showToast(t('toastImportFailed'), 2600);
        return;
      }
      const fallbackName = String(file.name || '')
        .replace(/\.[^.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .trim();
      const petName = (importPngNameEl?.value.trim() || fallbackName || 'My Pet').slice(0, 32);
      const autoCutout = chkImportCutoutEl ? chkImportCutoutEl.checked : true;
      btnImportPngEl.disabled = true;
      try {
        const dataUrl = await processUploadedPetImage(file, autoCutout);
        if (dataUrl.length > 5.5 * 1024 * 1024) {
          showToast(t('toastImportTooLarge'), 2600);
          return;
        }
        const next = await apiPost('/api/pets/upload', {
          name: petName,
          dataUrl,
          conversationId: convId(),
        });
        if (importPngNameEl) importPngNameEl.value = '';
        applySnapshot(next);
        showToast(t('toastImportedPng', { name: petName }), 2600);
      } catch {
        showToast(t('toastImportFailed'), 2600);
      } finally {
        btnImportPngEl.disabled = false;
      }
    });
  }

  // -------------------------------------------------------------------------
  // Native Floating Overlay Controls (Sidecar -> Overlay & Overlay -> JS Bridge)
  // -------------------------------------------------------------------------
  function updateOverlayBtn(status) {
    if (!btnOverlay || isOverlay) return;
    if (!status?.supported) {
      btnOverlay.classList.add('hidden');
      return;
    }
    btnOverlay.classList.remove('hidden');
    overlayRunning = Boolean(status.running);
    btnOverlay.classList.toggle('active', overlayRunning);
    btnOverlay.title = overlayRunning ? t('overlayActiveTitle') : t('overlayTitle');
  }

  async function refreshOverlayStatus() {
    if (isOverlay) return;
    try {
      updateOverlayBtn(await apiGet('/api/overlay/status'));
    } catch {}
  }

  if (btnOverlay) {
    btnOverlay.addEventListener('click', async () => {
      btnOverlay.disabled = true; // starting compiles the overlay, which takes a moment
      try {
        const res = await apiPost('/api/overlay/toggle', { lang: I18N.lang });
        updateOverlayBtn(res);
        showToast(t(res.error ? 'toastOverlayFailed' : (res.running ? 'toastOverlayOn' : 'toastOverlayOff')), 2600);
      } catch {
        showToast(t('toastOverlayFailed'), 2600);
      } finally {
        btnOverlay.disabled = false;
      }
    });
  }

  if (isOverlay) {
    const initialSize = urlParams.get('size') || 'medium';
    const rawScaleParam = parseFloat(urlParams.get('scale') || '');
    const initialScale = Number.isFinite(rawScaleParam)
      ? clampScale(rawScaleParam)
      : (initialSize === 'small' ? 0.78 : (initialSize === 'large' ? 1.26 : 1.0));
    const initialMini = urlParams.get('mini') === '1';

    document.documentElement.classList.add('overlay-mode');
    document.body.style.background = 'transparent';
    window.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      postNative({ type: 'openContextMenu', x: ev.clientX, y: ev.clientY });
    }, true);
    terrarium.setOverlayMode(true, initialSize, initialScale);
    applyPetScale(initialScale);
    if (initialMini) {
      setMiniMode(true, { notifyNative: false });
    }
    const initialEdgePeek = urlParams.get('edgePeek') || '';
    const initialPeekStrip = Number(urlParams.get('peekStrip') || 84);
    if (initialEdgePeek === 'left' || initialEdgePeek === 'right') {
      setEdgePeekState(initialEdgePeek, false, initialPeekStrip);
    }

    window.__petOverlay = {
      setGlobalPointer(x, y) {
        const r = canvasEl.getBoundingClientRect();
        terrarium.setGlobalPointer((Number(x) || 0) - r.left, (Number(y) || 0) - r.top);
      },
      markDragged() {
        miniDragMoved = true;
        terrarium.markDragged();
      },
      setSize(size) {
        const map = { small: 0.78, medium: 1.0, large: 1.26 };
        applyPetScale(map[size] || 1.0, { persist: true, showHud: true });
      },
      setScale(scale, showHud = false) {
        applyPetScale(scale, { persist: true, showHud: Boolean(showHud) });
      },
      setMiniMode(on) {
        setMiniMode(Boolean(on), { notifyNative: false });
      },
      setEdgePeek(side, revealed, strip) {
        setEdgePeekState(side, revealed, strip);
      },
      openQuickCompose() {
        openQuickCompose();
      },
      setPetLayout(shift, flipped, animate) {
        const root = document.documentElement;
        root.classList.toggle('pet-sliding', Boolean(animate));
        root.classList.toggle('banners-below', Boolean(flipped));
        root.style.setProperty('--pet-shift', `${Number(shift) || 0}px`);
        requestAnimationFrame(() => syncNativeBounds());
        if (animate) {
          setTimeout(() => {
            root.classList.remove('pet-sliding');
            syncNativeBounds();
          }, 260);
        }
      },
      syncBounds() {
        terrarium.resize();
        syncNativeBounds();
      },
      togglePopover() {
        if (miniMode) setMiniMode(false);
        setStackExpanded(!stackExpanded);
      },
      collapsePopover() {
        if (stackExpanded) setStackExpanded(false);
      },
      async pat() {
        if (miniMode) setMiniMode(false);
        terrarium.triggerPat();
        try {
          applySnapshot(await apiPost('/api/interact', { action: 'pet', conversationId: convId() }));
        } catch {}
      },
      feed() {
        if (miniMode) setMiniMode(false);
        terrarium.dropTreat();
      },
      async selectPet(petId) {
        try {
          applySnapshot(await apiPost('/api/interact', { action: 'select-pet', petId, conversationId: convId() }));
        } catch {}
      },
      async toggleOverlayBackdrop(enabled) {
        try {
          applySnapshot(await apiPost('/api/interact', { action: 'toggle-overlay-backdrop', enabled: Boolean(enabled), conversationId: convId() }));
        } catch {}
      },
      async setScene(scene, enableBackdrop = false) {
        try {
          const payload = { action: 'set-scene', scene, conversationId: convId() };
          if (enableBackdrop) payload.enableOverlayBackdrop = true;
          applySnapshot(await apiPost('/api/interact', payload));
        } catch {}
      },
      async toggleSubagents(enabled) {
        try {
          applySnapshot(await apiPost('/api/interact', { action: 'toggle-subagents', enabled: Boolean(enabled), conversationId: convId() }));
        } catch {}
      },
    };
  }

  // -------------------------------------------------------------------------
  // Bootstrap
  // -------------------------------------------------------------------------
  I18N.applyDom(document);
  syncTheme();
  if (urlParams.get('demoSwarm') === '1') {
    demoSwarmOn = true;
    btnDemoSwarm.classList.add('active');
    btnDemoSwarm.textContent = t('demoSwarmStop');
  }
  if (urlParams.get('scene')) {
    terrarium.setScene(urlParams.get('scene'));
  }
  if (urlParams.get('mood')) {
    previewMood = urlParams.get('mood');
    terrarium.setOverrideMood(previewMood);
  }
  if (urlParams.get('drawer') === '1' && !isOverlay) {
    openDrawer(false);
  }
  if (urlParams.get('popover') === '1') {
    setStackExpanded(true, { openNewCompose: urlParams.get('compose') === '1' });
  }
  pollState();
  refreshOverlayStatus();
  setInterval(() => {
    if (!document.hidden) pollState();
  }, 1500);
  if (!isOverlay) {
    setInterval(() => {
      if (!document.hidden) refreshOverlayStatus();
    }, 3500);
  }
})();
