(() => {
  if (globalThis.__quietFocusMediaGuard) return;
  globalThis.__quietFocusMediaGuard = true;

  let enabled = false;
  let backgrounded = document.visibilityState !== "visible";
  const trackedMedia = new Set();

  const origPlay = HTMLMediaElement.prototype.play;
  const origPause = HTMLMediaElement.prototype.pause;

  function pruneAndPauseMedia() {
    for (const ref of trackedMedia) {
      const el = ref.deref();
      if (!el) {
        trackedMedia.delete(ref);
        continue;
      }
      if (!el.paused && !el.ended) {
        try {
          origPause.call(el);
        } catch {}
      }
    }
  }

  function rememberMedia(el) {
    if (!(el instanceof HTMLMediaElement)) return;
    for (const ref of trackedMedia) {
      const existing = ref.deref();
      if (!existing) trackedMedia.delete(ref);
      else if (existing === el) return;
    }
    trackedMedia.add(new WeakRef(el));
  }

  HTMLMediaElement.prototype.play = function play(...args) {
    rememberMedia(this);
    if (enabled && (backgrounded || document.visibilityState !== "visible")) {
      try {
        origPause.call(this);
      } catch {}
      return Promise.reject(
        new DOMException(
          "Playback paused while tab is inactive or minimized.",
          "NotAllowedError",
        ),
      );
    }
    return origPlay.apply(this, args);
  };

  function sync(detail) {
    if (!detail || typeof detail !== "object") return;
    if (typeof detail.enabled === "boolean") enabled = detail.enabled;
    if (typeof detail.backgrounded === "boolean")
      backgrounded = detail.backgrounded;
    if (
      enabled &&
      (detail.pauseNow || backgrounded || document.visibilityState !== "visible")
    ) {
      pruneAndPauseMedia();
    }
  }

  document.addEventListener("quiet-focus-media-control", (event) => {
    try {
      const detail =
        typeof event.detail === "string"
          ? JSON.parse(event.detail)
          : event.detail;
      sync(detail);
    } catch {}
  });

  document.addEventListener("visibilitychange", () => {
    backgrounded = document.visibilityState !== "visible";
    if (enabled && backgrounded) pruneAndPauseMedia();
  });
})();
