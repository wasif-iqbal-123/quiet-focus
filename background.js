import { sites, originsFor, siteFor } from "./catalog.js";
import {
  expression,
  policy,
  blockSpec,
  fullBlockFor,
  quickPolicy,
  number,
  schedule,
  hostOrigins,
  webURL,
  validatePack,
  viewAction,
  dayKey,
} from "./core.js";
import {
  state,
  init,
  save,
  tick,
  reconcile,
  decision,
  selected,
  grant,
  gateURL,
  targetOfGate,
  registerSites,
  visuals,
  timerState,
  setBoundaryHandler,
} from "./engine.js";

let tail = Promise.resolve();
function queue(fn) {
  const job = tail.then(async () => {
    await init();
    try {
      return await fn();
    } finally {
      await save();
    }
  });
  tail = job.catch((e) => console.warn("Quiet Focus:", e.message));
  return job;
}

setBoundaryHandler(() => {
  void queue(() => reconcile({ all: true, notify: false })).catch(() => {});
});
try {
  chrome.idle.setDetectionInterval?.(300);
} catch {}

const settings = chrome.runtime.getURL("settings.html"),
  popup = chrome.runtime.getURL("popup.html");
const phrase = "I choose to change my focus settings";

function locked() {
  return (
    (state.cfg.password || state.cfg.challenge) &&
    state.run.unlocked <= Date.now()
  );
}
function protect() {
  if (state.cfg.strict?.until > Date.now())
    throw Error("Settings unlock when the focus session ends.");
  if (locked()) throw Error("Unlock settings first.");
}
async function digest(password, salt) {
  const input = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return Array.from(
    new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: "PBKDF2",
          hash: "SHA-256",
          salt: new Uint8Array(salt),
          iterations: 210000,
        },
        input,
        256,
      ),
    ),
  );
}
async function permit(origins) {
  if (!(await chrome.permissions.contains({ origins })))
    throw Error(
      "Site access is required. Enable site access for Quiet Focus in Brave extensions settings.",
    );
}
async function stateView() {
  const { password, ...cfg } = state.cfg;
  return {
    cfg,
    hasPassword: !!password,
    locked: !!locked(),
    phrase,
    usage: state.usage,
    status: state.status,
    packVersion: state.pack?.version || state.bundle?.version || 1,
    localVersion: state.bundle?.version,
    hasCustomPack: !!state.pack,
  };
}
function countVisit(target, field) {
  const day = (state.usage[dayKey(Date.now())] ??= { sites: {}, shared: 0 });
  const visits = (day.visits ??= {});
  if (!Object.hasOwn(visits, target))
    Object.defineProperty(visits, target, {
      value: { attempts: 0, continued: 0 },
      enumerable: true,
    });
  visits[target][field]++;
}

// --- Strict entry pause helpers ---
async function isGateTabFocused(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !tab.active) return false;
  const win = await chrome.windows.get(tab.windowId).catch(() => null);
  if (!win || !win.focused || win.state === "minimized") return false;
  return true;
}

function interruptGate(tabId, now = Date.now()) {
  const g = state.run.gates[tabId];
  if (!g || g.completed) return false;
  if (g.startedAt != null && now < g.ready) {
    if (now - g.startedAt >= 250) g.wasReset = true;
    g.startedAt = null;
    g.ready = null;
    return true;
  }
  if (g.startedAt != null && now >= g.ready) {
    g.completed = true;
    g.wasReset = false;
    return false;
  }
  return false;
}

async function checkActiveGates() {
  const now = Date.now();
  const ids = Object.keys(state.run.gates);
  if (!ids.length) return;
  for (const key of ids) {
    const tabId = Number(key);
    const g = state.run.gates[tabId];
    if (!g) continue;
    const tabFocused = await isGateTabFocused(tabId);
    if (!tabFocused) {
      if (interruptGate(tabId, now)) {
        chrome.tabs.sendMessage(tabId, { type: "gateSync" }).catch(() => {});
      }
    } else if (!g.completed && g.startedAt == null) {
      chrome.tabs.sendMessage(tabId, { type: "gateSync" }).catch(() => {});
    }
  }
}

