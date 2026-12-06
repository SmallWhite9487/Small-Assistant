(function () {
  "use strict";

  const root = document.getElementById("morse-widget");
  if (!root) return;
  const { SA } = window;
  // Wabun codes in modern gojuon order; dakuten is applied separately.
  const rows = [
    [["あ", "--.--"], ["い", ".-"], ["う", "..-"], ["え", "-.---"], ["お", ".-..."]],
    [["か", ".-.."], ["き", "-.-.."], ["く", "...-"], ["け", "-.--"], ["こ", "----"]],
    [["さ", "-.-.-"], ["し", "--.-."], ["す", "---.-"], ["せ", ".---."], ["そ", "---."]],
    [["た", "-."], ["ち", "..-."], ["つ", ".--."], ["て", ".-.--"], ["と", "..-.."]],
    [["な", ".-."], ["に", "-.-."], ["ぬ", "...."], ["ね", "--.-"], ["の", "..--"]],
    [["は", "-..."], ["ひ", "--..-"], ["ふ", "--.."], ["へ", "."], ["ほ", "-.."]],
    [["ま", "-..-"], ["み", "..-.-"], ["む", "-"], ["め", "-...-"], ["も", "-..-."]],
    [["や", ".--"], ["ゆ", "-..--"], ["よ", "--"]],
    [["ら", "..."], ["り", "--."], ["る", "-.--."], ["れ", "---"], ["ろ", ".-.-"]],
    [["わ", "-.-"], ["を", ".---"], ["ん", ".-.-."]],
  ];
  const entries = rows.flat();
  const byCode = new Map(entries.map(([kana, code]) => [code, kana]));
  const voiced = new Map(Array.from("かきくけこさしすせそたちつてとはひふへほう", (kana, index) => (
    [kana, "がぎぐげござじずぜぞだぢづでどばびぶべぼゔ"[index]]
  )));
  const easterEggs = new Map([
    ["くちなしのきがくちるまえに", "/easter-eggs/kuchinashi"],
  ]);
  const panel = document.getElementById("morse-panel");
  const toggle = document.getElementById("morse-toggle");
  const infoPanel = document.getElementById("info-panel");
  const infoToggle = document.getElementById("info-toggle");
  const infoContent = document.getElementById("info-content");
  let infoRequest = 0;
  const field = document.getElementById("morse-text");
  const codeOutput = document.getElementById("morse-code");
  const status = document.getElementById("morse-status");
  const reference = document.getElementById("morse-reference");
  const info = document.getElementById("morse-info");
  const chart = document.getElementById("morse-chart");
  let text = "";
  let pending = "";
  let timer = 0;
  let statusKey = "";
  let composing = false;
  let navigating = false;
  let infoClicks = 0;
  let infoClickTimer = 0;

  const grid = document.getElementById("morse-chart-grid");
  [...rows, [["゛", ".."]]].forEach((row) => {
    const line = document.createElement("div");
    line.className = "morse-chart-row";
    row.forEach(([kana, code]) => {
      const cell = document.createElement("div");
      const label = document.createElement("strong");
      const pattern = document.createElement("code");
      label.textContent = kana;
      pattern.textContent = code;
      cell.append(label, pattern);
      line.append(cell);
    });
    grid.append(line);
  });

  function decodedText() {
    if (pending === ".." && voiced.has(text.slice(-1))) {
      return text.slice(0, -1) + voiced.get(text.slice(-1));
    }
    const kana = byCode.get(pending);
    return kana ? text + kana : null;
  }

  function render(key = "") {
    statusKey = key;
    const decoded = decodedText();
    const value = decoded === null ? text + pending : decoded;
    if (!composing && field.value !== value) {
      field.value = value;
      field.scrollLeft = field.scrollWidth;
    }
    codeOutput.textContent = pending;
    status.textContent = key ? SA.t("morse." + key) : "";
    field.setAttribute("aria-invalid", String(key === "invalid" || key === "incomplete"));
    document.getElementById("morse-backspace").disabled = !text && !pending;
    document.getElementById("morse-clear").disabled = !text && !pending;
    document.getElementById("morse-copy").disabled = !text && decoded === null;
  }

  function checkEasterEgg() {
    const target = easterEggs.get(text.normalize("NFC"));
    if (target && !navigating) {
      navigating = true;
      window.location.assign(target);
    }
  }

  function readInput(event) {
    window.clearTimeout(timer);
    text = field.value;
    pending = "";
    render();
    if (!composing && !event.isComposing) checkEasterEgg();
  }

  function settle() {
    window.clearTimeout(timer);
    if (!pending) return;
    const decoded = decodedText();
    if (decoded !== null) {
      text = decoded;
      pending = "";
      render();
      checkEasterEgg();
    } else {
      render(entries.some(([, code]) => code.startsWith(pending)) ? "incomplete" : "invalid");
    }
  }

  function update() {
    window.clearTimeout(timer);
    if (!pending) {
      render();
      return;
    }
    if (!entries.some(([, code]) => code.startsWith(pending))) {
      render("invalid");
      return;
    }
    if (byCode.has(pending) && !entries.some(([, code]) => code.length > pending.length && code.startsWith(pending))) {
      settle();
      return;
    }
    render();
    timer = window.setTimeout(settle, 1200);
  }

  function append(symbol) {
    pending += symbol;
    update();
  }

  function backspace() {
    if (pending) pending = pending.slice(0, -1);
    else text = Array.from(text).slice(0, -1).join("");
    update();
  }

  function positionChart() {
    if (chart.hidden || panel.hidden) return;
    const rect = panel.getBoundingClientRect();
    chart.style.left = rect.left + "px";
    chart.style.bottom = (window.innerHeight - rect.top - 1) + "px";
    chart.style.width = rect.width + "px";
    chart.style.maxHeight = Math.min(300, Math.max(0, rect.top - 8)) + "px";
  }

  function showChart(open) {
    chart.hidden = !open;
    info.setAttribute("aria-expanded", String(open));
    positionChart();
  }

  function showPanel(open, returnFocus = false) {
    if (!open) settle();
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open || infoPanel.open));
    if (!open) showChart(false);
    if (open) document.getElementById("morse-dot").focus();
    else if (returnFocus) toggle.focus();
  }

  function showInfo(open, returnFocus = false) {
    if (open && !infoPanel.open) {
      infoPanel.showModal();
      loadUpdates();
    }
    else if (!open && infoPanel.open) infoPanel.close();
    toggle.setAttribute("aria-expanded", String(open || !panel.hidden));
    if (!open) {
      try {
        window.sessionStorage.removeItem("sa-show-info-after-login");
      } catch (error) {
        console.warn("Could not clear the pending information panel.", error);
      }
    }
    if (!open && returnFocus) toggle.focus();
  }

  async function loadUpdates() {
    const request = ++infoRequest;
    infoContent.textContent = SA.t("site_info.loading");
    try {
      const data = await SA.api("/api/update-log?language=" + encodeURIComponent(SA.language()));
      if (request !== infoRequest) return;
      if (typeof data.html !== "string") throw new Error(SA.t("error.unexpected_response"));
      if (data.html.trim()) infoContent.innerHTML = data.html;
      else infoContent.textContent = SA.t("site_info.empty");
    } catch (error) {
      if (request !== infoRequest) return;
      infoContent.textContent = SA.t("site_info.load_error");
      SA.toast(error.message, "error");
    }
  }

  function resetInfoClicks() {
    infoClicks = 0;
    window.clearTimeout(infoClickTimer);
  }

  function activateInfo() {
    infoClicks += 1;
    window.clearTimeout(infoClickTimer);
    if (infoClicks === 5) {
      resetInfoClicks();
      showInfo(false);
      showPanel(true);
    } else {
      if (!panel.hidden) showPanel(false);
      showInfo(true);
      infoToggle.focus();
      infoClickTimer = window.setTimeout(resetInfoClicks, 5000);
    }
  }
  toggle.addEventListener("click", activateInfo);
  infoToggle.addEventListener("click", activateInfo);
  document.getElementById("info-close").addEventListener("click", () => {
    resetInfoClicks();
    showInfo(false, true);
  });
  infoPanel.addEventListener("close", () => {
    if (infoPanel.open) return;
    resetInfoClicks();
    showInfo(false);
  });
  field.addEventListener("input", readInput);
  field.addEventListener("compositionstart", () => {
    composing = true;
    window.clearTimeout(timer);
  });
  field.addEventListener("compositionend", (event) => {
    composing = false;
    readInput(event);
  });
  document.getElementById("morse-dot").addEventListener("click", () => append("."));
  document.getElementById("morse-dash").addEventListener("click", () => append("-"));
  document.getElementById("morse-backspace").addEventListener("click", backspace);
  document.getElementById("morse-clear").addEventListener("click", () => {
    text = "";
    pending = "";
    window.clearTimeout(timer);
    render();
  });
  document.getElementById("morse-copy").addEventListener("click", async () => {
    settle();
    if (pending) {
      SA.toast(SA.t("morse.finish_first"), "error");
      return;
    }
    const copied = await SA.copy(text);
    SA.toast(SA.t(copied ? "morse.copied" : "morse.copy_failed"), copied ? undefined : "error");
  });
  info.addEventListener("click", () => showChart(chart.hidden));
  reference.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "mouse") showChart(true);
  });
  root.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse" && !reference.contains(document.activeElement)) showChart(false);
  });
  window.addEventListener("resize", positionChart);
  reference.addEventListener("focusout", (event) => {
    if (!reference.contains(event.relatedTarget)) showChart(false);
  });
  document.addEventListener("click", (event) => {
    if (!toggle.contains(event.target) && !infoToggle.contains(event.target)) resetInfoClicks();
    if (event.target === infoPanel) showInfo(false, true);
    if (!root.contains(event.target)) {
      if (!panel.hidden) showPanel(false);
      if (infoPanel.open) showInfo(false);
    }
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && infoPanel.open) {
      event.preventDefault();
      resetInfoClicks();
      showInfo(false, true);
      return;
    }
    if (panel.hidden || event.ctrlKey || event.metaKey || event.altKey ||
        composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (!chart.hidden) showChart(false);
      else showPanel(false, true);
    } else if (event.target === field) {
      if (event.key === "Enter") {
        event.preventDefault();
        settle();
      }
    } else if (event.key === "." || event.key === "-") {
      event.preventDefault();
      if (!event.repeat) append(event.key);
    } else if (event.key === "Backspace") {
      event.preventDefault();
      backspace();
    }
  });
  SA.ready.then(() => {
    render(statusKey);
    let autoOpen = infoPanel.dataset.autoOpen === "true";
    try {
      if (autoOpen) window.sessionStorage.setItem("sa-show-info-after-login", "1");
      else autoOpen = window.sessionStorage.getItem("sa-show-info-after-login") === "1";
    } catch (error) {
      console.warn("Could not restore the pending information panel.", error);
    }
    if (autoOpen) showInfo(true);
  });
  render();
})();
