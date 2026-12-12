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
      "Site access is required. Enable this control again to grant access.",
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
async function gate(m, sender) {
  const id = sender.tab?.id,
    u = targetOfGate(sender.url);
  if (id == null || !u) throw Error("This page needs a web address.");
  const d = decision(u, id),
    now = Date.now(),
    host = u.host;
  if (d.kind === "block") return { kind: "block", reason: d.reason, host };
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
      ready: now + p.pause * 1000,
      words: Array.from(random, (b) => words[b % words.length]).join(" "),
    };
  }
  if (m.type === "continue") {
    if (now < g.ready) throw Error("Wait for the pause to finish.");
    if (p.exercise === "type" && m.words !== g.words)
      throw Error("Type the three words exactly.");
    countVisit(p.target, "continued");
    grant(id, p, now);
    // Preserve the grant while the interstitial is navigating back to the site.
    state.run.grants[id].opening = now + 10000;
    await reconcile();
    return { kind: "go", url: u.href };
  }
  return {
    kind: "pause",
    host,
    ready: g.ready,
    exercise: g.exercise,
    words: g.words,
  };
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
  // Only apply results inside the state queue. The network request can run while sites are being checked.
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
  if (m.type === "visuals" && webURL(sender.url)) {
    if (!state.bundle && Date.now() - bundleReadAt >= 60000) await readBundle();
    return visuals(sender.url);
  }
  if (page === gateURL && ["gate", "continue"].includes(m.type)) {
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
    if (c.challenge && m.phrase !== phrase)
      throw Error("Copy the challenge phrase exactly.");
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
function start() {
  queue(async () => {
    await readBundle();
    await registerSites();
    await configureAlarms();
    await reconcile({ all: true });
  });
}
chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
chrome.permissions.onRemoved.addListener(() =>
  queue(async () => {
    for (const key of Object.keys(state.cfg.visual))
      if (!(await chrome.permissions.contains({ origins: originsFor(key) })))
        delete state.cfg.visual[key];
    const keep = [];
    for (const p of state.cfg.policies)
      if (await chrome.permissions.contains({ origins: hostOrigins(p.host) }))
        keep.push(p);
    state.cfg.policies = keep;
    const blocks = [];
    for (const b of state.cfg.fullBlocks)
      if (await chrome.permissions.contains({ origins: blockSpec(b).origins }))
        blocks.push(b);
    state.cfg.fullBlocks = blocks;
    if (
      state.cfg.feed &&
      !(await chrome.permissions.contains({
        origins: [new URL(state.cfg.feed).origin + "/*"],
      }))
    )
      state.cfg.feed = "";
    if (
      state.cfg.strict?.all &&
      !(await chrome.permissions.contains({
        origins: ["http://*/*", "https://*/*"],
      }))
    )
      state.cfg.strict = null;
    await registerSites();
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
    if (!relevant()) return;
    const u = webURL(e.url),
      cursor = state.run.cursor;
    const pending = state.run.gates[e.tabId];
    if (pending && targetOfGate(e.url)?.href !== pending.url)
      delete state.run.gates[e.tabId];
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
chrome.webNavigation.onHistoryStateUpdated.addListener(onNav);
chrome.webNavigation.onReferenceFragmentUpdated.addListener(onNav);
function focused() {
  queue(async () => {
    if (
      state.cfg.policies.length ||
      state.cfg.fullBlocks.length ||
      state.cfg.strict
    )
      await reconcile();
  });
}
chrome.tabs.onActivated.addListener(focused);
chrome.windows.onFocusChanged.addListener(focused);
chrome.idle.onStateChanged.addListener(focused);
chrome.tabs.onRemoved.addListener((id) =>
  queue(async () => {
    delete state.run.grants[id];
    delete state.run.gates[id];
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