async function gate(m, sender) {
  const id = sender.tab?.id,
    u = targetOfGate(sender.url);
  if (id == null || !u) throw Error("This page needs a web address.");
  const d = decision(u, id),
    now = Date.now(),
    host = u.host;
  if (d.kind === "block")
    return {
      kind: "block",
      reason: d.reason,
      host,
      focusUntil:
        state.cfg.strict && state.cfg.strict.until > now
          ? state.cfg.strict.until
          : null,
    };
  if (d.kind === "redirect") return { kind: "go", url: d.url };
  if (d.kind === "go") {
    await reconcile();
    return { kind: "go", url: u.href };
  }
  const p = d.p;
  let g = state.run.gates[id];
  if (
    !g ||
    g.url !== u.href ||
    g.target !== p.target ||
    g.pause !== p.pause ||
    g.exercise !== p.exercise
  ) {
    countVisit(p.target, "attempts");
    const words = [
      "quiet",
      "pause",
      "focus",
      "breathe",
      "choose",
      "moment",
      "steady",
      "begin",
    ];
    const random = crypto.getRandomValues(new Uint8Array(3));
    g = state.run.gates[id] = {
      url: u.href,
      target: p.target,
      pause: p.pause,
      exercise: p.exercise,
      startedAt: null,
      ready: null,
      completed: false,
      wasReset: false,
      words: Array.from(random, (b) => words[b % words.length]).join(" "),
    };
  }

  const pageVisible = m.visible !== false;
  const tabFocused = pageVisible && (await isGateTabFocused(id));

  if (m.type === "gateInterrupt") {
    interruptGate(id, now);
    return {
      kind: "pause",
      host,
      pause: g.pause,
      ready: g.ready,
      completed: g.completed,
      wasReset: g.wasReset,
      exercise: g.exercise,
      words: g.words,
    };
  }

  if (m.type === "gateCheck") {
    if (!tabFocused) interruptGate(id, now);
    else if (!g.completed && g.startedAt == null) {
      g.startedAt = now;
      g.ready = now + p.pause * 1000;
    }
    return {
      kind: "pause",
      host,
      pause: g.pause,
      ready: g.ready,
      completed: g.completed,
      wasReset: g.wasReset,
      exercise: g.exercise,
      words: g.words,
    };
  }

  if (m.type === "gateComplete") {
    if (tabFocused && g.startedAt != null && now >= g.ready) {
      g.completed = true;
      g.wasReset = false;
    } else if (!tabFocused) {
      interruptGate(id, now);
    }
    return {
      kind: "pause",
      host,
      pause: g.pause,
      ready: g.ready,
      completed: g.completed,
      wasReset: g.wasReset,
      exercise: g.exercise,
      words: g.words,
    };
  }

  if (m.type === "continue") {
    if (!g.completed) {
      if (!tabFocused) {
        interruptGate(id, now);
        throw Error("Stay on this tab until the wait finishes.");
      }
      if (g.startedAt == null || now < g.ready)
        throw Error("Wait for the pause to finish.");
      g.completed = true;
      g.wasReset = false;
    }
    if (p.exercise === "type" && String(m.words || "").trim() !== g.words)
      throw Error(
        "Those words don't match yet. Check your typing and try again.",
      );
    countVisit(p.target, "continued");
    grant(id, p, now);
    // Preserve the grant while the interstitial is navigating back to the site.
    state.run.grants[id].opening = now + 10000;
    await reconcile();
    return { kind: "go", url: u.href };
  }

  // m.type === "gate"
  if (!g.completed) {
    if (tabFocused) {
      if (g.startedAt == null) {
        g.startedAt = now;
        g.ready = now + p.pause * 1000;
      } else if (now >= g.ready) {
        g.completed = true;
        g.wasReset = false;
      }
    } else {
      interruptGate(id, now);
    }
  }
  return {
    kind: "pause",
    host,
    pause: g.pause,
    ready: g.ready,
    completed: g.completed,
    wasReset: g.wasReset,
    exercise: g.exercise,
    words: g.words,
  };
}

// --- Media focus (pause background/minimized video & audio) ---
const pendingMuteChecks = new Map();

function scheduleFallbackMuteCheck(tabId) {
  clearTimeout(pendingMuteChecks.get(tabId));
  const handle = setTimeout(() => {
    pendingMuteChecks.delete(tabId);
    void queue(async () => {
      if (!state.cfg.pauseBackgroundMedia) return;
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || !tab.audible) return;
      const win = await chrome.windows.get(tab.windowId).catch(() => null);
      const backgrounded =
        !tab.active || !win || !win.focused || win.state === "minimized";
      if (backgrounded && !tab.mutedInfo?.muted) {
        await chrome.tabs.update(tabId, { muted: true }).catch(() => {});
        state.run.autoMuted[tabId] = true;
      }
    }).catch(() => {});
  }, 450);
  pendingMuteChecks.set(tabId, handle);
}

