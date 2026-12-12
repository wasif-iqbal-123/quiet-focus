import { $, ask, listen, message } from "./ui.js";
let timer,
  ready = 0,
  kind;
function paint(d) {
  clearTimeout(timer);
  kind = d.kind;
  if (kind === "go") {
    location.replace(d.url);
    return;
  }
  $("host").textContent = d.host;
  $("title").textContent = kind === "block" ? "Site blocked" : "Take a moment";
  $("reason").textContent =
    kind === "block"
      ? d.reason
      : d.exercise === "type"
        ? "Type the words, then decide whether to continue."
        : "Take a slow breath before continuing.";
  $("retry").hidden = kind !== "block";
  $("continue").hidden = kind !== "pause";
  $("typing").hidden = kind !== "pause" || d.exercise !== "type";
  $("words").textContent = d.words || "";
  document.body.classList.toggle(
    "breathing",
    kind === "pause" && d.exercise === "breathe",
  );
  if (kind === "pause") {
    ready = d.ready;
    count();
  }
}
function count() {
  const s = Math.max(0, Math.ceil((ready - Date.now()) / 1000));
  $("continue").disabled = s > 0;
  $("continue").textContent = s ? "Continue in " + s + "s" : "Continue to site";
  if (s)
    timer = setTimeout(count, Math.min(1000, Math.max(50, ready - Date.now())));
}
async function refresh() {
  paint(await ask("gate"));
}
listen(
  "decision",
  "submit",
  async () => {
    if (kind === "pause")
      paint(await ask("continue", { words: $("answer").value }));
  },
  "status",
);
listen(
  "leave",
  "click",
  async () => {
    if (history.length > 1) {
      history.back();
      return;
    }
    const tab = await chrome.tabs.getCurrent();
    if (tab) await chrome.tabs.remove(tab.id);
  },
  "status",
);
listen(
  "retry",
  "click",
  async () => {
    message("status", "");
    await refresh();
  },
  "status",
);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.cfg)
    refresh().catch((e) => message("status", e.message, true));
});
window.addEventListener("focus", () => {
  if (kind === "block") refresh().catch(() => {});
});
refresh().catch((e) => message("status", e.message, true));
