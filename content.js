(() => {
  if (globalThis.__quietFocus) return;
  globalThis.__quietFocus = true;
  const sheet = new CSSStyleSheet();
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  let features = [],
    sequence = 0,
    timer,
    cssText = "",
    lastURL = "",
    autoplayObserver;
  function inScope(scope) {
    const path = location.pathname;
    return (
      !scope ||
      (scope === "home" && path === "/") ||
      (scope === "watch" && /^\/(watch$|live(\/|$)|embed\/)/.test(path)) ||
      (scope === "shortsShelves" && !/^\/(shorts|embed)(\/|$)/.test(path)) ||
      (scope === "feed" && /^\/feed\/?$/.test(path)) ||
      (scope === "timeline" && /^\/(home\/?)?$/.test(path)) ||
      (scope === "redditFeed" && /^\/(r\/(all|popular)\/?)?$/.test(path))
    );
  }
  function autoplay(attempt = 0) {
    clearTimeout(timer);
    autoplayObserver?.disconnect();
    if (
      !features.some((f) => f.id === "autoplay") ||
      !/^\/(watch|embed\/)/.test(location.pathname)
    )
      return;
    const button = document.querySelector(".ytp-autonav-toggle-button");
    if (!button) {
      if (attempt < 5)
        timer = setTimeout(() => autoplay(attempt + 1), 180 * 2 ** attempt);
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

  const headingSelector = "h2, h3, h4, [role='heading']";
  const regionSelector =
    "section, [role='region'], aside, [role='complementary'], [data-section]";
  const repaired = "data-quiet-focus-repaired";
  const ignored =
    "article, [role='article'], nav, ytd-video-renderer, ytd-comment-thread-renderer, shreddit-post";
  const regions = new Map();
  let headingRules = new Set(),
    lastRepairKey = "",
    repairObserver,
    frame;
  const pending = new Set();

  function matchesHeading(heading) {
    if (!heading.matches(headingSelector) || heading.closest(ignored))
      return false;
    const label = heading.textContent.trim();
    if (label.length > 64) return false;
    return headingRules.has(
      label
        .replace(/^[\d,.\s]+\s+/, "")
        .replace(/[’‘]/g, "'")
        .replace(/\s+/g, " ")
        .toLowerCase(),
    );
  }

  function repairHeading(heading) {
    if (!matchesHeading(heading)) return;
    const region = heading.parentElement?.closest(regionSelector);
    if (
      !region ||
      region.closest(ignored) ||
      region.matches("main, [role='main']") ||
      region.querySelector(
        "main, [role='main'], #movie_player, video.html5-main-video",
      )
    )
      return;
    region.setAttribute(repaired, "");
    regions.set(region, heading);
  }

  function scanHeadings(node) {
    if (node instanceof Element && node.matches(headingSelector))
      repairHeading(node);
    for (const heading of node.querySelectorAll(headingSelector))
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

  function configureRepair(headings) {
    const key = JSON.stringify([location.pathname, headings]);
    if (lastRepairKey === key) return;
    lastRepairKey = key;
    repairObserver?.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    pending.clear();
    for (const region of regions.keys()) region.removeAttribute(repaired);
    regions.clear();

    headingRules = new Set(headings);
    if (!headingRules.size) return;
    scanHeadings(document);
    repairObserver = new MutationObserver((changes) => {
      // Inspect new fragments and changed headings. Scrolling never triggers a document-wide scan.
      for (const change of changes) {
        const target =
          change.target instanceof Element
            ? change.target
            : change.target.parentElement;
        const heading = target?.closest(headingSelector);
        if (heading) pending.add(heading);
        for (const node of change.addedNodes) {
          if (pending.size >= 48) break;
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
  async function refresh() {
    const v = ++sequence;
    try {
      const r = await chrome.runtime.sendMessage({ type: "visuals" });
      if (v === sequence && r?.ok) {
        features = r.value;
        apply();
      }
    } catch {}
  }
  function route() {
    if (location.href !== lastURL) apply();
  }
  chrome.runtime.onMessage.addListener((m) => {
    if (m.type === "refresh") void refresh();
    if (m.type === "route") route();
  });
  window.addEventListener("pageshow", route);
  window.addEventListener("popstate", route);
  document.addEventListener("yt-navigate-finish", () => {
    route();
    autoplay();
  });
  void refresh();
})();
