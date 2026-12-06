(function () {
  "use strict";

  const count = document.getElementById("visitor-online-count");
  if (!count) return;
  const errorLabel = document.getElementById("visitor-error");
  const interval = 180000;
  const stateKey = "sa-presence-state-v1";
  const lockKey = "sa-presence-lock-v1";
  const lockName = "sa-presence-heartbeat";
  const tabId = Math.random().toString(36).slice(2);
  let lastActivity = 0;
  let timer = null;
  let pending = false;
  let stopped = false;
  let storageWarning = false;
  let failed = false;

  function storageError(error) {
    if (!storageWarning) console.warn("Unable to coordinate visitor tracking between tabs.", error);
    storageWarning = true;
  }

  function readStored(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch (error) {
      storageError(error);
      return null;
    }
  }

  function writeStored(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      storageError(error);
      return false;
    }
  }

  function schedule(delay) {
    window.clearTimeout(timer);
    if (!stopped && !document.hidden) {
      timer = window.setTimeout(heartbeat, delay === undefined
        ? Math.max(0, lastActivity + interval - Date.now()) : delay);
    }
  }

  function applyState(state, persist) {
    if (!state || !Number.isInteger(state.online) || state.online < 0 ||
        !Number.isFinite(state.time) || state.time > Date.now() + 30000 ||
        state.time < lastActivity) return;
    lastActivity = state.time;
    count.textContent = state.online;
    errorLabel.hidden = true;
    errorLabel.textContent = "";
    failed = false;
    if (persist) writeStored(stateKey, state);
    schedule();
  }

  function recordActivity(online) {
    applyState({ online: online, time: Date.now() }, true);
  }

  function readActivity() {
    applyState(readStored(stateKey), false);
  }

  async function sendHeartbeat() {
    readActivity();
    if (stopped || document.hidden || Date.now() - lastActivity < interval) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch("/api/visitors/presence", {
        method: "POST",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (response.status === 401 && window.SA) {
        stopped = true;
        window.location.href = "/login?next=" + encodeURIComponent(window.location.pathname);
        return;
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Visitor request failed: " + response.status);
      if (!Number.isInteger(data.online) || data.online < 0) throw new Error("Invalid visitor count.");
      recordActivity(data.online);
    } catch (error) {
      count.textContent = "—";
      errorLabel.hidden = false;
      errorLabel.textContent = " · " + (window.SA
        ? window.SA.t("visitors.unavailable") : "Visitor tracking unavailable");
      errorLabel.title = error.message;
      if (!failed) console.warn("Visitor tracking failed.", error);
      failed = true;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  async function withStorageLock() {
    const existing = readStored(lockKey);
    if (existing && existing.until > Date.now()) return;
    const lock = { owner: tabId, until: Date.now() + 15000 };
    if (!writeStored(lockKey, lock)) {
      await sendHeartbeat();
      return;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    const current = readStored(lockKey);
    if (!current || current.owner !== tabId) return;
    try {
      await sendHeartbeat();
    } finally {
      const held = readStored(lockKey);
      if (held && held.owner === tabId) {
        try {
          localStorage.removeItem(lockKey);
        } catch (error) {
          storageError(error);
        }
      }
    }
  }

  async function heartbeat() {
    if (pending || stopped || document.hidden) return;
    pending = true;
    try {
      readActivity();
      if (Date.now() - lastActivity < interval) return;
      if (navigator.locks && navigator.locks.request) {
        try {
          await navigator.locks.request(lockName, { ifAvailable: true }, async (lock) => {
            if (lock) await sendHeartbeat();
          });
        } catch (error) {
          console.warn("Visitor lock unavailable; using storage coordination.", error);
          await withStorageLock();
        }
      } else {
        await withStorageLock();
      }
    } catch (error) {
      console.warn("Visitor heartbeat coordination failed.", error);
    } finally {
      pending = false;
      schedule(Date.now() - lastActivity >= interval ? 30000 : undefined);
    }
  }

  window.addEventListener("sa:visitor-response", (event) => recordActivity(event.detail));
  window.addEventListener("storage", (event) => {
    if (event.key === stateKey) readActivity();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) readActivity();
    schedule();
  });
  window.addEventListener("pagehide", () => {
    stopped = true;
    window.clearTimeout(timer);
  });
  window.addEventListener("pageshow", () => {
    stopped = false;
    readActivity();
    schedule();
  });

  const initialOnline = Number(count.textContent);
  if (count.dataset.tracked === "true") recordActivity(initialOnline);
  else {
    readActivity();
    schedule();
  }
})();
