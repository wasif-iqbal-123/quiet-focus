import { sites, siteFor, originsFor } from "./catalog.js";
export const defaults = () => ({
  visual: {},
  fullBlocks: [],
  policies: [],
  shared: 0,
  snooze: 0,
  visualBreak: null,
  strict: null,
  challenge: false,
  password: null,
  feed: "",
  pauseBackgroundMedia: true,
});
export function webURL(value) {
  try {
    const u = new URL(value);
    if (["http:", "https:"].includes(u.protocol) && !u.username && !u.password)
      return u;
  } catch {}
}
export function number(value, min, max, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw Error(label + " must be between " + min + " and " + max + ".");
  return n;
}
export function schedule(raw) {
  const days = [...new Set(raw.days)].sort();
  if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))
    throw Error("Select at least one day.");
  if (![raw.start, raw.end].every((s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s)))
    throw Error("Enter valid start and end times.");
  return { days, start: raw.start, end: raw.end };
}
export function active(s, now) {
  const d = new Date(now),
    day = d.getDay(),
    time =
      String(d.getHours()).padStart(2, "0") +
      ":" +
      String(d.getMinutes()).padStart(2, "0");
  if (s.start === s.end) return s.days.includes(day);
  if (s.start < s.end)
    return s.days.includes(day) && time >= s.start && time < s.end;
  return (
    (time >= s.start && s.days.includes(day)) ||
    (time < s.end && s.days.includes((day + 6) % 7))
  );
}
function ruleAddress(value) {
  const v = String(value).trim(),
    u = webURL(v.includes("://") ? v : "https://" + v);
  if (
    !u ||
    u.hash ||
    u.hostname.includes("*") ||
    u.hostname.includes("[") ||
    v.length > 450
  )
    throw Error(
      "Enter a domain or page address without a fragment or wildcard.",
    );
  return u;
}
export function policy(raw) {
  const u = ruleAddress(raw.target);
  const path = u.pathname.replace(/\/+$/, "") || "/",
    target = u.host + (path === "/" && !u.search ? "" : path) + u.search;
  if (!["allow", "block", "manage"].includes(raw.mode))
    throw Error("Choose a rule type.");
  return {
    target,
    host: u.hostname,
    port: u.port,
    path,
    search: u.search,
    mode: raw.mode,
    ...schedule(raw),
    elements: ["images", "video", "forms"].filter((k) =>
      raw.elements?.includes(k),
    ),
    minutes: number(raw.minutes, 0, 1440, "Daily minutes"),
    shared: !!raw.shared,
    pause: number(raw.pause, 0, 600, "Pause seconds"),
    repeat: number(raw.repeat, 0, 1440, "Repeat minutes"),
    grace: number(raw.grace, 0, 1440, "Return grace"),
    exercise: raw.exercise === "type" ? "type" : "breathe",
  };
}
export function hostOrigins(host) {
  const h = /^[\d.]+$/.test(host) || !host.includes(".") ? host : "*." + host;
  return ["http://" + h + "/*", "https://" + h + "/*"];
}
export function quickTarget(u) {
  const site = sites[siteFor(u.hostname)];
  const host =
    site?.hosts.find((base) => belongsTo(u.hostname, base)) ||
    u.hostname.replace(/^www\.(?=.+\.)/, "");
  return host + (u.port ? ":" + u.port : "");
}

export function blockSpec(rule) {
  if (rule.site) {
    if (!Object.hasOwn(sites, rule.site))
      throw Error("Unknown supported site.");
    const site = sites[rule.site];
    return {
      key: "site:" + rule.site,
      hosts: site.hosts,
      port: "",
      label: site.name,
      origins: originsFor(rule.site),
    };
  }
  const u = ruleAddress(rule.target);
  if (u.pathname !== "/" || u.search)
    throw Error("Enter a domain for an all-pages block.");
  return {
    key: "domain:" + u.host,
    hosts: [u.hostname],
    port: u.port,
    label: u.host,
    origins: hostOrigins(u.hostname),
  };
}

export function belongsTo(host, base) {
  return host === base || host.endsWith("." + base);
}

export function fullBlockFor(config, u) {
  return config.fullBlocks.find((rule) => {
    const block = blockSpec(rule);
    return (
      (!block.port || block.port === u.port) &&
      block.hosts.some((host) => belongsTo(u.hostname, host))
    );
  });
}

export function quickPolicy(target, field, value, previous) {
  if (!["pause", "minutes"].includes(field))
    throw Error("Unknown quick action.");
  const u = ruleAddress(target);
  if (u.pathname !== "/" || u.search)
    throw Error("Enter a domain for a quick rule.");
  const amount =
    field === "pause"
      ? number(value, 1, 600, "Entry pause")
      : number(value, 1, 1440, "Daily allowance");
  return policy({
    days: [0, 1, 2, 3, 4, 5, 6],
    start: "00:00",
    end: "00:00",
    minutes: 0,
    pause: 0,
    repeat: 0,
    grace: 5,
    exercise: "breathe",
    ...previous,
    target: u.host,
    mode: "manage",
    [field]: amount,
  });
}

