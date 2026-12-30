import { sites, siteFor } from "./catalog.js";
import { repairs } from "./repair.js";
import {
  defaults,
  blockSpec,
  fullBlockFor,
  active,
  ordered,
  matches,
  expression,
  webURL,
  dayKey,
  visualPaused,
  viewAction,
} from "./core.js";

const localKeys = ["cfg", "usage", "pack", "bundle", "status"];
export const state = {
  cfg: null,
  usage: {},
  pack: null,
  bundle: null,
  status: {},
  run: {},
};
let storedPacks = {},
  lastLocal = {},
  lastRun = "",
  nativeFingerprint = null,
  visualWasPaused = null,
  shortTimer = null,
  onBoundary = null;

export function setBoundaryHandler(fn) {
  onBoundary = fn;
}

export async function init() {
  if (state.cfg) return;
  const [local, session] = await Promise.all([
    chrome.storage.local.get(localKeys),
    chrome.storage.session.get("run"),
  ]);
  Object.assign(state, {
    cfg: { ...defaults(), ...local.cfg },
    usage: local.usage || {},
    pack: local.pack || null,
    bundle: local.bundle || null,
    status: local.status || {},
    run: {
      cursor: null,
      grants: {},
      gates: {},
      unlocked: 0,
      lastVisibleTabId: null,
      lastVisibleAt: 0,
      lastFocusedTabId: null,
      lastFocusedAt: 0,
      popupGraceUntil: 0,
      playingTabs: {},
      autoMuted: {},
      ...session.run,
    },
  });
  for (const key of localKeys) lastLocal[key] = JSON.stringify(state[key]);
  lastRun = JSON.stringify(state.run);
  storedPacks = { pack: state.pack, bundle: state.bundle };
}

export async function save() {
  const changes = {};
  const serialized = {};
  for (const key of localKeys) {
    serialized[key] =
      Object.hasOwn(storedPacks, key) && storedPacks[key] === state[key]
        ? lastLocal[key]
        : JSON.stringify(state[key]);
    if (serialized[key] !== lastLocal[key]) changes[key] = state[key];
  }
  if (Object.keys(changes).length) {
    await chrome.storage.local.set(changes);
    lastLocal = serialized;
    storedPacks = { pack: state.pack, bundle: state.bundle };
  }
  const r = JSON.stringify(state.run);
  if (r !== lastRun) {
    await chrome.storage.session.set({ run: state.run });
    lastRun = r;
  }
}

export const gateURL = chrome.runtime.getURL("pause.html");
export function targetOfGate(value) {
  return value?.startsWith(gateURL + "#")
    ? webURL(value.slice(gateURL.length + 1))
    : undefined;
}

export function selected(u, now = Date.now()) {
  return ordered(state.cfg.policies).find(
    (p) =>
      matches(p, u) &&
      (active(p, now) || (state.cfg.strict?.until > now && p.mode !== "allow")),
  );
}

