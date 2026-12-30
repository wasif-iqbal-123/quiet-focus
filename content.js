(() => {
  if (globalThis.__quietFocus) return;
  globalThis.__quietFocus = true;

  const isTop = window === window.top;
  const sheet = new CSSStyleSheet();
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

  let features = [],
    sequence = 0,
    autoplayTimer,
    cssText = "",
    lastURL = "",
    autoplayObserver,
    destroyed = false;

  // --- Media focus state (runs in all frames) ---
  let mediaFocusEnabled = false;
  let remoteBackgrounded = false;
  let mediaRecheckTimer = null;

  function isBackgrounded() {
    return remoteBackgrounded || document.visibilityState !== "visible";
  }

  function notifyMainWorld(pauseNow = false) {
    document.dispatchEvent(
      new CustomEvent("quiet-focus-media-control", {
        detail: JSON.stringify({
          enabled: mediaFocusEnabled,
          backgrounded: isBackgrounded(),
          pauseNow,
        }),
      }),
    );
  }

  function collectMedia(root, out = []) {
    if (!root) return out;
    try {
      for (const el of root.querySelectorAll("video, audio")) out.push(el);
      const walker = document.createTreeWalker(
        root instanceof Document ? root.documentElement || root : root,
        NodeFilter.SHOW_ELEMENT,
      );
      let node = walker.currentNode;
      while (node) {
        if (node.shadowRoot) collectMedia(node.shadowRoot, out);
        node = walker.nextNode();
      }
    } catch {}
    return out;
  }

  function isAnyMediaPlaying() {
    for (const el of document.querySelectorAll("video, audio")) {
      if (!el.paused && !el.ended && el.readyState > 0) return true;
    }
    return false;
  }

  function pauseAllMedia() {
    if (!mediaFocusEnabled) return;
    const list = collectMedia(document);
    for (const el of list) {
      if (!el.paused && !el.ended) {
        try {
          el.pause();
        } catch {}
      }
    }
    if (document.pictureInPictureElement) {
      try {
        if (document.pictureInPictureElement instanceof HTMLVideoElement) {
          document.pictureInPictureElement.pause();
        }
        document.exitPictureInPicture?.().catch(() => {});
      } catch {}
    }
    notifyMainWorld(true);
  }

  function enforceMediaBackgrounded() {
    if (!mediaFocusEnabled || !isBackgrounded()) return;
    pauseAllMedia();
    clearTimeout(mediaRecheckTimer);
    mediaRecheckTimer = setTimeout(() => {
      if (!destroyed && mediaFocusEnabled && isBackgrounded()) pauseAllMedia();
    }, 250);
  }

  function onMediaAttempt(event) {
    if (!mediaFocusEnabled || !isBackgrounded()) return;
    const el = event.target;
    if (el instanceof HTMLMediaElement && !el.paused && !el.ended) {
      try {
        el.pause();
      } catch {}
    }
  }

  document.addEventListener("play", onMediaAttempt, true);
  document.addEventListener("playing", onMediaAttempt, true);
  document.addEventListener("timeupdate", onMediaAttempt, true);

  // --- Visual hiding & semantic repair ---
  function inScope(scope) {
    const path = location.pathname;
    return (
      !scope ||
      (scope === "home" && path === "/") ||
      (scope === "watch" && /^\/(watch$|live(\/|$)|embed\/)/.test(path)) ||
      (scope === "shortsShelves" && !/^\/(shorts|embed)(\/|$)/.test(path)) ||
      (scope === "feed" && /^\/(feed(\/following)?\/?)?$/.test(path)) ||
      (scope === "timeline" && /^\/(home\/?)?$/.test(path)) ||
      (scope === "redditFeed" && /^\/(r\/(all|popular)\/?)?$/.test(path))
    );
  }

  function autoplay(attempt = 0) {
    clearTimeout(autoplayTimer);
    autoplayObserver?.disconnect();
    if (
      !features.some((f) => f.id === "autoplay") ||
      !/^\/(watch|embed\/)/.test(location.pathname)
    )
      return;
    const button = document.querySelector(".ytp-autonav-toggle-button");
    if (!button) {
      if (attempt < 5)
        autoplayTimer = setTimeout(
          () => autoplay(attempt + 1),
          180 * 2 ** attempt,
        );
      return;
    }
    const turnOff = () => {
      if (button.getAttribute("aria-checked") === "true")
        (button.closest("button") || button).click();
    };
    turnOff();
    autoplayObserver = new MutationObserver(turnOff);
    autoplayObserver.observe(button, {
      attributes: true,
      attributeFilter: ["aria-checked"],
    });
  }

  const headingSelector = "h1, h2, h3, h4, [role='heading']";
  const labelSelector = "h1, h2, h3, h4, [role='heading'], p, span";
  const regionSelector =
    "section, [role='region'], aside, [role='complementary'], [data-section], [data-pagelet^='FeedUnit'], .artdeco-card";
  const repaired = "data-quiet-focus-repaired";
  const ignored =
    "article, [role='article'], nav, [role='navigation'], ytd-video-renderer, ytd-comment-thread-renderer, shreddit-post";
  const unsafeRegion =
    "body, html, main, [role='main'], [role='feed'], header, nav, [role='navigation']";
  const unsafeDescendant =
    "main, [role='main'], [role='feed'], [data-testid='mainFeed'], header, nav, [role='navigation'], #movie_player, video.html5-main-video";
  const regions = new Map();
  let headingRules = new Set(),
    lastRepairKey = "",
    repairObserver,
    frame,
    rescanTimers = [];
  const pending = new Set();

  function matchesHeading(el) {
    if (!(el instanceof Element) || !el.matches(labelSelector)) return false;
    const isRealHeading = el.matches(headingSelector);
    if (!isRealHeading && el.childElementCount > 0) return false;
    if (el.closest(ignored)) return false;
    const label = el.textContent.trim();
    if (!label || label.length > (isRealHeading ? 64 : 40)) return false;
    return headingRules.has(
      label
        .replace(/^[\d,.\s]+\s+/, "")
        .replace(/[’‘]/g, "'")
        .replace(/\s+/g, " ")
        .toLowerCase(),
    );
  }

  function isSafeRegion(region) {
    return (
      !!region &&
      !region.closest(ignored) &&
      !region.matches(unsafeRegion) &&
      !region.querySelector(unsafeDescendant) &&
      region.querySelectorAll("[role='article']").length <= 1
    );
  }

  function findRepairContainer(heading) {
    let region = heading.parentElement?.closest(regionSelector);
    if (region && isSafeRegion(region)) return region;

    // Handle feed cards that are direct children of [role='feed'] (e.g. Facebook Reels shelves).
    const feed = heading.closest("[role='feed']");
    if (feed) {
      let cur = heading.parentElement;
      while (cur && cur.parentElement !== feed) cur = cur.parentElement;
      if (cur && cur.parentElement === feed && isSafeRegion(cur)) return cur;
    }

    // Handle SDUI / obfuscated card containers (e.g. LinkedIn News / Trending Now).
    let best = null;
    let cur = heading.parentElement;
    for (let depth = 0; cur && depth < 8; depth++, cur = cur.parentElement) {
      if (cur.matches(unsafeRegion) || cur.querySelector(unsafeDescendant))
        break;
      if (!isSafeRegion(cur)) continue;
      const isCard =
        cur.matches("[componentkey], [data-view-name], .artdeco-card") ||
        !!cur.parentElement?.matches(
          "aside, [role='complementary'], .scaffold-layout__aside",
        );
      if (isCard) {
        best = cur;
        if (cur.querySelector("a[href], ul, ol")) return cur;
      } else if (!best && cur.querySelector("a[href], ul, ol")) {
        best = cur;
      }
    }
    return best;
  }

  function repairHeading(heading) {
    if (!matchesHeading(heading)) return;
    const region = findRepairContainer(heading);
    if (!region) return;
    region.setAttribute(repaired, "");
    regions.set(region, heading);
  }

  function scanHeadings(node) {
    if (node instanceof Element && node.matches(labelSelector))
      repairHeading(node);
    for (const heading of node.querySelectorAll(labelSelector))
      repairHeading(heading);
  }

  function flushRepairs() {
    frame = undefined;
    for (const [region, heading] of regions) {
      if (
        !region.isConnected ||
        !region.contains(heading) ||
        !matchesHeading(heading)
      ) {
        region.removeAttribute(repaired);
        regions.delete(region);
      }
    }
    for (const root of pending) if (root.isConnected) scanHeadings(root);
    pending.clear();
  }

  function clearRescanTimers() {
    for (const id of rescanTimers) clearTimeout(id);
    rescanTimers = [];
  }

  function configureRepair(headings) {
    const key = JSON.stringify([location.pathname, headings]);
    if (lastRepairKey === key) return;
    lastRepairKey = key;
    repairObserver?.disconnect();
    clearRescanTimers();
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    pending.clear();
    for (const region of regions.keys()) region.removeAttribute(repaired);
    regions.clear();

    headingRules = new Set(headings);
    if (!headingRules.size) return;
    scanHeadings(document);
    // Catch late SPA hydration chunks without polling continuously.
    rescanTimers = [
      setTimeout(() => {
        if (!destroyed && headingRules.size) scanHeadings(document);
      }, 700),
      setTimeout(() => {
        if (!destroyed && headingRules.size) scanHeadings(document);
      }, 2000),
    ];
    repairObserver = new MutationObserver((changes) => {
      for (const change of changes) {
        const target =
          change.target instanceof Element
            ? change.target
            : change.target.parentElement;
        const heading = target?.closest(labelSelector);
        if (heading) pending.add(heading);
        for (const node of change.addedNodes) {
          if (pending.size >= 256) break;
          if (node instanceof Element) pending.add(node);
        }
      }
      if (frame === undefined && (pending.size || regions.size))
        frame = requestAnimationFrame(flushRepairs);
    });
    repairObserver.observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["role"],
    });
  }

  function apply() {
    let css = "";
    const headings = new Set();
    for (const f of features) {
      if (!f.effect || !inScope(f.scope)) continue;
      const repair = f.repair && inScope(f.repair.page) ? f.repair : null;
      const selectors = [
        ...(f.selectors || []),
        ...(repair?.selectors || []),
      ].filter((s) => CSS.supports("selector(" + s + ")"));
      if (selectors.length) {
        const effect =
          f.effect === "blur"
            ? "filter:blur(14px)!important"
            : "display:none!important";
        css += selectors.join(",") + "{" + effect + "}\n";
      }
      for (const heading of repair?.headings || []) headings.add(heading);
    }
    if (headings.size) css += "[" + repaired + "]{display:none!important}\n";
    if (css !== cssText) {
      sheet.replaceSync(css);
      cssText = css;
    }
    lastURL = location.href;
    configureRepair([...headings]);
    autoplay();
  }

  // --- Floating countdown badge (top frame only) ---
  let timerData = null;
  let badgeHost = null;
  let badgePill = null;
  let badgeCorner = 0; // 0: BR, 1: BL, 2: TR, 3: TL
  let countdownInterval = null;
  let heartbeatInterval = null;
  let expiryCheckSentAt = 0;

  const corners = [
    { top: "auto", right: "16px", bottom: "16px", left: "auto" },
    { top: "auto", right: "auto", bottom: "16px", left: "16px" },
    { top: "16px", right: "16px", bottom: "auto", left: "auto" },
    { top: "16px", right: "auto", bottom: "auto", left: "16px" },
  ];

  function formatCountdown(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h ? h + ":" + pad(m) + ":" + pad(s) : pad(m) + ":" + pad(s);
  }

  function applyCorner() {
    if (!badgeHost) return;
    const pos = corners[badgeCorner % corners.length];
    badgeHost.style.top = pos.top;
    badgeHost.style.right = pos.right;
    badgeHost.style.bottom = pos.bottom;
    badgeHost.style.left = pos.left;
  }

  function ensureBadge() {
    if (!isTop || !document.documentElement) return null;
    if (badgeHost && badgeHost.isConnected) return badgePill;
    for (const stale of document.querySelectorAll("[data-quiet-focus-timer]"))
      stale.remove();
    badgeHost = document.createElement("div");
    badgeHost.setAttribute("data-quiet-focus-timer", "");
    badgeHost.style.cssText =
      "position:fixed;z-index:2147483647;pointer-events:auto;margin:0;padding:0;border:0;background:transparent;";
    applyCorner();
    const shadow = badgeHost.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      .qf-pill {
        all: initial;
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 6px 11px;
        border-radius: 999px;
        background: rgba(23, 26, 24, 0.92);
        border: 1px solid #343e37;
        color: #edf3ee;
        font: 600 12.5px/1.2 "DM Sans", "Segoe UI", system-ui, sans-serif;
        font-variant-numeric: tabular-nums;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.36);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        cursor: pointer;
        user-select: none;
        transition: opacity 0.15s ease, border-color 0.2s ease, color 0.2s ease;
      }
      .qf-pill:hover {
        opacity: 0.98;
        border-color: #a2e5b9;
      }
      .qf-dot {
        display: inline-grid;
        place-items: center;
        width: 16px;
        height: 16px;
        border-radius: 5px;
        background: #a2e5b9;
        color: #101b13;
        font: 700 13px/1 Georgia, serif;
        flex: 0 0 auto;
      }
      .qf-pill.warn {
        border-color: #9e7b32;
        color: #ffe2a8;
      }
      .qf-pill.warn .qf-dot {
        background: #f5c97a;
      }
      .qf-pill.urgent {
        border-color: #8f4840;
        color: #ffd4cc;
      }
      .qf-pill.urgent .qf-dot {
        background: #f0aaa0;
      }
      .qf-pill.paused {
        opacity: 0.72;
      }
      .qf-sep {
        opacity: 0.45;
      }
    `;
    badgePill = document.createElement("button");
    badgePill.type = "button";
    badgePill.className = "qf-pill";
    badgePill.title = "Quiet Focus timer · Click to move corner";
    badgePill.addEventListener("click", (e) => {
      e.stopPropagation();
      badgeCorner = (badgeCorner + 1) % corners.length;
      applyCorner();
    });
    shadow.append(style, badgePill);
    document.documentElement.append(badgeHost);
    return badgePill;
  }

  function removeBadge() {
    if (badgeHost) {
      badgeHost.remove();
      badgeHost = null;
      badgePill = null;
    }
  }

  function computeRemaining(now) {
    const site = timerData?.site;
    const focus = timerData?.focus;
    let siteMs = null;
    if (site) {
      const elapsed =
        site.counting && document.visibilityState === "visible"
          ? Math.max(0, now - site.at)
          : 0;
      siteMs = Math.max(0, site.remainingMs - elapsed);
    }
    let focusMs = null;
    if (focus) {
      focusMs = Math.max(0, focus.until - now);
    }
    return { siteMs, focusMs };
  }

  function renderBadge() {
    if (!isTop || destroyed) return;
    if (!timerData?.site && !timerData?.focus) {
      removeBadge();
      return;
    }
    const now = Date.now();
    const { siteMs, focusMs } = computeRemaining(now);
    const pill = ensureBadge();
    if (!pill) return;

    const parts = [];
    const tips = [];
    if (focusMs !== null) {
      parts.push("Focus " + formatCountdown(focusMs));
      tips.push("Focus session: " + formatCountdown(focusMs) + " left");
    }
    if (siteMs !== null) {
      const label = timerData.site.counting ? "" : " (paused)";
      parts.push(formatCountdown(siteMs) + label);
      const s = timerData.site;
      const elapsed =
        s.counting && document.visibilityState === "visible"
          ? Math.max(0, now - s.at)
          : 0;
      if (s.siteRemainingMs != null)
        tips.push(
          s.target +
            ": " +
            formatCountdown(Math.max(0, s.siteRemainingMs - elapsed)) +
            " left",
        );
      if (s.sharedRemainingMs != null)
        tips.push(
          "Shared pool: " +
            formatCountdown(Math.max(0, s.sharedRemainingMs - elapsed)) +
            " left",
        );
    }

    pill.replaceChildren();
    const dot = document.createElement("span");
    dot.className = "qf-dot";
    dot.textContent = "◒";
    pill.append(dot);
    parts.forEach((text, idx) => {
      if (idx > 0) {
        const sep = document.createElement("span");
        sep.className = "qf-sep";
        sep.textContent = "·";
        pill.append(sep);
      }
      const span = document.createElement("span");
      span.textContent = text;
      pill.append(span);
    });
    pill.title = tips.join(" · ") + " · Click to move";

    const lowest = Math.min(
      siteMs ?? Infinity,
      focusMs ?? Infinity,
    );
    pill.classList.toggle("urgent", lowest <= 30000);
    pill.classList.toggle("warn", lowest > 30000 && lowest <= 120000);
    pill.classList.toggle(
      "paused",
      siteMs !== null && focusMs === null && !timerData.site.counting,
    );

    // Trigger an immediate server-side check right when a countdown expires.
    const siteExpired =
      siteMs !== null && siteMs <= 0 && timerData.site.counting;
    const focusExpired = focusMs !== null && focusMs <= 0;
    if ((siteExpired || focusExpired) && now - expiryCheckSentAt > 1200) {
      expiryCheckSentAt = now;
      void sendSafe({
        type: "timerCheck",
        visible: document.visibilityState === "visible",
        focused: document.hasFocus(),
      }).then((r) => {
        if (r?.ok && r.value) applyTimerSync(r.value);
      });
    }
  }

  function manageIntervals() {
    if (!isTop || destroyed) return;
    const activeTimer = !!(timerData?.site || timerData?.focus);
    if (activeTimer && !countdownInterval) {
      countdownInterval = setInterval(renderBadge, 1000);
    } else if (!activeTimer && countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }

    const needHeartbeat =
      !!timerData?.site && document.visibilityState === "visible";
    if (needHeartbeat && !heartbeatInterval) {
      heartbeatInterval = setInterval(() => {
        if (destroyed || document.visibilityState !== "visible") return;
        void sendSafe({
          type: "heartbeat",
          visible: true,
          focused: document.hasFocus(),
          playingMedia: isAnyMediaPlaying(),
        }).then((r) => {
          if (r?.ok && r.value) applyTimerSync(r.value);
        });
      }, 15000);
    } else if (!needHeartbeat && heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
  }

  function applyTimerSync(payload) {
    if (typeof payload.backgrounded === "boolean") {
      remoteBackgrounded = payload.backgrounded;
    }
    if (typeof payload.mediaFocus === "boolean") {
      mediaFocusEnabled = payload.mediaFocus;
      notifyMainWorld(false);
      if (mediaFocusEnabled && isBackgrounded()) enforceMediaBackgrounded();
    }
    if (isTop && Object.hasOwn(payload, "timer")) {
      timerData = payload.timer;
      renderBadge();
      manageIntervals();
    }
  }

  function teardown() {
    destroyed = true;
    clearInterval(countdownInterval);
    clearInterval(heartbeatInterval);
    clearTimeout(autoplayTimer);
    clearTimeout(mediaRecheckTimer);
    clearRescanTimers();
    autoplayObserver?.disconnect();
    repairObserver?.disconnect();
    removeBadge();
  }

  async function sendSafe(msg) {
    if (destroyed || !chrome.runtime?.id) {
      teardown();
      return null;
    }
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (e) {
      if (String(e?.message || e).includes("Extension context invalidated")) {
        teardown();
      }
      return null;
    }
  }

  async function refresh() {
    const v = ++sequence;
    const r = await sendSafe({
      type: "pageState",
      visible: document.visibilityState === "visible",
      focused: document.hasFocus(),
      playingMedia: isTop ? isAnyMediaPlaying() : false,
    });
    if (v === sequence && r?.ok && r.value) {
      features = r.value.visuals || [];
      apply();
      applyTimerSync(r.value);
    }
  }

  function route() {
    if (location.href !== lastURL) {
      apply();
      if (isTop) void refresh();
    }
  }

  chrome.runtime.onMessage.addListener((m) => {
    if (destroyed) return;
    if (m.type === "refresh") {
      applyTimerSync(m);
      void refresh();
    } else if (m.type === "route") {
      route();
    } else if (m.type === "stateSync") {
      applyTimerSync(m);
    } else if (m.type === "mediaState") {
      if (typeof m.enabled === "boolean") mediaFocusEnabled = m.enabled;
      if (typeof m.backgrounded === "boolean")
        remoteBackgrounded = m.backgrounded;
      notifyMainWorld(!!m.pauseNow);
      if (mediaFocusEnabled && (m.pauseNow || isBackgrounded())) {
        enforceMediaBackgrounded();
      }
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (destroyed) return;
    const hidden = document.visibilityState !== "visible";
    if (!hidden) remoteBackgrounded = false;
    notifyMainWorld(hidden);
    if (hidden) {
      enforceMediaBackgrounded();
      manageIntervals();
      renderBadge();
      if (isTop && timerData?.site) {
        void sendSafe({ type: "visibility", visible: false, focused: false });
      }
    } else if (isTop) {
      void refresh();
    }
  });

  window.addEventListener("focus", () => {
    if (destroyed) return;
    if (document.visibilityState === "visible") {
      remoteBackgrounded = false;
      notifyMainWorld(false);
    }
    if (isTop && mediaFocusEnabled) {
      void sendSafe({ type: "mediaFocusCheck", hasFocus: true }).then((r) => {
        if (r?.ok && r.value) applyTimerSync(r.value);
      });
    }
    if (isTop && timerData?.site) {
      void sendSafe({
        type: "visibility",
        visible: document.visibilityState === "visible",
        focused: true,
        playingMedia: isAnyMediaPlaying(),
      }).then((r) => {
        if (r?.ok && r.value) applyTimerSync(r.value);
      });
    }
  });
  window.addEventListener("blur", () => {
    if (destroyed) return;
    if (isTop && mediaFocusEnabled) {
      setTimeout(() => {
        if (destroyed || !mediaFocusEnabled || document.hasFocus()) return;
        void sendSafe({ type: "mediaFocusCheck", hasFocus: false }).then(
          (r) => {
            if (r?.ok && r.value) applyTimerSync(r.value);
          },
        );
      }, 100);
    }
    if (isTop && timerData?.site) {
      void sendSafe({
        type: "visibility",
        visible: document.visibilityState === "visible",
        focused: false,
        playingMedia: isAnyMediaPlaying(),
      }).then((r) => {
        if (r?.ok && r.value) applyTimerSync(r.value);
      });
    }
  });
  window.addEventListener("pageshow", route);
  window.addEventListener("popstate", route);
  document.addEventListener("yt-navigate-finish", () => {
    route();
    autoplay();
  });
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      if (isTop) renderBadge();
    });
  }
  void refresh();
})();
