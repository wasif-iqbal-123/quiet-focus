import { sites, siteFor, originsFor } from "./catalog.js";
import { repairs } from "./repair.js";
import {
  defaults,
  blockSpec,
  fullBlockFor,
  active,
  ordered,
  matches,
  hostOrigins,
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
  registrationKey = null,
  visualWasPaused = null;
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
    run: { cursor: null, grants: {}, gates: {}, unlocked: 0, ...session.run },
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
  let from = Math.max(cursor.at, now - 90000),
    end = Math.min(now, cursor.until || now);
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
function siteTime(day, target) {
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
export async function reconcile({
  all = false,
  notify = all,
  tabId = null,
} = {}) {
  const t = Date.now();
  tick(t);
  const { cfg, run } = state;
  if (cfg.strict && cfg.strict.until <= t) cfg.strict = null;
  const win = await chrome.windows.getLastFocused().catch(() => null);
  const [tab] = win?.focused
    ? await chrome.tabs.query({ windowId: win.id, active: true })
    : [];
  const idle = tab ? await chrome.idle.queryState(60) : "idle";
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
    idle === "active" &&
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
      target: p.target,
      shared: p.shared,
      at: t,
      until: Number.isFinite(until) ? until : 0,
    };
    deadline(Math.min(t + 60000, until));
  }
  const nativeChanged = await syncNative(t);
  if (tab) await enforce(tab);
  if (tabId != null && tabId !== tab?.id) {
    const other = await chrome.tabs.get(tabId).catch(() => null);
    if (other) await enforce(other);
  }
  const paused = visualPaused(cfg, t);
  if ((all && (notify || nativeChanged)) || paused !== visualWasPaused) {
    const refresh = notify || paused !== visualWasPaused;
    visualWasPaused = paused;
    for (const open of await chrome.tabs.query({})) {
      if (all && open.id !== tab?.id) await enforce(open);
      if (
        refresh ||
        (webURL(open.url) &&
          state.cfg.policies.some(
            (p) => p.elements?.length && matches(p, webURL(open.url)),
          ))
      )
        chrome.tabs.sendMessage(open.id, { type: "refresh" }).catch(() => {});
    }
  }
  const alarm = await chrome.alarms.get("boundary");
  if (Number.isFinite(due)) {
    if (!alarm || Math.abs(alarm.scheduledTime - due) > 150)
      await chrome.alarms.create("boundary", { when: due });
  } else if (alarm) await chrome.alarms.clear("boundary");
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
export async function registerSites() {
  const wanted = [];
  for (const [key, flags] of Object.entries(state.cfg.visual)) {
    if (!sites[key] || !Object.values(flags).some(Boolean)) continue;
    const origins = originsFor(key);
    if (await chrome.permissions.contains({ origins }))
      wanted.push({
        id: "visual-" + key,
        matches: origins,
        js: ["content.js"],
        runAt: "document_start",
        allFrames: key === "youtube",
        persistAcrossSessions: true,
      });
  }
  const hosts = [
    ...new Set(
      state.cfg.policies
        .filter((p) => p.mode === "manage" && p.elements?.length)
        .map((p) => p.host),
    ),
  ].sort();
  if (hosts.length)
    wanted.push({
      id: "site-elements",
      matches: hosts.flatMap(hostOrigins),
      js: ["content.js"],
      runAt: "document_start",
      persistAcrossSessions: true,
    });
  const key = JSON.stringify(wanted);
  if (key === registrationKey) return;
  const old = await chrome.scripting.getRegisteredContentScripts(),
    ids = wanted.map((r) => r.id);
  const drop = old.filter((r) => !ids.includes(r.id)).map((r) => r.id);
  if (drop.length)
    await chrome.scripting.unregisterContentScripts({ ids: drop });
  const changed = wanted.filter((r) =>
    old.some(
      (o) =>
        o.id === r.id &&
        JSON.stringify([...o.matches].sort()) !==
          JSON.stringify([...r.matches].sort()),
    ),
  );
  if (changed.length) await chrome.scripting.updateContentScripts(changed);
  const added = wanted.filter((r) => !old.some((o) => o.id === r.id));
  if (added.length) await chrome.scripting.registerContentScripts(added);
  // Registration is prospective. Activate controls in tabs that are already open.
  for (const r of [...added, ...changed]) {
    if (r.allFrames) {
      for (const tab of await chrome.tabs.query({})) {
        const frames = await chrome.webNavigation
          .getAllFrames({ tabId: tab.id })
          .catch(() => []);
        const frameIds = (frames || [])
          .filter(
            (frame) => siteFor(webURL(frame.url)?.hostname || "") === "youtube",
          )
          .map((frame) => frame.frameId);
        if (frameIds.length)
          await chrome.scripting
            .executeScript({
              target: { tabId: tab.id, frameIds },
              files: ["content.js"],
            })
            .catch(() => {});
      }
    } else {
      for (const tab of await chrome.tabs.query({ url: r.matches })) {
        await chrome.scripting
          .executeScript({ target: { tabId: tab.id }, files: ["content.js"] })
          .catch(() => {});
      }
    }
  }
  registrationKey = key;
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