export function tick(now = Date.now()) {
  const cursor = state.run.cursor;
  if (!cursor) return;
  const end = Math.min(now, cursor.until || now);
  let from = Math.max(cursor.at, end - 120000);
  while (from < end) {
    const next = new Date(from);
    next.setHours(24, 0, 0, 0);
    const to = Math.min(end, next.getTime()),
      key = dayKey(from);
    const day = (state.usage[key] ??= { sites: {}, shared: 0 });
    const used = siteTime(day, cursor.target);
    Object.defineProperty(day.sites, cursor.target, {
      value: used + to - from,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    if (cursor.shared) day.shared += to - from;
    from = to;
  }
  cursor.at = now;
  const cutoff = dayKey(now - 30 * 86400000);
  for (const k of Object.keys(state.usage))
    if (k < cutoff) delete state.usage[k];
}

export function siteTime(day, target) {
  return day && Object.hasOwn(day.sites, target) ? day.sites[target] : 0;
}

export function policyBlock(p, t) {
  if (!p || p.mode === "allow") return "";
  if (state.cfg.strict?.until > t) return "Focus session in progress";
  if (!active(p, t)) return "";
  if (p.mode === "block") return "Blocked during this schedule";
  const day = state.usage[dayKey(t)];
  if (p.minutes && siteTime(day, p.target) >= p.minutes * 60000)
    return "Daily site allowance used";
  if (
    p.shared &&
    state.cfg.shared &&
    (day?.shared || 0) >= state.cfg.shared * 60000
  )
    return "Shared daily allowance used";
  return "";
}

function validGrant(id, p, t) {
  const g = state.run.grants[id];
  return (
    g &&
    g.target === p.target &&
    (!g.until || g.until > t) &&
    (!g.away || g.away + p.grace * 60000 > t)
  );
}

export function decision(u, id, t = Date.now()) {
  if (fullBlockFor(state.cfg, u))
    return {
      kind: "block",
      reason: "This site is fully blocked in Quiet Focus.",
    };
  const p = selected(u, t);
  if (p?.mode === "allow" && active(p, t)) return { kind: "go" };
  if (state.cfg.strict?.until > t && state.cfg.strict.all)
    return { kind: "block", reason: "Focus session in progress" };
  const blocked = policyBlock(p, t);
  if (blocked) return { kind: "block", reason: blocked };
  const action = viewAction(state.cfg, u, t);
  if (action === "subscriptions")
    return {
      kind: "redirect",
      url: "https://www.youtube.com/feed/subscriptions",
    };
  if (action) return { kind: "block", reason: action + " is hidden" };
  if (p?.mode === "manage" && active(p, t) && p.pause && !validGrant(id, p, t))
    return { kind: "pause", p };
  return { kind: "go" };
}

export function grant(id, p, t) {
  state.run.grants[id] = {
    target: p.target,
    until: p.repeat ? t + p.repeat * 60000 : 0,
    away: 0,
  };
  delete state.run.gates[id];
}

export async function enforce(tab) {
  const u = webURL(tab.url);
  if (!u || !tab.id) return;
  const d = decision(u, tab.id);
  if (d.kind === "go") return;
  // Discard an obsolete navigation event if the tab has already moved on.
  const latest = await chrome.tabs.get(tab.id).catch(() => null);
  if (
    !latest ||
    latest.url !== tab.url ||
    (latest.pendingUrl && latest.pendingUrl !== tab.url)
  )
    return;
  await chrome.tabs
    .update(tab.id, {
      url: d.kind === "redirect" ? d.url : gateURL + "#" + u.href,
    })
    .catch(() => {});
}

export function timerState(url, tabId, now = Date.now()) {
  const u = webURL(url);
  const cfg = state.cfg;
  const focus =
    cfg.strict && cfg.strict.until > now
      ? { until: cfg.strict.until, all: !!cfg.strict.all }
      : null;
  let site = null;
  if (u && !fullBlockFor(cfg, u)) {
    const p = selected(u, now);
    if (
      p?.mode === "manage" &&
      active(p, now) &&
      (p.minutes > 0 || (p.shared && cfg.shared > 0))
    ) {
      const day = state.usage[dayKey(now)];
      const siteRemainingMs = p.minutes
        ? Math.max(0, p.minutes * 60000 - siteTime(day, p.target))
        : null;
      const sharedRemainingMs =
        p.shared && cfg.shared
          ? Math.max(0, cfg.shared * 60000 - (day?.shared || 0))
          : null;
      const remainingMs = Math.min(
        siteRemainingMs ?? Infinity,
        sharedRemainingMs ?? Infinity,
      );
      if (Number.isFinite(remainingMs)) {
        const cursor = state.run.cursor;
        const counting = Boolean(
          cursor &&
            cursor.target === p.target &&
            (tabId == null || cursor.tabId === tabId),
        );
        site = {
          target: p.target,
          remainingMs,
          siteRemainingMs,
          sharedRemainingMs,
          counting,
          at: now,
        };
      }
    }
  }
  return { site, focus };
}

function nextSchedule(p, t) {
  const d = new Date(t);
  let best = Infinity;
  for (let offset = 0; offset <= 8; offset++) {
    for (const time of [p.start, p.end, "00:00"]) {
      const n = new Date(d);
      n.setHours(0, 0, 0, 0);
      n.setDate(n.getDate() + offset);
      const [h, m] = time.split(":").map(Number);
      n.setHours(h, m, 0, 0);
      const v = n.getTime();
      if (v > t && v < best && active(p, v - 1) !== active(p, v)) best = v;
    }
  }
  return best;
}

async function getActiveTrackingTab(t) {
  const windows = await chrome.windows
    .getAll({ populate: true, windowTypes: ["normal"] })
    .catch(() => []);
  let win = windows.find((w) => w.focused && w.state !== "minimized");
  if (!win) {
    // Fallback for non-minimized normal windows when:
    // - the extension popup was just used to set a rule (short grace window),
    // - the active tab itself reported document.hasFocus() (Wayland focus lag), or
    // - visible media is actively playing on that active tab.
    for (const candidate of windows) {
      if (candidate.state === "minimized") continue;
      const activeTab = candidate.tabs?.find((tb) => tb.active);
      if (!activeTab) continue;
      const recentVisible =
        state.run.lastVisibleTabId === activeTab.id &&
        t - (state.run.lastVisibleAt || 0) < 20000;
      const recentFocused =
        state.run.lastFocusedTabId === activeTab.id &&
        t - (state.run.lastFocusedAt || 0) < 20000;
      const popupGrace =
        state.run.lastVisibleTabId === activeTab.id &&
        t < (state.run.popupGraceUntil || 0);
      const playing =
        activeTab.audible ||
        (state.run.playingTabs?.[activeTab.id] &&
          t - state.run.playingTabs[activeTab.id] < 35000);
      if (popupGrace || recentFocused || (recentVisible && playing)) {
        win = candidate;
        break;
      }
    }
  }
  if (!win) return null;
  return win.tabs?.find((tb) => tb.active) || null;
}

export async function reconcile({
  all = false,
  notify = all,
  tabId = null,
} = {}) {
  const t = Date.now();
  const prevCursorTabId = state.run.cursor?.tabId ?? null;
  tick(t);
  const { cfg, run } = state;
  const strictExpired = !!(cfg.strict && cfg.strict.until <= t);
  if (strictExpired) cfg.strict = null;

  // Prune stale playingTabs entries.
  if (run.playingTabs) {
    for (const [id, at] of Object.entries(run.playingTabs)) {
      if (t - at > 45000) delete run.playingTabs[id];
    }
  }

  const tab = await getActiveTrackingTab(t);
  const idle = tab ? await chrome.idle.queryState(300) : "idle";
  const mediaPlaying =
    !!tab &&
    (tab.audible ||
      (run.playingTabs?.[tab.id] && t - run.playingTabs[tab.id] < 35000));
  const userActive =
    !!tab && (idle === "active" || (idle !== "locked" && mediaPlaying));
  const u = webURL(tab?.url),
    p = u && selected(u, t);

  for (const [id, g] of Object.entries(run.grants)) {
    const rule = cfg.policies.find((r) => r.target === g.target);
    if (!rule || !validGrant(id, rule, t)) {
      delete run.grants[id];
      continue;
    }
    if (g.opening > t && (tab?.id !== Number(id) || p?.target !== g.target))
      continue;
    if (tab?.id === Number(id) && p?.target === g.target) {
      g.away = 0;
      delete g.opening;
    } else if (
      tab?.id === Number(id) &&
      targetOfGate(tab.url) &&
      targetOfGate(tab.url).href === run.gates[id]?.url
    )
      continue;
    else if (!g.away) g.away = t;
  }

  run.cursor = null;
  let due = Infinity;
  const deadline = (v) => {
    if (v > t) due = Math.min(due, v);
  };
  if (cfg.strict) deadline(cfg.strict.until);
  deadline(cfg.snooze);
  if (cfg.visualBreak) deadline(nextSchedule(cfg.visualBreak, t));
  for (const rule of cfg.policies)
    if (rule.days.length < 7 || rule.start !== rule.end)
      deadline(nextSchedule(rule, t));
  for (const g of Object.values(run.grants)) {
    deadline(g.until);
    if (g.away) {
      const r = cfg.policies.find((r) => r.target === g.target);
      if (r) deadline(g.away + r.grace * 60000);
    }
  }
  if (cfg.policies.some((r) => r.minutes || r.shared)) {
    const d = new Date(t);
    d.setHours(24, 0, 0, 0);
    deadline(+d);
  }
  if (
    userActive &&
    p?.mode === "manage" &&
    active(p, t) &&
    decision(u, tab.id, t).kind === "go"
  ) {
    const day = state.usage[dayKey(t)];
    let until = nextSchedule(p, t);
    if (p.minutes)
      until = Math.min(until, t + p.minutes * 60000 - siteTime(day, p.target));
    if (p.shared && cfg.shared)
      until = Math.min(until, t + cfg.shared * 60000 - (day?.shared || 0));
    if (run.grants[tab.id]?.until)
      until = Math.min(until, run.grants[tab.id].until);
    run.cursor = {
      tabId: tab.id,
      target: p.target,
      shared: p.shared,
      at: t,
      until: Number.isFinite(until) ? until : 0,
    };
    deadline(Math.min(t + 30000, until));
  }

  const nativeChanged = await syncNative(t);
  if (tab) await enforce(tab);
  if (tabId != null && tabId !== tab?.id) {
    const other = await chrome.tabs.get(tabId).catch(() => null);
    if (other) await enforce(other);
  }

  const paused = visualPaused(cfg, t);
  const fullBroadcast =
    (all && (notify || nativeChanged || strictExpired)) ||
    paused !== visualWasPaused;
  if (fullBroadcast) {
    const refresh = notify || paused !== visualWasPaused || strictExpired;
    visualWasPaused = paused;
    for (const open of await chrome.tabs.query({})) {
      if (all && open.id !== tab?.id) await enforce(open);
      if (
        refresh ||
        (webURL(open.url) &&
          state.cfg.policies.some(
            (r) => r.elements?.length && matches(r, webURL(open.url)),
          ))
      ) {
        chrome.tabs
          .sendMessage(open.id, {
            type: "refresh",
            timer: timerState(open.url, open.id, t),
            mediaFocus: !!cfg.pauseBackgroundMedia,
          })
          .catch(() => {});
      } else if (webURL(open.url)) {
        chrome.tabs
          .sendMessage(open.id, {
            type: "stateSync",
            timer: timerState(open.url, open.id, t),
            mediaFocus: !!cfg.pauseBackgroundMedia,
          })
          .catch(() => {});
      }
    }
  } else {
    // Sync timer state to the active tab and any previously counted tab.
    if (tab && webURL(tab.url)) {
      chrome.tabs
        .sendMessage(tab.id, {
          type: "stateSync",
          timer: timerState(tab.url, tab.id, t),
          mediaFocus: !!cfg.pauseBackgroundMedia,
        })
        .catch(() => {});
    }
    if (prevCursorTabId != null && prevCursorTabId !== tab?.id) {
      const prevTab = await chrome.tabs.get(prevCursorTabId).catch(() => null);
      if (prevTab && webURL(prevTab.url)) {
        chrome.tabs
          .sendMessage(prevTab.id, {
            type: "stateSync",
            timer: timerState(prevTab.url, prevTab.id, t),
            mediaFocus: !!cfg.pauseBackgroundMedia,
          })
          .catch(() => {});
      }
    }
  }

  clearTimeout(shortTimer);
  shortTimer = null;
  const alarm = await chrome.alarms.get("boundary");
  if (Number.isFinite(due)) {
    const delay = Math.max(0, due - Date.now());
    if (delay <= 65000 && onBoundary) {
      shortTimer = setTimeout(() => {
        shortTimer = null;
        onBoundary();
      }, delay + 60);
    }
    const alarmWhen = Math.max(due, Date.now() + 1000);
    if (!alarm || Math.abs(alarm.scheduledTime - alarmWhen) > 150)
      await chrome.alarms.create("boundary", { when: alarmWhen });
  } else if (alarm) {
    await chrome.alarms.clear("boundary");
  }
}

async function syncNative(t) {
  const rules = [];
  let id = 1;
  const redirect = {
    type: "redirect",
    redirect: { regexSubstitution: gateURL + "#\\0" },
  };
  const add = (action, priority, regexFilter, tabIds) =>
    rules.push({
      id: id++,
      priority,
      action,
      condition: {
        regexFilter,
        isUrlFilterCaseSensitive: true,
        resourceTypes: ["main_frame"],
        ...(tabIds && { tabIds }),
      },
    });
  if (state.cfg.strict?.all && state.cfg.strict.until > t)
    add(redirect, 1, "^https?://");
  for (const rule of state.cfg.fullBlocks) {
    const block = blockSpec(rule);
    for (const host of block.hosts) {
      add(
        redirect,
        1000,
        expression({ host, port: block.port, path: "/", search: "" }),
      );
    }
  }
  const list = ordered(state.cfg.policies).reverse();
  for (const [index, p] of list.entries()) {
    if (!active(p, t) && !(state.cfg.strict?.until > t && p.mode !== "allow"))
      continue;
    const priority = 3 + index * 2,
      regex = expression(p);
    const block =
      policyBlock(p, t) ||
      (state.cfg.strict?.all &&
        state.cfg.strict.until > t &&
        !(p.mode === "allow" && active(p, t)));
    const pause = p.mode === "manage" && active(p, t) && p.pause;
    add(block || pause ? redirect : { type: "allow" }, priority, regex);
    if (pause && !block) {
      const tabs = Object.keys(state.run.grants)
        .filter((id) => validGrant(id, p, t))
        .map(Number);
      if (tabs.length) add({ type: "allow" }, priority + 1, regex, tabs);
    }
  }
  const key = JSON.stringify(rules);
  if (key === nativeFingerprint) return;
  const old = await chrome.declarativeNetRequest.getSessionRules();
  if (JSON.stringify(old) !== key)
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: old.map((r) => r.id),
      addRules: rules,
    });
  nativeFingerprint = key;
  return true;
}

