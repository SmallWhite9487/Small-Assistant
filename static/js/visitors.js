(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const count = $("visitor-online-count");
  if (!count) return;
  const errorLabel = $("visitor-error");
  let pending = false;
  let timer = null;
  let stopped = false;
  let failed = false;
  let ready = !window.SA;
  const t = (key, fallback, values) => window.SA ? window.SA.t(key, values) : fallback;

  async function refresh() {
    if (!ready || pending || stopped || document.hidden) return;
    window.clearTimeout(timer);
    pending = true;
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
      if (!response.ok) throw new Error(data.error || t("error.request_failed", "Request failed.", { status: response.status }));
      if (!Number.isInteger(data.online) || data.online < 0) throw new Error("Invalid visitor count.");
      count.textContent = data.online;
      failed = false;
      errorLabel.hidden = true;
      errorLabel.textContent = "";
    } catch (error) {
      count.textContent = "—";
      errorLabel.hidden = false;
      errorLabel.textContent = " · " + t("visitors.unavailable", "Visitor tracking unavailable");
      errorLabel.title = error.message;
      if (!failed) console.warn("Visitor tracking failed.", error);
      failed = true;
    } finally {
      window.clearTimeout(timeout);
      pending = false;
      if (!stopped && !document.hidden) timer = window.setTimeout(refresh, 5000);
    }
  }

  document.addEventListener("visibilitychange", () => {
    window.clearTimeout(timer);
    if (!document.hidden) refresh();
  });
  window.addEventListener("pagehide", () => {
    stopped = true;
    window.clearTimeout(timer);
  });
  window.addEventListener("pageshow", () => {
    stopped = false;
    refresh();
  });
  if (window.SA) window.SA.ready.then(() => { ready = true; refresh(); });
  else refresh();
})();
