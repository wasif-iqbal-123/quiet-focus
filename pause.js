import { $, ask, listen, message, countdown } from "./ui.js";
let timer,
  focusTimer,
  ready = 0,
  pauseSeconds = 0,
  completed = false,
  focusUntil = 0,
  kind;

function updateFocusClock() {
  clearTimeout(focusTimer);
  const el = $("focusclock");
  if (kind !== "block" || !focusUntil) {
    el.hidden = true;
    return;
  }
  const rem = focusUntil - Date.now();
  if (rem <= 0) {
    el.hidden = true;
    focusUntil = 0;
    refresh().catch(() => {});
    return;
  }
  el.hidden = false;
  el.textContent = "Focus session remaining: " + countdown(rem);
  focusTimer = setTimeout(updateFocusClock, 500);
}

function paint(d) {
  clearTimeout(timer);
  clearTimeout(focusTimer);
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
  $("gatehint").hidden = kind !== "pause";
  if (kind === "pause") {
    $("gatehint").textContent =
      "Stay on this tab and keep Brave open — switching tabs or minimizing restarts the timer.";
  }

  focusUntil = kind === "block" ? d.focusUntil || 0 : 0;
  updateFocusClock();

  completed = !!(kind === "pause" && d.completed);
  pauseSeconds = d.pause || 0;
  ready = d.ready || 0;

  const waiting = kind === "pause" && !completed && ready > 0;
  document.body.classList.toggle(
    "breathing",
    waiting && d.exercise === "breathe",
  );

  if (kind === "pause") {
    if (d.wasReset && !completed) {
      message(
        "status",
        "Timer restarted — stay on this tab without switching tabs or minimizing Brave.",
        true,
      );
    } else if (completed) {
      message("status", "");
    }
    count();
  }
}

function count() {
  clearTimeout(timer);
  if (kind !== "pause") return;
  if (completed) {
    $("continue").disabled = false;
    $("continue").textContent = "Continue to site";
    return;
  }
  if (!ready) {
    $("continue").disabled = true;
    $("continue").textContent =
      "Stay on this tab (" + pauseSeconds + "s)";
    return;
  }
  const rem = ready - Date.now();
  const s = Math.max(0, Math.ceil(rem / 1000));
  $("continue").disabled = s > 0;
  $("continue").textContent = s ? "Continue in " + s + "s" : "Continue to site";
  if (s > 0) {
    timer = setTimeout(count, Math.min(1000, Math.max(50, rem)));
  } else {
    void ask("gateComplete", {
      visible: document.visibilityState === "visible",
    })
      .then(paint)
      .catch(() => {});
  }
}

async function refresh() {
  paint(
    await ask("gate", {
      visible: document.visibilityState === "visible",
    }),
  );
}

listen(
  "decision",
  "submit",
  async () => {
    if (kind === "pause") {
      try {
        paint(
          await ask("continue", {
            words: $("answer").value,
            visible: document.visibilityState === "visible",
          }),
        );
      } catch (e) {
        // Keep whatever the user typed so they can fix mistakes without starting over.
        message("status", e.message, true);
        if (!$("typing").hidden) $("answer").focus();
      }
    }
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

document.addEventListener("visibilitychange", () => {
  if (kind !== "pause") {
    if (document.visibilityState === "visible" && kind === "block")
      refresh().catch(() => {});
    return;
  }
  if (document.visibilityState !== "visible") {
    if (!completed) {
      clearTimeout(timer);
      ready = 0;
      document.body.classList.remove("breathing");
      $("continue").disabled = true;
      $("continue").textContent = "Stay on this tab (" + pauseSeconds + "s)";
      void ask("gateInterrupt", { visible: false }).catch(() => {});
    }
  } else {
    refresh().catch((e) => message("status", e.message, true));
  }
});

window.addEventListener("blur", () => {
  if (kind === "pause" && !completed) {
    // Give the window manager a brief tick so chrome.windows reflects minimize/unfocus.
    setTimeout(() => {
      if (kind !== "pause" || completed) return;
      void ask("gateCheck", {
        visible: document.visibilityState === "visible",
      })
        .then(paint)
        .catch(() => {});
    }, 80);
  }
});

window.addEventListener("focus", () => {
  if (kind === "block" || (kind === "pause" && !completed)) {
    refresh().catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((m) => {
  if (m.type === "gateSync") {
    refresh().catch(() => {});
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.cfg)
    refresh().catch((e) => message("status", e.message, true));
});

refresh().catch((e) => message("status", e.message, true));