export function ordered(list) {
  return [...list].sort(
    (a, b) =>
      b.host.length - a.host.length ||
      Number(!!b.port) - Number(!!a.port) ||
      b.path.length - a.path.length ||
      b.search.length - a.search.length,
  );
}
export function matches(p, u) {
  return (
    belongsTo(u.hostname, p.host) &&
    (!p.port || p.port === u.port) &&
    (!p.search || p.search === u.search) &&
    (p.path === "/" ||
      u.pathname === p.path ||
      u.pathname.startsWith(p.path + "/"))
  );
}
export function expression(p) {
  const esc = (s) => s.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  const base =
    "^https?://([^/:?#@]+\\.)*" +
    esc(p.host) +
    (p.port ? ":" + p.port : "(:[0-9]+)?");
  if (p.search)
    return (
      base +
      esc(p.path) +
      (p.path === "/" ? "" : "(/[^?#]*)?") +
      esc(p.search) +
      "(#|$)"
    );
  return base + (p.path === "/" ? "/" : esc(p.path) + "([/?#]|$)");
}
export function dayKey(ms) {
  const d = new Date(ms);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
export function visualPaused(c, t) {
  return c.snooze > t || !!(c.visualBreak && active(c.visualBreak, t));
}
export function viewAction(c, u, t) {
  if (visualPaused(c, t)) return;
  const k = siteFor(u.hostname),
    f = c.visual[k] || {},
    p = u.pathname;
  if (k === "youtube" && f.subhome && p === "/") return "subscriptions";
  if (k === "youtube" && f.blockShorts && /^\/shorts(\/|$)/.test(p))
    return "Shorts";
  if (
    k === "instagram" &&
    ((f.blockReels && /^\/reels?(\/|$)/.test(p)) ||
      (f.blockExplore && /^\/explore(\/|$)/.test(p)))
  )
    return "Instagram section";
  if (k === "facebook" && f.blockReels && /^\/reels?(\/|$)/.test(p))
    return "Facebook Reels";
  if (
    k === "facebook" &&
    ((f.blockMarket && /^\/marketplace(\/|$)/.test(p)) ||
      (f.blockWatch && /^\/watch(\/|$)/.test(p)))
  )
    return "Facebook section";
  if (
    k === "reddit" &&
    !/^\/(r\/[^/]+\/)?comments\/[^/]+/i.test(p) &&
    (f.postsOnly ||
      (f.communities &&
        (!/^\/r\/[^/]+(\/|$)/i.test(p) ||
          /^\/r\/(all|popular)(\/|$)/i.test(p))))
  )
    return "Reddit feed";
}
export function validSelector(s) {
  if (typeof s !== "string" || !s.length || s.length > 240) return false;
  const token =
    /[a-zA-Z][\w-]*|[.#][a-zA-Z_][\w-]*|\[[a-zA-Z_][\w-]*(?:[\^$*~|]?=(?:'[^'\\\x00-\x1f{};]{1,100}'|"[^"\\\x00-\x1f{};]{1,100}"))?\]|:has\(|\)|\s*[>+~]\s*| /gy;
  let pos = 0,
    depth = 0,
    has = false,
    need = true,
    parts = 0;
  while (pos < s.length) {
    token.lastIndex = pos;
    const m = token.exec(s);
    if (!m || ++parts > 36) return false;
    pos = token.lastIndex;
    if (m[0] === ":has(") {
      if (need || has) return false;
      has = true;
      depth++;
      need = true;
    } else if (m[0] === ")") {
      if (!depth || need) return false;
      depth--;
    } else if (/^[ >+~]/.test(m[0])) {
      if (need) return false;
      need = true;
    } else {
      if (!need && /^[a-zA-Z]/.test(m[0])) return false;
      need = false;
    }
  }
  return !need && !depth;
}
export function validatePack(pack) {
  if (
    !pack ||
    pack.schema !== 1 ||
    !Number.isSafeInteger(pack.version) ||
    pack.version < 1 ||
    !pack.sites ||
    Array.isArray(pack.sites) ||
    typeof pack.sites !== "object"
  )
    throw Error(
      "Expected a versioned Quiet Focus rules file. Export one for a template.",
    );
  let count = 0;
  for (const [key, entries] of Object.entries(pack.sites)) {
    if (
      !Object.hasOwn(sites, key) ||
      !entries ||
      typeof entries !== "object" ||
      Array.isArray(entries)
    )
      throw Error("Unknown site in rules file.");
    for (const [id, list] of Object.entries(entries)) {
      if (
        !Object.hasOwn(sites[key].features, id) ||
        !sites[key].features[id].effect ||
        !Array.isArray(list) ||
        !list.length ||
        list.length > 30 ||
        list.some((s) => !validSelector(s))
      )
        throw Error("Unsupported selector in " + key + " / " + id + ".");
      count += list.length;
    }
  }
  if (!count || count > 1200) throw Error("Unexpected number of selectors.");
  return { schema: 1, version: pack.version, sites: pack.sites };
}