async function enforceMediaFocus({
  targetTabId = null,
  focusedWindowId,
} = {}) {
  const enabled = !!state.cfg.pauseBackgroundMedia;
  const windows = await chrome.windows
    .getAll({ populate: true })
    .catch(() => []);
  for (const win of windows) {
    const isFocused =
      focusedWindowId !== undefined
        ? win.id === focusedWindowId
        : !!win.focused;
    const minimized = win.state === "minimized";
    for (const tab of win.tabs || []) {
      if (!tab.id || !webURL(tab.url)) continue;
      if (
        targetTabId != null &&
        tab.id !== targetTabId &&
        !tab.audible &&
        !state.run.autoMuted[tab.id]
      )
        continue;
      const backgrounded = minimized || !isFocused || !tab.active;
      if (!enabled) {
        clearTimeout(pendingMuteChecks.get(tab.id));
        pendingMuteChecks.delete(tab.id);
        if (state.run.autoMuted[tab.id]) {
          delete state.run.autoMuted[tab.id];
          await chrome.tabs.update(tab.id, { muted: false }).catch(() => {});
        }
        chrome.tabs
          .sendMessage(tab.id, {
            type: "mediaState",
            enabled: false,
            backgrounded: false,
            pauseNow: false,
          })
          .catch(() => {});
        continue;
      }
      if (backgrounded) {
        chrome.tabs
          .sendMessage(tab.id, {
            type: "mediaState",
            enabled: true,
            backgrounded: true,
            pauseNow: true,
          })
          .catch(() => {});
        if (tab.audible) scheduleFallbackMuteCheck(tab.id);
      } else {
        clearTimeout(pendingMuteChecks.get(tab.id));
        pendingMuteChecks.delete(tab.id);
        if (state.run.autoMuted[tab.id]) {
          delete state.run.autoMuted[tab.id];
          await chrome.tabs.update(tab.id, { muted: false }).catch(() => {});
        }
        chrome.tabs
          .sendMessage(tab.id, {
            type: "mediaState",
            enabled: true,
            backgrounded: false,
            pauseNow: false,
          })
          .catch(() => {});
      }
    }
  }
}

async function downloadPack(url) {
  await permit([new URL(url).origin + "/*"]);
  const res = await fetch(url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    cache: "no-cache",
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw Error("Update source returned HTTP " + res.status + ".");
  const max = 256 * 1024;
  if (Number(res.headers.get("content-length")) > max)
    throw Error("Rule file exceeds 256 KiB.");
  const reader = res.body.getReader(),
    decoder = new TextDecoder();
  let size = 0,
    data = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw Error("Rule file exceeds 256 KiB.");
    }
    data += decoder.decode(value, { stream: true });
  }
  return validatePack(JSON.parse(data + decoder.decode()));
}
let feedCheck;
async function checkFeed(sender) {
  const url = await queue(() => {
    if (sender) {
      if (!isSettingsPage(sender)) throw Error("Unavailable from this page.");
      protect();
    }
    return state.cfg.feed;
  });
  if (!url) {
    if (sender) throw Error("Choose an HTTPS update URL first.");
    return;
  }
  if (feedCheck?.url === url) return feedCheck.request;
  const request = finishFeedCheck(url);
  feedCheck = { url, request };
  try {
    return await request;
  } finally {
    if (feedCheck?.request === request) feedCheck = null;
  }
}
async function finishFeedCheck(url) {
  const result = await downloadPack(url).then(
    (pack) => ({ pack }),
    (error) => ({ error }),
  );
  return queue(async () => {
    if (state.cfg.feed !== url)
      throw Error("The update source changed during the check.");
    const { pack } = result;
    const previous = state.status.remoteVersion || 0;
    const error =
      result.error ||
      (pack.version < previous
        ? Error("Update source returned an older version.")
        : null);
    if (error) {
      state.status = {
        ...state.status,
        at: Date.now(),
        message: error.message,
      };
      throw error;
    }
    if (pack.version > previous) {
      state.pack = pack;
      await reconcile({ all: true });
    }
    state.status = {
      at: Date.now(),
      message: "Checked successfully",
      remoteVersion: pack.version,
    };
    return stateView();
  });
}
const localRulesURL = chrome.runtime.getURL("visibility-rules.json");
let bundleReadAt = 0;
async function readBundle() {
  bundleReadAt = Date.now();
  try {
    const response = await fetch(localRulesURL, { cache: "no-store" });
    if (!response.ok) throw Error("Could not read the local visibility rules.");
    const data = await response.text();
    if (data.length > 256 * 1024)
      throw Error("Local rule file exceeds 256 KiB.");
    const bundle = validatePack(JSON.parse(data));
    if (JSON.stringify(bundle) === JSON.stringify(state.bundle)) return false;
    state.bundle = bundle;
    return true;
  } catch (e) {
    console.warn("Quiet Focus local rules:", e.message);
    return false;
  }
}