export async function registerSites({ injectExisting = false } = {}) {
  // Static content_scripts in manifest.json now cover all http/https pages.
  // Unregister any legacy dynamic scripts left over from earlier versions.
  const old = await chrome.scripting.getRegisteredContentScripts().catch(() => []);
  if (old.length) {
    await chrome.scripting
      .unregisterContentScripts({ ids: old.map((r) => r.id) })
      .catch(() => {});
  }
  if (injectExisting) {
    const tabs = await chrome.tabs
      .query({ url: ["http://*/*", "https://*/*"] })
      .catch(() => []);
    for (const tab of tabs) {
      if (!tab.id) continue;
      await chrome.scripting
        .executeScript({
          target: { tabId: tab.id, allFrames: true },
          files: ["media-guard.js"],
          world: "MAIN",
        })
        .catch(() => {});
      await chrome.scripting
        .executeScript({
          target: { tabId: tab.id, allFrames: true },
          files: ["content.js"],
        })
        .catch(() => {});
    }
  }
}

export function visuals(url) {
  const u = webURL(url),
    k = u && siteFor(u.hostname);
  if (!u || visualPaused(state.cfg, Date.now())) return [];
  const p = selected(u),
    custom =
      p?.mode === "manage"
        ? (p.elements || []).map((id) => ({
            id,
            effect: "hide",
            selectors: {
              images: ["img", "picture"],
              video: ["video"],
              forms: ["form"],
            }[id],
          }))
        : [];
  if (!k) return custom;
  const flags = state.cfg.visual[k] || {};
  return custom.concat(
    Object.entries(sites[k].features)
      .filter(([id]) => flags[id])
      .map(([id, f]) => {
        const override = state.pack?.sites[k]?.[id];
        return {
          id,
          scope: f.scope,
          effect: f.effect,
          selectors: override || state.bundle?.sites[k]?.[id],
          ...(f.effect && !override && { repair: repairs[k]?.[id] }),
        };
      }),
  );
}
