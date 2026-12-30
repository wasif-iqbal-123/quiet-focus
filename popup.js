import {
  $,
  ask,
  listen,
  message,
  request,
  countdown,
  describeRule,
} from "./ui.js";
import { siteFor } from "./catalog.js";
import {
  active,
  blockSpec,
  dayKey,
  fullBlockFor,
  hostOrigins,
  matches,
  ordered,
  quickTarget,
  webURL,
} from "./core.js";

let current, target, site, view, activeTabId, clockTimer;

function remainingSummary(rule) {
  if (!rule || rule.mode !== "manage") return "";
  const day = view.usage?.[dayKey(Date.now())];
  const siteRem = rule.minutes
    ? Math.max(0, rule.minutes * 60000 - (day?.sites?.[rule.target] || 0))
    : null;
  const sharedRem =
    rule.shared && view.cfg.shared
      ? Math.max(0, view.cfg.shared * 60000 - (day?.shared || 0))
      : null;
  const lowest = Math.min(siteRem ?? Infinity, sharedRem ?? Infinity);
  if (!Number.isFinite(lowest)) return "";
  return countdown(lowest) + " left today";
}

function render() {
  clearTimeout(clockTimer);
  const { cfg, locked } = view;
  const now = Date.now();
  const strict = cfg.strict?.until > now;
  $("quick").hidden = !current;
  $("current").textContent = target || "This tab";
  $("summary").textContent = "Open a website to set a rule for it.";
  if (strict) {
    const rem = cfg.strict.until - now;
    $("summary").textContent =
      "Focus session: " +
      countdown(rem) +
      " left (ends at " +
      new Date(cfg.strict.until).toLocaleTimeString() +
      ")";
    clockTimer = setTimeout(render, 1000);
  } else if (locked) {
    $("summary").textContent =
      "Unlock Quiet Focus in Settings to make changes.";
  }
  if (!current) return;

  const direct = blockSpec(site ? { site } : { target });
  const matching = fullBlockFor(cfg, current);
  const own = cfg.fullBlocks.some(
    (record) => blockSpec(record).key === direct.key,
  );
  const rule = ordered(cfg.policies).find(
    (p) => active(p, now) && matches(p, current),
  );
  if (!strict && !locked) {
    if (matching) {
      $("summary").textContent = "Fully blocked.";
    } else {
      const desc = describeRule(rule);
      const rem = remainingSummary(rule);
      $("summary").textContent =
        [desc, rem].filter(Boolean).join(" · ") || "No site rule is active.";
    }
  }
  $("quickblock").textContent = own
    ? "Unblock " + direct.label
    : matching
      ? "Blocked by " + blockSpec(matching).label
      : "Block all of " + direct.label;
  $("quickblock").disabled = !!(strict || locked || (matching && !own));
  $("quickblock").classList.toggle("block-action", !own && !matching);
  $("quicktimers").hidden = !!matching;
  for (const form of [$("quickpause"), $("quicklimit")])
    for (const control of form.elements)
      control.disabled = !!(strict || locked);
}

async function load() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab?.id ?? null;
  const gate = chrome.runtime.getURL("pause.html") + "#";
  current = webURL(
    tab?.url?.startsWith(gate) ? tab.url.slice(gate.length) : tab?.url,
  );
  if (current) {
    target = quickTarget(current);
    site = siteFor(current.hostname);
  }
  view = await ask("state");
  const saved = view.cfg.policies.find((p) => p.target === target);
  if (saved?.pause) $("pauseamount").value = saved.pause;
  if (saved?.minutes) $("limitamount").value = saved.minutes;
  render();
}

listen("options", "click", () => chrome.runtime.openOptionsPage(), "status");
listen(
  "site",
  "click",
  () =>
    chrome.tabs.create({
      url:
        chrome.runtime.getURL("settings.html") +
        "?site=" +
        encodeURIComponent(target) +
        "#rules",
    }),
  "status",
);
listen(
  "quickblock",
  "click",
  async () => {
    const item = site ? { site } : { target };
    const block = blockSpec(item);
    const on = !view.cfg.fullBlocks.some(
      (entry) => blockSpec(entry).key === block.key,
    );
    if (on) await request(block.origins);
    view = await ask("fullBlock", { ...item, on });
    render();
    message("status", block.label + (on ? " fully blocked." : " unblocked."));
  },
  "status",
);

function quickForm(form, input, field, confirmed) {
  listen(
    form,
    "submit",
    async () => {
      await request(hostOrigins(new URL("https://" + target).hostname));
      view = await ask("quickRule", {
        target,
        field,
        amount: $(input).value,
        tabId: activeTabId,
      });
      render();
      message("status", confirmed);
    },
    "status",
  );
}
quickForm("quickpause", "pauseamount", "pause", "Entry pause saved.");
quickForm("quicklimit", "limitamount", "minutes", "Daily limit saved.");
listen(
  "session",
  "submit",
  async () => {
    view = await ask("strict", { minutes: $("length").value, all: false });
    render();
    message("status", "Focus session started.");
  },
  "status",
);
load().catch((e) => message("status", e.message, true));