function hasVisibilityRules(key) {
  const flags = state.cfg.visual[key] || {};
  return Object.entries(flags).some(
    ([id, on]) => on && sites[key]?.features[id]?.effect,
  );
}

async function configureAlarms() {
  const feed = await chrome.alarms.get("feed");
  if (state.cfg.feed && !feed)
    await chrome.alarms.create("feed", {
      delayInMinutes: 1,
      periodInMinutes: 1440,
    });
  if (!state.cfg.feed && feed) await chrome.alarms.clear("feed");

  const local = await chrome.alarms.get("localRules");
  const needed = Object.keys(state.cfg.visual).some(hasVisibilityRules);
  if (needed && !local)
    await chrome.alarms.create("localRules", { periodInMinutes: 5 });
  if (!needed && local) await chrome.alarms.clear("localRules");
}

async function savePolicy(p, original) {
  await permit(hostOrigins(p.host));
  const regex = await chrome.declarativeNetRequest.isRegexSupported({
    regex: expression(p),
    isCaseSensitive: true,
    requireCapturing: true,
  });
  if (!regex.isSupported)
    throw Error("This site address exceeds the browser’s rule limits.");
  const cfg = state.cfg;
  const targets = new Set([p.target, original]);
  const list = cfg.policies.filter((previous) => !targets.has(previous.target));
  if (list.length >= 150) throw Error("The maximum is 150 site rules.");
  cfg.policies = [...list, p];
  for (const [id, grant] of Object.entries(state.run.grants)) {
    if (targets.has(grant.target)) delete state.run.grants[id];
  }
  for (const [id, gate] of Object.entries(state.run.gates)) {
    if (targets.has(gate.target)) delete state.run.gates[id];
  }
  await registerSites();
}

