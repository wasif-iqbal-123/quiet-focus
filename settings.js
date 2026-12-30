import {
  $,
  ask,
  listen,
  message,
  request,
  duration,
  countdown,
  describeRule,
} from "./ui.js";
import { sites, siteFor, originsFor } from "./catalog.js";
import { policy, hostOrigins, dayKey, blockSpec } from "./core.js";
const host = new URLSearchParams(location.search).get("site");
let shown = siteFor(host || "") || "youtube",
  original = "",
  view,
  strictClock;
function showPane(id) {
  if (!["visibility", "rules", "activity", "preferences"].includes(id))
    id = "visibility";
  for (const pane of document.querySelectorAll(".pane"))
    pane.hidden = pane.id !== id;
  for (const b of document.querySelectorAll("[data-tab]")) {
    if (b.dataset.tab === id) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
}
function navigate(pane) {
  showPane(pane);
  message("notice", "");
  window.scrollTo(0, 0);
}
for (const b of document.querySelectorAll("[data-tab]")) {
  b.onclick = () => {
    const pane = b.dataset.tab;
    if (location.hash !== "#" + pane) history.pushState(null, "", "#" + pane);
    navigate(pane);
  };
}
window.addEventListener("hashchange", () => navigate(location.hash.slice(1)));
function el(tag, text) {
  const e = document.createElement(tag);
  e.textContent = text || "";
  return e;
}
function button(label, fn) {
  const b = el("button", label);
  b.type = "button";
  b.onclick = async () => {
    try {
      await fn();
    } catch (e) {
      message("notice", e.message, true);
    }
  };
  return b;
}
function row() {
  const e = el("div");
  e.className = "row";
  return e;
}
function readDays(id) {
  return [...$(id).querySelectorAll("input:checked")].map((i) =>
    Number(i.value),
  );
}
function setDays(id, days) {
  for (const i of $(id).querySelectorAll("input"))
    i.checked = days.includes(Number(i.value));
}
async function act(type, fields, info) {
  view = await ask(type, fields);
  render();
  message("notice", info || "Saved.");
}
function visuals() {
  $("sites").replaceChildren(
    ...Object.entries(sites).map(([key, s]) => {
      const b = button(s.name, () => {
        shown = key;
        visuals();
      });
      b.setAttribute("aria-pressed", String(shown === key));
      return b;
    }),
  );
  const site = sites[shown];
  $("sitename").textContent = site.name;
  $("blocklabel").textContent = "Block all of " + site.name;
  $("blockhint").textContent =
    "Blocks every page on " +
    site.hosts.join(" and ") +
    " until you turn it off.";
  $("siteblock").checked = view.cfg.fullBlocks.some(
    (item) => item.site === shown,
  );
  $("switches").replaceChildren(
    ...Object.entries(sites[shown].features).map(([id, f]) => {
      const outer = row(),
        label = el("label", f.label),
        input = el("input");
      input.type = "checkbox";
      input.checked = !!view.cfg.visual[shown]?.[id];
      input.onchange = async () => {
        const on = input.checked,
          key = shown;
        input.disabled = true;
        try {
          if (on) await request(originsFor(key));
          await act(
            "visual",
            { site: key, id, on },
            f.label + (on ? " enabled." : " disabled."),
          );
        } catch (e) {
          input.checked = !on;
          message("notice", e.message, true);
        } finally {
          input.disabled = false;
        }
      };
      label.append(input);
      outer.append(label);
      if (f.note) {
        const note = el("p", f.note);
        note.className = "hint feature-note";
        note.id = "note-" + id;
        input.setAttribute("aria-describedby", note.id);
        outer.classList.add("has-note");
        outer.append(note);
      }
      return outer;
    }),
  );
}
function edit(p) {
  original = p?.target || "";
  $("ruleform").reset();
  $("ruletitle").textContent = p ? "Edit site rule" : "Add a site rule";
  if (p) {
    for (const k of [
      "target",
      "mode",
      "minutes",
      "pause",
      "repeat",
      "grace",
      "exercise",
      "start",
      "end",
    ])
      $(k).value = p[k];
    for (const i of $("elements").querySelectorAll("input"))
      i.checked = !!p.elements?.includes(i.value);
    $("pooled").checked = p.shared;
    setDays("ruledays", p.days);
  }
  showModeHint();
}
function showModeHint() {
  const mode = $("mode").value;
  $("managed").hidden = mode !== "manage";
  for (const input of $("managed").querySelectorAll("input, select"))
    input.disabled = mode !== "manage";
  $("modehint").textContent = {
    manage: "You can use either control on its own or use both for this site.",
    block:
      "Access is blocked as soon as the schedule starts. Select every day and use equal start and end times for an all-day block.",
    allow:
      "Use this on a more specific address, such as a subscriptions page inside a domain with a scheduled block.",
  }[mode];
}
function stats() {
  const key = $("date").value,
    day = view.usage[key] || { sites: {}, shared: 0 };
  const entries = Object.entries(day.sites).sort((a, b) => b[1] - a[1]);
  $("stats").replaceChildren(
    ...entries.map(([name, ms]) => {
      const r = row();
      r.append(el("span", name), el("strong", duration(ms)));
      return r;
    }),
  );
  if (!entries.length)
    $("stats").append(el("p", "No time recorded for this day."));
  else {
    const r = row();
    r.append(
      el("span", "Shared allowance used"),
      el("strong", duration(day.shared)),
    );
    $("stats").append(r);
  }
  const visits = Object.entries(day.visits || {});
  if (visits.length) {
    $("stats").append(el("h2", "Entry pauses"));
    for (const [name, counts] of visits) {
      const r = row();
      r.append(
        el("span", name),
        el(
          "strong",
          counts.continued + " continued / " + counts.attempts + " pauses",
        ),
      );
      $("stats").append(r);
    }
  }
}
function render() {
  const c = view.cfg;
  visuals();
  $("blockedcard").hidden = !c.fullBlocks.length;
  $("blockedlist").replaceChildren(
    ...c.fullBlocks.map((item) => {
      const r = row();
      const info = blockSpec(item);
      r.append(
        el("span", info.label),
        button("Unblock", () =>
          act("fullBlock", { ...item, on: false }, info.label + " unblocked."),
        ),
      );
      return r;
    }),
  );
  $("policycard").hidden = !c.policies.length;
  $("policylist").replaceChildren(
    ...c.policies.map((p) => {
      const r = row(),
        name = el("div"),
        controls = el("div");
      const summary = el("p", describeRule(p));
      summary.className = "hint rule-summary";
      name.append(el("strong", p.target), summary);
      controls.append(
        button("Edit", () => {
          edit(p);
          $("target").focus();
        }),
        button("Remove", async () => {
          await act("remove", { target: p.target }, "Rule removed.");
          if (original === p.target) edit();
        }),
      );
      r.append(name, controls);
      return r;
    }),
  );
  $("pool").value = c.shared;
  updateStrictClock();
  $("unlock").hidden = !view.locked;
  if (!view.locked) message("unlockstatus", "");
  $("passlabel").hidden = !view.hasPassword;
  $("phraselabel").hidden = !c.challenge;
  $("phrase").textContent = view.phrase;
  $("pausemedia").checked = c.pauseBackgroundMedia !== false;
  $("challenge").checked = c.challenge;
  $("removePassLabel").hidden = !view.hasPassword;
  $("feed").value = c.feed;
  $("check").disabled = !c.feed;
  const localLabel = view.localVersion
    ? "Local rule version " + view.localVersion
    : "Local rule file unavailable";
  $("packinfo").textContent =
    localLabel +
    (view.hasCustomPack
      ? " · Custom overrides version " + view.packVersion
      : "");
  $("feedinfo").textContent = view.status.at
    ? view.status.message + " · " + new Date(view.status.at).toLocaleString()
    : "";
  $("breakinfo").textContent =
    c.snooze > Date.now()
      ? "Paused until " + new Date(c.snooze).toLocaleString()
      : "";
  $("usebreak").checked = !!c.visualBreak;
  if (c.visualBreak) {
    setDays("breakdays", c.visualBreak.days);
    $("breakstart").value = c.visualBreak.start;
    $("breakend").value = c.visualBreak.end;
  }
  const prev = $("date").value,
    dates = [...new Set([dayKey(Date.now()), ...Object.keys(view.usage)])]
      .sort()
      .reverse();
  $("date").replaceChildren(...dates.map((k) => new Option(k, k)));
  if (dates.includes(prev)) $("date").value = prev;
  stats();
}
listen("ruleform", "submit", async () => {
  const raw = {
    elements: [...$("elements").querySelectorAll("input:checked")].map(
      (i) => i.value,
    ),
    days: readDays("ruledays"),
    shared: $("pooled").checked,
  };
  for (const k of [
    "target",
    "mode",
    "minutes",
    "pause",
    "repeat",
    "grace",
    "exercise",
    "start",
    "end",
  ])
    raw[k] = $(k).value;
  const p = policy(raw);
  await request(hostOrigins(p.host));
  await act("policy", { rule: raw, original }, "Site rule saved.");
  edit();
});
listen("clear", "click", () => edit());
listen("mode", "change", showModeHint);
listen("siteblock", "change", async (event) => {
  const input = event.currentTarget,
    site = shown,
    on = input.checked;
  input.disabled = true;
  try {
    if (on) await request(originsFor(site));
    await act(
      "fullBlock",
      { site, on },
      sites[site].name + (on ? " fully blocked." : " unblocked."),
    );
  } catch (error) {
    input.checked = !on;
    throw error;
  } finally {
    input.disabled = false;
  }
});
listen("poolform", "submit", () => act("shared", { minutes: $("pool").value }));
listen("strictform", "submit", async () => {
  const all = $("strictscope").value === "all";
  if (all) await request(["http://*/*", "https://*/*"]);
  await act(
    "strict",
    { all, minutes: $("strictminutes").value },
    "Focus session started.",
  );
});
listen("break", "click", () =>
  act(
    "snooze",
    { minutes: Number($("breaklength").value) },
    "Visibility controls paused.",
  ),
);
listen("resume", "click", () =>
  act("snooze", { minutes: 0 }, "Manual break ended."),
);
listen("visualSchedule", "submit", () =>
  act("visualBreak", {
    enabled: $("usebreak").checked,
    days: readDays("breakdays"),
    start: $("breakstart").value,
    end: $("breakend").value,
  }),
);
function updateStrictClock() {
  clearTimeout(strictClock);
  const until = view?.cfg?.strict?.until || 0;
  const rem = until - Date.now();
  if (rem > 0) {
    $("strictinfo").textContent =
      "Focus session active · " +
      countdown(rem) +
      " remaining (ends at " +
      new Date(until).toLocaleTimeString() +
      ")";
    strictClock = setTimeout(updateStrictClock, 1000);
  } else {
    $("strictinfo").textContent = "";
    if (until > 0) {
      ask("state")
        .then((next) => {
          view = next;
          render();
        })
        .catch(() => {});
    }
  }
}
listen("date", "change", stats);
listen("unlock", "submit", async () => {
  message("unlockstatus", "");
  try {
    await act(
      "unlock",
      { password: $("pass").value, phrase: $("phraseinput").value },
      "Settings unlocked for five minutes.",
    );
    $("pass").value = "";
    $("phraseinput").value = "";
    message("unlockstatus", "");
  } catch (e) {
    // Keep what the user typed so they can find and fix mistakes without starting over.
    message("unlockstatus", e.message, true);
    if (!$("phraselabel").hidden) $("phraseinput").focus();
    else if (!$("passlabel").hidden) $("pass").focus();
    throw e;
  }
});
$("phraseinput").addEventListener("input", () => message("unlockstatus", ""));
$("pass").addEventListener("input", () => message("unlockstatus", ""));
listen("mediafocus", "submit", () =>
  act(
    "mediaFocus",
    { enabled: $("pausemedia").checked },
    $("pausemedia").checked
      ? "Media focus enabled."
      : "Media focus disabled.",
  ),
);
listen("protection", "submit", async () => {
  await act("protection", {
    password: $("newpass").value,
    challenge: $("challenge").checked,
    removePassword: $("removepass").checked,
  });
  $("newpass").value = "";
  $("removepass").checked = false;
});
listen("feedform", "submit", async () => {
  const url = $("feed").value.trim();
  if (url) {
    const u = new URL(url);
    if (u.protocol !== "https:") throw Error("Use an HTTPS URL.");
    await request([u.origin + "/*"]);
  }
  await act("feed", { url });
});
listen("check", "click", async () => {
  try {
    await act("check", {}, "Update check complete.");
  } catch (e) {
    view = await ask("state");
    render();
    throw e;
  }
});
listen("import", "change", async () => {
  const file = $("import").files[0];
  $("import").value = "";
  if (!file) return;
  if (file.size > 262144) throw Error("Rule file exceeds 256 KiB.");
  const pack = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
  for (const entries of Object.values(pack.sites || {}))
    for (const list of Object.values(entries))
      if (
        !Array.isArray(list) ||
        list.some((s) => !CSS.supports("selector(" + s + ")"))
      )
        throw Error("Invalid CSS selector.");
  await act("import", { pack }, "Rules applied to open tabs.");
});
listen("export", "click", async () => {
  const pack = await ask("export"),
    url = URL.createObjectURL(
      new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" }),
    );
  const a = el("a");
  a.href = url;
  a.download = "quiet-focus-rules.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
listen("resetpack", "click", () =>
  act("resetPack", {}, "Local selectors restored."),
);
async function load() {
  view = await ask("state");
  render();
  showModeHint();
  if (host) {
    edit(view.cfg.policies.find((p) => p.target === host));
    if (!original) $("target").value = host;
  }
  showPane(
    location.hash.slice(1) || (host && !siteFor(host) ? "rules" : "visibility"),
  );
}
load().catch((e) => message("notice", e.message, true));
