import { $, ask, listen, message, request, describeRule } from "./ui.js";
import { siteFor } from "./catalog.js";
import {
  active,
  blockSpec,
  fullBlockFor,
  hostOrigins,
  matches,
  ordered,
  quickTarget,
  webURL,
} from "./core.js";

let current, target, site, view;
function render() {
  const { cfg, locked } = view;
  const strict = cfg.strict?.until > Date.now();
  $("quick").hidden = !current;
  $("current").textContent = target || "This tab";
  $("summary").textContent = "Open a website to set a rule for it.";
  if (strict)
    $("summary").textContent =
      "Focus session ends at " +
      new Date(cfg.strict.until).toLocaleTimeString();
  else if (locked)
    $("summary").textContent =
      "Unlock Quiet Focus in Settings to make changes.";
  if (!current) return;

  const direct = blockSpec(site ? { site } : { target });
  const matching = fullBlockFor(cfg, current);
  const own = cfg.fullBlocks.some(
    (record) => blockSpec(record).key === direct.key,
  );
  const rule = ordered(cfg.policies).find(
    (p) => active(p, Date.now()) && matches(p, current),
  );
  if (!strict && !locked)
    $("summary").textContent = matching
      ? "Fully blocked."
      : describeRule(rule) || "No site rule is active.";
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
      view = await ask("quickRule", { target, field, amount: $(input).value });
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