function isSettingsPage(sender) {
  return [settings, popup].includes(sender.url?.split(/[?#]/)[0]);
}

async function dispatch(m, sender) {
  const page = sender.url?.split(/[?#]/)[0];
  const senderTabId = sender.tab?.id ?? null;

  if (m.type === "visuals" && webURL(sender.url)) {
    if (!state.bundle && Date.now() - bundleReadAt >= 60000) await readBundle();
    return visuals(sender.url);
  }

  if (m.type === "pageState" && webURL(sender.url)) {
    if (!state.bundle && Date.now() - bundleReadAt >= 60000) await readBundle();
    const now = Date.now();
    if (senderTabId != null && sender.frameId === 0) {
      if (m.visible) {
        state.run.lastVisibleTabId = senderTabId;
        state.run.lastVisibleAt = now;
      }
      if (m.focused) {
        state.run.lastFocusedTabId = senderTabId;
        state.run.lastFocusedAt = now;
      } else if (
        m.focused === false &&
        state.run.lastFocusedTabId === senderTabId
      ) {
        state.run.lastFocusedTabId = null;
        state.run.lastFocusedAt = 0;
      }
      if (m.playingMedia) state.run.playingTabs[senderTabId] = now;
      else delete state.run.playingTabs[senderTabId];
      // Ensure active timers are started/reconciled when a managed tab becomes visible.
      const u = webURL(sender.url);
      if (
        m.visible &&
        (state.cfg.strict ||
          (u && (selected(u, now) || fullBlockFor(state.cfg, u))))
      ) {
        await reconcile({ tabId: senderTabId });
      }
    }
    let tabBackgrounded = false;
    if (senderTabId != null) {
      const tab = await chrome.tabs.get(senderTabId).catch(() => null);
      const win = tab
        ? await chrome.windows.get(tab.windowId).catch(() => null)
        : null;
      tabBackgrounded =
        !tab || !tab.active || !win || !win.focused || win.state === "minimized";
    }
    return {
      visuals: visuals(sender.url),
      timer:
        sender.frameId === 0
          ? timerState(sender.url, senderTabId, Date.now())
          : null,
      mediaFocus: !!state.cfg.pauseBackgroundMedia,
      backgrounded: tabBackgrounded,
    };
  }

  if (m.type === "mediaFocusCheck" && webURL(sender.url)) {
    let tabBackgrounded = false;
    if (state.cfg.pauseBackgroundMedia && senderTabId != null) {
      const tab = await chrome.tabs.get(senderTabId).catch(() => null);
      const win = tab
        ? await chrome.windows.get(tab.windowId).catch(() => null)
        : null;
      tabBackgrounded =
        !tab || !tab.active || !win || !win.focused || win.state === "minimized";
      await enforceMediaFocus({ targetTabId: senderTabId });
    }
    return {
      mediaFocus: !!state.cfg.pauseBackgroundMedia,
      backgrounded: tabBackgrounded,
    };
  }

  if (
    ["heartbeat", "timerCheck", "visibility"].includes(m.type) &&
    webURL(sender.url)
  ) {
    const now = Date.now();
    if (senderTabId != null) {
      if (m.visible === true) {
        state.run.lastVisibleTabId = senderTabId;
        state.run.lastVisibleAt = now;
      } else if (
        m.visible === false &&
        state.run.lastVisibleTabId === senderTabId
      ) {
        state.run.lastVisibleTabId = null;
        state.run.lastVisibleAt = 0;
      }
      if (m.focused === true) {
        state.run.lastFocusedTabId = senderTabId;
        state.run.lastFocusedAt = now;
      } else if (
        m.focused === false &&
        state.run.lastFocusedTabId === senderTabId
      ) {
        state.run.lastFocusedTabId = null;
        state.run.lastFocusedAt = 0;
      }
      if (m.playingMedia) state.run.playingTabs[senderTabId] = now;
      else if (m.type === "heartbeat") delete state.run.playingTabs[senderTabId];
    }
    await reconcile({
      all: m.type === "timerCheck",
      notify: false,
      tabId: senderTabId,
    });
    return {
      timer: timerState(sender.url, senderTabId, Date.now()),
      mediaFocus: !!state.cfg.pauseBackgroundMedia,
    };
  }

  if (
    page === gateURL &&
    ["gate", "continue", "gateInterrupt", "gateCheck", "gateComplete"].includes(
      m.type,
    )
  ) {
    tick();
    return gate(m, sender);
  }

  if (!isSettingsPage(sender)) throw Error("Unavailable from this page.");
  tick();
  const c = state.cfg;
  if (m.type === "state") {
    if (!state.bundle && Date.now() - bundleReadAt >= 60000) await readBundle();
    return stateView();
  }
  if (m.type === "export") {
    if (!state.bundle) await readBundle();
    if (!state.bundle && !state.pack)
      throw Error("The local rule file could not be read.");
    const base = state.bundle || { schema: 1, version: 1, sites: {} };
    const pack = structuredClone(base);
    pack.version = state.pack?.version || base.version;
    for (const [site, entries] of Object.entries(state.pack?.sites || {}))
      Object.assign((pack.sites[site] ??= {}), entries);
    return pack;
  }
  if (m.type === "unlock") {
    if (c.challenge && String(m.phrase || "").trim() !== phrase)
      throw Error(
        "That doesn't match yet — check your typing and fix any mistake to unlock.",
      );
    if (
      c.password &&
      JSON.stringify(await digest(m.password, c.password.salt)) !==
        JSON.stringify(c.password.hash)
    )
      throw Error("Incorrect password.");
    state.run.unlocked = Date.now() + 5 * 60000;
    return stateView();
  }
  protect();
  switch (m.type) {
    case "visual": {
      if (
        !Object.hasOwn(sites, m.site) ||
        !Object.hasOwn(sites[m.site].features, m.id)
      )
        throw Error("Unknown control.");
      if (m.on) await permit(originsFor(m.site));
      (c.visual[m.site] ??= {})[m.id] = !!m.on;
      if (m.on && !state.bundle) await readBundle();
      await registerSites();
      await configureAlarms();
      break;
    }
    case "fullBlock": {
      const item = m.site ? { site: m.site } : { target: m.target };
      const block = blockSpec(item);
      const list = c.fullBlocks.filter(
        (entry) => blockSpec(entry).key !== block.key,
      );
      if (m.on) {
        await permit(block.origins);
        if (list.length >= 150)
          throw Error("The maximum is 150 full-site blocks.");
        list.push(item.site ? item : { target: block.label });
      }
      c.fullBlocks = list;
      break;
    }
    case "snooze":
      c.snooze = m.minutes
        ? Date.now() + number(m.minutes, 1, 10080, "Break") * 60000
        : 0;
      break;
    case "visualBreak":
      c.visualBreak = m.enabled ? schedule(m) : null;
      break;
    case "policy":
      await savePolicy(policy(m.rule), m.original);
      break;
    case "quickRule": {
      if (m.tabId != null) {
        state.run.lastVisibleTabId = m.tabId;
        state.run.lastVisibleAt = Date.now();
        state.run.popupGraceUntil = Date.now() + 8000;
      }
      const block = blockSpec({ target: m.target });
      const previous = c.policies.find((p) => p.target === block.label);
      const rule = quickPolicy(block.label, m.field, m.amount, previous);
      await savePolicy(rule);
      break;
    }
    case "remove":
      c.policies = c.policies.filter((r) => r.target !== m.target);
      await registerSites();
      break;
    case "shared":
      c.shared = number(m.minutes, 0, 1440, "Shared daily minutes");
      break;
    case "strict": {
      if (m.all) await permit(["http://*/*", "https://*/*"]);
      else if (
        !c.fullBlocks.length &&
        !c.policies.some((p) => p.mode !== "allow")
      )
        throw Error("Add a managed or blocked site first.");
      c.strict = {
        until: Date.now() + number(m.minutes, 1, 1440, "Focus minutes") * 60000,
        all: !!m.all,
      };
      break;
    }
    case "mediaFocus":
      c.pauseBackgroundMedia = !!m.enabled;
      await enforceMediaFocus();
      break;
    case "protection": {
      if (m.password && m.password.length < 6)
        throw Error("Use at least six characters for a password.");
      if (m.password) {
        const salt = Array.from(crypto.getRandomValues(new Uint8Array(16)));
        c.password = { salt, hash: await digest(m.password, salt) };
      } else if (m.removePassword) c.password = null;
      c.challenge = !!m.challenge;
      state.run.unlocked = 0;
      break;
    }
    case "feed": {
      let url = "";
      if (m.url.trim()) {
        const u = webURL(m.url.trim());
        if (u?.protocol !== "https:" || u.hash)
          throw Error("Use an HTTPS URL without a fragment.");
        await permit([u.origin + "/*"]);
        url = u.href;
      }
      if (c.feed !== url) {
        c.feed = url;
        state.status = {};
      }
      await configureAlarms();
      break;
    }
    case "import":
      state.pack = validatePack(m.pack);
      break;
    case "resetPack":
      state.pack = null;
      state.status = {};
      break;
    default:
      throw Error("Unknown action.");
  }
  await reconcile({ all: true });
  return stateView();
}

chrome.runtime.onMessage.addListener((m, s, send) => {
  const job = m.type === "check" ? checkFeed(s) : queue(() => dispatch(m, s));
  job.then(
    (value) => send({ ok: true, value }),
    (e) => send({ ok: false, error: e.message }),
  );
  return true;
});

function start(injectExisting = false) {
  queue(async () => {
    try {
      chrome.idle.setDetectionInterval?.(300);
    } catch {}
    await readBundle();
    await registerSites({ injectExisting });
    await configureAlarms();
    await reconcile({ all: true });
    await enforceMediaFocus();
  });
}
chrome.runtime.onInstalled.addListener(() => start(true));
chrome.runtime.onStartup.addListener(() => start(false));

// Preserve user configuration if permissions change; simply refresh active enforcement.
chrome.permissions.onRemoved.addListener(() =>
  queue(async () => {
    await configureAlarms();
    await reconcile({ all: true });
  }),
);

function relevant() {
  return (
    state.cfg.policies.length ||
    state.cfg.fullBlocks.length ||
    state.cfg.strict ||
    Object.values(state.cfg.visual).some((f) => Object.values(f).some(Boolean))
  );
}

function onNav(e) {
  if (e.frameId !== 0) return;
  queue(async () => {
    const u = webURL(e.url),
      cursor = state.run.cursor;
    const pending = state.run.gates[e.tabId];
    if (pending && targetOfGate(e.url)?.href !== pending.url)
      delete state.run.gates[e.tabId];
    if (!relevant()) return;
    if (u) {
      const site = siteFor(u.hostname);
      if (
        site &&
        hasVisibilityRules(site) &&
        Date.now() - bundleReadAt >= 60000 &&
        (await readBundle())
      ) {
        await reconcile({ all: true });
      }
      const custom = state.cfg.policies.some(
        (p) =>
          p.elements?.length &&
          (u.hostname === p.host || u.hostname.endsWith("." + p.host)),
      );
      if (custom || site)
        chrome.tabs
          .sendMessage(e.tabId, { type: custom ? "refresh" : "route" })
          .catch(() => {});
    }
    if (
      state.cfg.strict ||
      cursor ||
      state.run.grants[e.tabId] ||
      (u &&
        (fullBlockFor(state.cfg, u) ||
          selected(u) ||
          viewAction(state.cfg, u, Date.now())))
    ) {
      await reconcile({ tabId: e.tabId });
    }
  });
}
chrome.webNavigation.onCommitted.addListener(onNav);
chrome.webNavigation.onCompleted.addListener(onNav);
chrome.webNavigation.onHistoryStateUpdated.addListener(onNav);
chrome.webNavigation.onReferenceFragmentUpdated.addListener(onNav);

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (
    changeInfo.audible === undefined &&
    !changeInfo.url &&
    changeInfo.status !== "complete"
  )
    return;
  queue(async () => {
    if (changeInfo.audible !== undefined && state.cfg.pauseBackgroundMedia) {
      await enforceMediaFocus({ targetTabId: tabId });
    }
    if (
      state.cfg.policies.length ||
      state.cfg.fullBlocks.length ||
      state.cfg.strict
    ) {
      const u = webURL(changeInfo.url || tab?.url);
      if (
        state.cfg.strict ||
        state.run.cursor ||
        state.run.grants[tabId] ||
        (u && (fullBlockFor(state.cfg, u) || selected(u)))
      ) {
        await reconcile({ tabId });
      }
    }
  });
});

function handleFocusOrWindowChange(focusedWindowId) {
  queue(async () => {
    await checkActiveGates();
    if (state.cfg.pauseBackgroundMedia)
      await enforceMediaFocus({ focusedWindowId });
    if (
      state.cfg.policies.length ||
      state.cfg.fullBlocks.length ||
      state.cfg.strict
    ) {
      await reconcile();
    }
  });
}

chrome.tabs.onActivated.addListener(() => handleFocusOrWindowChange());
chrome.windows.onFocusChanged.addListener((windowId) =>
  handleFocusOrWindowChange(windowId),
);
chrome.windows.onBoundsChanged?.addListener(() => handleFocusOrWindowChange());
chrome.idle.onStateChanged.addListener(() => {
  queue(async () => {
    if (
      state.cfg.policies.length ||
      state.cfg.fullBlocks.length ||
      state.cfg.strict
    )
      await reconcile();
  });
});

chrome.tabs.onRemoved.addListener((id) =>
  queue(async () => {
    clearTimeout(pendingMuteChecks.get(id));
    pendingMuteChecks.delete(id);
    delete state.run.grants[id];
    delete state.run.gates[id];
    delete state.run.playingTabs[id];
    delete state.run.autoMuted[id];
    if (state.run.lastVisibleTabId === id) {
      state.run.lastVisibleTabId = null;
      state.run.lastVisibleAt = 0;
    }
    if (state.run.lastFocusedTabId === id) {
      state.run.lastFocusedTabId = null;
      state.run.lastFocusedAt = 0;
    }
    if (state.run.cursor) await reconcile();
  }),
);

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "feed")
    void checkFeed().catch((e) =>
      console.warn("Quiet Focus update:", e.message),
    );
  if (a.name === "localRules")
    void queue(async () => {
      if (await readBundle()) await reconcile({ all: true });
    }).catch(() => {});
  if (a.name === "boundary")
    void queue(() => reconcile({ all: true, notify: false })).catch(() => {});
});
