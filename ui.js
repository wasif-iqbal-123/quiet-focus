export const $ = (id) => document.getElementById(id);
export async function ask(type, fields = {}) {
  const r = await chrome.runtime.sendMessage({ type, ...fields });
  if (!r?.ok)
    throw Error(r?.error || "Quiet Focus could not complete this action.");
  return r.value;
}
export function message(id, text, error = false) {
  const el = $(id);
  el.textContent = text;
  el.classList.toggle("error", error);
}
export async function request(origins) {
  if (await chrome.permissions.contains({ origins })) return;
  if (!(await chrome.permissions.request({ origins })))
    throw Error("Site access was declined.");
}
export function countdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? h + ":" + pad(m) + ":" + pad(s) : pad(m) + ":" + pad(s);
}
export function duration(ms) {
  if (ms < 60000) return Math.floor(ms / 1000) + "s";
  const m = Math.floor(ms / 60000);
  return m < 60 ? m + "m" : Math.floor(m / 60) + "h " + (m % 60) + "m";
}
export function listen(id, event, fn, status = "notice") {
  $(id).addEventListener(event, async (e) => {
    if (event === "submit") e.preventDefault();
    try {
      await fn(e);
    } catch (err) {
      message(status, err.message, true);
    }
  });
}
export function describeRule(rule) {
  if (!rule) return "";
  if (rule.mode === "block") return "Access blocked during its schedule";
  if (rule.mode === "allow") return "Access allowed during its schedule";
  const effects = [];
  if (rule.pause) effects.push(rule.pause + " sec entry pause");
  if (rule.minutes) effects.push(rule.minutes + " min per day");
  if (rule.shared) effects.push("Shared daily allowance");
  if (rule.elements?.length) effects.push("Page elements hidden");
  return effects.join(" · ") || "Site activity tracked";
}
